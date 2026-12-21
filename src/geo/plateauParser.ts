import JSZip from 'jszip';
import * as THREE from 'three';
import type {
  BuildingFootprint,
  BuildingRole,
  CityDataset,
  DatasetParseSummary,
  LatLon,
  Point2D,
  RailwayFeature,
  RoadFeature,
  RouteWaypoint,
  WaterFeature,
} from '../types/geo';
import {
  DEFAULT_ORIGIN,
  KOSHIGAYA_KITA_HS,
  SENGENDAI_STATION,
  latLonToLocal,
  normalizeEpsgCode,
  toLatLon,
} from './crs';

const STATION_LOCAL = latLonToLocal(SENGENDAI_STATION.lat, SENGENDAI_STATION.lon, DEFAULT_ORIGIN);
const SCHOOL_LOCAL = latLonToLocal(KOSHIGAYA_KITA_HS.lat, KOSHIGAYA_KITA_HS.lon, DEFAULT_ORIGIN);

function parsePosListNumbers(text: string): number[] {
  return text
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function polygonCentroid(ring: Point2D[]): Point2D {
  if (ring.length === 0) return { x: 0, z: 0 };
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p.x;
    z += p.z;
  }
  return { x: x / ring.length, z: z / ring.length };
}

function simplifyClosedRing(ring: Point2D[]): Point2D[] {
  if (ring.length <= 3) return ring;
  const out: Point2D[] = [];
  for (const p of ring) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) > 0.2) {
      out.push(p);
    }
  }
  if (
    out.length > 2 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].z - out[out.length - 1].z) < 0.2
  ) {
    out.pop();
  }
  return out;
}

function classifyBuildingRole(
  name: string | undefined,
  usage: string | undefined,
  height: number,
  centroid: Point2D,
): BuildingRole {
  const txt = `${name ?? ''} ${usage ?? ''}`;
  if (/せんげん台駅|駅|station/i.test(txt)) return 'station';
  if (/越谷北|高校|学校|体育館|school|422/i.test(txt)) return 'school';
  if (Math.hypot(centroid.x - STATION_LOCAL.x, centroid.z - STATION_LOCAL.z) < 95 && height >= 7) {
    return 'station';
  }
  if (Math.hypot(centroid.x - SCHOOL_LOCAL.x, centroid.z - SCHOOL_LOCAL.z) < 120 && height >= 6) {
    return 'school';
  }
  if (height >= 16 || /商業|411|412|413/.test(txt)) return 'commercial';
  return 'general';
}

function getElementsByLocalName(root: Element | Document, name: string): Element[] {
  const results: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === name) results.push(el);
  }
  return results;
}

function getFirstText(root: Element, localNames: string[]): string | undefined {
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (localNames.includes(el.localName) && el.textContent?.trim()) {
      return el.textContent.trim();
    }
  }
  return undefined;
}

interface Point3D {
  x: number;
  y: number; // absolute elevation in meters
  z: number;
}

function parseRing3DFromPosList(
  raw: number[],
  dim: number,
  epsg: string | undefined,
  origin: LatLon,
): Point3D[] {
  const stride = dim >= 2 ? dim : 3;
  const pts: Point3D[] = [];
  for (let i = 0; i + 1 < raw.length; i += stride) {
    const alt = stride >= 3 && i + 2 < raw.length ? raw[i + 2] : 0;
    const ll = toLatLon(raw[i], raw[i + 1], epsg, alt);
    const loc = latLonToLocal(ll.lat, ll.lon, origin);
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(loc.x - prev.x, loc.z - prev.z) + Math.abs(alt - prev.y) > 0.08) {
      pts.push({ x: loc.x, y: alt, z: loc.z });
    }
  }
  if (pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) + Math.abs(first.y - last.y) < 0.08) {
      pts.pop();
    }
  }
  return pts;
}

/**
 * Triangulate an arbitrary 3D planar polygon (e.g. PLATEAU RoofSurface / WallSurface / LOD1 face)
 * into non-indexed world triangle vertices using best-fit plane projection + ear-clipping.
 */
