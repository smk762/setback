import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoLayers } from '../src/geo/layers/index.js';
import { LAYER_STYLES, LINES, PATTERNS, applyStyles, cleanStyles } from '../src/geo/layers/styles.js';

const ids = demoLayers.map((l) => l.id);
const good = { color: '#123ABC', weight: 2.2, line: 'dashed', pattern: 'cross' };

test('every layer has a complete default style, and only layers of one name share one', () => {
  for (const l of demoLayers) {
    assert.match(l.style.color, /^#[0-9a-f]{6}$/, l.id);
    assert.ok(LINES.includes(l.style.line) && PATTERNS.includes(l.style.pattern), l.id);
    assert.ok(LAYER_STYLES[l.id], `${l.id} has an entry in the style table`);
  }
  // Layers with the same name are one class on the map (Heritage), so they look the same; no other two do.
  const looks = new Map(demoLayers.map((l) => [l.name, `${l.style.color} ${l.style.line} ${l.style.pattern}`]));
  assert.equal(new Set(looks.values()).size, looks.size);
  // Red, amber and green mean job status.
  assert.ok(!demoLayers.some((l) => ['#b3261e', '#b26a00', '#216e4e'].includes(l.style.color)));
});

test('cleanStyles keeps known layers and fields, and normalises the values', () => {
  const out = cleanStyles({ 'act-access': { ...good, extra: 'x' }, 'not-a-layer': good }, ids);
  assert.deepEqual(out, { 'act-access': { color: '#123abc', weight: 2, line: 'dashed', pattern: 'cross' } });
});

test('cleanStyles rejects values outside the allowed sets', () => {
  const bad = (change, message) => assert.throws(() => cleanStyles({ 'act-access': { ...good, ...change } }, ids), message);
  bad({ color: 'red' }, /#rrggbb/);
  bad({ color: 'url(#x)' }, /#rrggbb/);
  bad({ weight: 40 }, /0\.5 to 6/);
  bad({ weight: '2' }, /0\.5 to 6/);
  bad({ line: 'wavy' }, /line style/);
  bad({ pattern: '<script>' }, /fill/);
  assert.throws(() => cleanStyles([], ids), /expected form/);
  assert.throws(() => cleanStyles(null, ids), /expected form/);
});

test('applyStyles lays site settings over the defaults and leaves other layers alone', () => {
  const styled = applyStyles(demoLayers, { 'act-access': { color: '#000001', weight: 1, line: 'solid', pattern: 'none' } });
  const byId = Object.fromEntries(styled.map((l) => [l.id, l]));
  assert.equal(byId['act-access'].style.color, '#000001');
  assert.equal(byId['act-heritage'].style.color, LAYER_STYLES['act-heritage'].color);
  assert.equal(applyStyles(demoLayers, null)[0], demoLayers[0]);
});
