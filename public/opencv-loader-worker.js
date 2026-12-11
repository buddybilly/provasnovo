/**
 * OpenCV Loader Worker — loads OpenCV.js, runs sheet detection, corner marker
 * detection, orientation normalization, and perspective correction.
 *
 * FIX: Sheet-aware marker search + 4-orientation trial.
 * Previously searched for markers in the corners of the *entire photo*.
 * Now detects the sheet quadrilateral first, then searches for L-markers
 * relative to the sheet's corners, and tries all 4 rotations (0/90/180/270)
 * to find the correct upright orientation via QR detection.
 *
 * Messages in:  { type: 'init' } | { type: 'process', imageData, returnDiagnostics }
 * Messages out: { type: 'ready' } | { type: 'result', cornerMarkers, correctedImageData, diagnostics } | { type: 'error', message }
 */

const OPENCV_URLS = ['/opencv.js'];
const JSQR_URLS = ['/jsQR.js', 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'];

let cvInstance = null;
let cvReady = false;
let jsqrFn = null;

function mmToPxVal(canvasWidth, mm) {
  return Math.round((mm / 210) * canvasWidth);
}

// Geometria real do marcador em L: o leitor detecta o CENTRÓIDE do
// contorno do L (duas barras), que fica ~3mm mais perto do canto da
// folha do que o centro do quadrado do marcador (13/14mm). Mapear o
// centróide para (13,14) na correção de perspectiva deslocava as
// amostras das bolhas em até ~2,7mm nas colunas das bordas (medido na
// foto real IMG_4202, 2026-12-11). Os offsets abaixo são o centróide
// teórico do L impresso (celular: quadrado 14mm a (6,7)mm, traço
// 4px≈1,06mm; oficial: quadrado 10mm a (8,9)mm, traço 3px≈0,79mm).
function markerGeometry(markerMm) {
  if ((markerMm || 10) >= 14) return { centroidX: 9.89, centroidY: 10.89, rectW: 190.2, rectH: 275.2 };
  return { centroidX: 10.79, centroidY: 11.79, rectW: 188.4, rectH: 273.4 };
}

// Um candidato a marcador precisa parecer um L: caixa do tamanho do
// marcador e área bem menor que a caixa (o L ocupa ~15% da caixa;
// letras/números ocupam 45–75%, o padrão do QR ~85%, a bolha ~79%).
// Sem isso, o fallback aceitava fragmento da moldura/texto como
// marcador inferior quando a barra de baixo do marcador era cortada
// na impressão — e a perspectiva saía torta sem nenhum aviso.
function isMarkerCandidate(c, expectedMarker) {
  if (c.w < expectedMarker * 0.6 || c.w > expectedMarker * 1.6) return false;
  if (c.h < expectedMarker * 0.6 || c.h > expectedMarker * 1.6) return false;
  const fill = c.area / Math.max(1, c.w * c.h);
  return fill <= 0.4;
}

// Estima marcadores faltantes a partir dos encontrados e do retângulo
// conhecido dos centróides (rectW × rectH mm). Caso real: barras
// inferiores dos marcadores de baixo cortadas pela margem da
// impressora — só os dois marcadores de cima são detectáveis, e a
// estimativa por semelhança (aresta superior + proporção A4) fica a
// poucos mm do lugar certo, muito melhor que aceitar um fragmento
// qualquer como marcador. markers: [tl, tr, br, bl], null = faltante.
function estimateMissingMarkers(markers, geom) {
  const [tl, tr, br, bl] = markers;
  const found = markers.filter(Boolean).length;
  if (found === 4) return markers;
  if (found === 3) {
    const out = markers.slice();
    if (!tl) out[0] = { x: tr.x + bl.x - br.x, y: tr.y + bl.y - br.y };
    if (!tr) out[1] = { x: tl.x + br.x - bl.x, y: tl.y + br.y - bl.y };
    if (!br) out[2] = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
    if (!bl) out[3] = { x: tl.x + br.x - tr.x, y: tl.y + br.y - tr.y };
    return out;
  }
  if (found !== 2) return null;
  const ratioH = geom.rectH / geom.rectW;
  const ratioW = geom.rectW / geom.rectH;
  const rotCw = (v) => ({ x: -v.y, y: v.x });   // direita -> baixo (coords de imagem)
  const rotCcw = (v) => ({ x: v.y, y: -v.x });  // baixo -> direita
  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const add = (a, v, s) => ({ x: a.x + v.x * s, y: a.y + v.y * s });
  if (tl && tr) { const v = rotCw(sub(tr, tl)); return [tl, tr, add(tr, v, ratioH), add(tl, v, ratioH)]; }
  if (bl && br) { const v = rotCw(sub(br, bl)); return [add(bl, v, -ratioH), add(br, v, -ratioH), br, bl]; }
  if (tl && bl) { const u = rotCcw(sub(bl, tl)); return [tl, add(tl, u, ratioW), add(bl, u, ratioW), bl]; }
  if (tr && br) { const u = rotCcw(sub(br, tr)); return [add(tr, u, -ratioW), tr, br, add(br, u, -ratioW)]; }
  return null; // diagonais apenas: sem estimativa confiável
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Order 4 points as { tl, tr, br, bl } in photo coordinates.
// Top = smaller y, left = smaller x.
function orderCorners(pts) {
  const sorted = pts.slice().sort(function (a, b) { return a.y - b.y; });
  const topTwo = sorted.slice(0, 2).sort(function (a, b) { return a.x - b.x; });
  const bottomTwo = sorted.slice(2, 4).sort(function (a, b) { return a.x - b.x; });
  return { tl: topTwo[0], tr: topTwo[1], bl: bottomTwo[0], br: bottomTwo[1] };
}

// Lazily load jsQR for orientation detection.
function ensureJsQR() {
  if (jsqrFn) return jsqrFn;
  for (const url of JSQR_URLS) {
    try { importScripts(url); break; } catch (e) {}
  }
  if (typeof jsQR !== 'undefined') jsqrFn = jsQR;
  return jsqrFn;
}

// Try QR detection on a corrected A4 image.
// When regionOnly=true, only checks the expected top-right QR position
// (used during orientation trial to distinguish correct vs wrong orientations).
// The QR is 30mm square, right edge 17.9mm from the page edge, top at 6mm.
// We add generous margin to account for slight perspective errors.
// Devolve { data, center } — center é o centro do QR na imagem corrigida
// (a location do jsQR, com o deslocamento do recorte somado). A orientação
// só é aceita quando o QR está no quadrante superior direito: uma
// decodificação por varredura total numa orientação errada (ex.: folha
// girada 90°, QR no canto inferior) não pode vencer a orientação correta
// só porque o jsQR achou o QR em algum lugar da imagem.
function tryQROnCorrected(imageData, fn, regionOnly) {
  if (!fn) return null;
  const w = imageData.width, h = imageData.height;
  var qrSize = Math.round((30 / 210) * w);
  var margin = Math.round(qrSize * 0.5); // generous margin
  var qrX = Math.max(0, w - Math.round((17.9 / 210) * w) - qrSize - margin);
  var qrY = Math.max(0, Math.round((6 / 297) * h) - margin);
  var qrW = Math.min(w - qrX, qrSize + margin * 2);
  var qrH = Math.min(h - qrY, qrSize + margin * 2);
  if (qrW > 10 && qrH > 10) {
    var qrData = new ImageData(qrW, qrH);
    for (var py = 0; py < qrH; py++) {
      for (var px = 0; px < qrW; px++) {
        var si = ((qrY + py) * w + (qrX + px)) * 4;
        var di = (py * qrW + px) * 4;
        qrData.data[di] = imageData.data[si];
        qrData.data[di + 1] = imageData.data[si + 1];
        qrData.data[di + 2] = imageData.data[si + 2];
        qrData.data[di + 3] = 255;
      }
    }
    try {
      var code = fn(qrData.data, qrW, qrH, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return { data: code.data, center: qrCenter(code.location, qrX, qrY) };
    } catch (e) {}
  }
  if (regionOnly) return null;
  try {
    var code2 = fn(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (code2 && code2.data) return { data: code2.data, center: qrCenter(code2.location, 0, 0) };
  } catch (e) {}
  return null;
}

// Centro do QR a partir da location do jsQR (4 cantos), com deslocamento
// (ox, oy) somado quando a decodificação foi feita num recorte.
function qrCenter(location, ox, oy) {
  if (!location) return null;
  var pts = [location.topLeftCorner, location.topRightCorner, location.bottomRightCorner, location.bottomLeftCorner];
  var x = 0, y = 0, n = 0;
  for (var i = 0; i < pts.length; i++) {
    if (!pts[i]) continue;
    x += pts[i].x; y += pts[i].y; n++;
  }
  if (n === 0) return null;
  return { x: x / n + (ox || 0), y: y / n + (oy || 0) };
}

// O QR de uma folha na orientação certa fica no quadrante superior direito
// da imagem corrigida (a 17,9mm da borda direita, topo a 6mm, com margem).
function qrInTopRightQuadrant(center, w, h) {
  return !!center && center.x > w * 0.5 && center.y < h * 0.5;
}

// ─── Sheet detection ──────────────────────────────────────────────────────────
// Find the largest contour (the sheet) and extract its 4 corners.
function findSheetCorners(cv, contours, contourAreas, imgW, imgH) {
  if (contourAreas.length === 0) {
    return {
      corners: [{ x: 0, y: 0 }, { x: imgW, y: 0 }, { x: imgW, y: imgH }, { x: 0, y: imgH }],
      method: 'image corners (no contours)',
      area: 0
    };
  }

  const largestIdx = contourAreas[0].idx;
  const largestContour = contours.get(largestIdx);
  const area = contourAreas[0].area;
  const peri = cv.arcLength(largestContour, true);
  const approx = new cv.Mat();
  cv.approxPolyDP(largestContour, approx, 0.02 * peri, true);

  let corners = null;
  if (approx.rows === 4) {
    corners = [];
    for (let i = 0; i < 4; i++) {
      corners.push({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] });
    }
  }
  approx.delete();

  if (!corners) {
    // Fallback: bounding rect of largest contour
    const rect = cv.boundingRect(largestContour);
    corners = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.width, y: rect.y },
      { x: rect.x + rect.width, y: rect.y + rect.height },
      { x: rect.x, y: rect.y + rect.height }
    ];
    largestContour.delete();
    return { corners, method: 'boundingRect of largest contour', area };
  }

  largestContour.delete();
  return { corners, method: 'approxPolyDP (4 vertices)', area };
}

// ─── Main corner marker detection ─────────────────────────────────────────────

function findCornerMarkers(cv, srcMat, returnDiagnostics, markerMm) {
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);

  // Brightness stats
  let minBrightness = 255, maxBrightness = 0, avgBrightness = 0;
  const sampleStep = Math.max(1, Math.floor(gray.cols / 500));
  let sampleCount = 0;
  for (let y = 0; y < gray.rows; y += sampleStep) {
    for (let x = 0; x < gray.cols; x += sampleStep) {
      const val = gray.ucharPtr(y, x)[0];
      if (val < minBrightness) minBrightness = val;
      if (val > maxBrightness) maxBrightness = val;
      avgBrightness += val;
      sampleCount++;
    }
  }
  avgBrightness = sampleCount > 0 ? avgBrightness / sampleCount : 128;

  // Otsu threshold
  const otsuThreshold = cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);

  cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const imgW = srcMat.cols, imgH = srcMat.rows;
  const scale = imgW / 1240;

  // Proportional thresholds
  const minArea = Math.max(30, Math.round(200 * scale * scale * 0.3));
  const maxArea = Math.round(5000 * scale * scale);
  const minWidth = Math.max(8, Math.round(20 * scale * 0.5));
  const maxWidth = Math.round(200 * scale * 1.5);

  const contourCount = contours.size();
  const candidates = [];
  const allContours = [];
  const contourAreas = [];

  for (let i = 0; i < contourCount; i++) {
    const contour = contours.get(i);
    const area = cv.contourArea(contour);
    const rect = cv.boundingRect(contour);
    const aspectRatio = rect.height > 0 ? rect.width / rect.height : 0;
    const moments = cv.moments(contour);
    const cx = moments.m00 !== 0 ? moments.m10 / moments.m00 : rect.x + rect.width / 2;
    const cy = moments.m00 !== 0 ? moments.m01 / moments.m00 : rect.y + rect.height / 2;

    contourAreas.push({ idx: i, area: area });

    let rejectReason = null;
    if (area < minArea) rejectReason = 'area<' + minArea.toFixed(0);
    else if (area > maxArea) rejectReason = 'area>' + maxArea.toFixed(0);
    else if (aspectRatio < 0.3 || aspectRatio > 3.0) rejectReason = 'aspect=' + aspectRatio.toFixed(2);
    else if (rect.width < minWidth || rect.width > maxWidth) rejectReason = 'width=' + rect.width;
    else if (rect.height < minWidth || rect.height > maxWidth) rejectReason = 'height=' + rect.height;

    allContours.push({
      idx: i, cx: cx, cy: cy, area: area, w: rect.width, h: rect.height,
      aspect: aspectRatio, reject: rejectReason
    });

    if (rejectReason) { contour.delete(); continue; }

    candidates.push({ cx, cy, area, w: rect.width, h: rect.height, idx: i });
    contour.delete();
  }

  // Sort contours by area (largest first) for sheet detection
  contourAreas.sort(function (a, b) { return b.area - a.area; });

  // ─── Sheet detection ──────────────────────────────────────────────────────
  const sheetResult = findSheetCorners(cv, contours, contourAreas, imgW, imgH);
  const orderedSheet = orderCorners(sheetResult.corners);

  const sheetW = Math.max(
    dist(orderedSheet.tr, orderedSheet.tl),
    dist(orderedSheet.br, orderedSheet.bl)
  );
  const sheetH = Math.max(
    dist(orderedSheet.bl, orderedSheet.tl),
    dist(orderedSheet.br, orderedSheet.tr)
  );

  // ─── Find markers near each sheet corner ──────────────────────────────────
  // Markers are within ~15% of sheet dimension from each corner. O raio
  // é 25% (não 18%) porque a detecção da folha pode devolver a imagem
  // inteira (folha sobre outros papéis) e os marcadores de baixo ficam
  // a mais de 18% dos cantos da imagem — a validação de forma abaixo
  // (isMarkerCandidate) é o que impede aceitar fragmento errado.
  const maxMarkerDist = Math.min(sheetW, sheetH) * 0.25;
  const expectedMarker = ((markerMm || 10) / 210) * sheetW;
  const sheetCornerPts = [orderedSheet.tl, orderedSheet.tr, orderedSheet.br, orderedSheet.bl];
  const sheetCornerLabels = ['tl', 'tr', 'br', 'bl'];
  const foundMarkers = [null, null, null, null];
  const markerSearchInfo = [];

  for (let ci = 0; ci < 4; ci++) {
    const corner = sheetCornerPts[ci];
    const nearby = candidates.filter(function (c) {
      return dist({ x: c.cx, y: c.cy }, corner) < maxMarkerDist;
    });
    nearby.sort(function (a, b) {
      return dist({ x: a.cx, y: a.cy }, corner) - dist({ x: b.cx, y: b.cy }, corner);
    });
    // FIX: the QR code sits right next to the top-right marker, and its
    // finder pattern (5mm) is almost as close to the sheet corner as the
    // real marker (10mm official, 14mm mobile-optimized). In a blurry
    // photo the thin L-marker can fragment and the QR finder wins the
    // "nearest candidate" race, distorting the warp in the top-right —
    // the top rows of the right table (Q11-13) then read blank/doubtful.
    // Só aceita candidato com tamanho E forma de L (isMarkerCandidate);
    // sem candidato válido, o marcador fica faltante e é estimado
    // depois (estimateMissingMarkers) — nunca substituído pelo
    // fragmento mais próximo.
    const sized = nearby.filter(function (c) { return isMarkerCandidate(c, expectedMarker); });
    const pick = sized.length > 0 ? sized[0] : null;
    if (pick) {
      foundMarkers[ci] = { x: pick.cx, y: pick.cy };
    }
    markerSearchInfo.push({
      corner: sheetCornerLabels[ci],
      sheetCorner: { x: corner.x.toFixed(0), y: corner.y.toFixed(0) },
      maxDist: maxMarkerDist.toFixed(0),
      candidatesNearby: nearby.length,
      selected: foundMarkers[ci] ? { x: foundMarkers[ci].x.toFixed(0), y: foundMarkers[ci].y.toFixed(0) } : null,
      nearbyList: nearby.slice(0, 5).map(function (c) {
        return { cx: c.cx.toFixed(0), cy: c.cy.toFixed(0), area: c.area.toFixed(0), d: dist({ x: c.cx, y: c.cy }, corner).toFixed(0) };
      })
    });
  }

  const markersFound = foundMarkers.filter(function (m) { return m !== null; }).length;

  // Build diagnostics
  const diagnostics = {
    imgW: imgW, imgH: imgH, scale: scale,
    minBrightness: minBrightness, maxBrightness: maxBrightness, avgBrightness: avgBrightness.toFixed(0),
    otsuThreshold: otsuThreshold,
    totalContours: contourCount,
    passedFilters: candidates.length,
    allContours: allContours.slice(0, 50),
    candidates: candidates.map(function (c) { return { cx: c.cx.toFixed(0), cy: c.cy.toFixed(0), area: c.area.toFixed(0), w: c.w, h: c.h }; }),
    minArea: minArea, maxArea: maxArea, minWidth: minWidth, maxWidth: maxWidth,
    sheetDetection: {
      method: sheetResult.method,
      area: sheetResult.area.toFixed(0),
      corners: sheetResult.corners.map(function (c) { return { x: c.x.toFixed(0), y: c.y.toFixed(0) }; }),
      orderedCorners: {
        tl: { x: orderedSheet.tl.x.toFixed(0), y: orderedSheet.tl.y.toFixed(0) },
        tr: { x: orderedSheet.tr.x.toFixed(0), y: orderedSheet.tr.y.toFixed(0) },
        bl: { x: orderedSheet.bl.x.toFixed(0), y: orderedSheet.bl.y.toFixed(0) },
        br: { x: orderedSheet.br.x.toFixed(0), y: orderedSheet.br.y.toFixed(0) }
      },
      sheetW: sheetW.toFixed(0),
      sheetH: sheetH.toFixed(0),
      sheetAspect: (sheetW / sheetH).toFixed(3)
    },
    markerSearch: markerSearchInfo,
    markersFound: markersFound,
    markerSearchMaxDist: maxMarkerDist.toFixed(0)
  };

  gray.delete(); binary.delete(); contours.delete(); hierarchy.delete();

  // ─── If all 4 markers found, try 4 orientations ──────────────────────────
  if (markersFound === 4) {
    return tryOrientations(cv, srcMat, foundMarkers, diagnostics, returnDiagnostics, markerMm);
  }

  // ─── Fallback: procurar os marcadores faltantes nos cantos da imagem ────
  // Mesma validação de tamanho/forma da busca principal. Antes, este
  // fallback aceitava o candidato mais próximo sem validar nada: na
  // foto real de 2026-12-11, as barras inferiores dos marcadores de
  // baixo foram cortadas na impressão, e fragmentos da moldura/texto
  // viraram "marcadores" ~130px acima do lugar certo — a perspectiva
  // saiu torta, as respostas dessincronizaram (Q16 C+D leu D+E, Q20 C
  // leu D) e nada avisou, porque o QR ainda decodificava.
  const fallbackResult = fallbackImageCornerSearch(candidates, imgW, imgH, diagnostics, expectedMarker);
  const merged = foundMarkers.map(function (m, i) { return m || fallbackResult.markers[i]; });
  const mergedFound = merged.filter(Boolean).length;
  if (mergedFound > markersFound) {
    diagnostics.fallbackUsed = true;
    diagnostics.fallbackReason = 'Marcadores faltantes procurados nos cantos da imagem (' + markersFound + '/4 na folha, ' + mergedFound + '/4 após fallback)';
  }

  // ─── Estimar marcadores que não existem na foto (cortados na impressão) ──
  const geom = markerGeometry(markerMm);
  const estimated = estimateMissingMarkers(merged, geom);
  if (estimated) {
    if (mergedFound < 4) {
      diagnostics.estimatedMarkers = merged.map(function (m) { return !m; });
      diagnostics.estimationNote = 'Marcador(es) não detectado(s) estimado(s) pela geometria A4 a partir dos encontrados (' + mergedFound + '/4)';
    }
    return tryOrientations(cv, srcMat, estimated, diagnostics, returnDiagnostics, markerMm);
  }

  // Sem marcadores suficientes: melhor não corrigir perspectiva do que
  // corrigir com cantos inventados (o chamador avisa e lê sem warp).
  diagnostics.rejectReason = 'Marcadores insuficientes (' + mergedFound + '/4) e sem estimativa confiável';
  if (returnDiagnostics) return { corners: null, diagnostics, correctedImageData: null };
  return { corners: null, diagnostics: null, correctedImageData: null };
}

