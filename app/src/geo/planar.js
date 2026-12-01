// Plane geometry on projected coordinates (metres). Inputs are GeoJSON geometries already on the grid.
import * as turf from '@turf/turf';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Every coordinate sequence in a geometry that forms edges: line strings and polygon rings. */
export function paths(geometry) {
  const { type, coordinates: c } = geometry;
  if (type === 'LineString') return [c];
  if (type === 'MultiLineString' || type === 'Polygon') return c;
  if (type === 'MultiPolygon') return c.flat();
  return []; // points have no edges
}

const ringArea = (ring) => {
  let twice = 0;
  for (let i = 0; i < ring.length - 1; i++) twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.abs(twice) / 2;
};
const polygonArea = ([outer, ...holes]) => ringArea(outer) - holes.reduce((sum, h) => sum + ringArea(h), 0);

/** Area in m² of a Polygon or MultiPolygon (shoelace; holes subtracted). */
export function area(geometry) {
  if (geometry.type === 'Polygon') return polygonArea(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.reduce((sum, p) => sum + polygonArea(p), 0);
  return 0;
}

/** Distance from point p to segment a–b. */
export function pointToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function verticesToEdges(from, to) {
  const points = turf.coordAll(from);
  const edges = paths(to);
  let best = Infinity;
  if (!edges.length) {
    for (const q of turf.coordAll(to)) for (const p of points) best = Math.min(best, dist(p, q));
    return best;
  }
  for (const path of edges)
    for (let i = 0; i < path.length - 1; i++)
      for (const p of points) best = Math.min(best, pointToSegment(p, path[i], path[i + 1]));
  return best;
}

/**
 * Shortest distance between two disjoint geometries. For disjoint shapes the minimum always lies between
 * a vertex of one and an edge of the other, so both directions are tried.
 */
export const separation = (a, b) => Math.min(verticesToEdges(a, b), verticesToEdges(b, a));

/** Parameter t in [0, 1] along a–b where it crosses c–d, or null. */
function crossing(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const sx = d[0] - c[0], sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (denom === 0) return null; // parallel or collinear: no single crossing point
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denom;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** Length in metres of a linear geometry lying inside a polygonal feature. */
export function lengthInside(line, polygon) {
  const rings = paths(polygon.geometry);
  let total = 0;
  for (const path of paths(line))
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const cuts = [0, 1];
      for (const ring of rings)
        for (let k = 0; k < ring.length - 1; k++) {
          const t = crossing(a, b, ring[k], ring[k + 1]);
          if (t !== null) cuts.push(t);
        }
      cuts.sort((x, y) => x - y);
      const len = dist(a, b);
      for (let k = 0; k < cuts.length - 1; k++) {
        if (cuts[k + 1] === cuts[k]) continue;
        const m = (cuts[k] + cuts[k + 1]) / 2;
        const mid = [a[0] + m * (b[0] - a[0]), a[1] + m * (b[1] - a[1])];
        if (turf.booleanPointInPolygon(mid, polygon)) total += len * (cuts[k + 1] - cuts[k]);
      }
    }
  return total;
}
