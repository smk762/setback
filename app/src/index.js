import * as ResolverModule from '@forge/resolver';
import * as ForgeApi from '@forge/api';
import { kvs } from '@forge/kvs';
import { checkJobParts, describe, indexLayer, measureCrsOf } from './geo/checks.js';
import { gateDecision } from './geo/gate.js';
import { JOB_PROPERTY_KEY, jobProperty, jobStatus, validateJob } from './geo/job-record.js';
import { checkedLayers, publicLayers } from './geo/layers/index.js';
import { STYLES_STORAGE_KEY, applyStyles, cleanStyles } from './geo/layers/styles.js';
import { assetIndex, exerciseAssets } from './geo/layers/exercise-assets.js';
import { readRegister } from './import/register.js';
import { MAX_REGISTER_BYTES, MAX_REGISTER_ROWS, REGISTER_PROPERTY_KEY, buildIssue, chooseGeometry, registerLabel } from './import/create.js';

// @forge/resolver is CommonJS; under ESM bundling the class can sit on .default or .default.default.
const Resolver = ResolverModule.default?.default ?? ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
const indexed = checkedLayers.map(indexLayer); // bundled demo layers; an admin-managed store replaces this

// Same CommonJS interop caution for @forge/api.
const forgeApi = ForgeApi.default?.asUser ? ForgeApi.default : ForgeApi;
const route = ForgeApi.route ?? ForgeApi.default?.route;

// The issue always comes from the resolver context, never from the payload. The numeric id is the
// storage key because an issue key changes when the work item moves project.
const issueIdOf = (context) => context?.extension?.issue?.id;
const storageKey = (issueId) => `job:${issueId}`;

/**
 * Write or delete the job's entity property as the current user. Jira requires Edit issues for both,
 * so this is also the permission check: it runs before app storage is touched.
 */
