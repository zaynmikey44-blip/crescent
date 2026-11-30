import * as THREE from 'three';
import { getOptimizedImageUrl } from '../../lib/media';

export const SCRIPT_LOGO_URL =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.png';
export const SUNBURST_LOGO_URL =
  '/assets/aistudio/WhatsApp_Image_2026-11-24_at_00.23.42__1__2243a157.jpeg';

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Deterministic PRNG for procedural concrete grain & stone veining (zero external files).
 */
function seededNoise(x: number, y: number): number {
  const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return n - Math.floor(n);
}

/**
 * Extracts monochrome silver/white ink onto transparent background from dark-on-white artwork
 * (like the CRESCENT Sunburst-Crescent crest).
 */
function buildWhiteInkCanvasFromDarkOnWhite(
  img: HTMLImageElement,
  brightSilver = true
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 512;
  canvas.height = img.naturalHeight || 512;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
    const strength = Math.max(0, Math.min(1, (236 - lum) / 138));
    const alpha = Math.round(strength * 255);
    if (brightSilver) {
      const tone = Math.round(196 + (1 - lum / 255) * 59);
      d[i] = tone;
      d[i + 1] = tone;
      d[i + 2] = Math.min(255, tone + 4);
    } else {
      d[i] = 28;
      d[i + 1] = 28;
      d[i + 2] = 32;
    }
    d[i + 3] = alpha;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Builds a tangent-space RGB Normal Map from a 2D scalar height array.
 */
function buildNormalMapFromHeight(
  heightField: Float32Array,
  w: number,
  h: number,
  strength: number,
  maxAnisotropy = 4
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const out = ctx.createImageData(w, h);
  const dst = out.data;

  const sample = (x: number, y: number) => {
    const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
    const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
    return heightField[cy * w + cx];
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dX;
      let ny = -dY;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createClothWeaveNormalTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const w = 96;
  const h = 96;
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const warp = Math.sin((x / 3) * Math.PI);
      const weft = Math.sin((y / 3) * Math.PI);
      field[y * w + x] = (warp * 0.5 + weft * 0.5) * 0.35;
    }
  }
  const tex = buildNormalMapFromHeight(field, w, h, 1.4, maxAnisotropy);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}

export interface Garment3DTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aspectRatio: number;
  volumeCols: number;
  volumeRows: number;
  /** Row-major (top-to-bottom) normalized [0..1] 3D torso/garment puff thickness field */
  volumeField: Float32Array;
}

export interface GarmentTextureOptions {
  maxAnisotropy?: number;
  maxDim?: number;
  normalMaxDim?: number;
}

/**
 * Automatically removes uniform studio background around an uploaded clothing photo
 * while carefully preserving original garment prints, embroidery, silhouettes, and dark tones.
 * Computes a tight silhouette crop, tangent-space fabric normalMap + roughnessMap, and an
 * inward signed distance volume field (48 x 64) for realistic 3D fitted garment volume.
 */
