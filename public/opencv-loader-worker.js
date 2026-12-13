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

// ─── Moldura do QUADRO DE RESPOSTAS (folha v3.1) ─────────────────────────────
// Retângulo preto grosso (2,2mm) ao redor da grade de bolhas, borda
// externa em 6/82 → 200/233mm da folha A4 (194 × 151mm, proporção
// 1,285). É o alvo PRIMÁRIO de alinhamento: fica colado nas bolhas e
// continua no quadro quando os marcadores de canto da página são
// cortados pela câmera — a causa das leituras desalinhadas de
// 2026-12-12 (9–6 brancos na folha de teste). Assinatura de detecção:
// contorno externo de 4 vértices com UM furo interno (o miolo branco
// da moldura) de ~95% da área — nenhum outro retângulo da folha
// (moldura da página em retrato, grade de tabelas cheia de células,
// caixa de identificação, QR) tem essa assinatura em paisagem.
const GRID_FRAME_MM = { left: 6, top: 82, right: 200, bottom: 233 };
const GRID_FRAME_ASPECT = (GRID_FRAME_MM.right - GRID_FRAME_MM.left) / (GRID_FRAME_MM.bottom - GRID_FRAME_MM.top);

function approxQuad(cv, contour) {
  const peri = cv.arcLength(contour, true);
  for (const eps of [0.02, 0.01, 0.005]) {
    const approx = new cv.Mat();
    cv.approxPolyDP(contour, approx, eps * peri, true);
    let pts = null;
    if (approx.rows === 4) {
      pts = [];
      for (let i = 0; i < 4; i++) pts.push({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] });
    }
    approx.delete();
    if (pts) return pts;
  }
  // Folha girada: retângulo mínimo rotacionado do contorno.
  try {
    const rect = cv.minAreaRect(contour);
    const box = cv.RotatedRect.points(rect);
    if (box && box.length === 4) return box.map((p) => ({ x: p.x, y: p.y }));
  } catch (e) { /* sem retângulo — candidato descartado */ }
  return null;
}

function findGridFrame(cv, grayFull, imgW, imgH) {
  // Detecção em ~900px: contornos em resolução cheia (1600px) eram o
  // maior custo da leitura no celular; os cantos são escalados de
  // volta e o warp continua na imagem original.
  const detScale = Math.min(1, 900 / imgW);
  let gray = grayFull;
  if (detScale < 1) {
    gray = new cv.Mat();
    cv.resize(grayFull, gray, { width: Math.round(imgW * detScale), height: Math.round(imgH * detScale) });
  }
  const detW = gray.cols, detH = gray.rows;
  // Binarização INVERTIDA própria: o findContours trata pixel != 0
  // como primeiro plano, então com o Otsu normal ele enxerga o papel
  // branco e a moldura preta vira só um furo sem contorno próprio.
  // Invertendo, o preto (moldura) é o objeto e o miolo branco é o
  // furo filho — a assinatura procurada.
  const binaryInv = new cv.Mat();
  cv.threshold(gray, binaryInv, 0, 255, cv.THRESH_BINARY_INV + cv.THRESH_OTSU);
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.findContours(binaryInv, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE);
  binaryInv.delete();
  const imgArea = detW * detH;
  let best = null;
  for (let i = 0; i < contours.size(); i++) {
    const contour = contours.get(i);
    const area = Math.abs(cv.contourArea(contour));
    // A moldura ocupa boa parte do quadro mesmo com a folha a 55% da
    // foto; acima de 92% seria a borda da própria imagem/folha.
    if (area < imgArea * 0.06 || area > imgArea * 0.92) { contour.delete(); continue; }
    const childIdx = hierarchy.data32S[i * 4 + 2];
    if (childIdx < 0) { contour.delete(); continue; }
    const child = contours.get(childIdx);
    const childArea = Math.abs(cv.contourArea(child));
    const holeRatio = childArea / Math.max(1, area);
    child.delete();
    // Furo interno ~95% da área externa (traço de 2,2mm em 194mm).
    if (holeRatio < 0.88 || holeRatio > 0.978) { contour.delete(); continue; }
    const quad = approxQuad(cv, contour);
    contour.delete();
    if (!quad) continue;
    const orderedRaw = orderCorners(quad);
    const ordered = {};
    for (const k of ['tl', 'tr', 'br', 'bl']) {
      ordered[k] = { x: orderedRaw[k].x / detScale, y: orderedRaw[k].y / detScale };
    }
    const w = (dist(ordered.tr, ordered.tl) + dist(ordered.br, ordered.bl)) / 2;
    const h = (dist(ordered.bl, ordered.tl) + dist(ordered.br, ordered.tr)) / 2;
    if (h <= 0) continue;
    const aspect = w / h;
    if (aspect < 1.1 || aspect > 1.5) continue;
    const score = area * (1 - Math.abs(aspect - GRID_FRAME_ASPECT));
    if (!best || score > best.score) best = { corners: ordered, area, aspect, holeRatio, score };
  }
  contours.delete(); hierarchy.delete();
  if (gray !== grayFull) gray.delete();
  return best;
}

