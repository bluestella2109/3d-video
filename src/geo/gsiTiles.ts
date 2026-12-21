import type { BasemapMode, ElevationGrid, LatLon } from '../types/geo';
import { latLonToLocal, latLonToTileXY, localToLatLon, tileXYToLatLon } from './crs';

const TILE_SIZE = 256;

function makeSampler(
  heights: Float32Array,
  cols: number,
  rows: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  baseElevation: number,
) {
  const sampleAbsolute = (x: number, z: number): number => {
    const u = Math.min(1, Math.max(0, (x - minX) / (maxX - minX || 1)));
    const v = Math.min(1, Math.max(0, (z - minZ) / (maxZ - minZ || 1)));
    const fx = u * (cols - 1);
    const fz = v * (rows - 1);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(cols - 1, x0 + 1);
    const z1 = Math.min(rows - 1, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;
    const h00 = heights[z0 * cols + x0];
    const h10 = heights[z0 * cols + x1];
    const h01 = heights[z1 * cols + x0];
    const h11 = heights[z1 * cols + x1];
    const h0 = h00 * (1 - tx) + h10 * tx;
    const h1 = h01 * (1 - tx) + h11 * tx;
    return h0 * (1 - tz) + h1 * tz;
  };
  return {
    sampleAbsolute,
    sample: (x: number, z: number) => sampleAbsolute(x, z) - baseElevation,
  };
}

/**
 * Immediate deterministic fallback terrain representing the Koshigaya alluvial plain
 * (~5.2m–7.8m ASL with subtle drainage slope and gentle micro-relief).
 */
export function createFallbackElevationGrid(
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
): ElevationGrid {
  const cols = 65;
  const rows = 49;
  const heights = new Float32Array(cols * rows);
  let minElevation = Infinity;
  let maxElevation = -Infinity;

  for (let r = 0; r < rows; r++) {
    const z = bounds.minZ + (r / (rows - 1)) * (bounds.maxZ - bounds.minZ);
    for (let c = 0; c < cols; c++) {
      const x = bounds.minX + (c / (cols - 1)) * (bounds.maxX - bounds.minX);
      // Slight gentle west-to-east slope and soft low-lying terrace around Route 4
      const base = 5.4;
      const westRidge = Math.exp(-((x + 620) ** 2) / (380 ** 2)) * 1.65;
      const eastTerrace = Math.exp(-((x - 580) ** 2) / (440 ** 2)) * 1.2;
      const channel = -Math.exp(-((x - 160 + z * 0.14) ** 2) / (150 ** 2)) * 0.75;
      const ripple =
        Math.sin(x * 0.0042 + 0.6) * Math.cos(z * 0.0055 - 0.4) * 0.42 +
        Math.sin((x + z) * 0.0021) * 0.28;
      const h = base + westRidge + eastTerrace + channel + ripple;
      heights[r * cols + c] = h;
      if (h < minElevation) minElevation = h;
      if (h > maxElevation) maxElevation = h;
    }
  }

  const baseElevation = minElevation;
  const { sample, sampleAbsolute } = makeSampler(
    heights,
    cols,
    rows,
    bounds.minX,
    bounds.maxX,
    bounds.minZ,
    bounds.maxZ,
    baseElevation,
  );

  return {
    source: 'fallback',
    zoom: 15,
    minX: bounds.minX,
    maxX: bounds.maxX,
    minZ: bounds.minZ,
    maxZ: bounds.maxZ,
    cols,
    rows,
    heights,
    baseElevation,
    minElevation,
    maxElevation,
    tileCount: 0,
    sample,
    sampleAbsolute,
  };
}

function loadCorsImage(url: string, timeoutMs = 6500): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      img.src = '';
      reject(new Error(`Tile timeout: ${url}`));
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error(`Tile failed: ${url}`));
    };
    img.src = url;
  });
}

/**
 * Official GSI PNG DEM decoding formula:
 *   x = R * 65536 + G * 256 + B
 *   if x == 2^23 (8388608) => invalid (no data)
 *   if x <  2^23           => h = x * 0.01
 *   if x >  2^23           => h = (x - 2^24) * 0.01
 */
function decodeGsiDemPixel(r: number, g: number, b: number, a: number): number | null {
  if (a === 0) return null;
  const x = (r << 16) + (g << 8) + b;
  if (x === 8388608) return null;
  const signed = x < 8388608 ? x : x - 16777216;
  return signed * 0.01;
}

