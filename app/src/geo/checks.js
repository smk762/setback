// Spatial checks: jobs (GeoJSON Features + time window) against constraint layers and each other.
// Deterministic, no LLM. Distances in metres, areas in m², via turf (spherical earth).
import * as turf from '@turf/turf';
import Flatbush from 'flatbush';

const M_PER_DEG = 111_195; // turf's earth radius (6371008.8 m) × π/180
const RULE_ORDER = { block: 0, warn: 1, info: 2 };

const isPolygonal = (f) => /Polygon$/.test(f.geometry.type);
const isLinear = (f) => /LineString$/.test(f.geometry.type);
const isPoint = (f) => /Point$/.test(f.geometry.type);

/** Grow a [w,s,e,n] bbox by `m` metres (approximate, for index prefiltering only). */
export function expandBbox([w, s, e, n], m) {
  if (!m) return [w, s, e, n];
  const dLat = m / M_PER_DEG;
  const cos = Math.max(Math.cos((((s + n) / 2) * Math.PI) / 180), 0.01);
  const dLon = m / (M_PER_DEG * cos);
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

/** Index a layer's features by bbox. Layer: { id, name, rule, bufferM, features: Feature[] } */
export function indexLayer(layer) {
  const feats = layer.features ?? [];
  if (!feats.length) return { layer, search: () => [] };
  const idx = new Flatbush(feats.length);
  for (const f of feats) {
    const [w, s, e, n] = turf.bbox(f);
    idx.add(w, s, e, n);
  }
  idx.finish();
  return { layer, search: ([w, s, e, n]) => idx.search(w, s, e, n) };
}

/** Edges of a geometry as LineString features ([] for points). */
function edges(f) {
  if (isPoint(f)) return [];
  if (isLinear(f)) return turf.flatten(f).features;
  const lines = turf.polygonToLine(f);
  const out = lines.type === 'FeatureCollection' ? lines.features : [lines];
  return out.flatMap((l) => turf.flatten(l).features);
}

function minVertexToEdges(from, to) {
  const pts = turf.coordAll(from);
  const toEdges = edges(to);
  let best = Infinity;
  if (!toEdges.length) {
    for (const q of turf.coordAll(to))
      for (const p of pts) best = Math.min(best, turf.distance(p, q, { units: 'meters' }));
    return best;
  }
  for (const p of pts)
    for (const line of toEdges)
      best = Math.min(best, turf.pointToLineDistance(p, line, { units: 'meters' }));
  return best;
}

/** Shortest distance in metres between two features; 0 if they intersect. */
export function distanceM(a, b) {
  if (turf.booleanIntersects(a, b)) return 0;
  // For disjoint geometries the minimum lies between a vertex of one and an edge of the other.
  return Math.min(minVertexToEdges(a, b), minVertexToEdges(b, a));
}

/** Length (m) of a linear feature lying inside a polygonal one. */
export function lengthInsideM(line, poly) {
  let total = 0;
  for (const part of turf.flatten(line).features) {
    const pieces = turf.lineSplit(part, poly).features;
    const segs = pieces.length ? pieces : [part];
    for (const seg of segs) {
      const mid = turf.along(seg, turf.length(seg) / 2);
      if (turf.booleanPointInPolygon(mid, poly)) total += turf.length(seg, { units: 'meters' });
    }
  }
  return total;
}

function overlapMeasure(job, f) {
  if (isPolygonal(job) && isPolygonal(f)) {
    const inter = turf.intersect(turf.featureCollection([job, f]));
    return { overlapM2: inter ? Math.round(turf.area(inter)) : 0 };
  }
  if (isPolygonal(job) && isLinear(f)) return { lengthInsideM: Math.round(lengthInsideM(f, job)) };
  if (isLinear(job) && isPolygonal(f)) return { lengthInsideM: Math.round(lengthInsideM(job, f)) };
  return {};
}

const featureName = (layer, f, i) => f.properties?.name ?? `${layer.name} #${i + 1}`;

/**
 * Check one job geometry against indexed constraint layers.
 * Returns findings sorted block → warn → info, then by distance.
 */
export function checkJob(job, indexedLayers) {
  const findings = [];
  const jb = turf.bbox(job);
  for (const { layer, search } of indexedLayers) {
    const buf = layer.bufferM ?? 0;
    for (const i of search(expandBbox(jb, buf))) {
      const f = layer.features[i];
      const base = {
        layerId: layer.id,
        layerName: layer.name,
        rule: layer.rule ?? 'warn',
        featureName: featureName(layer, f, i),
      };
      if (turf.booleanIntersects(job, f)) {
        findings.push({ kind: 'intersects', distanceM: 0, ...base, ...overlapMeasure(job, f) });
      } else if (buf > 0) {
        const d = distanceM(job, f);
        if (d <= buf) findings.push({ kind: 'setback', distanceM: Math.round(d * 10) / 10, bufferM: buf, ...base });
      }
    }
  }
  return findings.sort(byRuleThenDistance);
}

const byRuleThenDistance = (a, b) => RULE_ORDER[a.rule] - RULE_ORDER[b.rule] || a.distanceM - b.distanceM;

/**
 * Check a job made of several shapes (a FeatureCollection). Each part is checked on its own, so every
 * measurement belongs to one shape; when there is more than one part, findings carry `part` (1-based).
 */
export function checkJobParts(job, indexedLayers) {
  const parts = job.features ?? [];
  return parts
    .flatMap((part, i) => checkJob(part, indexedLayers).map((f) => (parts.length > 1 ? { ...f, part: i + 1 } : f)))
    .sort(byRuleThenDistance);
}

const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;

/**
 * Space-time clashes between jobs. Job: { id, geometry: Feature, start, end } (ISO date strings).
 * Two jobs clash when their windows overlap and they are within `clashM` metres (0 = touching).
 */
export function findClashes(jobs, { clashM = 0 } = {}) {
  if (jobs.length < 2) return [];
  const idx = new Flatbush(jobs.length);
  for (const j of jobs) {
    const [w, s, e, n] = turf.bbox(j.geometry);
    idx.add(w, s, e, n);
  }
  idx.finish();
  const out = [];
  jobs.forEach((a, i) => {
    const [w, s, e, n] = expandBbox(turf.bbox(a.geometry), clashM);
    for (const k of idx.search(w, s, e, n)) {
      if (k <= i) continue;
      const b = jobs[k];
      if (!overlaps(a, b)) continue;
      const d = distanceM(a.geometry, b.geometry);
      if (d <= clashM) out.push({ a: a.id, b: b.id, distanceM: Math.round(d * 10) / 10 });
    }
  });
  return out;
}

/** Plain-language one-liner for a finding. */
export function describe(f) {
  if (f.kind === 'intersects') {
    if (f.overlapM2 > 0) return `${f.overlapM2.toLocaleString('en')} m² inside ${f.featureName}`;
    if (f.overlapM2 === 0) return `Touches the edge of ${f.featureName} (overlap under 1 m²)`;
    if (f.lengthInsideM != null) return `${f.lengthInsideM.toLocaleString('en')} m of ${f.featureName} inside the job area`;
    return `Touches ${f.featureName}`;
  }
  return `${f.distanceM} m from ${f.featureName} (setback ${f.bufferM} m)`;
}