// Reconstrução da moldura por LINHAS quando o retângulo está cortado
// pela foto (corte de 6–10% das bordas apaga as barras laterais da
// moldura, que ficam a 6mm da borda da folha). As barras horizontais
// longas (194mm) sobrevivem ao corte lateral; com as duas barras e a
// proporção conhecida da moldura (1,285), os cantos são reconstruídos
// mesmo fora do quadro, e a qualidade do alinhamento valida. Devolve
// lista de candidatos a cantos {tl,tr,br,bl}.
function findGridFrameLineCandidates(cv, gray, imgW, imgH) {
  // Reduz para ~800px de largura: Hough em resolução cheia de vídeo
  // (1600px) com a grade inteira de bordas é lento demais no celular.
  const scaleDown = Math.min(1, 800 / imgW);
  const small = new cv.Mat();
  cv.resize(gray, small, { width: Math.round(imgW * scaleDown), height: Math.round(imgH * scaleDown) });
  cv.GaussianBlur(small, small, { width: 5, height: 5 }, 0);
  const edges = new cv.Mat();
  cv.Canny(small, edges, 50, 150);
  const lines = new cv.Mat();
  cv.HoughLinesP(edges, lines, 1, Math.PI / 180,
    Math.round(Math.min(imgW, imgH) * scaleDown * 0.25),
    Math.round(imgW * scaleDown * 0.3), Math.round(imgW * scaleDown * 0.03));
  edges.delete(); small.delete();
  const horiz = [], vert = [];
  for (let i = 0; i < lines.rows; i++) {
    const x1 = lines.data32S[i * 4] / scaleDown, y1 = lines.data32S[i * 4 + 1] / scaleDown;
    const x2 = lines.data32S[i * 4 + 2] / scaleDown, y2 = lines.data32S[i * 4 + 3] / scaleDown;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ang = Math.abs(Math.atan2(y2 - y1, x2 - x1)) * 180 / Math.PI;
    if (ang < 14 || ang > 166) horiz.push({ x1, y1, x2, y2, len, mid: (y1 + y2) / 2 });
    else if (ang > 76 && ang < 104) vert.push({ x1, y1, x2, y2, len, mid: (x1 + x2) / 2 });
  }
  lines.delete();

  function clusters(segs, tol) {
    const sorted = segs.slice().sort((a, b) => a.mid - b.mid);
    const out = [];
    for (const s of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(s.mid - last.mid) <= tol) {
        last.segs.push(s);
        last.total += s.len;
        last.mid = last.segs.reduce((a, q) => a + q.mid * q.len, 0) / last.total;
      } else out.push({ segs: [s], total: s.len, mid: s.mid });
    }
    return out;
  }
  // Ajuste de reta ponderado: horizontal y=a·x+b; vertical x=a·y+b.
  function fitH(cluster) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const s of cluster.segs) for (const [x, y] of [[s.x1, s.y1], [s.x2, s.y2]]) {
      sw += s.len; sx += s.len * x; sy += s.len * y; sxx += s.len * x * x; sxy += s.len * x * y;
    }
    const den = sw * sxx - sx * sx;
    const a = den ? (sw * sxy - sx * sy) / den : 0;
    return { a, b: (sy - a * sx) / sw };
  }
  function fitV(cluster) {
    let sw = 0, sx = 0, sy = 0, syy = 0, sxy = 0;
    for (const s of cluster.segs) for (const [x, y] of [[s.x1, s.y1], [s.x2, s.y2]]) {
      sw += s.len; sx += s.len * x; sy += s.len * y; syy += s.len * y * y; sxy += s.len * x * y;
    }
    const den = sw * syy - sy * sy;
    const a = den ? (sw * sxy - sx * sy) / den : 0;
    return { a, b: (sx - a * sy) / sw };
  }
  const intersect = (h, v) => {
    // y = h.a·x + h.b ; x = v.a·y + v.b
    const y = (h.a * v.b + h.b) / (1 - h.a * v.a);
    return { x: v.a * y + v.b, y };
  };

  // Pontuação por EXTENSÃO (span), não soma de segmentos: o Hough
  // devolve muitos segmentos colineares duplicados e a soma inflava
  // linhas do cabeçalho acima das barras da moldura.
  const spanH = (c) => Math.max(...c.segs.map((q) => Math.max(q.x1, q.x2))) - Math.min(...c.segs.map((q) => Math.min(q.x1, q.x2)));
  const spanV = (c) => Math.max(...c.segs.map((q) => Math.max(q.y1, q.y2))) - Math.min(...c.segs.map((q) => Math.min(q.y1, q.y2)));
  const hClusters = clusters(horiz, imgH * 0.03).map((c) => ({ ...c, total: spanH(c) })).filter((c) => c.total > imgW * 0.55);
  const vClusters = clusters(vert, imgW * 0.03).map((c) => ({ ...c, total: spanV(c) })).filter((c) => c.total > imgH * 0.35);
  const candidates = [];
  // As linhas detectadas são as bordas INTERNAS das barras (2,2mm);
  // expande os cantos do miolo (189,6 × 146,6mm) para a borda externa
  // (194 × 151mm) em torno do centroide.
  const expandToOuter = (c) => {
    const cx = (c.tl.x + c.tr.x + c.br.x + c.bl.x) / 4;
    const cy = (c.tl.y + c.tr.y + c.br.y + c.bl.y) / 4;
    const fx = 194 / 189.6, fy = 151 / 146.6;
    const m = (p) => ({ x: cx + (p.x - cx) * fx, y: cy + (p.y - cy) * fy });
    return { tl: m(c.tl), tr: m(c.tr), br: m(c.br), bl: m(c.bl) };
  };
  // Par mais FORTE (barras da moldura são as linhas mais longas da
  // folha), não o primeiro/último cluster — cabeçalho e rodapé têm
  // linhas longas que envenenavam a escolha.
  function pickPair(list, minSep) {
    const byStrength = list.slice().sort((a, b) => b.total - a.total);
    for (const a of byStrength) {
      const b = byStrength.find((q) => q !== a && Math.abs(q.mid - a.mid) > minSep);
      if (b) return a.mid < b.mid ? [a, b] : [b, a];
    }
    return [null, null];
  }
  const [top, bottom] = pickPair(hClusters, imgH * 0.3);
  const [left, right] = pickPair(vClusters, imgW * 0.4);
  const hasH = top && bottom && top !== bottom && (bottom.mid - top.mid) > imgH * 0.3;
  const hasV = left && right && left !== right && (right.mid - left.mid) > imgW * 0.4;

  if (hasH && hasV) {
    const ht = fitH(top), hb = fitH(bottom), vl = fitV(left), vr = fitV(right);
    candidates.push(expandToOuter({ tl: intersect(ht, vl), tr: intersect(ht, vr), br: intersect(hb, vr), bl: intersect(hb, vl) }));
  }
  // Reconstrução só com barra truncada nas bordas da foto (corte
  // real). Folha girada inteira também gera linhas longas, mas quem
  // resolve é o retângulo/marcadores — candidato por linhas nela já
  // desalinhou a leitura.
  if (hasH && top.total > imgW * 0.96 && bottom.total > imgW * 0.96) {
    // Lados cortados: largura pela proporção conhecida, centro varrido.
    const ht = fitH(top), hb = fitH(bottom);
    const cx0 = imgW / 2;
    const heightPx = (hb.a * cx0 + hb.b) - (ht.a * cx0 + ht.b);
    const widthPx = heightPx * GRID_FRAME_ASPECT;
    for (const off of [0, -0.02, 0.02, -0.04, 0.04]) {
      const cx = cx0 + off * imgW;
      const xl = cx - widthPx / 2, xr = cx + widthPx / 2;
      candidates.push(expandToOuter({
        tl: { x: xl, y: ht.a * xl + ht.b }, tr: { x: xr, y: ht.a * xr + ht.b },
        br: { x: xr, y: hb.a * xr + hb.b }, bl: { x: xl, y: hb.a * xl + hb.b },
      }));
    }
  }
  if (hasV && !hasH && left.total > imgH * 0.96 && right.total > imgH * 0.96) {
    const vl = fitV(left), vr = fitV(right);
    const cy0 = imgH / 2;
    const widthPx = (vr.a * cy0 + vr.b) - (vl.a * cy0 + vl.b);
    const heightPx = widthPx / GRID_FRAME_ASPECT;
    for (const off of [0, -0.04, 0.04, -0.08, 0.08]) {
      const cy = cy0 + off * imgH;
      const yt = cy - heightPx / 2, yb = cy + heightPx / 2;
      candidates.push(expandToOuter({
        tl: { x: vl.a * yt + vl.b, y: yt }, tr: { x: vr.a * yt + vr.b, y: yt },
        br: { x: vr.a * yb + vr.b, y: yb }, bl: { x: vl.a * yb + vl.b, y: yb },
      }));
    }
  }
  return candidates;
}

