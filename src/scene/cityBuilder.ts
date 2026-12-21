import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  AlignmentSettings,
  BuildingFootprint,
  BuildingRole,
  CityDataset,
  ElevationGrid,
  Point2D,
} from '../types/geo';
import {
  type ScanUniformSet,
  createBuildingEdgeScanMaterial,
  createBuildingScanMaterial,
  createRouteBeamMaterial,
  createSurfaceLinearScanMaterial,
  createTerrainScanMaterial,
} from './scanShader';

export interface BuiltCityScene {
  root: THREE.Group;
  terrainGroup: THREE.Group;
  railGroup: THREE.Group;
  roadGroup: THREE.Group;
  buildingGroup: THREE.Group;
  routeGroup: THREE.Group;
  accentGroup: THREE.Group;
  dispose: () => void;
}

function roleToFloat(role: BuildingRole): number {
  if (role === 'school') return 3;
  if (role === 'station') return 2;
  if (role === 'commercial') return 1;
  return 0;
}

/**
 * Sample terrain Y height with vertical exaggeration applied.
 */
function sampleTerrainY(
  grid: ElevationGrid,
  x: number,
  z: number,
  alignment: AlignmentSettings,
): number {
  if (!alignment.useGsiElevation) return 0;
  return grid.sample(x, z) * alignment.terrainExaggeration;
}

/** Build subdivided terrain mesh precisely aligned with ElevationGrid bounds & heights. */
function buildTerrainMesh(
  grid: ElevationGrid,
  alignment: AlignmentSettings,
  uniforms: ScanUniformSet,
): THREE.Mesh {
  const width = grid.maxX - grid.minX;
  const depth = grid.maxZ - grid.minZ;
  const segX = Math.max(24, Math.min(128, grid.cols - 1));
  const segZ = Math.max(24, Math.min(96, grid.rows - 1));

  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);
  const centerX = (grid.minX + grid.maxX) * 0.5;
  const centerZ = (grid.minZ + grid.maxZ) * 0.5;
  geo.translate(centerX, 0, centerZ);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, sampleTerrainY(grid, x, z, alignment));
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mat = createTerrainScanMaterial(uniforms);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'gsi-terrain';
  return mesh;
}

/** Densify a polyline so ribbons hug terrain relief smoothly. */
function densifyPolyline(points: Point2D[], step = 12): Point2D[] {
  if (points.length < 2) return points;
  const out: Point2D[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
      });
    }
  }
  return out;
}

/**
 * Build a ribbon geometry along a polyline draped over terrain elevation.
 * Writes `aProgress` (0..1) and `aAcross` (-1..1) for surface-hugging scan shaders.
 */
