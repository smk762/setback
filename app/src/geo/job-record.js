// The stored shape of a job, and the compact copy mirrored into a Jira issue entity property.
// Pure functions: no Forge imports, so they run in unit tests and in the browser.
import * as turf from '@turf/turf';

export const JOB_PROPERTY_KEY = 'geo-job';
export const JOB_CRS = 'EPSG:7844'; // GDA2020 geographic; GeoJSON longitude/latitude order
export const MAX_VERTICES = 5000;
// Jira caps an entity property value at 32,768 characters; stay under it with room for escaping.
export const PROPERTY_MAX_BYTES = 30_000;

const GEOMETRY_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);
const M_PER_DEG = 111_195;
const SIMPLIFY_STEPS_M = [0, 1, 2, 5, 10, 25, 50, 100];
const MAX_PROPERTY_FINDINGS = 20;

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Accept a GeoJSON Feature (or bare geometry) from an untrusted caller and return a clean Feature.
 * Throws an Error with a message fit to show the user.
 */
export function validateJobFeature(input) {
  const geometry = input?.type === 'Feature' ? input.geometry : input;
  if (!geometry || !GEOMETRY_TYPES.has(geometry.type) || !Array.isArray(geometry.coordinates)) {
    throw new Error('The job shape must be a point, line or polygon.');
  }
  let coords;
  try {
    coords = turf.coordAll(geometry);
  } catch {
    throw new Error('The job shape has malformed coordinates.');
  }
  if (!coords.length) throw new Error('The job shape has no coordinates.');
  if (coords.length > MAX_VERTICES) {
    throw new Error(`The job shape has ${coords.length} vertices; the limit is ${MAX_VERTICES}. Simplify it first.`);
  }
  for (const c of coords) {
    const [lon, lat] = c;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
      throw new Error('The job shape has coordinates outside longitude ±180 / latitude ±90.');
    }
  }
  return { type: 'Feature', properties: {}, geometry: { type: geometry.type, coordinates: geometry.coordinates } };
}

export const MAX_PARTS = 50;

/**
 * Accept a job from an untrusted caller: one Feature or geometry, or a FeatureCollection of parts.
 * Returns a clean FeatureCollection. The vertex limit applies to the whole job.
 */
export function validateJob(input) {
  const parts = input?.type === 'FeatureCollection' ? input.features : [input];
  if (!Array.isArray(parts) || !parts.length) throw new Error('The job has no shapes.');
  if (parts.length > MAX_PARTS) throw new Error(`The job has ${parts.length} shapes; the limit is ${MAX_PARTS}.`);
  const features = parts.map(validateJobFeature);
  const vertices = features.reduce((n, f) => n + turf.coordAll(f).length, 0);
  if (vertices > MAX_VERTICES) {
    throw new Error(`The job has ${vertices} vertices in total; the limit is ${MAX_VERTICES}. Simplify it first.`);
  }
  return { type: 'FeatureCollection', features };
}

/** Number of shapes in a stored job geometry (a FeatureCollection, or a single Feature from v1 records). */
export const partCount = (geometry) =>
  geometry?.type === 'FeatureCollection' ? (geometry.features?.length ?? 0) : geometry ? 1 : 0;

/**
 * 'blocked' if any block finding that has not been cleared, else 'warn' if any warn finding, else 'clear'.
 * A block cleared on evidence (see clearance.js) no longer holds the job.
 */
export function jobStatus(findings) {
  if (findings.some((f) => f.rule === 'block' && !f.cleared)) return 'blocked';
  if (findings.some((f) => f.rule === 'warn')) return 'warn';
  return 'clear';
}

const count = (findings, rule) => findings.filter((f) => f.rule === rule && !f.cleared).length;

const compactFinding = (f) => ({
  rule: f.rule,
  part: f.part,
  kind: f.kind,
  layerId: f.layerId,
  layerName: String(f.layerName ?? '').slice(0, 120),
  featureName: f.featureName == null ? undefined : String(f.featureName).slice(0, 120),
  distanceM: f.distanceM,
  bufferM: f.bufferM,
  overlapM2: f.overlapM2,
  lengthInsideM: f.lengthInsideM,
  lengthOf: f.lengthOf,
  advice: f.advice ? String(f.advice).slice(0, 400) : undefined,
  // Who cleared it (the account id; the name is looked up when shown), when, and on which photo.
  cleared: f.cleared ? { accountId: f.cleared.by?.accountId ?? f.cleared.accountId, ...(f.cleared.by?.former || f.cleared.former ? { former: true } : {}), at: f.cleared.at, attachmentId: f.cleared.evidence?.attachmentId, caption: f.cleared.evidence?.caption, kind: f.cleared.evidence?.kind ?? f.cleared.kind, note: f.cleared.note } : undefined,
});

/**
 * The entity property value for a job record { geometry: FeatureCollection, findings, savedAt }.
 * `geojson` is the job as a FeatureCollection with coordinates rounded to 7 decimals (about 1 cm).
 * If the value would exceed `maxBytes`, the shapes are simplified in steps (tolerance recorded in
 * `geometryToleranceM`); if it still does not fit, `geojson` is null and only the bbox remains.
 * The full geometry always stays in app storage.
 */
export function jobProperty({ geometry, findings, savedAt, measureCrs }, maxBytes = PROPERTY_MAX_BYTES) {
  const job = geometry.type === 'FeatureCollection' ? geometry : { type: 'FeatureCollection', features: [geometry] };
  const base = {
    v: 2,
    crs: JOB_CRS,
    measureCrs: measureCrs?.code ?? measureCrs?.name ?? null, // the grid the findings were measured on
    status: jobStatus(findings),
    blockCount: count(findings, 'block'),
    warnCount: count(findings, 'warn'),
    infoCount: count(findings, 'info'),
    clearedCount: findings.filter((f) => f.cleared).length,
    findingsTotal: findings.length,
    findings: findings.slice(0, MAX_PROPERTY_FINDINGS).map(compactFinding),
    parts: job.features.length,
    bbox: turf.bbox(job).map((n) => Math.round(n * 1e7) / 1e7),
    savedAt,
  };
  for (const tolM of SIMPLIFY_STEPS_M) {
    const shapes = tolM ? turf.simplify(job, { tolerance: tolM / M_PER_DEG, highQuality: true }) : job;
    const rounded = turf.truncate(shapes, { precision: 7, coordinates: 2 });
    const value = { ...base, geojson: rounded, geometryToleranceM: tolM };
    if (bytes(value) <= maxBytes) return value;
  }
  return { ...base, geojson: null, geometryToleranceM: null };
}
