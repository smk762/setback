// Build the Jira work items for a risk register import. Pure: the resolver sends what this returns.
import { validateJob } from '../geo/job-record.js';

export const REGISTER_PROPERTY_KEY = 'geo-register';
export const MAX_REGISTER_BYTES = 500_000;
export const MAX_REGISTER_ROWS = 200;

/** A short, stable label for one register file, so the same file is not imported twice: "reg-" + 8 hex of SHA-256. */
// The label every work item from the bundled exercise register carries (demo/exercise-register.csv). A test checks
// it against the file, so a change to the register must change it too. "Clear exercise data" deletes by it.
export const EXERCISE_LABEL = 'reg-063df69a';

export async function registerLabel(csvText) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(csvText));
  return `reg-${[...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const field = (label, value) => ({ type: 'paragraph', content: [text(`${label}: `, [{ type: 'strong' }]), text(value || '–')] });

/** The work item description, in Atlassian Document Format: the register row, field by field. */
export function describeItem(item, { registerName, assessmentDate }) {
  const risk = item.risk ? `${item.risk}${item.residualRisk ? ` (residual after treatment: ${item.residualRisk})` : ''}` : '';
  return {
    type: 'doc',
    version: 1,
    content: [
      field('Treatment', item.treatment),
      field('Value or asset', item.asset),
      field('Threat', item.threat),
      field('Trigger', item.trigger),
      field('Result of threat', item.result),
      field('Risk', risk),
      field('Priority', item.priority),
      ...(item.waitsFor.length ? [field('Waits for', item.waitsFor.join(', '))] : []),
      { type: 'paragraph', content: [text(`Imported from ${registerName || 'a risk register'}, row ${item.ref}. Assessment date ${assessmentDate}.`, [{ type: 'em' }])] },
    ],
  };
}

const without = (names, fields) => Object.fromEntries(Object.entries(fields).filter(([name]) => !names.includes(name)));

/**
 * The fields an import would set that this work type does not have. Jira refuses a whole work item over one such
 * field, and a new site's work types differ. `labels` is not optional: it is what stops a second import.
 * @param available field ids from Jira's create metadata, or null when they could not be read (nothing is left out)
 */
export function fieldsToLeaveOut(available) {
  return available ? ['duedate', 'description'].filter((name) => !available.includes(name)) : [];
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * One entry for Jira's bulk create, plus what the resolver needs afterwards.
 * `geometry` is the chosen asset's feature (or null when the planner will place the job later).
 * `checked` is { findings, measureCrs, property } from the geometry engine, or null without geometry.
 */
export function buildIssue(item, { projectId, issueTypeId, label, registerName, assessmentDate, checked, leaveOut = [] }) {
  const register = {
    v: 1,
    ref: item.ref,
    theme: item.theme || null,
    risk: item.risk,
    residualRisk: item.residualRisk,
    priority: item.bucket,
    weather: item.weather,
    waitsFor: item.waitsFor,
    register: label,
    assessmentDate,
  };
  return {
    fields: without(leaveOut, {
      project: { id: String(projectId) },
      issuetype: { id: String(issueTypeId) },
      summary: item.summary.slice(0, 255),
      description: describeItem(item, { registerName, assessmentDate }),
      ...(item.dueDate ? { duedate: item.dueDate } : {}),
      labels: [label, ...(item.risk ? [`risk-${slug(item.risk)}`] : []), ...(item.theme ? [slug(item.theme)] : [])],
    }),
    properties: [
      { key: REGISTER_PROPERTY_KEY, value: register },
      ...(checked ? [{ key: checked.propertyKey, value: checked.property }] : []),
    ],
  };
}

/**
 * The issue property that shows the app's work item panel on a new work item. Jira keeps a panel hidden until
 * someone adds it with the Apps button, and stores that choice in this property; an imported job would
 * otherwise open with no "Location & constraints" panel. The format is Jira's own and is not documented, so the
 * import never depends on it: a wrong key or value only means the panel must be added by hand.
 * Key: the module's extension ARI. Value: one entry per added panel.
 */
export function panelProperty({ appId, environmentId, moduleKey, now = Date.now(), id }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(appId)) || !/^[0-9a-f-]{36}$/i.test(String(environmentId)) || !/^[a-z0-9-]+$/.test(String(moduleKey))) return null;
  const entry = id ?? Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  return {
    key: `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/${moduleKey}`,
    value: [{ added: now, id: entry, collapsed: false }],
  };
}

/**
 * The REST path that stores the panel property on one work item. Forge's `route` refuses a value with a slash in
 * it, and the property key is an ARI full of them, so the key is encoded here; both parts are checked first.
 */
export function panelPropertyPath(issueId, key) {
  if (!/^\d{1,18}$/.test(String(issueId)) || !/^ari:cloud:ecosystem::extension\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/static\/[a-z0-9-]+$/i.test(String(key))) return null;
  return `/rest/api/3/issue/${issueId}/properties/${encodeURIComponent(key)}`;
}

/**
 * Turn the planner's choices into job geometry. `choices` maps a row ref to an asset id, or to null for
 * "place later"; a row with no entry takes its best candidate if that is exact or likely, otherwise nothing.
 * Asset ids are checked against the known assets: an unknown id is an error, never a silent skip.
 */
export function chooseGeometry(items, choices, assetFeatures) {
  const byId = new Map(assetFeatures.map((f) => [f.properties.id, f]));
  return items.map((item) => {
    const chosen = Object.hasOwn(choices ?? {}, item.ref)
      ? choices[item.ref]
      : (item.candidates.find((c) => c.confidence === 'exact' || c.confidence === 'likely')?.assetId ?? null);
    if (chosen === null || chosen === '') return { ref: item.ref, assetId: null, geometry: null };
    const feature = byId.get(chosen);
    if (!feature) throw new Error(`Row ${item.ref}: "${chosen}" is not an asset on this map.`);
    return { ref: item.ref, assetId: chosen, geometry: validateJob(feature) };
  });
}