function buildDrapedRibbonGeometry(
  rawPoints: Point2D[],
  width: number,
  grid: ElevationGrid,
  alignment: AlignmentSettings,
  yOffset: number,
  progressFn: (x: number, z: number, localT: number) => number,
): THREE.BufferGeometry | null {
  const pts = densifyPolyline(rawPoints, 10);
  if (pts.length < 2) return null;

  const hw = width * 0.5;
  const positions: number[] = [];
  const progresses: number[] = [];
  const acrosses: number[] = [];
  const indices: number[] = [];

  let totalLen = 0;
  const cumLen = [0];
  for (let i = 1; i < pts.length; i++) {
    totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    cumLen.push(totalLen);
  }
  if (totalLen < 0.5) return null;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len;
    const nz = tx / len;

    const lx = p.x - nx * hw;
    const lz = p.z - nz * hw;
    const rx = p.x + nx * hw;
    const rz = p.z + nz * hw;

    const ly = sampleTerrainY(grid, lx, lz, alignment) + yOffset;
    const ry = sampleTerrainY(grid, rx, rz, alignment) + yOffset;

    positions.push(lx, ly, lz, rx, ry, rz);

    const prog = progressFn(p.x, p.z, cumLen[i] / totalLen);
    progresses.push(prog, prog);
    acrosses.push(-1, 1);

    if (i < pts.length - 1) {
      const base = i * 2;
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aProgress', new THREE.Float32BufferAttribute(progresses, 1));
  geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(acrosses, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build a flat polygon draped over terrain (for PLATEAU `tran:Road` / `tran:Railway` polygons).
 */
function buildDrapedPolygonGeometry(
  ring: Point2D[],
  grid: ElevationGrid,
  alignment: AlignmentSettings,
  yOffset: number,
  progressFn: (x: number, z: number) => number,
): THREE.BufferGeometry | null {
  if (ring.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(ring[0].x, -ring[0].z);
  for (let i = 1; i < ring.length; i++) {
    shape.lineTo(ring[i].x, -ring[i].z);
  }
  shape.closePath();

  let geo: THREE.BufferGeometry;
  try {
    geo = new THREE.ShapeGeometry(shape);
  } catch {
    return null;
  }
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const progresses = new Float32Array(pos.count);
  const acrosses = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, sampleTerrainY(grid, x, z, alignment) + yOffset);
    progresses[i] = progressFn(x, z);
    acrosses[i] = 0.0;
  }

  geo.setAttribute('aProgress', new THREE.BufferAttribute(progresses, 1));
  geo.setAttribute('aAcross', new THREE.BufferAttribute(acrosses, 1));
  if (geo.attributes.uv) geo.deleteAttribute('uv');
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  nonIndexed.computeVertexNormals();
  return nonIndexed;
}

/** Build merged extruded geometry + matching wireframe edges with surface-hugging scan attributes. */
function buildBuildingsGroup(
  buildings: BuildingFootprint[],
  stationPt: Point2D,
  schoolPt: Point2D,
  grid: ElevationGrid,
  alignment: AlignmentSettings,
  uniforms: ScanUniformSet,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'plateau-buildings';

  const solidParts: THREE.BufferGeometry[] = [];
  const edgeParts: THREE.BufferGeometry[] = [];

  // Route corridor vector for staggered wave sweep from Station -> School
  const rx = schoolPt.x - stationPt.x;
  const rz = schoolPt.z - stationPt.z;
  const rLenSq = rx * rx + rz * rz || 1;

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (b.ring.length < 3) continue;

    // Centroid for grounding and scan trigger timing
    let cx = 0;
    let cz = 0;
    for (const p of b.ring) {
      cx += p.x;
      cz += p.z;
    }
    cx /= b.ring.length;
    cz /= b.ring.length;

    const groundY = sampleTerrainY(grid, cx, cz, alignment);
    const h = Math.max(2.2, b.height * alignment.heightScale);

    let nonIdx: THREE.BufferGeometry;
    if (b.solidPositions && b.solidPositions.length >= 9) {
      // Exact PLATEAU LOD2 / LOD1 3D structure (preserves roof slopes, canopies, overhangs, stepped wings)
      const scaledPos = new Float32Array(b.solidPositions.length);
      for (let v = 0; v < b.solidPositions.length; v += 3) {
        scaledPos[v] = b.solidPositions[v];
        scaledPos[v + 1] = groundY + Math.max(0, b.solidPositions[v + 1]) * alignment.heightScale;
        scaledPos[v + 2] = b.solidPositions[v + 2];
      }
      nonIdx = new THREE.BufferGeometry();
      nonIdx.setAttribute('position', new THREE.BufferAttribute(scaledPos, 3));
      nonIdx.computeVertexNormals();
    } else {
      // Build Shape in XY plane (X = local x, Y = -local z) so rotateX(-PI/2) maps cleanly back to +X/+Z/+Y
      const shape = new THREE.Shape();
      shape.moveTo(b.ring[0].x - cx, -(b.ring[0].z - cz));
      for (let k = 1; k < b.ring.length; k++) {
        shape.lineTo(b.ring[k].x - cx, -(b.ring[k].z - cz));
      }
      shape.closePath();

      if (b.holes && b.holes.length > 0) {
        for (const hole of b.holes) {
          if (hole.length < 3) continue;
          const hp = new THREE.Path();
          hp.moveTo(hole[0].x - cx, -(hole[0].z - cz));
          for (let k = 1; k < hole.length; k++) {
            hp.lineTo(hole[k].x - cx, -(hole[k].z - cz));
          }
          hp.closePath();
          shape.holes.push(hp);
        }
      }

      let extrude: THREE.BufferGeometry;
      try {
        extrude = new THREE.ExtrudeGeometry(shape, {
          depth: h,
          bevelEnabled: false,
          curveSegments: 1,
        });
      } catch {
        continue;
      }

      // Rotate so extrusion depth runs upward along +Y, then place bottom flush on terrain groundY
      extrude.rotateX(-Math.PI / 2);
      extrude.translate(cx, groundY, cz);
      nonIdx = extrude.index ? extrude.toNonIndexed() : extrude;
      if (nonIdx !== extrude) extrude.dispose();
      if (nonIdx.attributes.uv) nonIdx.deleteAttribute('uv');
      nonIdx.computeVertexNormals();
    }

    // Compute normalized projection along station->school axis + lateral delay
    const along = THREE.MathUtils.clamp(((cx - stationPt.x) * rx + (cz - stationPt.z) * rz) / rLenSq, -0.1, 1.15);
    const projX = stationPt.x + rx * along;
    const projZ = stationPt.z + rz * along;
    const lateralDist = Math.hypot(cx - projX, cz - projZ);

    let buildStart = THREE.MathUtils.clamp(along * 0.56 + Math.min(lateralDist / 900, 0.2), 0.0, 0.72);
    if (b.role === 'station') buildStart = Math.min(buildStart, 0.04);
    if (b.role === 'school') buildStart = Math.max(0.56, Math.min(buildStart, 0.66));

    const roleVal = roleToFloat(b.role);

    const stampAttributes = (geo: THREE.BufferGeometry) => {
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const localH = new Float32Array(pos.count);
      const starts = new Float32Array(pos.count);
      const roles = new Float32Array(pos.count);
      for (let v = 0; v < pos.count; v++) {
        localH[v] = THREE.MathUtils.clamp((pos.getY(v) - groundY) / h, 0, 1);
        starts[v] = buildStart;
        roles[v] = roleVal;
      }
      geo.setAttribute('aLocalHeight', new THREE.BufferAttribute(localH, 1));
      geo.setAttribute('aBuildStart', new THREE.BufferAttribute(starts, 1));
      geo.setAttribute('aRole', new THREE.BufferAttribute(roles, 1));
    };

    stampAttributes(nonIdx);
    solidParts.push(nonIdx);

    // Matching CAD edge skeleton (skip edge extraction on ultra-tiny sheds to keep GPU lean)
    try {
      const edges = new THREE.EdgesGeometry(nonIdx, 26);
      if (edges.attributes.position && edges.attributes.position.count > 0) {
        stampAttributes(edges);
        edgeParts.push(edges);
      } else {
        edges.dispose();
      }
    } catch {
      // ignore degenerate polygons
    }
  }

  if (solidParts.length > 0) {
    const mergedSolids = mergeGeometries(solidParts, false);
    solidParts.forEach((g) => g.dispose());
    if (mergedSolids) {
      mergedSolids.computeBoundingSphere();
      const mesh = new THREE.Mesh(mergedSolids, createBuildingScanMaterial(uniforms));
      mesh.renderOrder = 2;
      group.add(mesh);
    }
  }

  if (edgeParts.length > 0) {
    const mergedEdges = mergeGeometries(edgeParts, false);
    edgeParts.forEach((g) => g.dispose());
    if (mergedEdges) {
      mergedEdges.computeBoundingSphere();
      const lines = new THREE.LineSegments(mergedEdges, createBuildingEdgeScanMaterial(uniforms));
      lines.renderOrder = 3;
      group.add(lines);
    }
  }

  return group;
}

/**
 * Adds composite multi-part architectural details for hero landmarks & route waypoints:
 * - Overhead Tobu Skytree Line catenary gantries (InstancedMesh)
 * - Koshigaya Kita HS athletics field oval & swimming pool blueprint
 * - Sengendai Station canopy ribs & Route waypoint beacons
 */
function buildAccentDetails(
  dataset: CityDataset,
  grid: ElevationGrid,
  alignment: AlignmentSettings,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'hero-accents';

  // 1. Catenary portals along railway centerline (if default rail or polyline rail exists)
  const centerRail = dataset.railways[1] || dataset.railways[0];
  if (centerRail && centerRail.points.length >= 2 && !centerRail.isPolygon) {
    const pts = centerRail.points;
    const poleGeo = new THREE.BoxGeometry(0.45, 7.6, 0.45);
    const beamGeo = new THREE.BoxGeometry(21.5, 0.35, 0.35);
    const portalMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.85,
      transparent: true,
      opacity: 0.55,
    });

    const portalPositions: Array<{ x: number; y: number; z: number; rotY: number }> = [];
    for (let i = 1; i < pts.length - 1; i += 2) {
      const a = pts[i - 1];
      const b = pts[i + 1];
      const rotY = Math.atan2(b.x - a.x, b.z - a.z);
      portalPositions.push({
        x: pts[i].x,
        y: sampleTerrainY(grid, pts[i].x, pts[i].z, alignment),
        z: pts[i].z,
        rotY,
      });
    }

    if (portalPositions.length > 0) {
      const beamInst = new THREE.InstancedMesh(beamGeo, portalMat, portalPositions.length);
      const poleLInst = new THREE.InstancedMesh(poleGeo, portalMat, portalPositions.length);
      const poleRInst = new THREE.InstancedMesh(poleGeo, portalMat, portalPositions.length);
      const dummy = new THREE.Object3D();

      portalPositions.forEach((p, idx) => {
        const perpX = Math.cos(p.rotY) * 10.6;
        const perpZ = -Math.sin(p.rotY) * 10.6;

        dummy.position.set(p.x, p.y + 7.2, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.updateMatrix();
        beamInst.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(p.x - perpX, p.y + 3.8, p.z - perpZ);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.updateMatrix();
        poleLInst.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(p.x + perpX, p.y + 3.8, p.z + perpZ);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.updateMatrix();
        poleRInst.setMatrixAt(idx, dummy.matrix);
      });
      beamInst.instanceMatrix.needsUpdate = true;
      poleLInst.instanceMatrix.needsUpdate = true;
      poleRInst.instanceMatrix.needsUpdate = true;
      beamInst.computeBoundingSphere();
      poleLInst.computeBoundingSphere();
      poleRInst.computeBoundingSphere();
      group.add(beamInst, poleLInst, poleRInst);
    }
  }

  // 2. Real Koshigaya Kita HS campus boundary (from PLATEAU luse class 214) or subtle oval fallback
  if (dataset.schoolGrounds && dataset.schoolGrounds.length > 0) {
    dataset.schoolGrounds.forEach((ring) => {
      if (ring.length < 3) return;
      const pts = [...ring, ring[0]].map(
        (p) => new THREE.Vector3(p.x, sampleTerrainY(grid, p.x, p.z, alignment) + 0.45, p.z),
      );
      group.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.58 }),
        ),
      );
    });
  } else {
    const schoolWp = dataset.waypoints[dataset.waypoints.length - 1];
    if (schoolWp) {
      const gx = schoolWp.x + 12;
      const gz = schoolWp.z + 82;
      const gy = sampleTerrainY(grid, gx, gz, alignment) + 0.45;
      const ovalPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        ovalPts.push(new THREE.Vector3(gx + Math.cos(a) * 66, gy, gz + Math.sin(a) * 40));
      }
      group.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(ovalPts),
          new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.45 }),
        ),
      );
    }
  }

  // 3. Waypoint anchor rings & delicate vertical briefing beacons
  dataset.waypoints.forEach((wp) => {
    const wy = sampleTerrainY(grid, wp.x, wp.z, alignment);
    const color =
      wp.accent === 'amber' ? 0xf59e0b : wp.accent === 'cyan' ? 0x22d3ee : 0x94a3b8;
    const height = wp.accent === 'slate' ? 38 : 68;

    const ringGeo = new THREE.RingGeometry(wp.accent === 'slate' ? 12 : 20, wp.accent === 'slate' ? 14 : 23, 40);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.position.set(wp.x, wy + 0.6, wp.z);
    group.add(ring);

    const mastGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(wp.x, wy + 0.6, wp.z),
      new THREE.Vector3(wp.x, wy + height, wp.z),
    ]);
    const mast = new THREE.Line(
      mastGeo,
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.58 }),
    );
    group.add(mast);

    const tip = new THREE.Mesh(
      new THREE.OctahedronGeometry(wp.accent === 'slate' ? 2.4 : 3.6, 0),
      new THREE.MeshBasicMaterial({ color }),
    );
    tip.position.set(wp.x, wy + height, wp.z);
    group.add(tip);
  });

  return group;
}