// Warp a partir dos cantos da moldura do quadro para a folha A4
// corrigida (1050×1485 — warp menor, leitura mais rápida no celular; geometria escala pela largura), com os cantos da moldura nas suas posições
// reais em mm — a geometria das bolhas não muda.
function warpFromGridFrame(cv, srcMat, corners) {
  const A4_W = 1050, A4_H = 1485;
  const px = (mm) => (mm / 210) * A4_W;
  const srcPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const dstPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const srcArr = [corners.tl.x, corners.tl.y, corners.tr.x, corners.tr.y, corners.br.x, corners.br.y, corners.bl.x, corners.bl.y];
  const dstArr = [
    px(GRID_FRAME_MM.left), px(GRID_FRAME_MM.top),
    px(GRID_FRAME_MM.right), px(GRID_FRAME_MM.top),
    px(GRID_FRAME_MM.right), px(GRID_FRAME_MM.bottom),
    px(GRID_FRAME_MM.left), px(GRID_FRAME_MM.bottom),
  ];
  for (let i = 0; i < 8; i++) { srcPts.data32F[i] = srcArr[i]; dstPts.data32F[i] = dstArr[i]; }
  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  const dst = new cv.Mat();
  cv.warpPerspective(srcMat, dst, M, { width: A4_W, height: A4_H });
  srcPts.delete(); dstPts.delete(); M.delete();
  const imageData = new ImageData(A4_W, A4_H);
  imageData.data.set(dst.data.subarray(0, A4_W * A4_H * 4));
  dst.delete();
  return imageData;
}