function triangulate3DPolygon(pts: Point3D[], outTriangles: number[], baseAlt: number): void {
  const n = pts.length;
  if (n < 3) return;
  if (n === 3) {
    for (let i = 0; i < 3; i++) {
      outTriangles.push(pts[i].x, pts[i].y - baseAlt, pts[i].z);
    }
    return;
  }

  // Compute Newell normal for robust plane basis even on concave or nearly vertical walls
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-6) return;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  // Choose tangent axes perpendicular to polygon normal
  const ref = Math.abs(ny) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  // u = normalize(cross(ref, normal))
  let ux = ref.y * nz - ref.z * ny;
  let uy = ref.z * nx - ref.x * nz;
  let uz = ref.x * ny - ref.y * nx;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  // v = cross(normal, u)
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const p0 = pts[0];
  const contour: THREE.Vector2[] = pts.map((p) => {
    const dx = p.x - p0.x;
    const dy = p.y - p0.y;
    const dz = p.z - p0.z;
    return new THREE.Vector2(dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz);
  });

  let faces: number[][];
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, []);
  } catch {
    // Fallback fan triangulation
    for (let i = 1; i < n - 1; i++) {
      outTriangles.push(
        pts[0].x, pts[0].y - baseAlt, pts[0].z,
        pts[i].x, pts[i].y - baseAlt, pts[i].z,
        pts[i + 1].x, pts[i + 1].y - baseAlt, pts[i + 1].z,
      );
    }
    return;
  }

  for (const [a, b, c] of faces) {
    outTriangles.push(
      pts[a].x, pts[a].y - baseAlt, pts[a].z,
      pts[b].x, pts[b].y - baseAlt, pts[b].z,
      pts[c].x, pts[c].y - baseAlt, pts[c].z,
    );
  }
}

function parseRingFromPosList(
  raw: number[],
  dim: number,
  epsg: string | undefined,
  origin: LatLon,
): { ring: Point2D[]; minAlt: number; maxAlt: number; centroidLL: LatLon } | null {
  const stride = dim >= 2 ? dim : 3;
  const ring: Point2D[] = [];
  let minAlt = Infinity;
  let maxAlt = -Infinity;
  let sumLat = 0;
  let sumLon = 0;
  let count = 0;

  for (let i = 0; i + 1 < raw.length; i += stride) {
    const alt = stride >= 3 && i + 2 < raw.length ? raw[i + 2] : undefined;
    const ll = toLatLon(raw[i], raw[i + 1], epsg, alt);
    const pt = latLonToLocal(ll.lat, ll.lon, origin);
    ring.push(pt);
    sumLat += ll.lat;
    sumLon += ll.lon;
    count++;
    if (alt !== undefined && Number.isFinite(alt)) {
      if (alt < minAlt) minAlt = alt;
      if (alt > maxAlt) maxAlt = alt;
    }
  }

  const simplified = simplifyClosedRing(ring);
  if (simplified.length < 3) return null;
  return {
    ring: simplified,
    minAlt: Number.isFinite(minAlt) ? minAlt : 0,
    maxAlt: Number.isFinite(maxAlt) ? maxAlt : 0,
    centroidLL: { lat: sumLat / count, lon: sumLon / count },
  };
}