async function writeProperty(issueId, value) {
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/issue/${issueId}/properties/${JOB_PROPERTY_KEY}`, {
    method: value === null ? 'DELETE' : 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: value === null ? undefined : JSON.stringify(value),
  });
  if (res.ok || (value === null && res.status === 404)) return;
  console.error(`entity property ${value === null ? 'DELETE' : 'PUT'} failed: ${res.status} ${await res.text()}`);
  if (res.status === 403 || res.status === 401) throw new Error('You need the Edit issues permission to change this job.');
  throw new Error(`Jira did not accept the job (HTTP ${res.status}).`);
}

// Restricted layers never leave the server. Site style settings, if any, are laid over the default styles.
resolver.define('getLayers', async () => {
  let overrides = null;
  try { overrides = await kvs.get(STYLES_STORAGE_KEY); } catch { /* defaults are drawn */ }
  return applyStyles(publicLayers, overrides);
});

// --- Site-wide layer styles: read by everyone, changed by Jira administrators only ----------------
async function isAdmin() {
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
  return res.ok && (await res.json()).permissions?.ADMINISTER?.havePermission === true;
}
resolver.define('getStyleSettings', async () => ({
  canEdit: await isAdmin().catch(() => false),
  custom: Object.keys((await kvs.get(STYLES_STORAGE_KEY)) ?? {}),
  defaults: Object.fromEntries(publicLayers.map((l) => [l.id, l.style])),
}));
resolver.define('saveStyles', async ({ payload }) => {
  if (!(await isAdmin())) throw new Error('Only a Jira administrator can change the layer styles.');
  // `null` puts every layer back to its default.
  if (payload?.styles == null) return (await kvs.delete(STYLES_STORAGE_KEY), { saved: 0 });
  const styles = cleanStyles(payload.styles, publicLayers.map((l) => l.id));
  await kvs.set(STYLES_STORAGE_KEY, styles);
  return { saved: Object.keys(styles).length };
});

resolver.define('checkGeometry', ({ payload }) => checkJobParts(validateJob(payload?.geometry), indexed));

resolver.define('getJob', async ({ context }) => {
  const id = issueIdOf(context);
  return { onIssue: Boolean(id), onProject: !id && Boolean(projectOf(context)?.id), job: id ? ((await kvs.get(storageKey(id))) ?? null) : null };
});

resolver.define('saveJob', async ({ payload, context }) => {
  const id = issueIdOf(context);
  if (!id) throw new Error('A job can only be saved from a work item.');
  const geometry = validateJob(payload?.geometry);
  const record = {
    geometry,
    findings: checkJobParts(geometry, indexed),
    measureCrs: measureCrsOf(geometry),
    savedAt: new Date().toISOString(),
  };
  await writeProperty(id, jobProperty(record));
  await kvs.set(storageKey(id), record);
  return { findings: record.findings, savedAt: record.savedAt, measureCrs: record.measureCrs };
});

resolver.define('deleteJob', async ({ context }) => {
  const id = issueIdOf(context);
  if (!id) throw new Error('A job can only be removed from a work item.');
  await writeProperty(id, null);
  await kvs.delete(storageKey(id));
  return { deleted: true };
});

// --- Risk register import --------------------------------------------------------------------------
// The register is parsed here, on the server, from the CSV text itself, for the preview and again for the
// import: the browser sends the file and the planner's asset choices, never the rows to create.
const projectOf = (context) => context?.extension?.project;
const jira = async (path, options = {}) =>
  forgeApi.asUser().requestJira(path, { ...options, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...options.headers } });

function parseRegister(payload) {
  const csv = String(payload?.csv ?? '');
  if (!csv.trim()) throw new Error('Choose a register file first.');
  if (new TextEncoder().encode(csv).length > MAX_REGISTER_BYTES) throw new Error('The register is over 500 kB. Split it into smaller files.');
  const assessmentDate = String(payload?.assessmentDate ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(assessmentDate)) throw new Error('Enter the assessment date.');
  const asapDays = Math.min(90, Math.max(1, Math.round(Number(payload?.asapDays) || 14)));
  const read = readRegister(csv, { assessmentDate, asapDays, assets: assetIndex });
  if (read.items.length > MAX_REGISTER_ROWS) throw new Error(`The register has ${read.items.length} rows; the limit is ${MAX_REGISTER_ROWS}.`);
  return { csv, assessmentDate, asapDays, ...read };
}

resolver.define('previewRegister', ({ payload }) => {
  const { items, problems, assessmentDate, asapDays } = parseRegister(payload);
  return { items, problems, assessmentDate, asapDays, assets: assetIndex };
});

resolver.define('importRegister', async ({ payload, context }) => {
  const project = projectOf(context);
  if (!project?.id) throw new Error('A register can only be imported from a project page.');
  const { csv, items: allItems, problems, assessmentDate } = parseRegister(payload);
  if (problems.length) throw new Error(problems.join(' '));
  if (!allItems.length) throw new Error('The register has no rows to import.');
  // The page sends the register in small batches so it can show progress: `start` and `count` pick the rows
  // for this call, and the links are added by `linkRegister` once every batch is in. Without them, one call
  // does everything.
  const batched = Number.isInteger(payload?.start);
  const from = batched ? Math.max(0, payload.start) : 0;
  const items = batched ? allItems.slice(from, from + Math.min(50, Math.max(1, Number(payload.count) || 1))) : allItems;
  if (!items.length) throw new Error('There are no register rows at that position.');

  // One file, one import: the label is a hash of the file. Checked when the import starts.
  const label = await registerLabel(csv);
  const existing = await jira(route`/rest/api/3/search/jql?jql=${`project = ${Number(project.id)} AND labels = "${label}"`}&fields=key&maxResults=100`);
  if (!existing.ok) throw new Error(`Jira could not be searched (HTTP ${existing.status}).`);
  const already = (await existing.json()).issues ?? [];
  if (already.length && from === 0) return { alreadyImported: true, count: already.length, label, keys: already.map((i) => i.key) };

  const typesRes = await jira(route`/rest/api/3/issue/createmeta/${project.id}/issuetypes`);
  if (!typesRes.ok) throw new Error('You need permission to create work items in this project.');
  const types = ((await typesRes.json()).issueTypes ?? []).filter((t) => !t.subtask);
  const type = types.find((t) => t.name === 'Task') ?? types.find((t) => t.hierarchyLevel === 0) ?? types[0];
  if (!type) throw new Error('This project has no work type to create.');

  const geometry = chooseGeometry(items, payload?.choices, exerciseAssets.features);
  const registerName = String(payload?.fileName ?? '').replace(/[^\w .()-]/g, '').slice(0, 80);
  const savedAt = new Date().toISOString();
  const records = geometry.map(({ geometry: g }) =>
    g ? { geometry: g, findings: checkJobParts(g, indexed), measureCrs: measureCrsOf(g), savedAt } : null,
  );
  const issueUpdates = items.map((item, n) =>
    buildIssue(item, {
      projectId: project.id,
      issueTypeId: type.id,
      label,
      registerName,
      assessmentDate,
      checked: records[n] ? { propertyKey: JOB_PROPERTY_KEY, property: jobProperty(records[n]) } : null,
    }),
  );

  // Jira's bulk create takes 50 at a time and reports failures by position within the call.
  const created = new Array(items.length).fill(null);
  const failed = [];
  for (let start = 0; start < issueUpdates.length; start += 50) {
    const chunk = issueUpdates.slice(start, start + 50);
    const res = await jira(route`/rest/api/3/issue/bulk`, { method: 'POST', body: JSON.stringify({ issueUpdates: chunk }) });
    const body = await res.json().catch(() => ({}));
    const bad = new Map((body.errors ?? []).map((e) => [e.failedElementNumber, e]));
    let next = 0;
    chunk.forEach((_, i) => {
      if (bad.has(i)) {
        const e = bad.get(i).elementErrors ?? {};
        failed.push({ ref: items[start + i].ref, message: [...(e.errorMessages ?? []), ...Object.entries(e.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ') || `HTTP ${res.status}` });
      } else if (body.issues?.[next]) created[start + i] = body.issues[next++];
      else failed.push({ ref: items[start + i].ref, message: `HTTP ${res.status}` });
    });
  }

  // Full geometry and findings go to app storage, keyed by issue id, as for a job drawn by hand.
  const stores = created.map((issue, n) => (issue && records[n] ? () => kvs.set(storageKey(issue.id), records[n]) : null)).filter(Boolean);
  for (let i = 0; i < stores.length; i += 8) await Promise.all(stores.slice(i, i + 8).map((store) => store()));

  // "Waits for" becomes a Blocks link: the predecessor blocks the row that waits.
  const keyOf = new Map(items.map((item, n) => [item.ref, created[n]?.key]));
  const linkResults = batched ? [] : await addLinks(items, keyOf);

  return {
    total: allItems.length,
    label,
    workType: type.name,
    created: items.map((item, n) => created[n] && { ref: item.ref, key: created[n].key, placed: Boolean(records[n]), status: records[n] ? jobStatus(records[n].findings) : null }).filter(Boolean),
    failed,
    links: linkResults.filter(Boolean).length,
    linksFailed: linkResults.filter((ok) => !ok).length,
  };
});

const addLinks = (items, keyOf) =>
  Promise.all(
    items
      .flatMap((item) => item.waitsFor.map((ref) => [keyOf.get(ref), keyOf.get(item.ref)]))
      .filter(([a, b]) => a && b)
      .map(([predecessor, successor]) =>
        jira(route`/rest/api/3/issueLink`, {
          method: 'POST',
          body: JSON.stringify({ type: { name: 'Blocks' }, inwardIssue: { key: predecessor }, outwardIssue: { key: successor } }),
        }).then((r) => r.ok, () => false),
      ),
  );

// Last step of a batched import: add the "waits for" links. Which rows wait on which comes from the register,
// parsed here; the page supplies only the work item keys it was given, and each must be a key in this project.
// The links are made as the user, so nothing can be linked that they could not link in Jira themselves.
resolver.define('linkRegister', async ({ payload, context }) => {
  const project = projectOf(context);
  if (!project?.key) throw new Error('A register can only be imported from a project page.');
  const { items, problems } = parseRegister(payload);
  if (problems.length) throw new Error(problems.join(' '));
  const ours = new RegExp(`^${project.key.replace(/[^A-Za-z0-9_]/g, '')}-\\d{1,9}$`);
  const keyOf = new Map(Object.entries(payload?.keys ?? {}).filter(([, key]) => typeof key === 'string' && ours.test(key)));
  const results = await addLinks(items, keyOf);
  return { links: results.filter(Boolean).length, linksFailed: results.filter((ok) => !ok).length };
});

/** Every job in the project that has a location, for the project map. */
resolver.define('listJobs', async ({ context }) => {
  const project = projectOf(context);
  if (!project?.id) return [];
  const jql = `project = ${Number(project.id)} AND geoStatus is not EMPTY ORDER BY key ASC`;
  const res = await jira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary,status,duedate&properties=${`${JOB_PROPERTY_KEY},${REGISTER_PROPERTY_KEY}`}&maxResults=200`);
  if (!res.ok) throw new Error(`Jira could not list the jobs (HTTP ${res.status}).`);
  const origin = await siteOrigin({ context: { jira: {} } });
  return ((await res.json()).issues ?? [])
    .filter((i) => i.properties?.[JOB_PROPERTY_KEY]?.geojson)
    .map((i) => {
      const job = i.properties[JOB_PROPERTY_KEY];
      return {
        key: i.key,
        url: origin ? `${origin}/browse/${i.key}` : null,
        summary: i.fields?.summary,
        workflowStatus: i.fields?.status?.name,
        dueDate: i.fields?.duedate ?? null,
        status: job.status,
        findingsTotal: job.findingsTotal,
        findings: job.findings ?? [],
        risk: i.properties[REGISTER_PROPERTY_KEY]?.risk ?? null,
        ref: i.properties[REGISTER_PROPERTY_KEY]?.ref ?? null,
        geojson: job.geojson,
      };
    });
});