// ─── Fallback: search in image corners (old method) ───────────────────────────
function fallbackImageCornerSearch(candidates, imgW, imgH, diagnostics, expectedMarker) {
  const marginX = imgW * 0.25;
  const marginY = imgH * 0.20;
  // Order must match tryOrientations: [TL, TR, BR, BL]
  const regions = [
    { x0: 0, y0: 0, x1: marginX, y1: marginY, target: { x: 0, y: 0 } },
    { x0: imgW - marginX, y0: 0, x1: imgW, y1: marginY, target: { x: imgW, y: 0 } },
    { x0: imgW - marginX, y0: imgH - marginY, x1: imgW, y1: imgH, target: { x: imgW, y: imgH } },
    { x0: 0, y0: imgH - marginY, x1: marginX, y1: imgH, target: { x: 0, y: imgH } }
  ];

  const markers = [null, null, null, null];
  for (let i = 0; i < 4; i++) {
    const r = regions[i];
    // Só candidato com tamanho e forma de marcador em L — o mais
    // próximo sem validar já foi fragmento de moldura/texto (ver
    // comentário no chamador).
    const inRegion = candidates.filter(function (c) {
      return c.cx >= r.x0 && c.cx <= r.x1 && c.cy >= r.y0 && c.cy <= r.y1 &&
        isMarkerCandidate(c, expectedMarker);
    });
    if (inRegion.length === 0) continue;
    inRegion.sort(function (a, b) {
      return dist({ x: a.cx, y: a.cy }, r.target) - dist({ x: b.cx, y: b.cy }, r.target);
    });
    markers[i] = { x: inRegion[0].cx, y: inRegion[0].cy };
  }

  const allFound = markers.every(function (m) { return m !== null; });
  diagnostics.fallbackSearch = {
    regions: regions.map(function (r) {
      return { x0: r.x0.toFixed(0), y0: r.y0.toFixed(0), x1: r.x1.toFixed(0), y1: r.y1.toFixed(0) };
    }),
    markersFound: markers.filter(function (m) { return m !== null; }).length
  };
  return { markers: markers, allFound: allFound };
}