function parseCityGmlText(
  xmlText: string,
  fileName: string,
  origin: LatLon,
  outBuildings: BuildingFootprint[],
  outRoads: RoadFeature[],
  outRailways: RailwayFeature[],
  outWater: WaterFeature[],
  outTerrainCoords: number[],
  warnings: string[],
  detectedCrsSet: Set<string>,
): void {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) {
    warnings.push(`${fileName}: XML解析エラーが発生しました`);
    return;
  }

  const envelope = getElementsByLocalName(doc, 'Envelope')[0];
  const docSrs = normalizeEpsgCode(envelope?.getAttribute('srsName'));
  if (docSrs) detectedCrsSet.add(docSrs);

  // 0. Terrain (`dem:ReliefFeature` / `dem:TINRelief`)
  const tinNodes = getElementsByLocalName(doc, 'TINRelief');
  tinNodes.forEach((tin) => {
    const posLists = getElementsByLocalName(tin, 'posList');
    // Sample vertices conservatively to avoid massive arrays on giant DEM tiles
    const strideStep = posLists.length > 18000 ? Math.ceil(posLists.length / 18000) : 1;
    for (let i = 0; i < posLists.length; i += strideStep) {
      const pl = posLists[i];
      const dim = Number(pl.getAttribute('srsDimension') || '3');
      if (dim < 3) continue;
      const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
      if (localSrs) detectedCrsSet.add(localSrs);
      const pts = parseRing3DFromPosList(parsePosListNumbers(pl.textContent || ''), dim, localSrs, origin);
      for (const p of pts) {
        outTerrainCoords.push(p.x, p.y, p.z);
      }
    }
  });

  // 1. Buildings (`bldg:Building`) — Prefer exact LOD2 solid/boundedBy, fallback to LOD1 solid, then LOD0 footprint
  const bldgNodes = getElementsByLocalName(doc, 'Building');
  bldgNodes.forEach((bldg, idx) => {
    const id = bldg.getAttribute('gml:id') || `${fileName}-bldg-${idx}`;
    const name = getFirstText(bldg, ['name']);
    const usage = getFirstText(bldg, ['usage', 'class']);
    const measuredHText = getFirstText(bldg, ['measuredHeight']);
    const measuredH = measuredHText ? parseFloat(measuredHText) : NaN;
    const storeysText = getFirstText(bldg, ['storeysAboveGround']);
    const storeys = storeysText ? parseFloat(storeysText) : NaN;

    const lod2El = getElementsByLocalName(bldg, 'lod2Solid')[0];
    const boundedSurfaces = [
      ...getElementsByLocalName(bldg, 'WallSurface'),
      ...getElementsByLocalName(bldg, 'RoofSurface'),
      ...getElementsByLocalName(bldg, 'GroundSurface'),
      ...getElementsByLocalName(bldg, 'OuterCeilingSurface'),
      ...getElementsByLocalName(bldg, 'OuterFloorSurface'),
    ];
    const lod1El = getElementsByLocalName(bldg, 'lod1Solid')[0];
    const footPrintEl = getElementsByLocalName(bldg, 'lod0FootPrint')[0];
    const roofEl = getElementsByLocalName(bldg, 'lod0RoofEdge')[0];

    // Scan min/max elevation across building
    let overallMinZ = Infinity;
    let overallMaxZ = -Infinity;
    const allPosLists = getElementsByLocalName(bldg, 'posList');
    for (const pl of allPosLists) {
      const dimAttr = Number(pl.getAttribute('srsDimension') || '3');
      const nums = parsePosListNumbers(pl.textContent || '');
      if (dimAttr >= 3) {
        for (let i = 2; i < nums.length; i += dimAttr) {
          if (nums[i] < overallMinZ) overallMinZ = nums[i];
          if (nums[i] > overallMaxZ) overallMaxZ = nums[i];
        }
      }
    }

    // Extract footprint ring for centroid, bounds, and fallback extrusion
    const fpTarget = footPrintEl || roofEl || lod1El || bldg;
    const fpPosLists = getElementsByLocalName(fpTarget, 'posList');
    let bestRing: { ring: Point2D[]; minAlt: number; maxAlt: number; centroidLL: LatLon } | null =
      null;
    for (const pl of fpPosLists) {
      const dim = Number(pl.getAttribute('srsDimension') || '3');
      const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
      if (localSrs) detectedCrsSet.add(localSrs);
      const parsed = parseRingFromPosList(parsePosListNumbers(pl.textContent || ''), dim, localSrs, origin);
      if (!parsed) continue;
      if (!bestRing || parsed.minAlt < bestRing.minAlt) bestRing = parsed;
    }

    // Try extracting EXACT 3D solid geometry (LOD2 Roof/Wall surfaces or LOD1 Solid)
    let solidPositions: Float32Array | undefined;
    let lodLevel: 'lod0' | 'lod1' | 'lod2' = 'lod0';

    const hasLod2 = Boolean(lod2El) || boundedSurfaces.length > 0;
    const solidElements = hasLod2
      ? lod2El
        ? getElementsByLocalName(lod2El, 'posList')
        : boundedSurfaces.flatMap((s) => getElementsByLocalName(s, 'posList'))
      : lod1El
      ? getElementsByLocalName(lod1El, 'posList')
      : [];

    if (solidElements.length > 0 && Number.isFinite(overallMinZ)) {
      const tris: number[] = [];
      for (const pl of solidElements) {
        const dim = Number(pl.getAttribute('srsDimension') || '3');
        if (dim < 3) continue;
        // Skip interior rings (`gml:interior`) to avoid inverted holes overwriting outer faces
        if (pl.parentElement?.parentElement?.localName === 'interior') continue;
        const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
        if (localSrs) detectedCrsSet.add(localSrs);
        const pts = parseRing3DFromPosList(parsePosListNumbers(pl.textContent || ''), dim, localSrs, origin);
        if (pts.length >= 3) {
          triangulate3DPolygon(pts, tris, overallMinZ);
        }
      }
      if (tris.length >= 9) {
        solidPositions = new Float32Array(tris);
        lodLevel = hasLod2 ? 'lod2' : 'lod1';
      }
    }

    if (!bestRing && solidPositions) {
      // Synthesize a rough 2D footprint ring from the lowest solid vertices so bounds/centroid work
      const pts: Point2D[] = [];
      for (let i = 0; i < solidPositions.length; i += 3) {
        if (solidPositions[i + 1] < 1.0) {
          pts.push({ x: solidPositions[i], z: solidPositions[i + 2] });
        }
      }
      if (pts.length >= 3) {
        bestRing = {
          ring: pts.slice(0, 12),
          minAlt: overallMinZ,
          maxAlt: overallMaxZ,
          centroidLL: origin,
        };
      }
    }

    if (!bestRing) return;

    let height = Number.isFinite(measuredH) && measuredH > 0.5 ? measuredH : NaN;
    if (!Number.isFinite(height) && Number.isFinite(overallMaxZ - overallMinZ)) {
      const dz = overallMaxZ - overallMinZ;
      if (dz > 1.0 && dz < 400) height = dz;
    }
    if (!Number.isFinite(height) && Number.isFinite(storeys) && storeys > 0) {
      height = storeys * 3.4;
    }
    if (!Number.isFinite(height)) height = 7.5;

    const centroid = polygonCentroid(bestRing.ring);
    outBuildings.push({
      id,
      name,
      role: classifyBuildingRole(name, usage, height, centroid),
      ring: bestRing.ring,
      height,
      baseAlt: Number.isFinite(overallMinZ) ? overallMinZ : undefined,
      usage,
      centroidLatLon: bestRing.centroidLL,
      solidPositions,
      lodLevel,
    });
  });

  // 2. Roads (`tran:Road`, `tran:TrafficArea`, `tran:AuxiliaryTrafficArea`)
  const roadNodes = getElementsByLocalName(doc, 'Road');
  roadNodes.forEach((road, idx) => {
    const id = road.getAttribute('gml:id') || `${fileName}-road-${idx}`;
    const name = getFirstText(road, ['name']);
    const funcText = getFirstText(road, ['function', 'class']);
    const tier: RoadFeature['tier'] = /国道|4号|primary|1010/i.test(`${name ?? ''} ${funcText ?? ''}`)
      ? 'primary'
      : 'secondary';

    const trafficAreas = [
      ...getElementsByLocalName(road, 'TrafficArea'),
      ...getElementsByLocalName(road, 'AuxiliaryTrafficArea'),
    ];
    const targetEls = trafficAreas.length > 0 ? trafficAreas : [road];

    targetEls.forEach((el, tIdx) => {
      const posLists = getElementsByLocalName(el, 'posList');
      posLists.forEach((pl, pIdx) => {
        const dim = Number(pl.getAttribute('srsDimension') || '3');
        const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
        if (localSrs) detectedCrsSet.add(localSrs);
        const parsed = parseRingFromPosList(
          parsePosListNumbers(pl.textContent || ''),
          dim,
          localSrs,
          origin,
        );
        if (!parsed || parsed.ring.length < 3) return;
        outRoads.push({
          id: `${id}-${tIdx}-${pIdx}`,
          name,
          points: parsed.ring,
          isPolygon: true,
          width: 8,
          tier,
        });
      });
    });
  });

  // 3. Railways (`tran:Railway`, `tran:Track`)
  const railNodes = [
    ...getElementsByLocalName(doc, 'Railway'),
    ...getElementsByLocalName(doc, 'Track'),
  ];
  railNodes.forEach((rail, idx) => {
    const id = rail.getAttribute('gml:id') || `${fileName}-rail-${idx}`;
    const name = getFirstText(rail, ['name']);
    const posLists = getElementsByLocalName(rail, 'posList');
    posLists.forEach((pl, pIdx) => {
      const dim = Number(pl.getAttribute('srsDimension') || '3');
      const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
      if (localSrs) detectedCrsSet.add(localSrs);
      const parsed = parseRingFromPosList(
        parsePosListNumbers(pl.textContent || ''),
        dim,
        localSrs,
        origin,
      );
      if (!parsed) return;
      outRailways.push({
        id: `${id}-${pIdx}`,
        name,
        points: parsed.ring,
        isPolygon: true,
        width: 6,
        elevationOffset: 0.45,
      });
    });
  });

  // 4. Water bodies (`wtr:WaterBody`)
  const waterNodes = getElementsByLocalName(doc, 'WaterBody');
  waterNodes.forEach((wb, idx) => {
    const id = wb.getAttribute('gml:id') || `${fileName}-wtr-${idx}`;
    const name = getFirstText(wb, ['name']);
    const posLists = getElementsByLocalName(wb, 'posList');
    posLists.forEach((pl, pIdx) => {
      const dim = Number(pl.getAttribute('srsDimension') || '3');
      const localSrs = normalizeEpsgCode(pl.getAttribute('srsName')) || docSrs;
      if (localSrs) detectedCrsSet.add(localSrs);
      const parsed = parseRingFromPosList(
        parsePosListNumbers(pl.textContent || ''),
        dim,
        localSrs,
        origin,
      );
      if (!parsed || parsed.ring.length < 3) return;
      outWater.push({
        id: `${id}-${pIdx}`,
        name,
        ring: parsed.ring,
      });
    });
  });
}

