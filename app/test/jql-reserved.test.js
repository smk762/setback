import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JQL_RESERVED_WORDS, isJqlReserved } from '../src/jql-reserved.js';
import { JOB_PROPERTY_KEY } from '../src/geo/job-record.js';

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');

test('the reserved list is complete and matches case-insensitively', () => {
  assert.equal(JQL_RESERVED_WORDS.size, 195);
  for (const w of ['FIELD', 'field', 'Start', 'date', 'user', 'view', 'order']) assert.ok(isJqlReserved(w), w);
  for (const w of ['WORKS', 'geoStatus', 'geo-job']) assert.ok(!isJqlReserved(w), w);
});

test('no JQL search alias or property key in the manifest is a reserved word', () => {
  const aliases = [...manifest.matchAll(/searchAlias:\s*(\S+)/g)].map((m) => m[1]);
  const propertyKeys = [...manifest.matchAll(/propertyKey:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(aliases.length >= 4);
  assert.deepEqual(propertyKeys, [JOB_PROPERTY_KEY, 'geo-register']);
  for (const name of [...aliases, ...propertyKeys]) assert.ok(!isJqlReserved(name), `${name} is a JQL reserved word`);
});

test('the demo project key is not a reserved word', () => {
  const claude = readFileSync(new URL('../../CLAUDE.md', import.meta.url), 'utf8');
  const key = claude.match(/project `([A-Z]+)`/)?.[1];
  assert.ok(key, 'CLAUDE.md names the project key');
  assert.ok(!isJqlReserved(key), `${key} is a JQL reserved word`);
});