/**
 * Fetch real GSI DEM5A PNG elevation tiles (falling back to DEM10B `dem_png`)
 * covering the local bounding box and stitch them into an ElevationGrid.
 */
export async function fetchGsiElevationGrid(
  origin: LatLon,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  zoom = 15,
): Promise<ElevationGrid> {
  // Compute NW & SE corners in WGS84
  const nw = localToLatLon(bounds.minX, bounds.minZ, origin);
  const se = localToLatLon(bounds.maxX, bounds.maxZ, origin);

  const minTile = latLonToTileXY(nw.lat, nw.lon, zoom);
  const maxTile = latLonToTileXY(se.lat, se.lon, zoom);

  // Guard against overly huge tile fetches when user uploads a giant region
  const txMin = Math.min(minTile.x, maxTile.x);
  const txMax = Math.max(minTile.x, maxTile.x);
  const tyMin = Math.min(minTile.y, maxTile.y);
  const tyMax = Math.max(minTile.y, maxTile.y);

  let effectiveZoom = zoom;
  if ((txMax - txMin + 1) * (tyMax - tyMin + 1) > 16) {
    effectiveZoom = Math.max(12, zoom - 1);
  }
  const t0 = latLonToTileXY(nw.lat, nw.lon, effectiveZoom);
  const t1 = latLonToTileXY(se.lat, se.lon, effectiveZoom);
  const xStart = Math.min(t0.x, t1.x);
  const xEnd = Math.max(t0.x, t1.x);
  const yStart = Math.min(t0.y, t1.y);
  const yEnd = Math.max(t0.y, t1.y);

  const tilesX = Math.min(5, xEnd - xStart + 1);
  const tilesY = Math.min(5, yEnd - yStart + 1);
  const canvas = document.createElement('canvas');
  canvas.width = tilesX * TILE_SIZE;
  canvas.height = tilesY * TILE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return createFallbackElevationGrid(bounds);

  const decodedCanvasHeights = new Float32Array(canvas.width * canvas.height);
  decodedCanvasHeights.fill(NaN);

  let loadedCount = 0;
  let usedDem5a = false;
  let usedDem10b = false;

  const jobs: Promise<void>[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const gx = xStart + tx;
      const gy = yStart + ty;
      jobs.push(
        (async () => {
          let img: HTMLImageElement | null = null;
          if (effectiveZoom <= 15) {
            try {
              img = await loadCorsImage(
                `https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/${effectiveZoom}/${gx}/${gy}.png`,
              );
              usedDem5a = true;
            } catch {
              img = null;
            }
          }
          if (!img) {
            try {
              img = await loadCorsImage(
                `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${Math.min(14, effectiveZoom)}/${
                  effectiveZoom > 14 ? Math.floor(gx / 2) : gx
                }/${effectiveZoom > 14 ? Math.floor(gy / 2) : gy}.png`,
              );
              usedDem10b = true;
            } catch {
              return;
            }
          }
          loadedCount++;
          ctx.drawImage(img, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          const data = ctx.getImageData(tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE).data;
          for (let py = 0; py < TILE_SIZE; py++) {
            const rowOffset = (ty * TILE_SIZE + py) * canvas.width + tx * TILE_SIZE;
            for (let px = 0; px < TILE_SIZE; px++) {
              const i = (py * TILE_SIZE + px) * 4;
              const h = decodeGsiDemPixel(data[i], data[i + 1], data[i + 2], data[i + 3]);
              if (h !== null) {
                decodedCanvasHeights[rowOffset + px] = h;
              }
            }
          }
        })(),
      );
    }
  }

  await Promise.all(jobs);
  if (loadedCount === 0) {
    return createFallbackElevationGrid(bounds);
  }

  // Tile coverage in local meters
  const tileNwLL = tileXYToLatLon(xStart, yStart, effectiveZoom);
  const tileSeLL = tileXYToLatLon(xStart + tilesX, yStart + tilesY, effectiveZoom);
  const tileNw = latLonToLocal(tileNwLL.lat, tileNwLL.lon, origin);
  const tileSe = latLonToLocal(tileSeLL.lat, tileSeLL.lon, origin);

  // Sample onto clean grid aligned strictly with `bounds`
  const cols = 97;
  const rows = 73;
  const heights = new Float32Array(cols * rows);
  let validSum = 0;
  let validCount = 0;
  let minElevation = Infinity;
  let maxElevation = -Infinity;

  // First pass: nearest valid sample from DEM pixels
  for (let r = 0; r < rows; r++) {
    const z = bounds.minZ + (r / (rows - 1)) * (bounds.maxZ - bounds.minZ);
    const tv = Math.min(1, Math.max(0, (z - tileNw.z) / (tileSe.z - tileNw.z || 1)));
    const py = Math.min(canvas.height - 1, Math.max(0, Math.round(tv * (canvas.height - 1))));
    for (let c = 0; c < cols; c++) {
      const x = bounds.minX + (c / (cols - 1)) * (bounds.maxX - bounds.minX);
      const tu = Math.min(1, Math.max(0, (x - tileNw.x) / (tileSe.x - tileNw.x || 1)));
      const px = Math.min(canvas.width - 1, Math.max(0, Math.round(tu * (canvas.width - 1))));
      const val = decodedCanvasHeights[py * canvas.width + px];
      heights[r * cols + c] = val;
      if (Number.isFinite(val)) {
        validSum += val;
        validCount++;
        if (val < minElevation) minElevation = val;
        if (val > maxElevation) maxElevation = val;
      }
    }
  }

  if (validCount < 10) {
    return createFallbackElevationGrid(bounds);
  }

  // Fill any NaN voids (rivers/masked pixels) with mean elevation
  const meanElev = validSum / validCount;
  for (let i = 0; i < heights.length; i++) {
    if (!Number.isFinite(heights[i])) heights[i] = meanElev;
  }

  const baseElevation = minElevation;
  const { sample, sampleAbsolute } = makeSampler(
    heights,
    cols,
    rows,
    bounds.minX,
    bounds.maxX,
    bounds.minZ,
    bounds.maxZ,
    baseElevation,
  );

  return {
    source: usedDem5a ? 'gsi-dem5a' : usedDem10b ? 'gsi-dem10b' : 'fallback',
    zoom: effectiveZoom,
    minX: bounds.minX,
    maxX: bounds.maxX,
    minZ: bounds.minZ,
    maxZ: bounds.maxZ,
    cols,
    rows,
    heights,
    baseElevation,
    minElevation,
    maxElevation,
    tileCount: loadedCount,
    sample,
    sampleAbsolute,
  };
}

