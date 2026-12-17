import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { MAX_PARTS, MAX_VERTICES, jobProperty, jobStatus, partCount, validateJob, validateJobFeature } from '../src/geo/job-record.js';

const SQUARE = turf.polygon([[[149.1, -35.3], [149.101, -35.3], [149.101, -35.299], [149.1, -35.299], [149.1, -35.3]]]);
const size = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

test('validateJobFeature keeps the geometry and drops caller-supplied properties', () => {
  const clean = validateJobFeature({ ...SQUARE, properties: { issueKey: 'OTHER-1' } });
  assert.deepEqual(clean.properties, {});
  assert.deepEqual(clean.geometry, SQUARE.geometry);
  assert.equal(validateJobFeature(SQUARE.geometry).type, 'Feature'); // bare geometry is accepted
});

test('validateJobFeature rejects non-geometry, bad coordinates and oversized shapes', () => {
  assert.throws(() => validateJobFeature(null), /point, line or polygon/);
  assert.throws(() => validateJobFeature({ type: 'FeatureCollection', features: [] }), /point, line or polygon/);
  assert.throws(() => validateJobFeature(turf.point([149.1, -95])), /outside longitude/);
  assert.throws(() => validateJobFeature({ type: 'Point', coordinates: ['a', 'b'] }), /outside longitude|malformed/);
  const long = turf.lineString(Array.from({ length: MAX_VERTICES + 1 }, (_, i) => [149 + i * 1e-5, -35.3]));
  assert.throws(() => validateJobFeature(long), new RegExp(`${MAX_VERTICES + 1} vertices`));
});

test('jobStatus is the worst rule present', () => {
  assert.equal(jobStatus([]), 'clear');
  assert.equal(jobStatus([{ rule: 'info' }]), 'clear');
  assert.equal(jobStatus([{ rule: 'info' }, { rule: 'warn' }]), 'warn');
  assert.equal(jobStatus([{ rule: 'warn' }, { rule: 'block' }]), 'blocked');
});

