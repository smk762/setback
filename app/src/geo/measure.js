// The measure tool: length of a line, area and perimeter of a polygon. Taken on the MGA2020 grid of the zone
// under the shape's centre, the same grid the checks use, so a measured figure agrees with a finding.
import * as turf from '@turf/turf';
import { measureCrsForBbox, reproject } from './crs.js';
import { area, paths } from './planar.js';

const pathLength = (path) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

/**
 * Measure a GeoJSON LineString or Polygon Feature (longitude/latitude).
 * Returns { kind: 'line', lengthM, crs } or { kind: 'area', areaM2, perimeterM, crs }, or null for anything else.
 */
export function measureShape(feature) {
  const type = feature?.geometry?.type;
  if (type !== 'LineString' && type !== 'Polygon') return null;
  const grid = measureCrsForBbox(turf.bbox(feature));
  const { geometry } = reproject(feature, grid.forward);
  const edges = paths(geometry).reduce((sum, p) => sum + pathLength(p), 0);
  const crs = { code: grid.code, name: grid.name };
  return type === 'LineString' ? { kind: 'line', lengthM: edges, crs } : { kind: 'area', areaM2: area(geometry), perimeterM: edges, crs };
}

const metres = (m) => (m >= 10_000 ? `${(m / 1000).toLocaleString('en', { maximumFractionDigits: 2 })} km` : `${Math.round(m).toLocaleString('en')} m`);

/** The label for a measurement: "1,155 m", or "12,000 m² (1.2 ha) · perimeter 440 m". */
export function measureText(m) {
  if (!m) return '';
  if (m.kind === 'line') return metres(m.lengthM);
  const ha = m.areaM2 / 10_000;
  const areaText = ha >= 1 ? `${ha.toLocaleString('en', { maximumFractionDigits: 2 })} ha` : `${Math.round(m.areaM2).toLocaleString('en')} m²`;
  return `${areaText} · perimeter ${metres(m.perimeterM)}`;
}