export const handler = resolver.getDefinitions();

// --- Workflow validator: the dispatch gate -------------------------------------------------------
// Jira calls this on every transition the validator is attached to. The issue id comes from Jira.
export async function validate({ issue }) {
  try {
    return gateDecision(issue?.id ? await kvs.get(storageKey(issue.id)) : null);
  } catch (e) {
    console.error('dispatch gate failed', e);
    return { result: false, errorMessage: 'The constraint check could not be read, so this transition is held. Try again.' };
  }
}

// --- Rovo actions (also exposed as MCP tools) ----------------------------------------------------
// Inputs are extracted by a language model, so they are validated and every read goes through Jira
// as the current user: a job the user cannot view is not returned. Answers come from the stored,
// deterministic findings; nothing is computed by the model.
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{1,9}-[0-9]{1,9}$/;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,9}$/;

// The site origin for work item links: from the action context when Rovo supplies it, otherwise from
// Jira's own serverInfo (external MCP clients send no context). Cached per runtime; null if neither works,
// in which case no link is returned and the agent is told not to make one up.
let cachedOrigin;
async function siteOrigin(payload) {
  try {
    return new URL(payload?.context?.jira?.url).origin;
  } catch {
    /* no context: fall through */
  }
  if (cachedOrigin === undefined) {
    try {
      const res = await forgeApi.asUser().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
      cachedOrigin = res.ok ? new URL((await res.json()).baseUrl).origin : null;
    } catch {
      cachedOrigin = null;
    }
  }
  return cachedOrigin;
}