// Qualidade do alinhamento: fração das 100 bolhas cujo anel impresso
// está escuro na posição esperada da folha corrigida (geometria
// 'celular': grade a 88mm, bolhas 9mm). Alinhamento certo → ~1,0;
// warp torto → anéis fora do lugar → fração baixa. É a trava que
// impede entregar nota desalinhada como se fosse leitura válida.
function alignmentQuality(imageData) {
  const W = imageData.width, H = imageData.height;
  const mm = (v) => (v / 210) * W;
  const data = imageData.data;
  const bright = (x, y) => {
    const px = Math.round(x), py = Math.round(y);
    if (px < 0 || py < 0 || px >= W || py >= H) return 255;
    const i = (py * W + px) * 4;
    return (data[i] + data[i + 1] + data[i + 2]) / 3;
  };
  let dark = 0, total = 0;
  for (let col = 0; col < 2; col++) {
    for (let row = 0; row < 10; row++) {
      for (let b = 0; b < 5; b++) {
        const cx = mm(12 + col * (85 + 12) + 15 + b * 14 + 7);
        const cy = mm(88 + 9 + row * 13 + 6.5);
        // Tolerante a ~1,5mm de erro residual: procura o anel em
        // três raios e fica com o mais escuro por direção. O leitor
        // de bolhas refina o deslocamento depois; esta métrica só
        // precisa separar "alinhado" de "torto".
        let sum = 0;
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          sum += Math.min(
            bright(cx + Math.cos(a) * mm(3.2), cy + Math.sin(a) * mm(3.2)),
            bright(cx + Math.cos(a) * mm(4.5), cy + Math.sin(a) * mm(4.5)),
            bright(cx + Math.cos(a) * mm(5.8), cy + Math.sin(a) * mm(5.8)),
          );
        }
        total++;
        if (sum / 8 < 175) dark++;
      }
    }
  }
  return total ? dark / total : 0;
}

