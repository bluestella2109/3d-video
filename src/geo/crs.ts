import proj4 from 'proj4';
import type { LatLon, Point2D } from '../types/geo';

// Canonical origin: midpoint between Sengendai Station (35.935934, 139.774550)
// and Koshigaya Kita High School (35.937619, 139.787607).
export const SENGENDAI_STATION: LatLon = {
  lat: 35.935934,
  lon: 139.77455,
};

export const KOSHIGAYA_KITA_HS: LatLon = {
  lat: 35.937619,
  lon: 139.787607,
};

export const DEFAULT_ORIGIN: LatLon = {
  lat: 35.93678,
  lon: 139.78108,
};

// Register Japanese geodetic reference systems commonly found in PLATEAU CityGML / GIS data.
const JGD_DEFS: Record<string, string> = {
  'EPSG:4326': '+proj=longlat +datum=WGS84 +no_defs',
  'EPSG:6668': '+proj=longlat +ellps=GRS80 +no_defs',
  'EPSG:6697': '+proj=longlat +ellps=GRS80 +no_defs',
  'EPSG:4612': '+proj=longlat +ellps=GRS80 +no_defs',
  'EPSG:3857':
    '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  // Japan Plane Rectangular CS (JGD2011) - Zone IX covers Saitama / Tokyo / Chiba / Koshigaya
  'EPSG:6675':
    '+proj=tmerc +lat_0=36 +lon_0=137.1666666666667 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  'EPSG:6676':
    '+proj=tmerc +lat_0=36 +lon_0=138.5 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  'EPSG:6677':
    '+proj=tmerc +lat_0=36 +lon_0=139.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  'EPSG:6678':
    '+proj=tmerc +lat_0=40 +lon_0=140.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  // JGD2000 Plane Rectangular Zone IX
  'EPSG:2451':
    '+proj=tmerc +lat_0=36 +lon_0=139.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  'EPSG:2450':
    '+proj=tmerc +lat_0=36 +lon_0=138.5 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
  // UTM Zone 54N (common in exported GIS bundles covering Kanto)
  'EPSG:32654': '+proj=utm +zone=54 +datum=WGS84 +units=m +no_defs',
  'EPSG:6691': '+proj=utm +zone=54 +ellps=GRS80 +units=m +no_defs',
};

let defsRegistered = false;
export function ensureProjDefs(): void {
  if (defsRegistered) return;
  for (const [code, def] of Object.entries(JGD_DEFS)) {
    try {
      proj4.defs(code, def);
    } catch {
      // ignore duplicate registrations
    }
  }
  defsRegistered = true;
}

/** Extract normalized EPSG code from a GML srsName or CRS URN string. */
export function normalizeEpsgCode(srsName?: string | null): string | undefined {
  if (!srsName) return undefined;
  const s = srsName.trim().toUpperCase();
  const match = s.match(/(?:EPSG[:/]+|CRS[:/]+)(\d{4,5})/);
  if (match) return `EPSG:${match[1]}`;
  if (s.includes('CRS84') || s.includes('WGS84')) return 'EPSG:4326';
  if (s.includes('JGD2011')) return 'EPSG:6668';
  return undefined;
}

/** Convert any supported CRS coordinate pair into WGS84 / JGD2011 (lat, lon). */
export function toLatLon(
  c1: number,
  c2: number,
  epsgHint?: string,
  alt?: number,
): LatLon {
  ensureProjDefs();
  const code = epsgHint && JGD_DEFS[epsgHint] ? epsgHint : undefined;

  if (code && code !== 'EPSG:4326' && code !== 'EPSG:6668' && code !== 'EPSG:6697' && code !== 'EPSG:4612') {
    const [lon, lat] = proj4(code, 'EPSG:4326', [c1, c2]);
    return { lat, lon, alt };
  }

  // Geographic degrees: Japan sits roughly lat 20..46, lon 122..154.
  // PLATEAU CityGML (EPSG:6697 / 6668) uses (lat, lon) order, while GeoJSON uses (lon, lat).
  if (c1 >= 20 && c1 <= 46 && c2 >= 122 && c2 <= 154) {
    return { lat: c1, lon: c2, alt };
  }
  if (c2 >= 20 && c2 <= 46 && c1 >= 122 && c1 <= 154) {
    return { lat: c2, lon: c1, alt };
  }

  // Fallback for Plane Rectangular Zone IX meters (Koshigaya is around X=-5000..-8000, Y=-6000..-8000)
  if (Math.abs(c1) < 200000 && Math.abs(c2) < 200000) {
    const [lon, lat] = proj4('EPSG:6677', 'EPSG:4326', [c1, c2]);
    return { lat, lon, alt };
  }

  // Fallback for Web Mercator EPSG:3857
  if (Math.abs(c1) > 10000000 && Math.abs(c2) > 2000000) {
    const [lon, lat] = proj4('EPSG:3857', 'EPSG:4326', [c1, c2]);
    return { lat, lon, alt };
  }

  return { lat: c2, lon: c1, alt };
}

/**
 * Local tangent-plane metric factors around the origin latitude.
 * Uses WGS84 ellipsoidal arc lengths so east-west and north-south distances match real meters.
 */
export function getMetersPerDegree(originLat: number): {
  metersPerLat: number;
  metersPerLon: number;
} {
  const rad = (originLat * Math.PI) / 180;
  const metersPerLat =
    111132.92 -
    559.82 * Math.cos(2 * rad) +
    1.175 * Math.cos(4 * rad) -
    0.0023 * Math.cos(6 * rad);
  const metersPerLon =
    111412.84 * Math.cos(rad) -
    93.5 * Math.cos(3 * rad) +
    0.118 * Math.cos(5 * rad);
  return { metersPerLat, metersPerLon };
}

/**
 * Project WGS84/JGD2011 (lat, lon) into Three.js local scene coordinates (meters).
 * Convention: +X = East, +Z = South (so North is -Z, standard right-handed map frame).
 */
export function latLonToLocal(
  lat: number,
  lon: number,
  origin: LatLon = DEFAULT_ORIGIN,
): Point2D {
  const { metersPerLat, metersPerLon } = getMetersPerDegree(origin.lat);
  return {
    x: (lon - origin.lon) * metersPerLon,
    z: -(lat - origin.lat) * metersPerLat,
  };
}

/** Inverse conversion from local scene meters back to WGS84 (lat, lon). */
export function localToLatLon(
  x: number,
  z: number,
  origin: LatLon = DEFAULT_ORIGIN,
): LatLon {
  const { metersPerLat, metersPerLon } = getMetersPerDegree(origin.lat);
  return {
    lat: origin.lat - z / metersPerLat,
    lon: origin.lon + x / metersPerLon,
  };
}

/** Compute Web Mercator XYZ tile indices for a lat/lon at zoom level z. */
export function latLonToTileXY(
  lat: number,
  lon: number,
  zoom: number,
): { x: number; y: number } {
  const n = 2 ** zoom;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  );
  return { x, y };
}

/** Compute NW corner lat/lon of a Web Mercator tile. */
export function tileXYToLatLon(
  x: number,
  y: number,
  zoom: number,
): { lat: number; lon: number } {
  const n = 2 ** zoom;
  const lon = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

/** Compute cumulative polyline length in meters. */
export function polylineLength(points: Point2D[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  }
  return total;
}