// ─── Try all 4 orientations ───────────────────────────────────────────────────
// markers[0..3] are ordered as photo-TL, photo-TR, photo-BR, photo-BL.
// For each rotation, we reassign which marker is the "true" TL/TR/BR/BL of the
// upright A4 sheet. The correct assignment produces an upright corrected image
// where QR is detectable.
function tryOrientations(cv, srcMat, markers, diagnostics, returnDiagnostics, markerMm) {
  const rotations = [
    { rot: 0,   order: [0, 1, 2, 3] },  // TL=photo-TL, TR=photo-TR, BR=photo-BR, BL=photo-BL
    { rot: 90,  order: [3, 0, 1, 2] },  // TL=photo-BL, TR=photo-TL, BR=photo-TR, BL=photo-BR
    { rot: 180, order: [2, 3, 0, 1] },  // TL=photo-BR, TR=photo-BL, BR=photo-TL, BL=photo-TR
    { rot: 270, order: [1, 2, 3, 0] },  // TL=photo-TR, TR=photo-BR, BR=photo-BL, BL=photo-TL
  ];

  const fn = ensureJsQR();
  const orientationResults = [];
  let bestResult = null;
  let bestQR = null;
  let bestRot = -1;
  let bestQRIsRegion = false;
  let bestScore = 0;

  for (const r of rotations) {
    const corners = {
      tl: markers[r.order[0]],
      tr: markers[r.order[1]],
      br: markers[r.order[2]],
      bl: markers[r.order[3]]
    };

    // Geometry
    const wTop = dist(corners.tr, corners.tl);
    const wBot = dist(corners.br, corners.bl);
    const hLeft = dist(corners.bl, corners.tl);
    const hRight = dist(corners.br, corners.tr);
    const widthRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
    const heightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
    const avgW = (wTop + wBot) / 2;
    const avgH = (hLeft + hRight) / 2;
    const aspect = avgW / avgH;

    const geom = {
      rotation: r.rot,
      wTop: wTop.toFixed(1), wBot: wBot.toFixed(1),
      hLeft: hLeft.toFixed(1), hRight: hRight.toFixed(1),
      widthRatio: widthRatio.toFixed(3), heightRatio: heightRatio.toFixed(3),
      aspect: aspect.toFixed(3)
    };

    let geomValid = true;
    if (widthRatio < 0.6) { geom.reject = 'widthRatio<0.6'; geomValid = false; }
    else if (heightRatio < 0.6) { geom.reject = 'heightRatio<0.6'; geomValid = false; }
    else if (aspect < 0.4 || aspect > 1.5) { geom.reject = 'aspect out of range (' + aspect.toFixed(3) + ')'; geomValid = false; }

    orientationResults.push(geom);

    if (!geomValid) continue;

    // Try perspective correction + QR
    // First try QR in expected top-right region (strict), then full image (lenient).
    // A varredura total só vale se o QR estiver no quadrante superior
    // direito: sem isso, uma orientação errada (folha girada 90°) vence
    // a correta só porque o jsQR achou o QR em algum lugar da imagem
    // — foi o que acontecia com a folha otimizada inclinada 5°.
    const corrected = correctPerspective(cv, srcMat, corners, markerMm);
    var qrRegion = tryQROnCorrected(corrected, fn, true);
    var qrFull = qrRegion ? null : tryQROnCorrected(corrected, fn, false);
    if (qrFull && !qrInTopRightQuadrant(qrFull.center, corrected.width, corrected.height)) {
      qrFull = null;
    }
    var qrPayload = qrRegion ? qrRegion.data : (qrFull ? qrFull.data : null);
    geom.qrFoundRegion = !!qrRegion;
    geom.qrFoundFull = !!qrFull;
    geom.qrFound = !!qrPayload;
    if (qrPayload) geom.qrPayload = qrPayload.substring(0, 60);

    if (qrPayload) {
      // Score: QR_REGION in portrait aspect = best (correct upright orientation)
      // QR_REGION in landscape aspect = good but rotated
      // QR_FULL = fallback (QR found but not in expected position)
      var isPortrait = aspect > 0.5 && aspect < 1.0;
      var score = 0;
      if (qrRegion && isPortrait) score = 3;
      else if (qrRegion) score = 2;
      else score = 1;

      if (!bestQR || score > bestScore) {
        bestQR = qrPayload;
        bestScore = score;
        bestQRIsRegion = !!qrRegion;
        bestRot = r.rot;
        bestResult = { corners: corners, correctedImageData: corrected };
      }
    }
  }

  diagnostics.orientationResults = orientationResults;

  // ─── QR found: use that orientation ──────────────────────────────────────
  if (bestQR) {
    diagnostics.selectedOrientation = bestRot;
    diagnostics.qrDetectedDuringOrientation = true;
    diagnostics.qrPayload = bestQR;
    if (returnDiagnostics) return { corners: bestResult.corners, diagnostics, correctedImageData: bestResult.correctedImageData };
    return { corners: bestResult.corners, diagnostics: null, correctedImageData: bestResult.correctedImageData };
  }

  // ─── No QR found: pick best aspect ratio match ───────────────────────────
  let bestAspectDiff = Infinity;
  let bestAspectRot = -1;
  for (const r of orientationResults) {
    if (r.reject) continue;
    // Accept both portrait (0.707) and landscape (1.414) A4 aspect ratios
    const diffPortrait = Math.abs(parseFloat(r.aspect) - 0.707);
    const diffLandscape = Math.abs(parseFloat(r.aspect) - 1.414);
    const diff = Math.min(diffPortrait, diffLandscape);
    if (diff < bestAspectDiff) {
      bestAspectDiff = diff;
      bestAspectRot = r.rotation;
    }
  }

  if (bestAspectRot < 0) {
    diagnostics.rejectReason = 'All 4 orientations failed geometric validation';
    if (returnDiagnostics) return { corners: null, diagnostics, correctedImageData: null };
    return { corners: null, diagnostics: null, correctedImageData: null };
  }

  const bestOrder = rotations.find(function (r) { return r.rot === bestAspectRot; }).order;
  const corners = {
    tl: markers[bestOrder[0]],
    tr: markers[bestOrder[1]],
    br: markers[bestOrder[2]],
    bl: markers[bestOrder[3]]
  };

  diagnostics.selectedOrientation = bestAspectRot;
  diagnostics.orientationNote = 'No QR found in any orientation, selected by best A4 aspect ratio match (diff=' + bestAspectDiff.toFixed(3) + ')';

  if (returnDiagnostics) return { corners, diagnostics, correctedImageData: null };
  return { corners, diagnostics: null, correctedImageData: null };
}

