import type {
  BuildingFootprint,
  BuildingRole,
  CityDataset,
  ElevationGrid,
  Point2D,
  RailwayFeature,
  RoadFeature,
  RouteWaypoint,
  WaterFeature,
} from '../types/geo';

interface BakedBuildingExtra {
  n?: string;
  h?: number[][];
}

type BakedBuildingRecord = [number[], number, 'g' | 'c' | 't' | 's', BakedBuildingExtra?];
type BakedRoadRecord = [number[], 'p' | 's', string?];

interface BakedRailTrack {
  id: string;
  name: string;
  pts: number[];
  w: number;
}

interface BakedPlateauPayload {
  id: string;
  sourceLabel: string;
  origin: { lat: number; lon: number };
  detectedCrs: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  buildings: BakedBuildingRecord[];
  roads: BakedRoadRecord[];
  railTracks: BakedRailTrack[];
  railPolys: number[][];
  waterPolys: number[][];
  schoolGrounds: number[][];
  routePoints: number[];
  waypoints: RouteWaypoint[];
  elevation: {
    source: 'gsi-dem5a' | 'gsi-dem10b' | 'plateau-dem' | 'fallback';
    cols: number;
    rows: number;
    minElevation: number;
    maxElevation: number;
    baseElevation: number;
    tileCount: number;
    heights: number[];
  };
}

function unflatten(flat: number[]): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    out.push({ x: flat[i], z: flat[i + 1] });
  }
  return out;
}

function codeToRole(code: 'g' | 'c' | 't' | 's'): BuildingRole {
  if (code === 't') return 'station';
  if (code === 's') return 'school';
  if (code === 'c') return 'commercial';
  return 'general';
}

function buildElevationGrid(
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  elev: BakedPlateauPayload['elevation'],
): ElevationGrid {
  const { cols, rows, minElevation, maxElevation, baseElevation, tileCount, source } = elev;
  const heights = Float32Array.from(elev.heights);

  const sampleAbsolute = (x: number, z: number): number => {
    const u = Math.min(1, Math.max(0, (x - bounds.minX) / (bounds.maxX - bounds.minX || 1)));
    const v = Math.min(1, Math.max(0, (z - bounds.minZ) / (bounds.maxZ - bounds.minZ || 1)));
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
    source,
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
    tileCount,
    sampleAbsolute,
    sample: (x: number, z: number) => sampleAbsolute(x, z) - baseElevation,
  };
}

export interface LoadedBakedBundle {
  dataset: CityDataset;
  elevationGrid: ElevationGrid;
}

/**
 * Loads the real bundled PLATEAU (53397621-23 + luse) & GSI DEM5A 5m dataset
 * pre-extracted from the user's public Google Drive folder so the 3D scene
 * renders real buildings, roads, rail corridors, and elevation immediately.
 */
export async function loadBakedSengendaiBundle(): Promise<LoadedBakedBundle> {
  const res = await fetch('/data/sengendai_plateau.json');
  if (!res.ok) {
    throw new Error(`Bundled PLATEAU data unavailable (${res.status})`);
  }
  const payload = (await res.json()) as BakedPlateauPayload;

  const buildings: BuildingFootprint[] = payload.buildings.map((rec, idx) => {
    const [flatRing, height, code, extra] = rec;
    return {
      id: `plateau-bldg-${idx}`,
      name: extra?.n,
      role: codeToRole(code),
      ring: unflatten(flatRing),
      holes: extra?.h?.map(unflatten),
      height,
      lodLevel: 'lod1',
    };
  });

  const roads: RoadFeature[] = payload.roads.map((rec, idx) => {
    const [flatRing, tierCode, name] = rec;
    return {
      id: `plateau-road-${idx}`,
      name,
      points: unflatten(flatRing),
      isPolygon: true,
      width: tierCode === 'p' ? 18 : 8,
      tier: tierCode === 'p' ? 'primary' : 'secondary',
    };
  });

  const railways: RailwayFeature[] = [
    // Real Tobu Skytree Line 4-track polylines aligned straight through real luse 216 & せんげん台駅
    ...payload.railTracks.map((t) => ({
      id: t.id,
      name: t.name,
      points: unflatten(t.pts),
      isPolygon: false,
      width: t.w,
      elevationOffset: 0.55,
    })),
    // Real PLATEAU land-use railway corridor bed (class 216)
    ...payload.railPolys.map((flatRing, idx) => ({
      id: `luse-rail-bed-${idx}`,
      name: '東武スカイツリーライン 鉄道用地',
      points: unflatten(flatRing),
      isPolygon: true,
      width: 12,
      elevationOffset: 0.08,
    })),
  ];

  const waterBodies: WaterFeature[] = payload.waterPolys.map((flatRing, idx) => ({
    id: `luse-water-${idx}`,
    ring: unflatten(flatRing),
  }));

  const dataset: CityDataset = {
    id: payload.id,
    sourceLabel: payload.sourceLabel,
    isDefault: true,
    origin: payload.origin,
    detectedCrs: payload.detectedCrs,
    buildings,
    roads,
    railways,
    waterBodies,
    schoolGrounds: payload.schoolGrounds.map(unflatten),
    routePoints: unflatten(payload.routePoints),
    waypoints: payload.waypoints,
    bounds: payload.bounds,
  };

  const elevationGrid = buildElevationGrid(payload.bounds, payload.elevation);
  return { dataset, elevationGrid };
}
