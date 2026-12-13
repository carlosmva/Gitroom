/**
 * Pixel world map for the home-page planet: a half-degree land mask, plus hand-drawn Michigan and
 * Great Lakes outlines so the mitten keeps a crisp shoreline at that coarse resolution.
 * Rings are [longitude, latitude] in degrees.
 */

import { LAND_RUNS } from './world-land';

type LonLat = readonly [number, number];

interface Ring {
  readonly points: readonly LonLat[];
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

export const MapRegion = { Water: 0, Land: 1, Michigan: 2 } as const;
export type MapRegion = (typeof MapRegion)[keyof typeof MapRegion];

const CELL_DEGREES = 0.5;
const COLS = 360 / CELL_DEGREES;
const ROWS = 180 / CELL_DEGREES;
let landMask: Uint8Array | null = null;

const MICHIGAN = [
  // Lower Peninsula: the mitten
  ring([
    [-86.82, 41.76], [-86.62, 42.2], [-86.28, 42.7], [-86.21, 43.2], [-86.45, 43.65],
    [-86.53, 44.05], [-86.26, 44.69], [-86.05, 44.9], [-85.62, 45.21], [-85.27, 45.32],
    [-85.1, 45.77], [-84.75, 45.78], [-84.47, 45.65], [-83.82, 45.42], [-83.47, 45.33],
    [-83.43, 45.06], [-83.29, 44.66], [-83.44, 44.25], [-83.96, 43.85], [-83.85, 43.65],
    [-83.45, 43.73], [-83.27, 43.94], [-82.95, 44.07], [-82.65, 43.85], [-82.54, 43.43],
    [-82.43, 42.98], [-82.5, 42.72], [-82.8, 42.6], [-82.88, 42.45], [-83.05, 42.33],
    [-83.15, 42.05], [-83.4, 41.92], [-83.45, 41.73], [-84.8, 41.7],
  ]),
  // Upper Peninsula
  ring([
    [-87.6, 45.1], [-87.85, 45.4], [-88.1, 45.8], [-88.6, 46.0], [-89.5, 46.2],
    [-90.4, 46.57], [-89.9, 46.8], [-89.0, 46.85], [-88.4, 47.25], [-87.85, 47.45],
    [-88.15, 46.95], [-87.4, 46.5], [-86.6, 46.45], [-85.9, 46.7], [-84.95, 46.75],
    [-84.65, 46.45], [-84.35, 46.5], [-84.1, 46.25], [-83.6, 46.05], [-84.6, 45.95],
    [-84.73, 45.87], [-85.5, 46.1], [-86.3, 45.9], [-86.75, 45.65], [-87.05, 45.75],
  ]),
];

const GREAT_LAKES = [
  // Superior
  ring([
    [-92.1, 46.75], [-90.8, 46.95], [-90.4, 46.57], [-89.9, 46.8], [-89.0, 46.85],
    [-88.4, 47.25], [-87.85, 47.45], [-88.15, 46.95], [-87.4, 46.5], [-86.6, 46.45],
    [-85.9, 46.7], [-84.95, 46.75], [-84.65, 46.45], [-84.5, 46.6], [-84.8, 47.6],
    [-85.9, 47.95], [-86.6, 48.75], [-88.2, 48.95], [-89.3, 48.4], [-89.6, 48.0],
    [-90.5, 47.65], [-91.5, 47.2],
  ]),
  // Michigan
  ring([
    [-87.53, 41.7], [-87.0, 41.62], [-86.82, 41.76], [-86.62, 42.2], [-86.28, 42.7],
    [-86.21, 43.2], [-86.45, 43.65], [-86.53, 44.05], [-86.26, 44.69], [-86.05, 44.9],
    [-85.62, 45.21], [-85.27, 45.32], [-85.1, 45.77], [-84.75, 45.8], [-85.5, 46.1],
    [-86.3, 45.9], [-86.75, 45.65], [-87.05, 45.75], [-87.6, 45.1], [-87.95, 44.6],
    [-87.6, 44.75], [-87.05, 45.25], [-87.3, 44.8], [-87.55, 44.3], [-87.7, 43.75],
    [-87.9, 43.05], [-87.8, 42.4],
  ]),
  // Huron
  ring([
    [-84.75, 45.8], [-84.47, 45.65], [-83.82, 45.42], [-83.47, 45.33], [-83.43, 45.06],
    [-83.29, 44.66], [-83.44, 44.25], [-83.96, 43.85], [-83.85, 43.65], [-83.45, 43.73],
    [-83.27, 43.94], [-82.95, 44.07], [-82.65, 43.85], [-82.54, 43.43], [-82.43, 42.98],
    [-82.1, 43.3], [-81.7, 43.9], [-81.7, 44.6], [-81.3, 45.25], [-82.3, 45.9],
    [-83.6, 46.0], [-84.6, 45.92],
  ]),
  // Erie
  ring([
    [-83.45, 41.73], [-83.15, 42.05], [-82.5, 42.0], [-81.5, 42.6], [-80.0, 42.65],
    [-78.9, 42.9], [-79.8, 42.2], [-81.7, 41.5], [-82.7, 41.45],
  ]),
  // Ontario
  ring([
    [-79.1, 43.25], [-78.0, 43.37], [-76.5, 43.45], [-76.2, 43.9], [-76.3, 44.2],
    [-77.5, 44.0], [-79.4, 43.65], [-79.8, 43.25],
  ]),
];

/**
 * Classifies a point on Earth. Michigan wins over the lake outlines so the mitten's shoreline
 * stays crisp; any longitude is accepted and wrapped.
 */
export function mapRegionAt(lon: number, lat: number): MapRegion {
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (MICHIGAN.some((part) => inside(part, lon, lat))) return MapRegion.Michigan;
  if (GREAT_LAKES.some((lake) => inside(lake, lon, lat))) return MapRegion.Water;
  landMask ??= decodeLand();
  const row = Math.min(ROWS - 1, Math.max(0, Math.floor((90 - lat) / CELL_DEGREES)));
  const col = Math.min(COLS - 1, Math.floor((lon + 180) / CELL_DEGREES));
  return landMask[row * COLS + col] ? MapRegion.Land : MapRegion.Water;
}

function decodeLand(): Uint8Array {
  const bytes = Uint8Array.from(atob(LAND_RUNS), (char) => char.charCodeAt(0));
  const mask = new Uint8Array(COLS * ROWS);
  let offset = 0;
  for (let row = 0; row < ROWS; row++) {
    let col = 0;
    let land = 0;
    while (col < COLS) {
      let run = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = bytes[offset++];
        run |= (byte & 127) << shift;
        shift += 7;
      } while (byte & 128);
      mask.fill(land, row * COLS + col, row * COLS + col + run);
      col += run;
      land ^= 1;
    }
  }
  return mask;
}

function ring(points: readonly LonLat[]): Ring {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [lon, lat] of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return { points, west, east, south, north };
}

/** Even-odd point-in-polygon test. */
function inside(candidate: Ring, lon: number, lat: number): boolean {
  if (lon < candidate.west || lon > candidate.east || lat < candidate.south || lat > candidate.north) {
    return false;
  }
  const points = candidate.points;
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
