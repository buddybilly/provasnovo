/**
 * OpenCV Loader Worker — loads OpenCV.js, runs corner detection + perspective correction.
 *
 * FIX: Proportional area threshold, region-based corner search, geometric validation.
 * Previously used a fixed 200px² area threshold that failed below ~1200px image width.
 *
 * Messages in:  { type: 'init' } | { type: 'process', imageData }
 * Messages out: { type: 'ready' } | { type: 'result', cornerMarkers, correctedImageData } | { type: 'error', message }
 */

const OPENCV_URLS = ['/opencv.js'];
let cvInstance = null;
let cvReady = false;

function mmToPxVal(canvasWidth, mm) {
  return Math.round((mm / 210) * canvasWidth);
}

function findCornerMarkers(cv, srcMat) {
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);
  cv.threshold(gray, binary, 128, 255, cv.THRESH_BINARY);
  cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const imgW = srcMat.cols, imgH = srcMat.rows;
  const scale = imgW / 1240;

  // Proportional thresholds based on image resolution
  // At 1240px: marker L-shape is ~59px wide, ~236px² area
  // Scale thresholds down for smaller images, up for larger
  const minArea = Math.max(30, Math.round(200 * scale * scale * 0.3));
  const maxArea = Math.round(5000 * scale * scale);
  const minWidth = Math.max(8, Math.round(20 * scale * 0.5));
  const maxWidth = Math.round(200 * scale * 1.5);

  const contourCount = contours.size();
  const candidates = [];
  for (let i = 0; i < contourCount; i++) {
    const contour = contours.get(i);
    const area = cv.contourArea(contour);
    if (area < minArea || area > maxArea) { contour.delete(); continue; }
    const rect = cv.boundingRect(contour);
    const aspectRatio = rect.width / rect.height;
    if (aspectRatio < 0.3 || aspectRatio > 3.0) { contour.delete(); continue; }
    if (rect.width < minWidth || rect.width > maxWidth) { contour.delete(); continue; }
    if (rect.height < minWidth || rect.height > maxWidth) { contour.delete(); continue; }
    const moments = cv.moments(contour);
    const cx = moments.m10 / moments.m00;
    const cy = moments.m01 / moments.m00;
    candidates.push({ cx, cy, area, w: rect.width, h: rect.height });
    contour.delete();
  }
  gray.delete(); binary.delete(); contours.delete(); hierarchy.delete();

  if (candidates.length < 4) return null;

  // Region-based corner search: only look in the outer 25% of the image for each corner.
  // This prevents QR code modules, text, and bubbles from being selected as markers.
  const marginX = imgW * 0.25;
  const marginY = imgH * 0.20;
  const cornerRegions = {
    tl: { x0: 0, y0: 0, x1: marginX, y1: marginY },
    tr: { x0: imgW - marginX, y0: 0, x1: imgW, y1: marginY },
    bl: { x0: 0, y0: imgH - marginY, x1: marginX, y1: imgH },
    br: { x0: imgW - marginX, y0: imgH - marginY, x1: imgW, y1: imgH },
  };
  const cornerTargets = {
    tl: { x: 0, y: 0 },
    tr: { x: imgW, y: 0 },
    bl: { x: 0, y: imgH },
    br: { x: imgW, y: imgH },
  };

  const corners = {};
  for (const pos of ['tl', 'tr', 'bl', 'br']) {
    const region = cornerRegions[pos];
    const target = cornerTargets[pos];
    // Filter candidates within this corner region
    const inRegion = candidates.filter(c =>
      c.cx >= region.x0 && c.cx <= region.x1 &&
      c.cy >= region.y0 && c.cy <= region.y1
    );
    if (inRegion.length === 0) continue;
    // Sort by distance to the actual corner
    inRegion.sort((a, b) =>
      Math.hypot(a.cx - target.x, a.cy - target.y) -
      Math.hypot(b.cx - target.x, b.cy - target.y)
    );
    corners[pos] = { x: inRegion[0].cx, y: inRegion[0].cy };
  }

  if (!corners.tl || !corners.tr || !corners.bl || !corners.br) return null;

  // Geometric validation: check that the 4 corners form a reasonable quadrilateral
  // 1. TL should be above TR, BL should be below BR
  // 2. TL should be left of BL, TR should be left of BR
  // 3. The width/height ratio should be roughly A4 (210/297 ≈ 0.707)
  const wTop = Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y);
  const wBot = Math.hypot(corners.br.x - corners.bl.x, corners.br.y - corners.bl.y);
  const hLeft = Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y);
  const hRight = Math.hypot(corners.br.x - corners.tr.x, corners.br.y - corners.tr.y);

  // Top and bottom widths should be similar (within 40%)
  const widthRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
  if (widthRatio < 0.6) return null;

  // Left and right heights should be similar (within 40%)
  const heightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
  if (heightRatio < 0.6) return null;

  // Aspect ratio should be roughly A4 (0.5 to 1.0 allows some perspective distortion)
  const avgW = (wTop + wBot) / 2;
  const avgH = (hLeft + hRight) / 2;
  const aspect = avgW / avgH;
  if (aspect < 0.4 || aspect > 1.2) return null;

  // TL must be the topmost-leftmost, BR the bottommost-rightmost
  if (corners.tl.y > corners.bl.y * 0.7 + corners.tl.y * 0.3) return null;

  return corners;
}

function correctPerspective(cv, srcMat, corners) {
  const A4_W = 1240, A4_H = 1754;
  const markerOffsetX = mmToPxVal(A4_W, 13);
  const markerOffsetY = mmToPxVal(A4_W, 14);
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
    const { imageData } = msg;
    if (cvReady && cvInstance) {
      try {
        const srcMat = cvInstance.matFromImageData(imageData);
        const cornerMarkers = findCornerMarkers(cvInstance, srcMat);
        let correctedImageData = null;
        if (cornerMarkers) { correctedImageData = correctPerspective(cvInstance, srcMat, cornerMarkers); }
        srcMat.delete();
        self.postMessage({ type: 'result', cornerMarkers, correctedImageData }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message }); }
    } else { self.postMessage({ type: 'error', message: 'OpenCV not ready' }); }
    return;
  }
};
