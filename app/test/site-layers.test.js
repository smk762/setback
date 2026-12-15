import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { CHUNK_BYTES, MAX_FEATURES, chunkFeatures, cleanBbox, cleanFeatures, cleanLayerMeta, layerId, paletteStyle } from '../src/geo/site-layers.js';
import { esriToGeometry } from '../src/geo/sources/arcgis.js';
import { CATALOGUE, CATALOGUE_HOSTS } from '../src/geo/sources/catalogue.js';
import { checkJob, indexLayer } from '../src/geo/checks.js';
import { measureCrs } from '../src/geo/crs.js';
import { readFileSync } from 'node:fs';

const good = { name: 'Creek reserves', rule: 'warn', bufferM: 20, source: 'Council open data', attribution: '© Council, CC BY 4.0', licenceConfirmed: true };
const square = turf.polygon([[[149.15, -35.25], [149.151, -35.25], [149.151, -35.249], [149.15, -35.249], [149.15, -35.25]]], { NAME: 'Reserve A', area_ha: 1.2, nested: { x: 1 } });

test('cleanLayerMeta keeps the known fields and requires a source, a credit and the licence tick', () => {
  const meta = cleanLayerMeta({ ...good, restricted: true, extra: 'x', style: { color: '#ABCDEF', weight: 9, line: 'dashed', pattern: 'cross' } });
  assert.deepEqual(meta, { name: 'Creek reserves', rule: 'warn', bufferM: 20, context: false, restricted: true, source: 'Council open data', attribution: '© Council, CC BY 4.0', style: { color: '#abcdef', weight: 6, line: 'dashed', pattern: 'cross' } });
  const bad = (change, message) => assert.throws(() => cleanLayerMeta({ ...good, ...change }), message);
  bad({ name: 'ab' }, /at least 3/);
  bad({ rule: 'explode' }, /block, warn or note/);
  bad({ bufferM: 5000 }, /0 to 1000/);
  bad({ attribution: ' ' }, /credited/);
  bad({ licenceConfirmed: 'yes' }, /licence/);
});

test('layerId makes a lower-case id that is not taken', () => {
  assert.equal(layerId('Creek Reserves (2026)', []), 'site-creek-reserves-2026');
  assert.equal(layerId('Creek Reserves (2026)', ['site-creek-reserves-2026']), 'site-creek-reserves-2026-2');
  assert.equal(layerId('***', []), 'site-layer');
});

test('cleanFeatures names each feature, keeps simple attributes and rounds coordinates', () => {
  const [f] = cleanFeatures([square, { type: 'Feature', geometry: null, properties: {} }]);
  assert.deepEqual(f.properties, { name: 'Reserve A', area_ha: 1.2 }); // the nested value is dropped
  assert.equal(f.geometry.type, 'Polygon');
  assert.equal(cleanFeatures([square], { nameField: 'area_ha' })[0].properties.name, '1.2');
  assert.equal(cleanFeatures([turf.point([149.1234567891, -35.2])])[0].geometry.coordinates[0], 149.123457);
  assert.equal(cleanFeatures([turf.point([149.1, -35.2])])[0].properties.name, 'Feature 1');
});

test('cleanFeatures rejects projected coordinates, non-geometry and oversized layers', () => {
  assert.throws(() => cleanFeatures([turf.point([695000, 6095000])]), /not longitude and latitude/);
  assert.throws(() => cleanFeatures([{ type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [] } }]), /not a point, line or polygon/);
  assert.throws(() => cleanFeatures({}), /FeatureCollection/);
  assert.throws(() => cleanFeatures([]), /no features/);
  assert.throws(() => cleanFeatures(Array(MAX_FEATURES + 1).fill(turf.point([149.1, -35.2]))), new RegExp(`more than ${MAX_FEATURES}`));
});

