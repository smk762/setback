import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../static/map/src/style.css', import.meta.url), 'utf8');

// The custom properties declared in the first rule whose selector matches, as name → value.
function themeVars(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `no ${selector} rule in style.css`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const light = themeVars(':root');
const dark = themeVars("html[data-color-mode='dark']");

test('the light theme gives every colour a value of its own, never a reference to itself', () => {
  // A property set to var(--itself) is invalid, so every button border and fill using it vanished in light mode.
  for (const [name, value] of light) assert.doesNotMatch(value, /var\(/, `--${name}: ${value}`);
});

test('the dark theme sets every colour the light theme sets, and no other', () => {
  assert.deepEqual([...dark.keys()].sort(), [...light.keys()].sort());
});

test('every colour variable the stylesheet uses is defined', () => {
  const used = new Set([...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(light.has(name), `--${name} is used but not defined in :root`);
});
