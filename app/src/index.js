import * as ResolverModule from '@forge/resolver';
import * as ForgeApi from '@forge/api';
import { kvs } from '@forge/kvs';
import { checkJobParts, describe, indexLayer, measureCrsOf } from './geo/checks.js';
import { gateDecision } from './geo/gate.js';
import { JOB_PROPERTY_KEY, jobProperty, validateJob } from './geo/job-record.js';
import { checkedLayers, publicLayers } from './geo/layers/index.js';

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

resolver.define('getLayers', () => publicLayers); // restricted layers never leave the server

resolver.define('checkGeometry', ({ payload }) => checkJobParts(validateJob(payload?.geometry), indexed));

resolver.define('getJob', async ({ context }) => {
  const id = issueIdOf(context);
  return { onIssue: Boolean(id), job: id ? ((await kvs.get(storageKey(id))) ?? null) : null };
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
