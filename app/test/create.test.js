import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readRegister } from '../src/import/register.js';
import { EXERCISE_LABEL, REGISTER_PROPERTY_KEY, buildIssue, chooseGeometry, describeItem, fieldsToLeaveOut, panelProperty, panelPropertyPath, registerLabel } from '../src/import/create.js';
import { assetIndex, registerAssets } from '../src/geo/layers/exercise-assets.js';
import { isJqlReserved } from '../src/jql-reserved.js';

const csv = readFileSync(new URL('./fixtures/register-27.csv', import.meta.url), 'utf8');
const { items } = readRegister(csv, { assessmentDate: '2026-12-04', assets: assetIndex });
const by = Object.fromEntries(items.map((i) => [i.ref, i]));
const ctx = { projectId: 10202, issueTypeId: 10203, label: 'reg-0a1b2c3d', registerName: 'exercise-register.csv', assessmentDate: '2026-12-04', checked: null };

test('EXERCISE_LABEL is the label of the bundled exercise register', async () => {
  const exercise = readFileSync(new URL('../demo/exercise-register.csv', import.meta.url), 'utf8');
  assert.equal(await registerLabel(exercise), EXERCISE_LABEL);
});

test('registerLabel is stable for a file and differs when the file changes', async () => {
  const a = await registerLabel(csv);
  assert.match(a, /^reg-[0-9a-f]{8}$/);
  assert.equal(await registerLabel(csv), a);
  assert.notEqual(await registerLabel(`${csv}\n`), a);
});

test('chooseGeometry takes exact and likely matches by default, and leaves weak or missing ones unplaced', () => {
  const chosen = Object.fromEntries(chooseGeometry(items, {}, registerAssets).map((c) => [c.ref, c]));
  assert.equal(chosen.R01.assetId, 'saddle-fire-trail'); // exact
  assert.equal(chosen.R06.assetId, 'eastern-boundary-fence'); // likely
  assert.equal(chosen.R17.assetId, null); // only a weak suggestion
  assert.equal(chosen.R20.assetId, null); // nothing matched
  assert.equal(chosen.R01.geometry.type, 'FeatureCollection');
  assert.deepEqual(chosen.R01.geometry.features[0].properties, {}); // asset attributes are not copied into the job
  assert.equal(Object.values(chosen).filter((c) => c.geometry).length, 23);
});

test('chooseGeometry honours the planner: a different asset, place later, and no unknown ids', () => {
  const pick = (choices) => Object.fromEntries(chooseGeometry(items, choices, registerAssets).map((c) => [c.ref, c.assetId]));
  assert.equal(pick({ R17: 'summit-lookout' }).R17, 'summit-lookout');
  assert.equal(pick({ R01: null }).R01, null);
  assert.throws(() => pick({ R01: 'somewhere-else' }), /Row R01: "somewhere-else" is not an asset on this map\./);
});

test('buildIssue carries the due date, labels, description and the register property', () => {
  const issue = buildIssue(by.R08, ctx);
  assert.deepEqual(issue.fields.project, { id: '10202' });
  assert.deepEqual(issue.fields.issuetype, { id: '10203' });
  assert.equal(issue.fields.duedate, '2026-12-18');
  assert.deepEqual(issue.fields.labels, ['reg-0a1b2c3d', 'risk-extreme', 'soil-and-water']);
  assert.ok(issue.fields.summary.startsWith('Northern Containment Line (dozer): Rehabilitate the dozer line'));
  assert.ok(issue.fields.summary.length <= 255);
  assert.deepEqual(issue.properties.map((p) => p.key), [REGISTER_PROPERTY_KEY]); // no geometry given, so no job property
  assert.deepEqual(issue.properties[0].value, {
    v: 1, ref: 'R08', theme: 'Soil and water', risk: 'Extreme', residualRisk: 'Medium', priority: 'asap',
    weather: ['rain'], waitsFor: ['R07'], register: 'reg-0a1b2c3d', assessmentDate: '2026-12-04',
  });
  assert.ok(!isJqlReserved(REGISTER_PROPERTY_KEY));
});

test('buildIssue adds the job property when the row has geometry', () => {
  const issue = buildIssue(by.R01, { ...ctx, checked: { propertyKey: 'geo-job', property: { status: 'blocked' } } });
  assert.deepEqual(issue.properties.map((p) => p.key), [REGISTER_PROPERTY_KEY, 'geo-job']);
});

test('describeItem is a valid ADF document naming the row and what it waits for', () => {
  const doc = describeItem(by.R08, ctx);
  assert.deepEqual([doc.type, doc.version], ['doc', 1]);
  const flat = doc.content.map((p) => p.content.map((c) => c.text).join(''));
  assert.equal(flat[0], 'Treatment: Rehabilitate the dozer line: respread topsoil and install cross banks. Only after heritage inspection (R07).');
  assert.ok(flat.includes('Risk: Extreme (residual after treatment: Medium)'));
  assert.ok(flat.includes('Waits for: R07'));
  assert.equal(flat.at(-1), 'Imported from exercise-register.csv, row R08. Assessment date 2026-12-04.');
  assert.ok(doc.content.every((p) => p.type === 'paragraph' && p.content.every((c) => c.type === 'text' && c.text.length > 0)));
});

test('a field the work type does not have is left out, so Jira does not refuse the work item', () => {
  assert.deepEqual(fieldsToLeaveOut(null), []);
  assert.deepEqual(fieldsToLeaveOut(['summary', 'labels', 'description', 'duedate']), []);
  assert.deepEqual(fieldsToLeaveOut(['summary', 'labels', 'description']), ['duedate']);
  const { fields } = buildIssue(by.R08, { ...ctx, leaveOut: ['duedate'] });
  assert.equal('duedate' in fields, false);
  assert.equal(fields.summary, buildIssue(by.R08, ctx).fields.summary);
  assert.ok(buildIssue(by.R08, ctx).fields.duedate);
});

test('panelProperty keys the panel by its extension ARI and refuses ids that are not ids', () => {
  const appId = 'd2eea4a6-20d8-4618-a09b-01afe0000000';
  const environmentId = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
  assert.deepEqual(panelProperty({ appId, environmentId, moduleKey: 'geo-issue-panel', now: 1, id: 'abcd1234' }), {
    key: `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/geo-issue-panel`,
    value: [{ added: 1, id: 'abcd1234', collapsed: false }],
  });
  assert.match(panelProperty({ appId, environmentId, moduleKey: 'geo-issue-panel' }).value[0].id, /^[0-9a-f]{8}$/);
  assert.equal(panelProperty({ appId: '../x', environmentId, moduleKey: 'geo-issue-panel' }), null);
  assert.equal(panelProperty({ appId, environmentId: undefined, moduleKey: 'geo-issue-panel' }), null);
});

test('panelPropertyPath encodes the ARI key and refuses anything but an issue id and a panel ARI', () => {
  const key = 'ari:cloud:ecosystem::extension/d2eea4a6-20d8-4618-a09b-01afe0000000/0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0/static/geo-issue-panel';
  assert.equal(panelPropertyPath('10042', key),
    '/rest/api/3/issue/10042/properties/ari%3Acloud%3Aecosystem%3A%3Aextension%2Fd2eea4a6-20d8-4618-a09b-01afe0000000%2F0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0%2Fstatic%2Fgeo-issue-panel');
  assert.equal(panelPropertyPath('10042/../x', key), null);
  assert.equal(panelPropertyPath('10042', `${key}/../../user`), null);
});