function parseGeoJsonObject(
  json: Record<string, unknown>,
  fileName: string,
  origin: LatLon,
  outBuildings: BuildingFootprint[],
  outRoads: RoadFeature[],
  outRailways: RailwayFeature[],
  outWater: WaterFeature[],
  outRoute: Point2D[],
  warnings: string[],
  detectedCrsSet: Set<string>,
): void {
  const crsObj = json.crs as { properties?: { name?: string } } | undefined;
  const epsg = normalizeEpsgCode(crsObj?.properties?.name) || 'EPSG:4326';
  detectedCrsSet.add(epsg);

  // Detect CityJSON format
  if (json.type === 'CityJSON' && Array.isArray(json.vertices) && json.CityObjects) {
    const transform = (json.transform as { scale?: number[]; translate?: number[] }) || {};
    const sc = transform.scale || [1, 1, 1];
    const tr = transform.translate || [0, 0, 0];
    const verts = (json.vertices as number[][]).map((v) => [
      v[0] * sc[0] + tr[0],
      v[1] * sc[1] + tr[1],
      (v[2] ?? 0) * sc[2] + tr[2],
    ]);
    const refSys = (json.metadata as { referenceSystem?: string } | undefined)?.referenceSystem;
    const cjEpsg = normalizeEpsgCode(refSys) || 'EPSG:6677';
    detectedCrsSet.add(cjEpsg);

    const objs = json.CityObjects as Record<string, Record<string, unknown>>;
    Object.entries(objs).forEach(([id, obj]) => {
      const objType = String(obj.type || '');
      const geoms = (obj.geometry as Array<{ boundaries?: unknown }> | undefined) || [];
      const attrs = (obj.attributes as Record<string, unknown>) || {};
      let minZ = Infinity;
      let maxZ = -Infinity;
      let bestRing: Point2D[] | null = null;

      const allFaces3D: Point3D[][] = [];
      const visitRing = (indices: unknown) => {
        if (!Array.isArray(indices) || typeof indices[0] !== 'number') return;
        const pts2: Point2D[] = [];
        const pts3: Point3D[] = [];
        let ringZSum = 0;
        for (const vi of indices as number[]) {
          const v = verts[vi];
          if (!v) continue;
          const ll = toLatLon(v[0], v[1], cjEpsg, v[2]);
          const loc = latLonToLocal(ll.lat, ll.lon, origin);
          pts2.push(loc);
          pts3.push({ x: loc.x, y: v[2], z: loc.z });
          if (v[2] < minZ) minZ = v[2];
          if (v[2] > maxZ) maxZ = v[2];
          ringZSum += v[2];
        }
        if (pts3.length >= 3) allFaces3D.push(pts3);
        const simplified = simplifyClosedRing(pts2);
        if (simplified.length >= 3 && (!bestRing || ringZSum / indices.length <= minZ + 1.5)) {
          bestRing = simplified;
        }
      };

      const walk = (node: unknown) => {
        if (!Array.isArray(node) || node.length === 0) return;
        if (typeof node[0] === 'number') {
          visitRing(node);
        } else {
          for (const child of node) walk(child);
        }
      };

      for (const g of geoms) walk(g.boundaries);
      if (!bestRing) return;

      const hAttr = Number(attrs.measuredHeight ?? attrs.height ?? NaN);
      const height =
        Number.isFinite(hAttr) && hAttr > 0.5
          ? hAttr
          : Number.isFinite(maxZ - minZ) && maxZ - minZ > 1.2
          ? maxZ - minZ
          : 7.5;

      if (objType.includes('Building')) {
        let solidPositions: Float32Array | undefined;
        if (allFaces3D.length >= 4 && Number.isFinite(minZ)) {
          const tris: number[] = [];
          for (const f of allFaces3D) triangulate3DPolygon(f, tris, minZ);
          if (tris.length >= 9) solidPositions = new Float32Array(tris);
        }
        const centroid = polygonCentroid(bestRing);
        outBuildings.push({
          id,
          name: typeof attrs.name === 'string' ? attrs.name : undefined,
          role: classifyBuildingRole(
            typeof attrs.name === 'string' ? attrs.name : undefined,
            typeof attrs.usage === 'string' ? attrs.usage : undefined,
            height,
            centroid,
          ),
          ring: bestRing,
          height,
          baseAlt: Number.isFinite(minZ) ? minZ : undefined,
          solidPositions,
          lodLevel: solidPositions ? 'lod2' : 'lod0',
        });
      } else if (objType.includes('Road')) {
        outRoads.push({
          id,
          points: bestRing,
          isPolygon: true,
          width: 8,
          tier: 'secondary',
        });
      } else if (objType.includes('Railway')) {
        outRailways.push({
          id,
          points: bestRing,
          isPolygon: true,
          width: 6,
          elevationOffset: 0.45,
        });
      } else if (objType.includes('Water')) {
        outWater.push({ id, ring: bestRing });
      }
    });
    return;
  }

  const features: Array<Record<string, unknown>> =
    json.type === 'FeatureCollection' && Array.isArray(json.features)
      ? (json.features as Array<Record<string, unknown>>)
      : json.type === 'Feature'
      ? [json]
      : [];

  if (features.length === 0) {
    warnings.push(`${fileName}: 有効なGeoJSONフィーチャが見つかりませんでした`);
    return;
  }

  const lowerName = fileName.toLowerCase();

  features.forEach((f, idx) => {
    const geom = f.geometry as { type?: string; coordinates?: unknown } | undefined;
    if (!geom || !geom.type || !geom.coordinates) return;
    const props = (f.properties as Record<string, unknown>) || {};
    const id = String(f.id ?? props.id ?? props['gml:id'] ?? `${fileName}-${idx}`);
    const name = typeof props.name === 'string' ? props.name : undefined;

    const toPts = (coords: number[][]): Point2D[] =>
      coords.map((c) => {
        const ll = toLatLon(c[0], c[1], epsg, c[2]);
        return latLonToLocal(ll.lat, ll.lon, origin);
      });

    const isRouteFile = /route|path|walk|経路|ルート/i.test(lowerName) || props.type === 'route';
    const isRail =
      Boolean(props.railway) ||
      /rail|train|線|鉄道|tran:railway/i.test(
        `${lowerName} ${props.type ?? ''} ${props.category ?? ''}`,
      );
    const isRoad =
      Boolean(props.highway) ||
      /road|street|道路|tran:road/i.test(`${lowerName} ${props.type ?? ''} ${props.category ?? ''}`);
    const isWater =
      Boolean(props.waterway) ||
      props.natural === 'water' ||
      /water|river|川|水/i.test(`${lowerName} ${props.type ?? ''}`);

    if (geom.type === 'LineString' || geom.type === 'MultiLineString') {
      const lines =
        geom.type === 'LineString'
          ? [geom.coordinates as number[][]]
          : (geom.coordinates as number[][][]);
      lines.forEach((line, lIdx) => {
        const pts = toPts(line);
        if (pts.length < 2) return;
        if (isRouteFile) {
          outRoute.push(...pts);
        } else if (isRail) {
          outRailways.push({
            id: `${id}-l${lIdx}`,
            name,
            points: pts,
            width: 5.2,
            elevationOffset: Number(props.bridge ? 5.5 : 0.45),
          });
        } else {
          outRoads.push({
            id: `${id}-l${lIdx}`,
            name,
            points: pts,
            isPolygon: false,
            width: props.highway === 'primary' || props.highway === 'trunk' ? 14 : 7.5,
            tier:
              props.highway === 'primary' || props.highway === 'trunk' ? 'primary' : 'secondary',
          });
        }
      });
    } else if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
      const polys =
        geom.type === 'Polygon'
          ? [geom.coordinates as number[][][]]
          : (geom.coordinates as number[][][][]);
      polys.forEach((poly, pIdx) => {
        if (!poly[0]) return;
        const ring = simplifyClosedRing(toPts(poly[0]));
        if (ring.length < 3) return;
        if (isWater) {
          outWater.push({ id: `${id}-w${pIdx}`, name, ring });
        } else if (isRail) {
          outRailways.push({
            id: `${id}-p${pIdx}`,
            name,
            points: ring,
            isPolygon: true,
            width: 6,
            elevationOffset: 0.45,
          });
        } else if (isRoad) {
          outRoads.push({
            id: `${id}-p${pIdx}`,
            name,
            points: ring,
            isPolygon: true,
            width: 8,
            tier: 'secondary',
          });
        } else {
          const rawH = Number(
            props.measuredHeight ??
              props['bldg:measuredHeight'] ??
              props.height ??
              (Number(props.levels ?? props['building:levels']) || 0) * 3.2,
          );
          const height = Number.isFinite(rawH) && rawH > 0.8 ? rawH : 7.5;
          const centroid = polygonCentroid(ring);
          outBuildings.push({
            id: `${id}-p${pIdx}`,
            name,
            role: classifyBuildingRole(
              name,
              typeof props.usage === 'string'
                ? props.usage
                : typeof props.building === 'string'
                ? props.building
                : undefined,
              height,
              centroid,
            ),
            ring,
            height,
            lodLevel: 'lod0',
          });
        }
      });
    }
  });
}

