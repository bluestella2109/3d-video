import type {
  BuildingFootprint,
  CityDataset,
  Point2D,
  RailwayFeature,
  RoadFeature,
  RouteWaypoint,
} from '../types/geo';
import {
  DEFAULT_ORIGIN,
  KOSHIGAYA_KITA_HS,
  SENGENDAI_STATION,
  latLonToLocal,
} from '../geo/crs';

/** Deterministic seeded PRNG so the baseline town layout never jitters across reloads. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRotatedRect(cx: number, cz: number, w: number, d: number, angleRad = 0): Point2D[] {
  const hw = w / 2;
  const hd = d / 2;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const corners = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return corners.map(([lx, lz]) => ({
    x: cx + lx * cos - lz * sin,
    z: cz + lx * sin + lz * cos,
  }));
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

function minDistToPolyline(p: Point2D, pts: Point2D[]): number {
  let min = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = distToSegment(p, pts[i - 1], pts[i]);
    if (d < min) min = d;
  }
  return min;
}

/**
 * Generates an accurate real-coordinate reference scene between
 * せんげん台駅 (35.935934°N, 139.774550°E) and 越谷北高等学校 (35.937619°N, 139.787607°E).
 * Serves as the instant briefing canvas before/alongside user PLATEAU uploads.
 */