test('chunkFeatures splits by size, keeps order, and refuses a layer over the limit', () => {
  const features = cleanFeatures(Array.from({ length: 300 }, (_, i) => turf.point([149 + i * 1e-4, -35.2], { name: `P${i}` })));
  const chunks = chunkFeatures(features, 4000);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((c) => JSON.stringify(c).length <= 4000 + 2));
  assert.deepEqual(chunks.flat().map((f) => f.properties.name), features.map((f) => f.properties.name));
  assert.equal(chunkFeatures(features).length, 1);
  assert.ok(CHUNK_BYTES < 240_000);
  assert.throws(() => chunkFeatures(features, 4000, 10_000), /larger than/);
  assert.throws(() => chunkFeatures(features, 20), /too detailed/);
});

test('cleanBbox accepts an ordered box of at most one degree', () => {
  assert.deepEqual(cleanBbox([149.123456789, -35.31, 149.23, -35.2]), [149.12346, -35.31, 149.23, -35.2]);
  assert.throws(() => cleanBbox([149.23, -35.31, 149.12, -35.2]), /not understood/);
  assert.throws(() => cleanBbox([149, -36, 151, -35]), /too large/);
  assert.throws(() => cleanBbox('x'), /not understood/);
});

test('an uploaded layer is checked like any other: a job 12 m from it meets a 20 m setback', () => {
  const MGA55 = measureCrs(55);
  const sq = (e, n, side) => turf.polygon([[[e, n], [e + side, n], [e + side, n + side], [e, n + side], [e, n]].map((p) => MGA55.inverse(p))]);
  const layer = { id: 'site-test', ...cleanLayerMeta(good), features: cleanFeatures([{ ...sq(700000, 6095000, 100), properties: { name: 'Reserve A' } }]) };
  const findings = checkJob(sq(700112, 6095000, 50), [indexLayer(layer)]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].featureName, 'Reserve A');
  assert.ok(Math.abs(findings[0].distanceM - 12) < 0.2, `distance ${findings[0].distanceM}`); // coordinates are stored to 0.1 m
  assert.equal(checkJob(sq(700130, 6095000, 50), [indexLayer(layer)]).length, 0); // 30 m away: clear
});

test('esriToGeometry converts points, lines and polygons with holes, and drops slivers', () => {
  const id = (p) => p; // identity "projection": the test is about structure
  assert.deepEqual(esriToGeometry({ x: 1, y: 2 }, id), { type: 'Point', coordinates: [1, 2] });
  assert.equal(esriToGeometry({ paths: [[[0, 0], [1, 1]]] }, id).type, 'LineString');
  assert.equal(esriToGeometry({ paths: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] }, id).type, 'MultiLineString');
  const outer = [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]]; // clockwise, as Esri writes an outer ring
  const hole = [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]]; // anticlockwise
  const poly = esriToGeometry({ rings: [outer, hole, [[20, 20], [21, 21], [20, 20]]] }, id);
  assert.equal(poly.type, 'Polygon');
  assert.equal(poly.coordinates.length, 2); // outer and hole; the 3-point sliver is gone
  assert.equal(turf.area(turf.polygon(poly.coordinates)) > 0, true);
  assert.equal(esriToGeometry({ rings: [[[0, 0], [1, 1], [0, 0]]] }, id), null);
});

test('every catalogue entry has a licence, a credit and a rule, and its host is allowed in the manifest', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  for (const host of CATALOGUE_HOSTS) assert.ok(manifest.includes(`- address: ${host}`), `${host} is not in permissions.external.fetch.backend`);
  assert.equal(new Set(CATALOGUE.map((c) => c.id)).size, CATALOGUE.length);
  for (const c of CATALOGUE) {
    assert.ok(c.licence && c.attribution && c.source && c.terms, c.id);
    assert.ok(['block', 'warn', 'info'].includes(c.layer.rule), c.id);
    assert.equal(typeof c.props({}).name, 'string', `${c.id} names a feature that has no attributes`);
  }
  assert.equal(paletteStyle(0).color.length, 7);
});

test('features without a name are numbered across the pieces of one upload', () => {
  const pt = (x) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [149.15 + x / 1000, -35.25] } });
  const first = cleanFeatures([pt(1), pt(2)]);
  const second = cleanFeatures([pt(3)], { numberFrom: first.length });
  assert.deepEqual([...first, ...second].map((f) => f.properties.name), ['Feature 1', 'Feature 2', 'Feature 3']);
});