// Escuridão média de um retângulo em mm na folha corrigida — decide a
// orientação 0°/180° da moldura (o QR denso fica no canto superior
// direito; girada, ele cai no inferior esquerdo).
function rectDarkness(imageData, x0mm, y0mm, x1mm, y1mm) {
  const W = imageData.width;
  const mm = (v) => Math.round((v / 210) * W);
  const data = imageData.data;
  let sum = 0, n = 0;
  for (let y = mm(y0mm); y < mm(y1mm); y += 3) {
    for (let x = mm(x0mm); x < mm(x1mm); x += 3) {
      const i = (y * W + x) * 4;
      sum += 255 - (data[i] + data[i + 1] + data[i + 2]) / 3;
      n++;
    }
  }
  return n ? sum / n : 0;
}

function rotate180ImageData(imageData) {
  const w = imageData.width, h = imageData.height;
  const out = new ImageData(w, h);
  const src = imageData.data, dst = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const di = ((h - 1 - y) * w + (w - 1 - x)) * 4;
      dst[di] = src[si]; dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3];
    }
  }
  return out;
}

// A grade de bolhas é simétrica a 180° (anéis alinham dos dois jeitos),
// então qualidade de alinhamento NÃO distingue folha invertida — foi o
// que entregou leitura espelhada em 2026-12-13 (foto de cabeça para
// baixo, 2 acertos). Quem decide é o QR: centro no canto inferior
// esquerdo = girar. Sem decodificar, a escuridão densa do QR no canto
// oposto decide, com margem para o texto das discursivas não vencer.
function orientationNeeds180(imageData) {
  // Escuridão primeiro (barata): QR denso vence o texto das
  // discursivas com margem larga nos dois sentidos. Varredura jsQR
  // da imagem inteira só no caso ambíguo — ela custava ~1s/leitura.
  const topRight = rectDarkness(imageData, 150, 15, 196, 62);
  const bottomLeft = rectDarkness(imageData, 14, 235, 60, 282);
  if (bottomLeft > topRight * 1.35 && bottomLeft - topRight > 8) return true;
  if (topRight > bottomLeft * 1.35 && topRight - bottomLeft > 8) return false;
  try {
    const fn = ensureJsQR();
    if (fn) {
      const found = tryQROnCorrected(imageData, fn, false);
      if (found && found.center) {
        if (qrInTopRightQuadrant(found.center, imageData.width, imageData.height)) return false;
        if (found.center.x < imageData.width / 2 && found.center.y > imageData.height / 2) return true;
      }
    }
  } catch (e) { /* sem QR: fica a escuridão */ }
  return bottomLeft > topRight;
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

  const imgW = srcMat.cols, imgH = srcMat.rows;
  const scale = imgW / 1240;

  // ─── PRIMÁRIO (v3.1): moldura do quadro de respostas ─────────────────────
  // Se a moldura forte ao redor da grade está visível, ela manda no
  // alinhamento — mesmo com marcadores de canto fora do quadro. Só
  // aceita se a qualidade do alinhamento (anéis das bolhas no lugar)
  // confirmar; senão cai para o caminho dos marcadores.
  // Tenta alinhar por um conjunto de cantos da moldura (retângulo
  // inteiro ou reconstruído por linhas), nas duas orientações.
  // Devolve o resultado pronto ou null se a qualidade não confirmar.
  const tryFrameCorners = (c, method) => {
    // Guarda contra cantos degenerados (warp com NaN/extremo trava o WASM).
    const pts = [c.tl, c.tr, c.br, c.bl];
    if (!pts.every((p) => isFinite(p.x) && isFinite(p.y) &&
        p.x > -imgW * 0.4 && p.x < imgW * 1.4 && p.y > -imgH * 0.4 && p.y < imgH * 1.4)) return null;
    const fw = (dist(c.tr, c.tl) + dist(c.br, c.bl)) / 2;
    const fh = (dist(c.bl, c.tl) + dist(c.br, c.tr)) / 2;
    if (fw < imgW * 0.3 || fh < imgH * 0.2 || fw / fh < 1.05 || fw / fh > 1.55) return null;
    let corrected = warpFromGridFrame(cv, srcMat, c);
    // Orientação: QR denso no canto superior direito (x 150–196,
    // y 15–62mm); se ele estiver no canto oposto, folha de cabeça
    // para baixo — refaz o warp girado (um warp só no caso comum).
    let use180 = false;
    if (orientationNeeds180(corrected)) {
      use180 = true;
      corrected = warpFromGridFrame(cv, srcMat, { tl: c.br, tr: c.bl, br: c.tl, bl: c.tr });
    }
    const quality = alignmentQuality(corrected);
    if (quality < 0.75) return { rejectedQuality: quality };
    return {
      corners: use180 ? { tl: c.br, tr: c.bl, br: c.tl, bl: c.tr } : c,
      diagnostics: returnDiagnostics ? { gridFrame: { method, rotation: use180 ? 180 : 0, alignmentQuality: quality.toFixed(3) } } : null,
      correctedImageData: corrected,
      alignment: { method, quality },
    };
  };
  const gridFrame = findGridFrame(cv, gray, imgW, imgH);
  if (gridFrame) {
    const byQuad = tryFrameCorners(gridFrame.corners, 'grid-frame');
    if (byQuad && !byQuad.rejectedQuality) {
      gray.delete();
      return byQuad;
    }
  }
  // Moldura cortada pela foto: reconstruir pelas barras longas.
  // Primeiro candidato que confirma, na ordem de proximidade do
  // centro: escolher o de maior qualidade já caiu num deslocamento
  // de uma coluna de bolhas (anéis alinhados nas bolhas vizinhas).
  for (const candidate of findGridFrameLineCandidates(cv, gray, imgW, imgH)) {
    // Reconstrução por linhas só quando a moldura está CORTADA
    // (canto fora do quadro). Com a moldura inteira visível mas
    // girada, o candidato por linhas já desalinhou — quem resolve
    // esse caso são os marcadores de canto, logo abaixo.
    const pts = [candidate.tl, candidate.tr, candidate.br, candidate.bl];
    const cropped = pts.some((p) => p.x < -imgW * 0.01 || p.x > imgW * 1.01 || p.y < -imgH * 0.01 || p.y > imgH * 1.01);
    if (!cropped) continue;
    const byLines = tryFrameCorners(candidate, 'grid-frame-lines');
    if (byLines && !byLines.rejectedQuality) {
      gray.delete();
      return byLines;
    }
  }

  // Contornos principais só agora: quando a moldura resolve (caso
  // comum), esta varredura inteira era trabalho jogado fora.
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const otsuThreshold = cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  // Proportional thresholds
  const minArea = Math.max(30, Math.round(200 * scale * scale * 0.3));
  const maxArea = Math.round(5000 * scale * scale);
  const minWidth = Math.max(8, Math.round(20 * scale * 0.5));
  const maxWidth = Math.round(200 * scale * 1.5);

  const contourCount = contours.size();
  const candidates = [];
  // As linhas detectadas são as bordas INTERNAS das barras (2,2mm);
  // expande os cantos do miolo (189,6 × 146,6mm) para a borda externa
  // (194 × 151mm) em torno do centroide.
  const expandToOuter = (c) => {
    const cx = (c.tl.x + c.tr.x + c.br.x + c.bl.x) / 4;
    const cy = (c.tl.y + c.tr.y + c.br.y + c.bl.y) / 4;
    const fx = 194 / 189.6, fy = 151 / 146.6;
    const m = (p) => ({ x: cx + (p.x - cx) * fx, y: cy + (p.y - cy) * fy });
    return { tl: m(c.tl), tr: m(c.tr), br: m(c.br), bl: m(c.bl) };
  };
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
    const estimatedResult = tryOrientations(cv, srcMat, estimated, diagnostics, returnDiagnostics, markerMm);
    if (mergedFound < 4) estimatedResult.estimatedMarkers = true;
    return estimatedResult;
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
    // Folha em retrato só pode estar a 0°/180°; em paisagem, 90°/270°.
    // Tentar as 4 fazia 2 warps + varreduras de QR inúteis por leitura.
    if (aspect < 1 && (r.rot === 90 || r.rot === 270)) continue;
    if (aspect >= 1 && (r.rot === 0 || r.rot === 180)) continue;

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
  const A4_W = 1050, A4_H = 1485;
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
  imageData.data.set(dst.data.subarray(0, A4_W * A4_H * 4));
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
    const { imageData, returnDiagnostics, markerMm, variant } = msg;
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
        // Trava final de orientação (todos os caminhos): warp de folha
        // invertida alinha os anéis e passava como válido, entregando
        // leitura espelhada. QR no canto inferior esquerdo = girar 180°.
        if (correctedImageData && orientationNeeds180(correctedImageData)) {
          correctedImageData = rotate180ImageData(correctedImageData);
          if (cornerMarkers) {
            cornerMarkers = { tl: cornerMarkers.br, tr: cornerMarkers.bl, br: cornerMarkers.tl, bl: cornerMarkers.tr };
          }
          if (result.alignment) result.alignment = { ...result.alignment, method: result.alignment.method + '-rot180' };
          if (diagnostics) diagnostics.orientationCorrected180 = true;
        }
        // Alinhamento: método + qualidade medida nos anéis das bolhas.
        // Sem warp ou com qualidade baixa, o chamador REJEITA a leitura
        // em vez de entregar nota desalinhada (2026-12-12: marcadores
        // estimados de 2 pontos geravam warp torto sem nenhum aviso, e
        // a rejeição da tela só olhava um texto de aviso específico).
        let alignment = result.alignment || null;
        if (!alignment) {
          if (cornerMarkers && correctedImageData) {
            const estimated = !!result.estimatedMarkers;
            alignment = {
              method: estimated ? 'corner-markers-estimated' : 'corner-markers',
              // A qualidade é medida na geometria 'celular'; na folha
              // oficial ela não se aplica (quality=null, sem rejeição).
              quality: variant === 'oficial' ? null : alignmentQuality(correctedImageData),
            };
          } else {
            alignment = { method: 'none', quality: 0 };
          }
        }
        if (diagnostics) diagnostics.alignment = alignment;
        srcMat.delete();
        self.postMessage({ type: 'result', cornerMarkers, correctedImageData, diagnostics, alignment }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message }); }
    } else { self.postMessage({ type: 'error', message: 'OpenCV not ready' }); }
    return;
  }
};