function parseGpxOrKmlRoute(text: string, origin: LatLon, outRoute: Point2D[]): void {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const trkpts = getElementsByLocalName(doc, 'trkpt');
  if (trkpts.length > 0) {
    trkpts.forEach((pt) => {
      const lat = Number(pt.getAttribute('lat'));
      const lon = Number(pt.getAttribute('lon'));
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        outRoute.push(latLonToLocal(lat, lon, origin));
      }
    });
    return;
  }
  const coords = getElementsByLocalName(doc, 'coordinates');
  coords.forEach((node) => {
    const tokens = (node.textContent || '').trim().split(/\s+/);
    for (const tok of tokens) {
      const [lonStr, latStr] = tok.split(',');
      const lon = Number(lonStr);
      const lat = Number(latStr);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        outRoute.push(latLonToLocal(lat, lon, origin));
      }
    }
  });
}

function computeBounds(
  buildings: BuildingFootprint[],
  roads: RoadFeature[],
  railways: RailwayFeature[],
  waterBodies: WaterFeature[],
  routePoints: Point2D[],
) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const expand = (p: Point2D) => {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  };
  buildings.forEach((b) => b.ring.forEach(expand));
  roads.forEach((r) => r.points.forEach(expand));
  railways.forEach((r) => r.points.forEach(expand));
  waterBodies.forEach((w) => w.ring.forEach(expand));
  routePoints.forEach(expand);

  if (!Number.isFinite(minX)) {
    return { minX: -900, maxX: 900, minZ: -550, maxZ: 550 };
  }
  const padX = 120;
  const padZ = 120;
  return {
    minX: Math.max(-1800, minX - padX),
    maxX: Math.min(1800, maxX + padX),
    minZ: Math.max(-1400, minZ - padZ),
    maxZ: Math.min(1400, maxZ + padZ),
  };
}