// ─── Perspective correction ───────────────────────────────────────────────────

function correctPerspective(cv, srcMat, corners, markerMm) {
  const A4_W = 1240, A4_H = 1754;
  // Destino = posição do CENTRÓIDE do L na folha (não o centro do
  // quadrado) — ver markerGeometry.
  const geom = markerGeometry(markerMm);
  const markerOffsetX = mmToPxVal(A4_W, geom.centroidX);
  const markerOffsetY = mmToPxVal(A4_W, geom.centroidY);
  const srcPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const dstPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const srcArr = [corners.tl.x, corners.tl.y, corners.tr.x, corners.tr.y, corners.br.x, corners.br.y, corners.bl.x, corners.bl.y];
  const dstArr = [markerOffsetX, markerOffsetY, A4_W - markerOffsetX, markerOffsetY, A4_W - markerOffsetX, A4_H - markerOffsetY, markerOffsetX, A4_H - markerOffsetY];
  for (let i = 0; i < 8; i++) { srcPts.data32F[i] = srcArr[i]; dstPts.data32F[i] = dstArr[i]; }
  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  const dst = new cv.Mat();
  cv.warpPerspective(srcMat, dst, M, { width: A4_W, height: A4_H });
  srcPts.delete(); dstPts.delete(); M.delete();
  const imageData = new ImageData(A4_W, A4_H);
  const data = dst.data;
  for (let i = 0; i < A4_W * A4_H * 4; i++) imageData.data[i] = data[i];
  dst.delete();
  return imageData;
}

