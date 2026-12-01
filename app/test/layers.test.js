import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { WORKING_AREA, checkedLayers, demoLayers } from '../src/geo/layers/index.js';
import { checkJob, indexLayer } from '../src/geo/checks.js';
import { measureCrs } from '../src/geo/crs.js';

const byId = Object.fromEntries(demoLayers.map((l) => [l.id, l]));
const MGA55 = measureCrs(55);
const square = (e, n, side) => turf.polygon([[[e, n], [e + side, n], [e + side, n + side], [e, n + side], [e, n]].map((p) => MGA55.inverse(p))]);

test('every layer has an id, a rule, a datum, a source and an attribution', () => {
  assert.equal(new Set(demoLayers.map((l) => l.id)).size, demoLayers.length);
  for (const l of demoLayers) {
    assert.ok(['block', 'warn', 'info'].includes(l.rule), `${l.id} rule`);
    assert.equal(l.crs, 'EPSG:7844', `${l.id} datum`);
    assert.ok(l.source && l.attribution, `${l.id} source and attribution`);
    assert.ok(l.features.length > 0, `${l.id} has features`);
  }
});

test('the heritage layer holds historic, registered, unrestricted places only', () => {
  const h = byId['act-heritage'];
  assert.equal(h.filter, "HRcategory = 'Historic place or object' AND HRstatus LIKE '3 -%' AND DataRestrictions = 'No'");
  assert.ok(!/aboriginal/i.test(JSON.stringify(h.features.map((f) => f.properties))));
  assert.ok(h.features.every((f) => /Polygon$/.test(f.geometry.type) && f.properties.name));
});

test('real layers sit in and around the working area; exercise layers are inside it and labelled', () => {
  const [w, s, e, n] = WORKING_AREA;
  for (const l of demoLayers) {
    const [bw, bs, be, bn] = turf.bbox(turf.featureCollection(l.features));
    // Features are selected by intersection, so they may run a little past the edge.
    assert.ok(bw > w - 0.03 && bs > s - 0.03 && be < e + 0.03 && bn < n + 0.03, `${l.id} bbox`);
    if (l.exercise) {
      assert.ok(bw >= w && bs >= s && be <= e && bn <= n, `${l.id} inside the working area`);
      assert.match(l.name, /^Exercise: /);
      assert.ok(l.features.every((f) => /^Exercise /.test(f.properties.name)), `${l.id} feature names`);
    }
  }
});

test('context layers are drawn but not checked', () => {
  assert.deepEqual(demoLayers.filter((l) => l.context).map((l) => l.id), ['act-bushfire-prone', 'ex-burnt-area']);
  assert.ok(checkedLayers.every((l) => !l.context));
});

test('a 200 m square over exercise hotspot cordon 1 is blocked by it alone', () => {
  // Cordon 1 is a 120 m circle (32-gon) centred E 698 150, N 6 097 250, wholly containing none of the square's
  // corners: the overlap is the 40 000 m² square less four corner slivers.
  const findings = checkJob(square(698050, 6097150, 200), checkedLayers.map(indexLayer));
  assert.deepEqual(findings.map((f) => [f.rule, f.layerId, f.featureName]), [['block', 'ex-hotspot-cordon', 'Exercise hotspot cordon 1']]);
  assert.ok(findings[0].overlapM2 > 37_900 && findings[0].overlapM2 < 38_100, String(findings[0].overlapM2));
});

test('a square 35 m outside a regrowth plot is clear; 5 m outside is inside its 10 m setback', () => {
  // Plot A is a 50 m square with its south-west corner at E 697 350, N 6 096 000.
  const layers = [indexLayer(byId['ex-regrowth-plots'])];
  assert.deepEqual(checkJob(square(697435, 6096000, 20), layers), []);
  const [f] = checkJob(square(697405, 6096000, 20), layers);
  assert.deepEqual([f.kind, f.distanceM, f.bufferM, f.featureName], ['setback', 5, 10, 'Exercise regrowth plot A']);
});
