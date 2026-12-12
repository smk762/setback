import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { WORKING_AREA, checkedLayers, demoLayers, publicLayers } from '../src/geo/layers/index.js';
import { checkJob, describe, indexLayer } from '../src/geo/checks.js';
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
  assert.ok(!/aboriginal/i.test(JSON.stringify(h.features.map((f) => f.properties)))); // those are the consult area
  assert.ok(h.features.every((f) => /Polygon$/.test(f.geometry.type) && f.properties.name));
});

test('real layers sit in and around the working area; exercise layers are inside it and credited as synthetic', () => {
  const [w, s, e, n] = WORKING_AREA;
  for (const l of demoLayers) {
    const [bw, bs, be, bn] = turf.bbox(turf.featureCollection(l.features));
    // Features are selected by intersection, so they may run a little past the edge.
    assert.ok(bw > w - 0.03 && bs > s - 0.03 && be < e + 0.03 && bn < n + 0.03, `${l.id} bbox`);
    if (l.exercise) {
      assert.ok(bw >= w && bs >= s && be <= e && bn <= n, `${l.id} inside the working area`);
      // Named as an operations map names things (user, 12 Dec 2026); the credit says the data is synthetic.
      assert.doesNotMatch(l.name, /^Exercise|\(/, `${l.id} name`);
      assert.equal(l.attribution, 'Exercise data: not a real event', `${l.id} credit`);
    }
  }
});

test('the legend: access restrictions, one Heritage class, points for assets, background layers start off', () => {
  const group = (g) => demoLayers.filter((l) => l.group === g).map((l) => l.name);
  assert.deepEqual(group('Access restrictions'), ['Hotspot cordon', 'Tree fall hazard', 'Unstable ground', 'Unexploded ordnance', 'Restricted tracks']);
  assert.deepEqual([...new Set(group('Layers'))], ['Heritage', 'Assets', 'Burnt area', 'Regrowth monitoring']);
  const heritage = demoLayers.filter((l) => l.name === 'Heritage');
  assert.deepEqual(heritage.map((l) => l.id), ['act-heritage', 'act-heritage-consult']);
  assert.deepEqual(heritage[0].style, heritage[1].style);
  assert.ok(heritage[1].consult && !heritage[0].consult); // one class on the map; the consult area still gives advice only
  assert.ok(byId['ex-assets'].features.every((f) => f.geometry.type === 'Point'));
  assert.deepEqual(demoLayers.filter((l) => l.shown === false).map((l) => l.id), ['ex-burnt-area', 'ex-regrowth-plots']);
});

test('context layers are drawn but not checked', () => {
  assert.deepEqual(demoLayers.filter((l) => l.context).map((l) => l.id), ['ex-assets', 'ex-burnt-area']);
  assert.ok(checkedLayers.every((l) => !l.context));
});

test('the Aboriginal heritage consult area is one dissolved shape with no attributes', () => {
  const c = byId['act-heritage-consult'];
  assert.equal(c.consult, true);
  assert.equal(c.features.length, 1);
  assert.deepEqual(c.features[0].properties, {});
  assert.match(c.advice, /Site details are restricted\. Consult/);
});

test('a job in the consult area gets advice only: no feature name, no measurement', () => {
  const [f] = checkJob(square(698400, 6098200, 100), [indexLayer(byId['act-heritage-consult'])]); // Mount Majura summit
  assert.deepEqual(Object.keys(f).sort(), ['advice', 'distanceM', 'kind', 'layerId', 'layerName', 'rule']);
  assert.deepEqual([f.kind, f.rule, f.distanceM], ['consult', 'warn', 0]);
  assert.equal(describe(f), byId['act-heritage-consult'].advice);
});

test('a restricted layer is checked the same way and is never in the set a browser is given', () => {
  const secret = { id: 'x', name: 'Restricted sites', rule: 'block', restricted: true, bufferM: 50, advice: 'Call the heritage officer.', features: [square(698000, 6097000, 10)] };
  const [inside] = checkJob(square(698000, 6097000, 100), [indexLayer(secret)]);
  assert.deepEqual([inside.kind, inside.rule, inside.advice, inside.featureName, inside.overlapM2], ['consult', 'block', 'Call the heritage officer.', undefined, undefined]);
  const [near] = checkJob(square(698040, 6097000, 20), [indexLayer(secret)]); // 30 m away, inside the 50 m buffer
  assert.equal(near.distanceM, 0); // the real distance is not reported
  assert.deepEqual(checkJob(square(698100, 6097000, 20), [indexLayer(secret)]), []); // 90 m away
  assert.ok(publicLayers.every((l) => !l.restricted));
  assert.equal(publicLayers.length, demoLayers.filter((l) => !l.restricted).length);
});

test('a 200 m square over exercise hotspot cordon 1 is blocked by it; the only other finding is consult advice', () => {
  // Cordon 1 is a 120 m circle (32-gon) centred E 698 150, N 6 097 250, wholly containing none of the square's
  // corners: the overlap is the 40 000 m² square less four corner slivers.
  const findings = checkJob(square(698050, 6097150, 200), checkedLayers.map(indexLayer));
  assert.deepEqual(findings.map((f) => [f.rule, f.layerId, f.featureName]), [
    ['block', 'ex-hotspot-cordon', 'Hotspot cordon 1'],
    ['warn', 'act-heritage-consult', undefined],
  ]);
  assert.ok(findings[0].overlapM2 > 37_900 && findings[0].overlapM2 < 38_100, String(findings[0].overlapM2));
});

test('a square 35 m outside a regrowth plot is clear; 5 m outside is inside its 10 m setback', () => {
  // Plot A is a 50 m square with its south-west corner at E 697 350, N 6 096 000.
  const layers = [indexLayer(byId['ex-regrowth-plots'])];
  assert.deepEqual(checkJob(square(697435, 6096000, 20), layers), []);
  const [f] = checkJob(square(697405, 6096000, 20), layers);
  assert.deepEqual([f.kind, f.distanceM, f.bufferM, f.featureName], ['setback', 5, 10, 'Regrowth plot A']);
});