// ─── Message handler ──────────────────────────────────────────────────────────

self.onmessage = function (e) {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      let loaded = false;
      for (const url of OPENCV_URLS) { try { importScripts(url); loaded = true; break; } catch (e2) {} }
      if (!loaded) { self.postMessage({ type: 'error', message: 'OpenCV.js não pôde ser carregado.' }); return; }
      function markReady(cv) {
        if (cvReady) return;
        cvReady = true; cvInstance = cv; self.postMessage({ type: 'ready' });
      }
      if (typeof cv !== 'undefined' && cv.Mat) { markReady(cv); }
      else if (typeof cv !== 'undefined' && typeof cv.then === 'function') {
        cv.then(function (realCv) { markReady(realCv || cv); });
        let attempts = 0;
        const poll = () => {
          if (cvReady) return;
          if (typeof cv !== 'undefined' && cv.Mat) { markReady(cv); return; }
          if (++attempts <= 300) setTimeout(poll, 100);
          else if (!cvReady) self.postMessage({ type: 'error', message: 'WASM timeout 30s' });
        };
        poll();
      } else { self.postMessage({ type: 'error', message: 'cv não pôde ser inicializado.' }); }
    } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV load failed: ' + err.message }); }
    return;
  }
  if (msg.type === 'process') {
    const { imageData, returnDiagnostics, markerMm } = msg;
    if (cvReady && cvInstance) {
      try {
        const srcMat = cvInstance.matFromImageData(imageData);
        const result = findCornerMarkers(cvInstance, srcMat, returnDiagnostics, markerMm);
        const cornerMarkers = result.corners;
        let diagnostics = result.diagnostics || null;
        let correctedImageData = result.correctedImageData || null;
        // If corners found but no corrected image yet (e.g. aspect-ratio fallback), correct now
        if (cornerMarkers && !correctedImageData) {
          correctedImageData = correctPerspective(cvInstance, srcMat, cornerMarkers, markerMm);
        }
        srcMat.delete();
        self.postMessage({ type: 'result', cornerMarkers, correctedImageData, diagnostics }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message }); }
    } else { self.postMessage({ type: 'error', message: 'OpenCV not ready' }); }
    return;
  }
};