/**
 * Fetch and stitch GSI raster basemap tiles (`pale` or `seamlessphoto`) into an
 * HTMLCanvasElement perfectly registered to `bounds` in local scene meters.
 */
export async function fetchGsiBasemapCanvas(
  origin: LatLon,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  mode: BasemapMode,
): Promise<HTMLCanvasElement | null> {
  if (mode === 'dark' || mode === 'custom') return null;

  const zoom = 16;
  const nw = localToLatLon(bounds.minX, bounds.minZ, origin);
  const se = localToLatLon(bounds.maxX, bounds.maxZ, origin);
  let t0 = latLonToTileXY(nw.lat, nw.lon, zoom);
  let t1 = latLonToTileXY(se.lat, se.lon, zoom);
  let effZoom = zoom;
  if ((Math.abs(t1.x - t0.x) + 1) * (Math.abs(t1.y - t0.y) + 1) > 25) {
    effZoom = 15;
    t0 = latLonToTileXY(nw.lat, nw.lon, effZoom);
    t1 = latLonToTileXY(se.lat, se.lon, effZoom);
  }

  const xStart = Math.min(t0.x, t1.x);
  const xEnd = Math.max(t0.x, t1.x);
  const yStart = Math.min(t0.y, t1.y);
  const yEnd = Math.max(t0.y, t1.y);
  const tilesX = Math.min(6, xEnd - xStart + 1);
  const tilesY = Math.min(6, yEnd - yStart + 1);

  const stitch = document.createElement('canvas');
  stitch.width = tilesX * TILE_SIZE;
  stitch.height = tilesY * TILE_SIZE;
  const sctx = stitch.getContext('2d');
  if (!sctx) return null;

  const urlFor = (z: number, x: number, y: number) =>
    mode === 'photo'
      ? `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg`
      : `https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${x}/${y}.png`;

  let ok = 0;
  await Promise.all(
    Array.from({ length: tilesY * tilesX }, (_, idx) => {
      const tx = idx % tilesX;
      const ty = Math.floor(idx / tilesX);
      return loadCorsImage(urlFor(effZoom, xStart + tx, yStart + ty))
        .then((img) => {
          ok++;
          sctx.drawImage(img, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        })
        .catch(() => {});
    }),
  );

  if (ok === 0) return null;

  // Crop strictly to our local terrain `bounds` so UV (0..1) aligns 1:1 with elevation & PLATEAU
  const tileNwLL = tileXYToLatLon(xStart, yStart, effZoom);
  const tileSeLL = tileXYToLatLon(xStart + tilesX, yStart + tilesY, effZoom);
  const tileNw = latLonToLocal(tileNwLL.lat, tileNwLL.lon, origin);
  const tileSe = latLonToLocal(tileSeLL.lat, tileSeLL.lon, origin);

  const sx = ((bounds.minX - tileNw.x) / (tileSe.x - tileNw.x)) * stitch.width;
  const sy = ((bounds.minZ - tileNw.z) / (tileSe.z - tileNw.z)) * stitch.height;
  const sw = ((bounds.maxX - bounds.minX) / (tileSe.x - tileNw.x)) * stitch.width;
  const sh = ((bounds.maxZ - bounds.minZ) / (tileSe.z - tileNw.z)) * stitch.height;

  const out = document.createElement('canvas');
  out.width = 1024;
  out.height = 768;
  const octx = out.getContext('2d');
  if (!octx) return null;

  octx.fillStyle = '#090f1a';
  octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(stitch, sx, sy, sw, sh, 0, 0, out.width, out.height);

  // Subtle dark tactical grading for pale map so scan beams pop clearly
  if (mode === 'pale') {
    octx.globalCompositeOperation = 'source-over';
    const imgData = octx.getImageData(0, 0, out.width, out.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      // Invert pale map into crisp slate blueprint lines
      const inv = 1 - lum;
      d[i] = Math.round(11 + inv * 44);
      d[i + 1] = Math.round(18 + inv * 62);
      d[i + 2] = Math.round(30 + inv * 84);
    }
    octx.putImageData(imgData, 0, 0);
  } else {
    // Slightly dim aerial photography for cyan/amber scan beam readability
    octx.fillStyle = 'rgba(6, 12, 22, 0.34)';
    octx.fillRect(0, 0, out.width, out.height);
  }

  return out;
}

/**
 * Fuse parsed PLATEAU `dem:ReliefFeature` / `dem:TINRelief` vertex samples (x, absAlt, z)
 * onto an existing ElevationGrid (e.g. GSI DEM5A) using spatial binning + inverse-distance fill.
 */
export function applyPlateauTerrainOverlay(
  baseGrid: ElevationGrid,
  terrainPoints?: Float32Array,
): ElevationGrid {
  if (!terrainPoints || terrainPoints.length < 18) return baseGrid;

  const { cols, rows, minX, maxX, minZ, maxZ } = baseGrid;
  const sums = new Float64Array(cols * rows);
  const counts = new Uint32Array(cols * rows);
  const spanX = maxX - minX || 1;
  const spanZ = maxZ - minZ || 1;

  for (let i = 0; i + 2 < terrainPoints.length; i += 3) {
    const x = terrainPoints[i];
    const alt = terrainPoints[i + 1];
    const z = terrainPoints[i + 2];
    if (!Number.isFinite(alt) || alt < -50 || alt > 4000) continue;
    const c = Math.round(((x - minX) / spanX) * (cols - 1));
    const r = Math.round(((z - minZ) / spanZ) * (rows - 1));
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
    const idx = r * cols + c;
    sums[idx] += alt;
    counts[idx] += 1;
  }

  const heights = new Float32Array(baseGrid.heights);
  let fusedCells = 0;
  let minElevation = Infinity;
  let maxElevation = -Infinity;

  for (let i = 0; i < heights.length; i++) {
    if (counts[i] > 0) {
      heights[i] = sums[i] / counts[i];
      fusedCells++;
    }
    if (heights[i] < minElevation) minElevation = heights[i];
    if (heights[i] > maxElevation) maxElevation = heights[i];
  }

  if (fusedCells < 12) return baseGrid;

  const baseElevation = minElevation;
  const { sample, sampleAbsolute } = makeSampler(
    heights,
    cols,
    rows,
    minX,
    maxX,
    minZ,
    maxZ,
    baseElevation,
  );

  return {
    ...baseGrid,
    source: 'plateau-dem',
    heights,
    baseElevation,
    minElevation,
    maxElevation,
    sample,
    sampleAbsolute,
  };
}

