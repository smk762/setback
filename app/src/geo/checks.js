// Spatial checks: jobs (GeoJSON Features + time window) against constraint layers and each other.
// Deterministic, no LLM. Distances in metres and areas in m², measured on the MGA2020 grid of the job's zone
// (see crs.js). Layers are indexed in longitude/latitude; only candidates near the job are projected.
import * as turf from '@turf/turf';
import Flatbush from 'flatbush';
import { measureCrsForBbox, reproject } from './crs.js';
import * as planar from './planar.js';

const M_PER_DEG = 111_195; // mean metres per degree of latitude; used only to pad index searches
const RULE_ORDER = { block: 0, warn: 1, info: 2 };

const isPolygonal = (f) => /Polygon$/.test(f.geometry.type);
const isLinear = (f) => /LineString$/.test(f.geometry.type);

/** Grow a [w,s,e,n] bbox by `m` metres (approximate, for index prefiltering only). */
export function expandBbox([w, s, e, n], m) {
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

/** The grid a job (Feature or FeatureCollection, lon/lat) is measured on: { code, name }. */
export function measureCrsOf(geojson) {
  const { code, name } = measureCrsForBbox(turf.bbox(geojson));
  return { code, name };
}

/** Shortest distance in metres between two lon/lat features, measured on the grid; 0 if they intersect. */
export function distanceM(a, b, crs = measureCrsForBbox(turf.bbox(a))) {
  return gridDistance(reproject(a, crs.forward), reproject(b, crs.forward));
}

/** Length (m) of a lon/lat linear feature lying inside a polygonal one, measured on the grid. */
export function lengthInsideM(line, poly, crs = measureCrsForBbox(turf.bbox(line))) {
  return planar.lengthInside(reproject(line, crs.forward).geometry, reproject(poly, crs.forward));
}

// The functions below take features already projected to the grid. turf's predicates and its polygon
// clipping are plane geometry, so they are exact on grid coordinates; turf's own measures are not used.
const gridDistance = (a, b) => (turf.booleanIntersects(a, b) ? 0 : planar.separation(a.geometry, b.geometry));

function overlapMeasure(job, f) {
  if (isPolygonal(job) && isPolygonal(f)) {
    const inter = turf.intersect(turf.featureCollection([job, f]));
    return { overlapM2: inter ? Math.round(planar.area(inter.geometry)) : 0 };
  }
  if (isPolygonal(job) && isLinear(f)) return { lengthInsideM: Math.round(planar.lengthInside(f.geometry, job)) };
  // The job is the line: the length is of the job, inside the feature. `lengthOf` says so; without it the length is
  // of the feature, inside the job area (and findings saved before the field existed read that way).
  if (isLinear(job) && isPolygonal(f)) return { lengthInsideM: Math.round(planar.lengthInside(job.geometry, f)), lengthOf: 'job' };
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
  const crs = measureCrsForBbox(jb);
  const gridJob = reproject(job, crs.forward);
  for (const { layer, search } of indexedLayers) {
    const buf = layer.bufferM ?? 0;
    // The index is in degrees, so the search box is padded a little past the setback; exact tests follow.
    const candidates = search(expandBbox(jb, buf * 1.01 + 1));
    if (layer.consult || layer.restricted) {
      // Consult and restricted layers answer yes or no only: the finding names no feature and carries no
      // measurement, so nothing about what lies inside the layer can be read back from it.
      const met = candidates.some((i) => {
        const gridFeature = reproject(layer.features[i], crs.forward);
        return turf.booleanIntersects(gridJob, gridFeature) || (buf > 0 && planar.separation(gridJob.geometry, gridFeature.geometry) <= buf);
      });
      if (met) findings.push({ kind: 'consult', distanceM: 0, layerId: layer.id, layerName: layer.name, rule: layer.rule ?? 'warn', advice: layer.advice });
      continue;
    }
    for (const i of candidates) {
      const f = layer.features[i];
      const gridFeature = reproject(f, crs.forward);
      const base = {
        layerId: layer.id,
        layerName: layer.name,
        rule: layer.rule ?? 'warn',
        featureName: featureName(layer, f, i),
      };
      if (turf.booleanIntersects(gridJob, gridFeature)) {
        findings.push({ kind: 'intersects', distanceM: 0, ...base, ...overlapMeasure(gridJob, gridFeature) });
      } else if (buf > 0) {
        const d = planar.separation(gridJob.geometry, gridFeature.geometry);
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
    const ab = turf.bbox(a.geometry);
    const crs = measureCrsForBbox(ab);
    const [w, s, e, n] = expandBbox(ab, clashM * 1.01 + 1);
    for (const k of idx.search(w, s, e, n)) {
      if (k <= i) continue;
      const b = jobs[k];
      if (!overlaps(a, b)) continue;
      const d = distanceM(a.geometry, b.geometry, crs);
      if (d <= clashM) out.push({ a: a.id, b: b.id, distanceM: Math.round(d * 10) / 10 });
    }
  });
  return out;
}

/** Plain-language one-liner for a finding. */
export function describe(f) {
  if (f.kind === 'consult') return f.advice ?? 'Consult before works. Details of this layer are restricted.';
  if (f.kind === 'intersects') {
    if (f.overlapM2 > 0) return `${f.overlapM2.toLocaleString('en')} m² inside ${f.featureName}`;
    if (f.overlapM2 === 0) return `Touches the edge of ${f.featureName} (overlap under 1 m²)`;
    if (f.lengthInsideM === 0) return `Touches the edge of ${f.featureName} (under 1 m inside)`;
    if (f.lengthInsideM != null) {
      const m = f.lengthInsideM.toLocaleString('en');
      return f.lengthOf === 'job' ? `${m} m of the job inside ${f.featureName}` : `${m} m of ${f.featureName} inside the job area`;
    }
    return `Touches ${f.featureName}`;
  }
  return `${f.distanceM} m from ${f.featureName} (setback ${f.bufferM} m)`;
}