export function buildDefaultSengendaiDataset(): CityDataset {
  const stationPt = latLonToLocal(SENGENDAI_STATION.lat, SENGENDAI_STATION.lon, DEFAULT_ORIGIN);
  const schoolPt = latLonToLocal(KOSHIGAYA_KITA_HS.lat, KOSHIGAYA_KITA_HS.lon, DEFAULT_ORIGIN);

  // Tobu Skytree Line runs roughly NNE–SSW (~14° east of north)
  const railDirX = 0.24;
  const railDirZ = -0.97;
  const railAngle = Math.atan2(railDirX, -railDirZ);

  const makeRailLine = (lateralOffset: number, id: string, name: string): RailwayFeature => {
    const perpX = -railDirZ;
    const perpZ = railDirX;
    const pts: Point2D[] = [];
    for (let s = -540; s <= 560; s += 55) {
      pts.push({
        x: stationPt.x + railDirX * s + perpX * lateralOffset,
        z: stationPt.z + railDirZ * s + perpZ * lateralOffset,
      });
    }
    return {
      id,
      name,
      points: pts,
      width: 3.1,
      elevationOffset: 0.45,
    };
  };

  const railways: RailwayFeature[] = [
    makeRailLine(-8.4, 'tobu-down-outer', '東武スカイツリーライン 下り急行線'),
    makeRailLine(-2.9, 'tobu-down-inner', '東武スカイツリーライン 下り各駅線'),
    makeRailLine(2.9, 'tobu-up-inner', '東武スカイツリーライン 上り各駅線'),
    makeRailLine(8.4, 'tobu-up-outer', '東武スカイツリーライン 上り急行線'),
  ];

  // Primary walking route: Sengendai East Exit -> east avenue -> Route 4 crossing -> Koshigaya Kita HS
  const eastExit: Point2D = { x: stationPt.x + 36, z: stationPt.z + 10 };
  const route4Cross: Point2D = { x: 18, z: -38 };
  const eastBend: Point2D = { x: 310, z: -62 };
  const schoolTurn: Point2D = { x: 472, z: -68 };
  const schoolGate: Point2D = { x: schoolPt.x - 62, z: schoolPt.z + 44 };

  const routePoints: Point2D[] = [
    { x: stationPt.x + 12, z: stationPt.z + 12 },
    eastExit,
    { x: stationPt.x + 150, z: stationPt.z - 2 },
    { x: stationPt.x + 300, z: stationPt.z - 16 },
    { x: -165, z: -18 },
    route4Cross,
    { x: 155, z: -48 },
    eastBend,
    { x: 418, z: -65 },
    schoolTurn,
    { x: 528, z: -36 },
    schoolGate,
    { x: schoolPt.x - 28, z: schoolPt.z + 24 },
  ];

  // Street network aligned with route, Route 4 (Nikko Kaido), and residential grid
  const roads: RoadFeature[] = [
    // Sengendai Station East-bound main avenue (くすのき通り)
    {
      id: 'road-main-east',
      name: 'せんげん台駅東口通り',
      points: [
        eastExit,
        { x: -390, z: 32 },
        { x: -165, z: -18 },
        route4Cross,
        { x: 155, z: -48 },
        eastBend,
        schoolTurn,
        { x: 640, z: -72 },
      ],
      isPolygon: false,
      width: 14,
      tier: 'primary',
    },
    // West exit boulevard
    {
      id: 'road-main-west',
      name: 'せんげん台駅西口通り',
      points: [
        { x: -860, z: 165 },
        { x: -690, z: 120 },
        { x: stationPt.x - 36, z: stationPt.z + 20 },
      ],
      isPolygon: false,
      width: 13,
      tier: 'secondary',
    },
    // Route 4 (日光街道 / National Route 4) running roughly NNE–SSW
    {
      id: 'road-route-4',
      name: '国道4号（日光街道）',
      points: [
        { x: -115, z: 440 },
        { x: -58, z: 220 },
        route4Cross,
        { x: 85, z: -260 },
        { x: 138, z: -450 },
      ],
      isPolygon: false,
      width: 22,
      tier: 'primary',
    },
    // Station East Parallel Street
    {
      id: 'road-station-front',
      name: '千間台東線',
      points: [
        { x: -600, z: 380 },
        { x: -545, z: 195 },
        { x: -512, z: 58 },
        { x: -468, z: -140 },
        { x: -420, z: -380 },
      ],
      isPolygon: false,
      width: 11,
      tier: 'secondary',
    },
    // Koshigaya Kita HS Approach Road
    {
      id: 'road-school-front',
      name: '越谷北高校前通り',
      points: [
        { x: 472, z: -68 },
        { x: 528, z: -36 },
        { x: 556, z: 115 },
        { x: 572, z: 320 },
      ],
      isPolygon: false,
      width: 10,
      tier: 'secondary',
    },
    // North-south feeder streets
    {
      id: 'road-ns-1',
      points: [
        { x: -335, z: 410 },
        { x: -292, z: 165 },
        { x: -248, z: -6 },
        { x: -195, z: -240 },
        { x: -158, z: -420 },
      ],
      isPolygon: false,
      width: 8,
      tier: 'local',
    },
    {
      id: 'road-ns-2',
      points: [
        { x: 162, z: 390 },
        { x: 205, z: 170 },
        { x: 235, z: -55 },
        { x: 278, z: -260 },
        { x: 312, z: -430 },
      ],
      isPolygon: false,
      width: 7.5,
      tier: 'local',
    },
    {
      id: 'road-ns-3',
      points: [
        { x: 375, z: 360 },
        { x: 398, z: 120 },
        { x: 418, z: -65 },
        { x: 446, z: -275 },
        { x: 472, z: -420 },
      ],
      isPolygon: false,
      width: 7.5,
      tier: 'local',
    },
    // East-west neighborhood cross streets
    {
      id: 'road-ew-north-1',
      points: [
        { x: -780, z: -175 },
        { x: -460, z: -185 },
        { x: -200, z: -200 },
        { x: 75, z: -215 },
        { x: 310, z: -225 },
        { x: 640, z: -245 },
      ],
      isPolygon: false,
      width: 8.5,
      tier: 'secondary',
    },
    {
      id: 'road-ew-south-1',
      points: [
        { x: -780, z: 220 },
        { x: -535, z: 195 },
        { x: -292, z: 165 },
        { x: -58, z: 220 },
        { x: 205, z: 170 },
        { x: 556, z: 115 },
        { x: 740, z: 105 },
      ],
      isPolygon: false,
      width: 8.5,
      tier: 'secondary',
    },
    {
      id: 'road-ew-south-2',
      points: [
        { x: -475, z: 330 },
        { x: -135, z: 315 },
        { x: 165, z: 300 },
        { x: 560, z: 270 },
      ],
      isPolygon: false,
      width: 7,
      tier: 'local',
    },
  ];

  // Hero Buildings: Sengendai Station complex & Koshigaya Kita High School campus
  const buildings: BuildingFootprint[] = [
    // Sengendai Station Concourse & Platforms
    {
      id: 'hero-station-bridge',
      name: 'せんげん台駅 橋上駅舎',
      role: 'station',
      ring: makeRotatedRect(stationPt.x, stationPt.z + 10, 48, 28, railAngle),
      height: 15.5,
      usage: '駅舎',
    },
    {
      id: 'hero-station-platform-w',
      name: 'せんげん台駅 1・2番線ホーム',
      role: 'station',
      ring: makeRotatedRect(stationPt.x - 10, stationPt.z - 2, 10, 145, railAngle),
      height: 7.4,
      usage: 'プラットフォーム',
    },
    {
      id: 'hero-station-platform-e',
      name: 'せんげん台駅 3・4番線ホーム',
      role: 'station',
      ring: makeRotatedRect(stationPt.x + 10, stationPt.z + 2, 10, 145, railAngle),
      height: 7.4,
      usage: 'プラットフォーム',
    },
    {
      id: 'hero-station-east-tower',
      name: 'トスカ・駅東口商業ビル',
      role: 'commercial',
      ring: makeRotatedRect(stationPt.x + 56, stationPt.z + 44, 34, 24, railAngle),
      height: 28,
      usage: '商業施設',
    },
    {
      id: 'hero-station-west-tower',
      name: 'せんげん台西口ビル',
      role: 'commercial',
      ring: makeRotatedRect(stationPt.x - 62, stationPt.z + 52, 30, 28, railAngle),
      height: 24,
      usage: '商業施設',
    },

    // Koshigaya Kita High School Campus (越谷北高等学校)
    {
      id: 'hero-school-main',
      name: '越谷北高校 普通教室棟（本館）',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x + 4, schoolPt.z - 22, 92, 15, -0.06),
      height: 16.5,
      usage: '校舎',
    },
    {
      id: 'hero-school-special',
      name: '越谷北高校 特別教室棟',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x + 6, schoolPt.z + 8, 76, 14, -0.06),
      height: 15.8,
      usage: '校舎',
    },
    {
      id: 'hero-school-wing-connect',
      name: '連絡棟',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x - 18, schoolPt.z - 7, 12, 22, -0.06),
      height: 13.5,
      usage: '校舎',
    },
    {
      id: 'hero-school-gym',
      name: '越谷北高校 体育館',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x - 42, schoolPt.z - 2, 34, 24, -0.06),
      height: 12.6,
      usage: '体育館',
    },
    {
      id: 'hero-school-dojo',
      name: '格技場・部室棟',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x + 62, schoolPt.z - 8, 18, 28, -0.06),
      height: 8.8,
      usage: '体育施設',
    },
    {
      id: 'hero-school-management',
      name: '管理棟・正門側',
      role: 'school',
      ring: makeRotatedRect(schoolPt.x - 10, schoolPt.z + 32, 36, 13, -0.06),
      height: 11.4,
      usage: '校舎',
    },
  ];

  // Surrounding urban fabric aligned cleanly away from rail, roads, and school ground
  const rand = mulberry32(20261220);
  const roadLines = roads.map((r) => r.points);
  const railLines = railways.map((r) => r.points);

  const cellX = 34;
  const cellZ = 28;
  let bIdx = 0;

  for (let gx = -810; gx <= 760; gx += cellX) {
    for (let gz = -410; gz <= 370; gz += cellZ) {
      const cx = gx + (rand() - 0.5) * 10;
      const cz = gz + (rand() - 0.5) * 8;
      const p = { x: cx, z: cz };

      // Keep clear of station plaza & rail corridor
      if (Math.hypot(cx - stationPt.x, cz - stationPt.z) < 92) continue;
      if (railLines.some((line) => minDistToPolyline(p, line) < 28)) continue;

      // Keep clear of Koshigaya Kita HS campus & sports ground (south-east of campus buildings)
      if (cx > schoolPt.x - 80 && cx < schoolPt.x + 125 && cz > schoolPt.z - 65 && cz < schoolPt.z + 150) {
        continue;
      }

      // Keep clear of roads
      let nearRoad = false;
      let nearestPrimary = Infinity;
      for (let i = 0; i < roads.length; i++) {
        const d = minDistToPolyline(p, roadLines[i]);
        const clearance = roads[i].width * 0.72 + 12;
        if (d < clearance) {
          nearRoad = true;
          break;
        }
        if (roads[i].tier === 'primary' && d < nearestPrimary) nearestPrimary = d;
      }
      if (nearRoad) continue;

      // Slight probabilistic gap for parks / parking / yards
      if (rand() < 0.22) continue;

      const distStation = Math.hypot(cx - stationPt.x, cz - stationPt.z);
      const isStationCommercial = distStation < 240;
      const isRoute4Strip = nearestPrimary < 42;

      const w = isStationCommercial ? 18 + rand() * 14 : isRoute4Strip ? 16 + rand() * 14 : 11 + rand() * 11;
      const d = isStationCommercial ? 14 + rand() * 12 : 10 + rand() * 10;
      const height = isStationCommercial
        ? 14 + rand() * 20
        : isRoute4Strip
        ? 10 + rand() * 16
        : 5.5 + rand() * 7.5;

      const rot = cx < -120 ? railAngle * 0.85 : isRoute4Strip ? 0.22 : -0.05 + (rand() - 0.5) * 0.08;
      const role = isStationCommercial && height >= 18 ? 'commercial' : 'general';

      buildings.push({
        id: `urb-${bIdx++}`,
        role,
        ring: makeRotatedRect(cx, cz, w, d, rot),
        height,
      });
    }
  }

  const waypoints: RouteWaypoint[] = [
    {
      id: 'station',
      label: 'せんげん台駅',
      sublabel: '東武スカイツリーライン · 標高 5.8m',
      x: stationPt.x,
      z: stationPt.z + 10,
      accent: 'cyan',
    },
    {
      id: 'route4',
      label: '国道4号 交差点',
      sublabel: '日光街道横断 · 約 640m',
      x: route4Cross.x,
      z: route4Cross.z,
      accent: 'slate',
    },
    {
      id: 'school',
      label: '越谷北高等学校',
      sublabel: '目的地 · 約 1.24km',
      x: schoolPt.x + 2,
      z: schoolPt.z - 4,
      accent: 'amber',
    },
  ];

  return {
    id: 'default-sengendai-koshigayakita',
    sourceLabel: 'せんげん台駅–越谷北高校 基準モデル',
    isDefault: true,
    origin: DEFAULT_ORIGIN,
    detectedCrs: 'EPSG:6697 / WGS84',
    buildings,
    roads,
    railways,
    waterBodies: [],
    routePoints,
    waypoints,
    bounds: {
      minX: -900,
      maxX: 840,
      minZ: -490,
      maxZ: 450,
    },
  };
}
