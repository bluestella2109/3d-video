export type BuildingRole = 'general' | 'station' | 'school' | 'commercial';

export type BasemapMode = 'dark' | 'pale' | 'photo' | 'custom';

export type CameraMode = 'auto' | 'free' | 'station' | 'overview' | 'school';

export type BriefingPhaseId = 'terrain' | 'rail' | 'road' | 'building' | 'route';

export interface LatLon {
  lat: number;
  lon: number;
  alt?: number;
}

export interface Point2D {
  x: number;
  z: number;
}

export interface BuildingFootprint {
  id: string;
  name?: string;
  role: BuildingRole;
  /** Outer ring in local scene meters (+X East, +Z South) */
  ring: Point2D[];
  /** Optional interior courtyard holes in local scene meters */
  holes?: Point2D[][];
  /** Building height above ground in meters */
  height: number;
  /** Optional explicit ground elevation from PLATEAU if preferred */
  baseAlt?: number;
  /** Optional usage/class code from PLATEAU */
  usage?: string;
  /** Original centroid in lat/lon for CRS re-centering */
  centroidLatLon?: LatLon;
  /**
   * Optional exact 3D triangle positions (x, y_above_base, z) extracted from
   * PLATEAU LOD2 / LOD1 solids (WallSurface, RoofSurface, gabled/hipped roofs, canopies).
   * When present, cityBuilder renders the exact 3D structure instead of flat footprint extrusion.
   */
  solidPositions?: Float32Array;
  lodLevel?: 'lod0' | 'lod1' | 'lod2';
}

export interface RoadFeature {
  id: string;
  name?: string;
  /** Centerline points or polygon outline in local scene meters */
  points: Point2D[];
  /** True if points represent a closed polygon from CityGML/GeoJSON */
  isPolygon: boolean;
  /** Approximate road width in meters when rendering as centerline ribbon */
  width: number;
  /** Hierarchy: 'primary' (Route 4 / main approach), 'secondary', 'local' */
  tier: 'primary' | 'secondary' | 'local';
}

export interface RailwayFeature {
  id: string;
  name?: string;
  points: Point2D[];
  isPolygon?: boolean;
  width: number;
  /** Elevated viaduct height above ground in meters (0 = at-grade) */
  elevationOffset: number;
}

export interface WaterFeature {
  id: string;
  name?: string;
  ring: Point2D[];
}

export interface RouteWaypoint {
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  z: number;
  accent: 'cyan' | 'amber' | 'slate';
}

export interface CityDataset {
  id: string;
  sourceLabel: string;
  isDefault: boolean;
  origin: LatLon;
  detectedCrs?: string;
  buildings: BuildingFootprint[];
  roads: RoadFeature[];
  railways: RailwayFeature[];
  waterBodies: WaterFeature[];
  /** Optional real school campus ground polygons from PLATEAU land use (class 214) */
  schoolGrounds?: Point2D[][];
  /** Optional PLATEAU TIN terrain vertices (x, absAlt, z triples) to fuse with GSI DEM5A */
  terrainPoints?: Float32Array;
  /** Optional map image file uploaded alongside vector data */
  customMapImageUrl?: string;
  routePoints: Point2D[];
  waypoints: RouteWaypoint[];
  bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
}

export interface ElevationGrid {
  source: 'gsi-dem5a' | 'gsi-dem10b' | 'plateau-dem' | 'fallback';
  zoom: number;
  /** World extent covered by the grid in local scene meters */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cols: number;
  rows: number;
  /** Absolute elevation values in meters (row-major, top=minZ north to bottom=maxZ south) */
  heights: Float32Array;
  baseElevation: number;
  minElevation: number;
  maxElevation: number;
  tileCount: number;
  /** Sample relative Y height (meters above baseElevation) at scene coordinate (x, z) */
  sample: (x: number, z: number) => number;
  /** Sample absolute elevation above sea level (meters) at scene coordinate (x, z) */
  sampleAbsolute: (x: number, z: number) => number;
}

export interface AlignmentSettings {
  offsetX: number;
  offsetZ: number;
  offsetY: number;
  rotationDeg: number;
  heightScale: number;
  terrainExaggeration: number;
  useGsiElevation: boolean;
  basemapMode: BasemapMode;
  showWireframeEdges: boolean;
  showLabels: boolean;
}

export interface BriefingTelemetry {
  progress: number;
  elapsedSec: number;
  durationSec: number;
  phase: BriefingPhaseId;
  phaseLabel: string;
  cutName: string;
  buildingCount: number;
  roadCount: number;
  railCount: number;
  routeDistanceM: number;
}

export interface ProjectedLabel {
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  visible: boolean;
  accent: 'cyan' | 'amber' | 'slate';
  elevationM?: number;
}

export interface DatasetParseSummary {
  fileNames: string[];
  detectedCrs: string;
  buildings: number;
  lod2Buildings: number;
  roads: number;
  railways: number;
  waterBodies: number;
  terrainSamples: number;
  hasCustomMap: boolean;
  routePoints: number;
  warnings: string[];
}