const jobView = (key, p, extra = {}, origin = null) => ({
  workItem: key,
  ...(origin ? { url: `${origin}/browse/${key}` } : {}),
  ...extra,
  status: p.status,
  checkedAt: p.savedAt,
  crs: p.crs,
  measuredIn: p.measureCrs ?? undefined,
  parts: p.parts ?? 1,
  findingsTotal: p.findingsTotal,
  findings: (p.findings ?? []).map((f) => ({ rule: f.rule, part: f.part, layer: f.layerName, feature: f.featureName, detail: describe(f) })),
});

export async function jobFindings(payload) {
  const key = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!ISSUE_KEY.test(key)) return { error: 'Give a work item key such as WORKS-1.' };
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${JOB_PROPERTY_KEY}`, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) return { workItem: key, error: 'No saved job location on this work item, or you cannot view it.' };
  if (!res.ok) return { workItem: key, error: `Jira returned HTTP ${res.status}.` };
  return jobView(key, (await res.json()).value, {}, await siteOrigin(payload));
}

export async function flaggedJobs(payload) {
  const status = String(payload?.status ?? 'blocked').trim().toLowerCase();
  if (!['blocked', 'warn', 'clear'].includes(status)) return { error: 'status must be blocked, warn or clear.' };
  const project = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (project && !PROJECT_KEY.test(project)) return { error: 'projectKey is not a valid project key.' };
  const jql = `geoStatus = "${status}"${project ? ` AND project = "${project}"` : ''} ORDER BY updated DESC`;
  const res = await forgeApi.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&fields=summary,status,duedate&properties=${JOB_PROPERTY_KEY}&maxResults=50`,
    { headers: { Accept: 'application/json' } },
  );
  if (!res.ok) return { error: `Jira returned HTTP ${res.status}.` };
  const { issues = [] } = await res.json();
  const origin = await siteOrigin(payload);
  return {
    status,
    project: project || 'all projects you can view',
    count: issues.length,
    jobs: issues
      .filter((i) => i.properties?.[JOB_PROPERTY_KEY])
      .map((i) =>
        jobView(i.key, i.properties[JOB_PROPERTY_KEY], {
          summary: i.fields?.summary,
          workflowStatus: i.fields?.status?.name,
          dueDate: i.fields?.duedate ?? null,
        }, origin),
      ),
  };
}