export async function createGarment3DTextures(
  src: string,
  optionsOrAniso: number | GarmentTextureOptions = 4
): Promise<Garment3DTextures> {
  const opts =
    typeof optionsOrAniso === 'number'
      ? { maxAnisotropy: optionsOrAniso }
      : optionsOrAniso;
  const maxAnisotropy = opts.maxAnisotropy ?? 4;
  const maxDim = opts.maxDim ?? 480;
  const normalMaxDim = opts.normalMaxDim ?? 160;

  const optimizedSrc = getOptimizedImageUrl(src, maxDim >= 480 ? 960 : 640);
  const img = await loadHtmlImage(optimizedSrc);
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || maxDim, img.naturalHeight || maxDim));
  const w = Math.max(48, Math.round((img.naturalWidth || maxDim) * scale));
  const h = Math.max(48, Math.round((img.naturalHeight || maxDim) * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const wCtx = workCanvas.getContext('2d')!;
  wCtx.drawImage(img, 0, 0, w, h);

  const volumeCols = 48;
  const volumeRows = 64;
  const buildFallbackVolume = () => {
    const field = new Float32Array(volumeCols * volumeRows);
    for (let r = 0; r < volumeRows; r++) {
      const v = r / (volumeRows - 1);
      for (let c = 0; c < volumeCols; c++) {
        const u = (c / (volumeCols - 1)) * 2 - 1;
        const arch = Math.sqrt(Math.max(0, 1 - u * u * 0.85)) * Math.sin(v * Math.PI);
        field[r * volumeCols + c] = arch;
      }
    }
    return field;
  };

  let imgData: ImageData;
  try {
    imgData = wCtx.getImageData(0, 0, w, h);
  } catch {
    const tex = new THREE.CanvasTexture(workCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    const normalMap = createClothWeaveNormalTexture(maxAnisotropy);
    const rCanvas = document.createElement('canvas');
    rCanvas.width = 64;
    rCanvas.height = 64;
    const rCtx = rCanvas.getContext('2d')!;
    rCtx.fillStyle = '#c4c4c4';
    rCtx.fillRect(0, 0, 64, 64);
    const roughnessMap = new THREE.CanvasTexture(rCanvas);
    return {
      map: tex,
      normalMap,
      roughnessMap,
      aspectRatio: w / h,
      volumeCols,
      volumeRows,
      volumeField: buildFallbackVolume(),
    };
  }


  const data = imgData.data;
  const totalPixels = w * h;

  let transparentBorderCount = 0;
  let borderSamples = 0;
  const sampleRs: number[] = [];
  const sampleGs: number[] = [];
  const sampleBs: number[] = [];

  for (let x = 0; x < w; x += 2) {
    for (const y of [0, 1, h - 2, h - 1]) {
      const idx = (y * w + x) * 4;
      borderSamples++;
      if (data[idx + 3] < 230) transparentBorderCount++;
      sampleRs.push(data[idx]);
      sampleGs.push(data[idx + 1]);
      sampleBs.push(data[idx + 2]);
    }
  }
  for (let y = 0; y < h; y += 2) {
    for (const x of [0, 1, w - 2, w - 1]) {
      const idx = (y * w + x) * 4;
      borderSamples++;
      if (data[idx + 3] < 230) transparentBorderCount++;
      sampleRs.push(data[idx]);
      sampleGs.push(data[idx + 1]);
      sampleBs.push(data[idx + 2]);
    }
  }

  const alreadyCutout = transparentBorderCount > borderSamples * 0.25;

  if (!alreadyCutout) {
    sampleRs.sort((a, b) => a - b);
    sampleGs.sort((a, b) => a - b);
    sampleBs.sort((a, b) => a - b);
    const mid = Math.floor(sampleRs.length / 2);
    const bgR = sampleRs[mid];
    const bgG = sampleGs[mid];
    const bgB = sampleBs[mid];
    const bgLum = (bgR + bgG + bgB) / 3;

    // Check border color uniformity — if border varies heavily (lifestyle photo), avoid stripping garment
    const q1 = Math.floor(sampleRs.length * 0.25);
    const q3 = Math.floor(sampleRs.length * 0.75);
    const borderSpread =
      Math.abs(sampleRs[q3] - sampleRs[q1]) +
      Math.abs(sampleGs[q3] - sampleGs[q1]) +
      Math.abs(sampleBs[q3] - sampleBs[q1]);

    if (borderSpread < 90) {
      const visited = new Uint8Array(totalPixels);
      const removed = new Uint8Array(totalPixels);
      const queue = new Int32Array(totalPixels);
      let head = 0;
      let tail = 0;

      const bgDistSq = (pixelIdx: number): number => {
        const o = pixelIdx * 4;
        const dr = data[o] - bgR;
        const dg = data[o + 1] - bgG;
        const db = data[o + 2] - bgB;
        return dr * dr + dg * dg + db * db;
      };

      const neighborDiffSq = (a: number, b: number): number => {
        const oa = a * 4;
        const ob = b * 4;
        const dr = data[oa] - data[ob];
        const dg = data[oa + 1] - data[ob + 1];
        const db = data[oa + 2] - data[ob + 2];
        return dr * dr + dg * dg + db * db;
      };

      // Use much tighter tolerances on very dark studio backgrounds so black hoodies/tees keep crisp silhouettes
      const isDarkBg = bgLum < 45;
      const seedThresholdSq = isDarkBg ? 15 * 15 : 52 * 52;
      const stepThresholdSq = isDarkBg ? 10 * 10 : 24 * 24;
      const maxGlobalDistSq = isDarkBg ? 22 * 22 : 70 * 70;

      const trySeed = (p: number) => {
        if (!visited[p] && bgDistSq(p) <= seedThresholdSq) {
          visited[p] = 1;
          removed[p] = 1;
          queue[tail++] = p;
        }
      };

      for (let x = 0; x < w; x++) {
        trySeed(x);
        trySeed((h - 1) * w + x);
      }
      for (let y = 0; y < h; y++) {
        trySeed(y * w);
        trySeed(y * w + (w - 1));
      }

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;

        const tryNeighbor = (nb: number) => {
          if (!visited[nb]) {
            visited[nb] = 1;
            if (
              bgDistSq(nb) <= seedThresholdSq ||
              (bgDistSq(nb) <= maxGlobalDistSq && neighborDiffSq(cur, nb) <= stepThresholdSq)
            ) {
              removed[nb] = 1;
              queue[tail++] = nb;
            }
          }
        };

        if (cx > 0) tryNeighbor(cur - 1);
        if (cx < w - 1) tryNeighbor(cur + 1);
        if (cy > 0) tryNeighbor(cur - w);
        if (cy < h - 1) tryNeighbor(cur + w);
      }

      // Guard: only commit flood-fill if >= 18% of image remains opaque (prevents over-stripping)
      let kept = 0;
      for (let p = 0; p < totalPixels; p++) {
        if (!removed[p]) kept++;
      }

      if (kept > totalPixels * 0.18) {
        for (let p = 0; p < totalPixels; p++) {
          if (removed[p]) {
            data[p * 4 + 3] = 0;
            continue;
          }
          const px = p % w;
          const py = (p - px) / w;
          let removedNeighbors = 0;
          if (px > 0 && removed[p - 1]) removedNeighbors++;
          if (px < w - 1 && removed[p + 1]) removedNeighbors++;
          if (py > 0 && removed[p - w]) removedNeighbors++;
          if (py < h - 1 && removed[p + w]) removedNeighbors++;

          if (removedNeighbors > 0) {
            const dist = Math.sqrt(bgDistSq(p));
            const edgeAlpha = Math.max(85, Math.min(255, Math.round((dist / 58) * 255)));
            data[p * 4 + 3] = Math.min(data[p * 4 + 3], edgeAlpha);
          }
        }
        wCtx.putImageData(imgData, 0, 0);
      }
    }
  }

  // Tight silhouette bounding box crop
  let minX = w;
  let maxX = 0;
  let minY = h;
  let maxY = 0;
  let opaqueCount = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = data[(y * w + x) * 4 + 3];
      if (a > 35) {
        opaqueCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  let finalCanvas = workCanvas;
  if (opaqueCount > totalPixels * 0.04 && maxX > minX && maxY > minY) {
    const pad = 8;
    const cx0 = Math.max(0, minX - pad);
    const cy0 = Math.max(0, minY - pad);
    const cw = Math.min(w - cx0, maxX - minX + 1 + pad * 2);
    const ch = Math.min(h - cy0, maxY - minY + 1 + pad * 2);

    finalCanvas = document.createElement('canvas');
    finalCanvas.width = cw;
    finalCanvas.height = ch;
    const fCtx = finalCanvas.getContext('2d')!;
    fCtx.drawImage(workCanvas, cx0, cy0, cw, ch, 0, 0, cw, ch);
  }

  const bw = finalCanvas.width;
  const bh = finalCanvas.height;

  // Compute inward distance field on downsampled grid (volumeCols x volumeRows)
  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = volumeCols;
  smallCanvas.height = volumeRows;
  const sCtx = smallCanvas.getContext('2d')!;
  sCtx.drawImage(finalCanvas, 0, 0, volumeCols, volumeRows);
  const sData = sCtx.getImageData(0, 0, volumeCols, volumeRows).data;

  const gridCount = volumeCols * volumeRows;
  const distGrid = new Float32Array(gridCount);
  const INF = 1e6;
  for (let i = 0; i < gridCount; i++) {
    const isSolid = sData[i * 4 + 3] > 32;
    distGrid[i] = isSolid ? INF : 0;
  }

  for (let r = 0; r < volumeRows; r++) {
    for (let c = 0; c < volumeCols; c++) {
      const idx = r * volumeCols + c;
      if (distGrid[idx] === 0) continue;
      let d = distGrid[idx];
      if (c > 0) d = Math.min(d, distGrid[idx - 1] + 1);
      if (r > 0) d = Math.min(d, distGrid[idx - volumeCols] + 1);
      if (c > 0 && r > 0) d = Math.min(d, distGrid[idx - volumeCols - 1] + 1.414);
      if (c < volumeCols - 1 && r > 0) d = Math.min(d, distGrid[idx - volumeCols + 1] + 1.414);
      distGrid[idx] = d;
    }
  }
  for (let r = volumeRows - 1; r >= 0; r--) {
    for (let c = volumeCols - 1; c >= 0; c--) {
      const idx = r * volumeCols + c;
      if (distGrid[idx] === 0) continue;
      let d = distGrid[idx];
      if (c < volumeCols - 1) d = Math.min(d, distGrid[idx + 1] + 1);
      if (r < volumeRows - 1) d = Math.min(d, distGrid[idx + volumeCols] + 1);
      if (c < volumeCols - 1 && r < volumeRows - 1) d = Math.min(d, distGrid[idx + volumeCols + 1] + 1.414);
      if (c > 0 && r < volumeRows - 1) d = Math.min(d, distGrid[idx + volumeCols - 1] + 1.414);
      distGrid[idx] = d;
    }
  }

  let maxDist = 1;
  for (let i = 0; i < gridCount; i++) {
    if (distGrid[i] < INF * 0.5 && distGrid[i] > maxDist) {
      maxDist = distGrid[i];
    }
  }

  const volumeField = new Float32Array(gridCount);
  for (let r = 0; r < volumeRows; r++) {
    const vNorm = r / (volumeRows - 1);
    for (let c = 0; c < volumeCols; c++) {
      const idx = r * volumeCols + c;
      const raw = distGrid[idx] / maxDist;
      const lum =
        (sData[idx * 4] * 0.299 + sData[idx * 4 + 1] * 0.587 + sData[idx * 4 + 2] * 0.114) / 255;
      const pillow = Math.pow(Math.min(1, raw * 1.15), 0.58);
      const upperBodyBias = 0.85 + 0.25 * Math.sin(vNorm * Math.PI * 0.85);
      const foldRelief = (lum - 0.5) * 0.08 * Math.min(1, raw * 3);
      volumeField[idx] = Math.max(0, Math.min(1.15, pillow * upperBodyBias + foldRelief));
    }
  }

  // Generate tangent-space normalMap and roughnessMap on compact normalMaxDim canvas (~10-15x faster than full albedo)
  const nScale = Math.min(1, normalMaxDim / Math.max(bw, bh));
  const nw = Math.max(32, Math.round(bw * nScale));
  const nh = Math.max(32, Math.round(bh * nScale));
  const normalSrcCanvas = document.createElement('canvas');
  normalSrcCanvas.width = nw;
  normalSrcCanvas.height = nh;
  const nsCtx = normalSrcCanvas.getContext('2d')!;
  nsCtx.drawImage(finalCanvas, 0, 0, nw, nh);
  const nSrcData = nsCtx.getImageData(0, 0, nw, nh).data;

  const heightArr = new Float32Array(nw * nh);
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = nw;
  roughCanvas.height = nh;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(nw, nh);
  const rd = rImg.data;

  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const i = y * nw + x;
      const o = i * 4;
      const a = nSrcData[o + 3] / 255;
      const lum =
        (nSrcData[o] * 0.299 + nSrcData[o + 1] * 0.587 + nSrcData[o + 2] * 0.114) / 255;
      const knit = (Math.sin(x * 1.4) + Math.sin(y * 1.4)) * 0.035;
      heightArr[i] = (lum * 0.85 + knit) * a;

      const rVal = Math.round(218 - lum * 62);
      rd[o] = rVal;
      rd[o + 1] = rVal;
      rd[o + 2] = rVal;
      rd[o + 3] = 255;
    }
  }
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(finalCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  const normalMap = buildNormalMapFromHeight(heightArr, nw, nh, 1.85, maxAnisotropy);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = maxAnisotropy;

  return {
    map,
    normalMap,
    roughnessMap,
    aspectRatio: bw / Math.max(1, bh),
    volumeCols,
    volumeRows,
    volumeField,
  };
}

/**
 * Generates crisp transparent metallic/silver relief texture for the CRESCENT Sunburst-Crescent crest.
 */
export function createSunburstLogoTexture(
  onUpdate: () => void,
  maxAnisotropy = 4,
  texSize = 384
): THREE.CanvasTexture {
  const size = Math.max(256, texSize);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;

  loadHtmlImage(SUNBURST_LOGO_URL)
    .then((img) => {
      const ink = buildWhiteInkCanvasFromDarkOnWhite(img, true);
      ctx.clearRect(0, 0, size, size);
      const pad = Math.round(size * (24 / 512));
      const aspect = ink.width / Math.max(1, ink.height);
      const drawW = size - pad * 2;
      const drawH = drawW / aspect;
      ctx.drawImage(ink, pad, (size - drawH) / 2, drawW, drawH);
      tex.needsUpdate = true;
      onUpdate();
    })
    .catch(() => {
      // ignore offline load fail
    });

  return tex;
}

/**
 * Generates brutalist architectural board-formed matte-black / dark charcoal concrete
 * textures (albedo, normalMap, roughnessMap) with horizontal formwork panel seams and tie-holes.
 */
export function createArchitecturalConcreteTextures(
  maxAnisotropy = 4,
  baseHex: [number, number, number] = [20, 20, 23],
  repeatX = 2,
  repeatY = 2,
  texSize = 384
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const w = texSize;
  const h = texSize;
  const panelW = Math.max(64, Math.round(w / 2));
  const panelH = Math.max(32, Math.round(h / 4));
  const scaleFactor = w / 512;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = w;
  rCanvas.height = h;
  const rCtx = rCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(w, h);
  const rd = rImg.data;

  const hField = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const seamY = y % panelH < 2;
    for (let x = 0; x < w; x++) {
      const seamX = x % panelW < 2;
      const idx = y * w + x;
      const o = idx * 4;

      const coarse = seededNoise(Math.floor(x / (8 * scaleFactor)), Math.floor(y / (8 * scaleFactor)));
      const fine = seededNoise(x * 0.4, y * 0.4);
      const streak = Math.sin(y * (0.09 / scaleFactor) + coarse * 2.2) * 0.5 + 0.5;

      // Subtle architectural concrete tie-cone recesses
      const localX = x % panelW;
      const localY = y % panelH;
      const tieDist = Math.min(
        Math.hypot(localX - 36 * scaleFactor, localY - panelH * 0.5),
        Math.hypot(localX - (panelW - 36 * scaleFactor), localY - panelH * 0.5)
      );
      const inTie = tieDist < Math.max(2.5, 5.5 * scaleFactor);

      const delta = (coarse - 0.5) * 9 + (fine - 0.5) * 6 + (streak - 0.5) * 4;
      let r = baseHex[0] + delta;
      let g = baseHex[1] + delta;
      let b = baseHex[2] + delta + 1;

      if (seamX || seamY) {
        r *= 0.48;
        g *= 0.48;
        b *= 0.48;
      } else if (inTie) {
        r *= 0.55;
        g *= 0.55;
        b *= 0.55;
      }

      d[o] = Math.max(0, Math.min(255, Math.round(r)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[o + 3] = 255;

      const rough = seamX || seamY ? 238 : Math.round(196 + (coarse - 0.5) * 34);
      rd[o] = rough;
      rd[o + 1] = rough;
      rd[o + 2] = rough;
      rd[o + 3] = 255;

      hField[idx] = seamX || seamY ? -0.5 : inTie ? -0.42 : (coarse * 0.6 + fine * 0.4 - 0.5) * 0.3;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeatX, repeatY);
  map.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeatX, repeatY);
  roughnessMap.anisotropy = maxAnisotropy;

  const normalMap = buildNormalMapFromHeight(hField, w, h, 1.5, maxAnisotropy);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(repeatX, repeatY);

  return { map, normalMap, roughnessMap };
}

/**
 * Generates honed dark architectural basalt stone slab flooring for the interior showroom,
 * inlaid with a subtle tonal woven gallery runner & CRESCENT crest watermark.
 */
export function createShowroomStoneFloorTexture(
  onUpdate: () => void,
  maxAnisotropy = 4,
  texSize = 512
): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = texSize;
  const s = size / 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const drawBase = () => {
    ctx.fillStyle = '#111215';
    ctx.fillRect(0, 0, size, size);

    // Large-format dark architectural basalt tiles
    const tile = Math.max(32, Math.round(128 * s));
    for (let ty = 0; ty < size; ty += tile) {
      for (let tx = 0; tx < size; tx += tile) {
        const tone = 16 + Math.floor(seededNoise(tx, ty) * 9);
        ctx.fillStyle = `rgb(${tone},${tone + 1},${tone + 3})`;
        ctx.fillRect(tx + 1, ty + 1, tile - 2, tile - 2);

        ctx.fillStyle = 'rgba(255,255,255,0.018)';
        for (let i = 0; i < 6; i++) {
          const sx = tx + 6 + seededNoise(tx + i, ty) * (tile - 12);
          const sy = ty + 6 + seededNoise(tx, ty + i) * (tile - 12);
          ctx.fillRect(sx, sy, Math.max(4, 14 * s), Math.max(1, 2 * s));
        }
      }
    }

    // Center dark charcoal architectural gallery inlay zone
    ctx.strokeStyle = 'rgba(220, 195, 160, 0.14)';
    ctx.lineWidth = Math.max(1, 2 * s);
    ctx.strokeRect(220 * s, 220 * s, 584 * s, 584 * s);
  };

  drawBase();

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  loadHtmlImage(SUNBURST_LOGO_URL)
    .then((img) => {
      drawBase();
      const ink = buildWhiteInkCanvasFromDarkOnWhite(img, true);
      ctx.save();
      ctx.globalAlpha = 0.08;
      const w = 260 * s;
      const h = w * (ink.height / Math.max(1, ink.width));
      ctx.drawImage(ink, size / 2 - w / 2, size / 2 - h / 2, w, h);
      ctx.restore();
      map.needsUpdate = true;
      onUpdate();
    })
    .catch(() => {
      // ignore offline
    });

  // Honed semi-reflective stone roughness variation
  const rSize = Math.max(256, Math.round(size * 0.5));
  const rCanvas = document.createElement('canvas');
  rCanvas.width = rSize;
  rCanvas.height = rSize;
  const rCtx = rCanvas.getContext('2d')!;
  rCtx.fillStyle = '#5c5c5c';
  rCtx.fillRect(0, 0, rSize, rSize);
  const halfTile = Math.max(32, Math.round(rSize / 8));
  for (let y = 0; y < rSize; y += halfTile) {
    for (let x = 0; x < rSize; x += halfTile) {
      const rv = 76 + Math.floor(seededNoise(x * 0.2, y * 0.2) * 36);
      rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rCtx.fillRect(x + 1, y + 1, halfTile - 2, halfTile - 2);
    }
  }
  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.anisotropy = maxAnisotropy;

  const nSize = 192;
  const jointStep = Math.round(nSize / 8);
  const hField = new Float32Array(nSize * nSize);
  for (let y = 0; y < nSize; y++) {
    for (let x = 0; x < nSize; x++) {
      const joint = x % jointStep === 0 || y % jointStep === 0;
      hField[y * nSize + x] = joint ? -0.45 : (seededNoise(x * 0.3, y * 0.3) - 0.5) * 0.14;
    }
  }
  const normalMap = buildNormalMapFromHeight(hField, nSize, nSize, 1.4, maxAnisotropy);

  return { map, roughnessMap, normalMap };
}

/**
 * Generates urban dark rainy asphalt & wet sidewalk stone surface textures for the street foreground.
 */
export function createStreetSurfaceTextures(
  maxAnisotropy = 4,
  texSize = 384
): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = texSize;
  const scaleFactor = size / 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);
  const rd = rImg.data;

  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const o = idx * 4;
      const sx = x / scaleFactor;
      const sy = y / scaleFactor;
      const g = seededNoise(sx * 0.6, sy * 0.6);
      const puddle =
        Math.sin(sx * 0.025) * Math.cos(sy * 0.03) +
        seededNoise(Math.floor(sx / 24), Math.floor(sy / 24)) * 0.6;
      const wetSpot = puddle > 0.72;

      const base = wetSpot ? 12 + g * 6 : 18 + g * 10;
      d[o] = Math.round(base);
      d[o + 1] = Math.round(base + 1);
      d[o + 2] = Math.round(base + 3);
      d[o + 3] = 255;

      const rough = wetSpot ? 36 : Math.round(150 + g * 45);
      rd[o] = rough;
      rd[o + 1] = rough;
      rd[o + 2] = rough;
      rd[o + 3] = 255;

      hField[idx] = wetSpot ? -0.1 : (g - 0.5) * 0.25;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 3);
  map.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(4, 3);
  roughnessMap.anisotropy = maxAnisotropy;

  const normalMap = buildNormalMapFromHeight(hField, size, size, 1.1, maxAnisotropy);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(4, 3);

  return { map, roughnessMap, normalMap };
}

/**
 * Generates crisp dark architectural gallery placard texture for garment racks & vitrines.
 */
export function createProductCardCanvasTexture(
  title: string,
  priceText: string,
  soldOut: boolean
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#08080a';
  ctx.fillRect(0, 0, 384, 128);

  ctx.strokeStyle = 'rgba(235, 206, 165, 0.35)';
  ctx.lineWidth = 3;
  ctx.strokeRect(6, 6, 372, 116);

  ctx.fillStyle = '#ffffff';
  ctx.font = '600 22px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText(title.slice(0, 26).toUpperCase(), 192, 54);

  ctx.fillStyle = '#d6c1a3';
  ctx.font = '600 17px monospace';
  ctx.fillText(soldOut ? `${priceText} · SOLD OUT` : priceText, 192, 92);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Keep legacy export alias if imported elsewhere
export const createBrandedFloorTexture = createShowroomStoneFloorTexture;