/**
 * Constructs the entire aligned 3D city briefing scene from dataset + GSI elevation grid.
 */
export function buildCityScene(
  dataset: CityDataset,
  grid: ElevationGrid,
  alignment: AlignmentSettings,
  uniforms: ScanUniformSet,
): BuiltCityScene {
  const root = new THREE.Group();
  root.name = 'briefing-city-root';

  const stationWp = dataset.waypoints[0] ?? { x: -560, z: 100 };
  const schoolWp = dataset.waypoints[dataset.waypoints.length - 1] ?? { x: 580, z: -90 };

  // Update shader landmark anchors
  uniforms.uStationPos.value.set(stationWp.x, sampleTerrainY(grid, stationWp.x, stationWp.z, alignment), stationWp.z);
  uniforms.uSchoolPos.value.set(schoolWp.x, sampleTerrainY(grid, schoolWp.x, schoolWp.z, alignment), schoolWp.z);

  // 1. Terrain Mesh
  const terrainGroup = new THREE.Group();
  const terrainMesh = buildTerrainMesh(grid, alignment, uniforms);
  terrainGroup.add(terrainMesh);
  root.add(terrainGroup);

  // Apply user coordinate alignment offsets strictly to vector/PLATEAU layers
  // so user can fine-tune registration against GSI terrain & map imagery live.
  const alignedLayerRoot = new THREE.Group();
  alignedLayerRoot.name = 'plateau-aligned-layers';
  alignedLayerRoot.position.set(alignment.offsetX, alignment.offsetY, alignment.offsetZ);
  alignedLayerRoot.rotation.y = THREE.MathUtils.degToRad(alignment.rotationDeg);
  root.add(alignedLayerRoot);

  // 2. Railways (Phase 1 Scan: radiates North & South along track surface through Sengendai Station)
  const railGroup = new THREE.Group();
  railGroup.name = 'railways';
  const railTrackGeos: THREE.BufferGeometry[] = [];
  const railBedGeos: THREE.BufferGeometry[] = [];
  dataset.railways.forEach((rail) => {
    const progressFn = (x: number, z: number) =>
      THREE.MathUtils.clamp(Math.hypot(x - stationWp.x, z - stationWp.z) / 560, 0, 1);
    if (rail.isPolygon) {
      const geo = buildDrapedPolygonGeometry(rail.points, grid, alignment, rail.elevationOffset + 0.14, progressFn);
      if (geo) railBedGeos.push(geo);
    } else {
      const geo = buildDrapedRibbonGeometry(rail.points, rail.width, grid, alignment, rail.elevationOffset + 0.28, progressFn);
      if (geo) railTrackGeos.push(geo);
    }
  });
  if (railBedGeos.length > 0) {
    const mergedBed = mergeGeometries(railBedGeos, false);
    railBedGeos.forEach((g) => g.dispose());
    if (mergedBed) {
      mergedBed.computeBoundingSphere();
      const bedMesh = new THREE.Mesh(
        mergedBed,
        createSurfaceLinearScanMaterial(uniforms, {
          kind: 'road',
          progressUniform: uniforms.uRailProgress,
          baseColor: 0x071a28,
          edgeColor: 0x0ea5e9,
          scanColor: 0x22d3ee,
          opacity: 0.72,
        }),
      );
      bedMesh.renderOrder = 0;
      railGroup.add(bedMesh);
    }
  }
  if (railTrackGeos.length > 0) {
    const mergedRail = mergeGeometries(railTrackGeos, false);
    railTrackGeos.forEach((g) => g.dispose());
    if (mergedRail) {
      mergedRail.computeBoundingSphere();
      const railMesh = new THREE.Mesh(
        mergedRail,
        createSurfaceLinearScanMaterial(uniforms, {
          kind: 'rail',
          progressUniform: uniforms.uRailProgress,
          baseColor: 0x0b1f30,
          edgeColor: 0x67e8f9,
          scanColor: 0x22d3ee,
          opacity: 0.96,
        }),
      );
      railMesh.renderOrder = 1;
      railGroup.add(railMesh);
    }
  }
  alignedLayerRoot.add(railGroup);

  // 3. Roads (Phase 2 Scan: propagates along streets outward from Station East Exit to School)
  const roadGroup = new THREE.Group();
  roadGroup.name = 'roads';
  const roadPrimaryGeos: THREE.BufferGeometry[] = [];
  const roadSecondaryGeos: THREE.BufferGeometry[] = [];

  const maxRoadDist = Math.max(900, Math.hypot(schoolWp.x - stationWp.x, schoolWp.z - stationWp.z) * 1.15);
  dataset.roads.forEach((road) => {
    const progressFn = (x: number, z: number) =>
      THREE.MathUtils.clamp(Math.hypot(x - stationWp.x, z - stationWp.z) / maxRoadDist, 0, 1);
    const geo = road.isPolygon
      ? buildDrapedPolygonGeometry(road.points, grid, alignment, 0.2, progressFn)
      : buildDrapedRibbonGeometry(road.points, road.width, grid, alignment, 0.22, progressFn);
    if (!geo) return;
    if (road.tier === 'primary') roadPrimaryGeos.push(geo);
    else roadSecondaryGeos.push(geo);
  });

  if (roadSecondaryGeos.length > 0) {
    const mergedSec = mergeGeometries(roadSecondaryGeos, false);
    roadSecondaryGeos.forEach((g) => g.dispose());
    if (mergedSec) {
      const m = new THREE.Mesh(
        mergedSec,
        createSurfaceLinearScanMaterial(uniforms, {
          kind: 'road',
          progressUniform: uniforms.uRoadProgress,
          baseColor: 0x111a29,
          edgeColor: 0x38bdf8,
          scanColor: 0x38bdf8,
          opacity: 0.88,
        }),
      );
      m.renderOrder = 1;
      roadGroup.add(m);
    }
  }

  if (roadPrimaryGeos.length > 0) {
    const mergedPri = mergeGeometries(roadPrimaryGeos, false);
    roadPrimaryGeos.forEach((g) => g.dispose());
    if (mergedPri) {
      const m = new THREE.Mesh(
        mergedPri,
        createSurfaceLinearScanMaterial(uniforms, {
          kind: 'road',
          progressUniform: uniforms.uRoadProgress,
          baseColor: 0x162235,
          edgeColor: 0x7dd3fc,
          scanColor: 0xfbbf24,
          opacity: 0.94,
        }),
      );
      m.renderOrder = 1;
      roadGroup.add(m);
    }
  }
  alignedLayerRoot.add(roadGroup);

  // 3.5. Water bodies (from PLATEAU `wtr:WaterBody` or GeoJSON water polygons)
  if (dataset.waterBodies && dataset.waterBodies.length > 0) {
    const waterGeos: THREE.BufferGeometry[] = [];
    dataset.waterBodies.forEach((wb) => {
      const geo = buildDrapedPolygonGeometry(
        wb.ring,
        grid,
        alignment,
        0.12,
        (x, z) => THREE.MathUtils.clamp(Math.hypot(x - stationWp.x, z - stationWp.z) / maxRoadDist, 0, 1),
      );
      if (geo) waterGeos.push(geo);
    });
    if (waterGeos.length > 0) {
      const mergedWater = mergeGeometries(waterGeos, false);
      waterGeos.forEach((g) => g.dispose());
      if (mergedWater) {
        const wMesh = new THREE.Mesh(
          mergedWater,
          createSurfaceLinearScanMaterial(uniforms, {
            kind: 'road',
            progressUniform: uniforms.uTerrainProgress,
            baseColor: 0x062038,
            edgeColor: 0x0ea5e9,
            scanColor: 0x38bdf8,
            opacity: 0.78,
          }),
        );
        wMesh.renderOrder = 0;
        alignedLayerRoot.add(wMesh);
      }
    }
  }

  // 4. Buildings (Phase 3 Scan: footprint trace -> climbing surface-hugging facade scan -> solid lock)
  const buildingGroup = buildBuildingsGroup(
    dataset.buildings,
    stationWp,
    schoolWp,
    grid,
    alignment,
    uniforms,
  );
  alignedLayerRoot.add(buildingGroup);

  // 5. Primary Route Energy Ribbon (Phase 4 Scan: Station East Exit -> Koshigaya Kita HS)
  const routeGroup = new THREE.Group();
  routeGroup.name = 'briefing-route-beam';
  if (dataset.routePoints.length >= 2) {
    const routeGeo = buildDrapedRibbonGeometry(
      dataset.routePoints,
      9.2,
      grid,
      alignment,
      0.72,
      (_x, _z, localT) => localT,
    );
    if (routeGeo) {
      const routeMesh = new THREE.Mesh(routeGeo, createRouteBeamMaterial(uniforms));
      routeMesh.renderOrder = 5;
      routeGroup.add(routeMesh);
    }

    // Fine elevated route guide arc hovering slightly higher
    const arcPts: THREE.Vector3[] = [];
    const denseRoute = densifyPolyline(dataset.routePoints, 18);
    denseRoute.forEach((p, idx) => {
      const t = idx / Math.max(1, denseRoute.length - 1);
      const lift = 1.6 + Math.sin(t * Math.PI) * 5.2;
      arcPts.push(new THREE.Vector3(p.x, sampleTerrainY(grid, p.x, p.z, alignment) + lift, p.z));
    });
    const arcLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(arcPts),
      new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.4 }),
    );
    routeGroup.add(arcLine);
  }
  alignedLayerRoot.add(routeGroup);

  // 6. Hero landmark composite accents & waypoint beacons
  const accentGroup = buildAccentDetails(dataset, grid, alignment);
  alignedLayerRoot.add(accentGroup);

  const dispose = () => {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine || (obj as THREE.LineSegments).isLineSegments) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material?.dispose();
        }
      }
    });
  };

  return {
    root,
    terrainGroup,
    railGroup,
    roadGroup,
    buildingGroup,
    routeGroup,
    accentGroup,
    dispose,
  };
}