test('jobProperty carries status, counts, bbox and the unsimplified geometry when it fits', () => {
  const findings = [
    { rule: 'block', kind: 'intersects', layerId: 'h', layerName: 'Heritage', featureName: 'Site A', distanceM: 0, overlapM2: 212 },
    { rule: 'warn', kind: 'setback', layerId: 's', layerName: 'Streams', featureName: 'Creek', distanceM: 9.6, bufferM: 20 },
  ];
  const p = jobProperty({ geometry: SQUARE, findings, savedAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(p.status, 'blocked');
  assert.deepEqual([p.blockCount, p.warnCount, p.infoCount, p.findingsTotal], [1, 1, 0, 2]);
  assert.deepEqual(p.bbox, [149.1, -35.3, 149.101, -35.299]);
  assert.equal(p.crs, 'EPSG:7844');
  assert.equal(p.measureCrs, null); // not supplied here; saveJob passes the job's grid
  assert.equal(p.geometryToleranceM, 0);
  assert.equal(p.parts, 1);
  assert.equal(p.geojson.type, 'FeatureCollection');
  assert.deepEqual(p.geojson.features[0].geometry, SQUARE.geometry);
  assert.equal(p.findings[1].distanceM, 9.6);
  assert.equal(p.findings[0].overlapM2, 212);
});

test('jobProperty simplifies a dense line to fit, and records the tolerance', () => {
  // 4,000 vertices along a 4 km line with a 0.5 m zigzag: a 1–2 m tolerance removes the zigzag.
  const dense = turf.lineString(
    Array.from({ length: 4000 }, (_, i) => [149.1 + i * 1.1e-5, -35.3 + (i % 2) * 4.5e-6]),
  );
  assert.ok(size(dense.geometry) > 30_000);
  const p = jobProperty({ geometry: dense, findings: [], savedAt: 'x' });
  assert.ok(size(p) <= 30_000);
  assert.ok(p.geometryToleranceM > 0);
  const [simplified] = p.geojson.features;
  assert.ok(simplified.geometry.coordinates.length < 4000);
  // End points survive simplification.
  assert.deepEqual(simplified.geometry.coordinates[0], [149.1, -35.3]);
});

test('jobProperty drops the geometry but keeps the bbox when nothing fits', () => {
  const p = jobProperty({ geometry: SQUARE, findings: [], savedAt: 'x' }, 300);
  assert.equal(p.geojson, null);
  assert.equal(p.geometryToleranceM, null);
  assert.equal(p.bbox.length, 4);
});

test('jobProperty caps the findings list at 20 and keeps the true total', () => {
  const findings = Array.from({ length: 45 }, (_, i) => ({ rule: 'warn', kind: 'setback', layerName: 'L', featureName: `F${i}`, distanceM: i }));
  const p = jobProperty({ geometry: SQUARE, findings, savedAt: 'x' });
  assert.equal(p.findings.length, 20);
  assert.equal(p.findingsTotal, 45);
  assert.equal(p.warnCount, 45);
});

test('validateJob accepts one shape or a collection and returns a clean FeatureCollection', () => {
  const line = turf.lineString([[149.1, -35.3], [149.11, -35.3]], { junk: 1 });
  assert.equal(validateJob(SQUARE).features.length, 1);
  const job = validateJob(turf.featureCollection([SQUARE, line]));
  assert.equal(job.type, 'FeatureCollection');
  assert.deepEqual(job.features.map((f) => f.geometry.type), ['Polygon', 'LineString']);
  assert.deepEqual(job.features[1].properties, {});
  assert.equal(partCount(job), 2);
  assert.equal(partCount(SQUARE), 1); // v1 records stored a single Feature
  assert.equal(partCount(null), 0);
});

test('validateJob rejects empty jobs, too many shapes and a total over the vertex limit', () => {
  assert.throws(() => validateJob(turf.featureCollection([])), /no shapes/);
  assert.throws(() => validateJob(turf.featureCollection(Array(MAX_PARTS + 1).fill(SQUARE))), /51 shapes/);
  const half = turf.lineString(Array.from({ length: MAX_VERTICES / 2 + 1 }, (_, i) => [149 + i * 1e-5, -35.3]));
  assert.throws(() => validateJob(turf.featureCollection([half, half])), /5002 vertices in total/);
});

test('jobProperty keeps every part of a multi-shape job', () => {
  const far = turf.transformTranslate(SQUARE, 1, 90);
  const p = jobProperty({ geometry: turf.featureCollection([SQUARE, far]), findings: [{ rule: 'warn', part: 2 }], savedAt: 'x' });
  assert.equal(p.parts, 2);
  assert.equal(p.geojson.features.length, 2);
  assert.equal(p.findings[0].part, 2);
  assert.ok(p.bbox[2] > 149.101); // bbox spans both parts
});

test('jobProperty records the grid the findings were measured on', () => {
  const p = jobProperty({ geometry: SQUARE, findings: [], savedAt: 'x', measureCrs: { code: 'EPSG:7855', name: 'MGA2020 zone 55' } });
  assert.equal(p.measureCrs, 'EPSG:7855');
  const nz = jobProperty({ geometry: SQUARE, findings: [], savedAt: 'x', measureCrs: { code: null, name: 'UTM zone 60S (GRS80)' } });
  assert.equal(nz.measureCrs, 'UTM zone 60S (GRS80)');
});

test('jobProperty keeps whose length a length-inside finding measures, so the text reads the right way round', () => {
  const findings = [{ rule: 'block', kind: 'intersects', layerName: 'Hotspot cordon', featureName: 'Hotspot cordon 2', lengthInsideM: 168, lengthOf: 'job' }];
  const p = jobProperty({ geometry: SQUARE, findings, savedAt: 'x' });
  assert.equal(p.findings[0].lengthOf, 'job');
  assert.equal(p.findings[0].lengthInsideM, 168);
});