/**
 * Main entry point to parse one or more user-uploaded or Google Drive-fetched PLATEAU / GIS / map / route files.
 */
export async function parseUploadedGeoFiles(
  files: FileList | File[],
  baseDataset: CityDataset,
): Promise<{ dataset: CityDataset; summary: DatasetParseSummary }> {
  const fileArray = Array.from(files);
  const fileNames: string[] = [];
  const warnings: string[] = [];
  const detectedCrsSet = new Set<string>();

  const buildings: BuildingFootprint[] = [];
  const roads: RoadFeature[] = [];
  const railways: RailwayFeature[] = [];
  const waterBodies: WaterFeature[] = [];
  const terrainCoords: number[] = [];
  const routePoints: Point2D[] = [];
  let customMapImageUrl: string | undefined;

  const handleTextFile = (name: string, text: string) => {
    fileNames.push(name);
    const lower = name.toLowerCase();
    if (lower.endsWith('.gml') || lower.endsWith('.xml')) {
      parseCityGmlText(
        text,
        name,
        baseDataset.origin,
        buildings,
        roads,
        railways,
        waterBodies,
        terrainCoords,
        warnings,
        detectedCrsSet,
      );
    } else if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        parseGeoJsonObject(
          parsed,
          name,
          baseDataset.origin,
          buildings,
          roads,
          railways,
          waterBodies,
          routePoints,
          warnings,
          detectedCrsSet,
        );
      } catch {
        warnings.push(`${name}: JSONの読み込みに失敗しました`);
      }
    } else if (lower.endsWith('.gpx') || lower.endsWith('.kml')) {
      parseGpxOrKmlRoute(text, baseDataset.origin, routePoints);
    }
  };

  const handleZipArchive = async (zipSource: Blob | ArrayBuffer, zipName: string) => {
    try {
      const zip = await JSZip.loadAsync(zipSource);
      const entries = Object.values(zip.files).filter((entry) => !entry.dir);
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (
          lower.includes('/codelists/') ||
          lower.includes('/metadata/') ||
          lower.includes('/schemas/') ||
          lower.includes('__macosx/')
        ) {
          continue;
        }
        if (lower.endsWith('.zip')) {
          const nested = await entry.async('arraybuffer');
          await handleZipArchive(nested, entry.name.split('/').pop() || entry.name);
        } else if (/\.(png|jpe?g|webp)$/i.test(lower) && !customMapImageUrl) {
          const blob = await entry.async('blob');
          customMapImageUrl = URL.createObjectURL(blob);
          fileNames.push(entry.name.split('/').pop() || entry.name);
        } else if (
          lower.endsWith('.gml') ||
          lower.endsWith('.xml') ||
          lower.endsWith('.geojson') ||
          lower.endsWith('.json') ||
          lower.endsWith('.gpx') ||
          lower.endsWith('.kml')
        ) {
          const text = await entry.async('string');
          handleTextFile(entry.name.split('/').pop() || entry.name, text);
        }
      }
    } catch {
      warnings.push(`${zipName}: ZIPの解凍に失敗しました`);
    }
  };

  for (const file of fileArray) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      await handleZipArchive(file, file.name);
    } else if (/\.(png|jpe?g|webp)$/i.test(lower)) {
      if (!customMapImageUrl) {
        customMapImageUrl = URL.createObjectURL(file);
        fileNames.push(file.name);
      }
    } else {
      const text = await file.text();
      handleTextFile(file.name, text);
    }
  }

  // Focus very large municipal datasets cleanly around the Sengendai -> Koshigaya Kita corridor
  let clippedBuildings = buildings;
  if (buildings.length > 4200) {
    const within = buildings.filter((b) => {
      const c = polygonCentroid(b.ring);
      return Math.hypot(c.x, c.z) < 1550;
    });
    if (within.length >= 120) {
      clippedBuildings = within;
      warnings.push(`広域データのため経路周辺1.5km圏の ${within.length} 棟を抽出しました`);
    } else {
      clippedBuildings = buildings.slice(0, 4200);
    }
  }

  const lod2Buildings = clippedBuildings.filter(
    (b) => b.lodLevel === 'lod2' && b.solidPositions,
  ).length;

  const finalBuildings = clippedBuildings.length > 0 ? clippedBuildings : baseDataset.buildings;
  const finalRoads = roads.length > 0 ? roads : baseDataset.roads;
  const finalRailways = railways.length > 0 ? railways : baseDataset.railways;
  const finalWater = waterBodies.length > 0 ? waterBodies : baseDataset.waterBodies;
  const finalRoute = routePoints.length >= 2 ? routePoints : baseDataset.routePoints;

  const bounds = computeBounds(finalBuildings, finalRoads, finalRailways, finalWater, finalRoute);
  const startPt = finalRoute[0];
  const endPt = finalRoute[finalRoute.length - 1];
  const midPt = finalRoute[Math.floor(finalRoute.length / 2)];

  const waypoints: RouteWaypoint[] =
    routePoints.length >= 2
      ? [
          {
            id: 'start',
            label: 'せんげん台駅 東口',
            sublabel: 'Route Start',
            x: startPt.x,
            z: startPt.z,
            accent: 'cyan',
          },
          {
            id: 'mid',
            label: '国道4号 交差点',
            sublabel: 'Midpoint',
            x: midPt.x,
            z: midPt.z,
            accent: 'slate',
          },
          {
            id: 'end',
            label: '越谷北高等学校',
            sublabel: 'Destination',
            x: endPt.x,
            z: endPt.z,
            accent: 'amber',
          },
        ]
      : baseDataset.waypoints;

  const detectedCrs = Array.from(detectedCrsSet).join(', ') || 'EPSG:6697 (自動推定)';

  return {
    dataset: {
      id: `plateau-${Date.now()}`,
      sourceLabel: fileNames.length === 1 ? fileNames[0] : `読込データ (${fileNames.length}ファイル)`,
      isDefault: false,
      origin: baseDataset.origin,
      detectedCrs,
      buildings: finalBuildings,
      roads: finalRoads,
      railways: finalRailways,
      waterBodies: finalWater,
      terrainPoints: terrainCoords.length >= 18 ? new Float32Array(terrainCoords) : undefined,
      customMapImageUrl,
      routePoints: finalRoute,
      waypoints,
      bounds,
    },
    summary: {
      fileNames,
      detectedCrs,
      buildings: buildings.length,
      lod2Buildings,
      roads: roads.length,
      railways: railways.length,
      waterBodies: waterBodies.length,
      terrainSamples: Math.floor(terrainCoords.length / 3),
      hasCustomMap: Boolean(customMapImageUrl),
      routePoints: routePoints.length,
      warnings,
    },
  };
}
