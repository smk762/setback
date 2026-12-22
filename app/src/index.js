import * as ResolverModule from '@forge/resolver';
import * as ForgeApi from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { checkJobParts, describe, indexLayer, measureCrsOf } from './geo/checks.js';
import { evidenceDecision, gateDecision } from './geo/gate.js';
import { JOB_PROPERTY_KEY, jobProperty, jobStatus, validateJob } from './geo/job-record.js';
import { checkedLayers, publicLayers } from './geo/layers/index.js';
import { STYLES_STORAGE_KEY, applyStyles, cleanStyles } from './geo/layers/styles.js';
import { assetIndex, registerAssets } from './geo/layers/exercise-assets.js';
import { CATALOGUE } from './geo/sources/catalogue.js';
import { esriToGeometry, queryService } from './geo/sources/arcgis.js';
import { measureCrs } from './geo/crs.js';
import { MAX_FEATURES, MAX_SITE_LAYERS, chunkFeatures, cleanBbox, cleanFeatures, cleanLayerMeta, layerId, paletteStyle } from './geo/site-layers.js';
import { KIND_LABEL, MAX_PHOTOS, adderIds, cleanPhoto, photoLayer, withAdderNames } from './geo/photos.js';
import { DECISION_PERMISSIONS, carryClearances, clearFinding, decisionRefusal, howToClear, sameFindings, signerIds, unclearFinding, withNames } from './geo/clearance.js';
import { dispatchAnswer, dispatchPlan, projectSummary } from './geo/dispatch.js';
import { JOB_PREFIX, PHOTOS_PREFIX, accountsOf, forgetInJob, forgetInPhotos } from './geo/personal-data.js';
import { blockersOf, sequenceDecision, sequenceNotes, sequenceOf } from './geo/sequence.js';
import * as turf from '@turf/turf';
import { readRegister } from './import/register.js';
import { EXERCISE_LABEL, MAX_REGISTER_BYTES, MAX_REGISTER_ROWS, REGISTER_PROPERTY_KEY, buildIssue, chooseGeometry, fieldsToLeaveOut, panelProperty, panelPropertyPath, registerLabel } from './import/create.js';

// @forge/resolver is CommonJS; under ESM bundling the class can sit on .default or .default.default.
const Resolver = ResolverModule.default?.default ?? ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
const bundledIndexed = checkedLayers.map(indexLayer); // the bundled demo layers; site layers are added per call

// Same CommonJS interop caution for @forge/api.
const forgeApi = ForgeApi.default?.asUser ? ForgeApi.default : ForgeApi;
const route = ForgeApi.route ?? ForgeApi.default?.route;
const assumeTrustedRoute = ForgeApi.assumeTrustedRoute ?? ForgeApi.default?.assumeTrustedRoute;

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

// --- Site layers: added by an administrator, kept in app storage ------------------------------------
// `site-layers` lists the layer ids with a version number; each layer has a description at `site-layer:<id>`
// and its features in pieces at `site-layer:<id>:<n>`. A warm function keeps the built set until the version moves.
const SITE_INDEX_KEY = 'site-layers';
const siteLayerKey = (id, n) => `site-layer:${id}${n == null ? '' : `:${n}`}`;
let siteCache = { version: null, layers: [], indexed: [] };

async function siteIndex() {
  return (await kvs.get(SITE_INDEX_KEY)) ?? { version: 0, ids: [] };
}
async function siteLayers() {
  const index = await siteIndex();
  if (siteCache.version === index.version) return siteCache;
  const layers = (await Promise.all(index.ids.map(async (id) => {
    const meta = await kvs.get(siteLayerKey(id));
    if (!meta) return null;
    const pieces = await Promise.all(Array.from({ length: meta.chunks }, (_, n) => kvs.get(siteLayerKey(id, n))));
    return { ...meta, features: pieces.flatMap((piece) => piece?.features ?? []) };
  }))).filter(Boolean);
  siteCache = { version: index.version, layers, indexed: layers.filter((l) => !l.context).map(indexLayer) };
  return siteCache;
}
/** Every layer a job is checked against: the bundled ones and the site's own. */
async function allIndexed() {
  try { return [...bundledIndexed, ...(await siteLayers()).indexed]; } catch (e) {
    console.error(`site layers could not be read: ${e?.message ?? e}`);
    return bundledIndexed;
  }
}
/** Every layer a browser may be given. Restricted layers never leave the server. */
async function allPublic() {
  const site = await siteLayers().then((s) => s.layers, () => []);
  return [...publicLayers, ...site.filter((l) => !l.restricted)];
}

// Site style settings, if any, are laid over the default styles. The project's field photos, if it has any,
// come last as a layer of their own.
resolver.define('getLayers', async ({ context }) => {
  let overrides = null;
  try { overrides = await kvs.get(STYLES_STORAGE_KEY); } catch { /* defaults are drawn */ }
  const layers = applyStyles(await allPublic(), overrides);
  const photos = await projectPhotos(context).then(namedPhotos, () => []);
  return photos.length ? [...layers, photoLayer(photos)] : layers;
});

// --- Field photos -----------------------------------------------------------------------------------
// The picture is a Jira attachment the page uploads to the work item as the user. What is kept here is the
// record that places it on the map, in one list per project.
const photosKey = (projectId) => `photos:${projectId}`;
const projectIdOf = (context) => context?.extension?.project?.id;
async function projectPhotos(context) {
  const projectId = projectIdOf(context);
  return projectId ? ((await kvs.get(photosKey(projectId)))?.items ?? []) : [];
}

// The project's photos as map features. An open page asks for this every so often, so a photo a crew has just
// added shows up on the office's map without a reload.
resolver.define('getPhotos', async ({ context }) => photoLayer(await namedPhotos(await projectPhotos(context))).features);

// --- People's names ---------------------------------------------------------------------------------
// The app stores the account id of whoever cleared a block or added a photo, never a copy of their name. The name
// is asked of Jira each time it is shown, as the viewer, so a renamed or closed account and the person's profile
// visibility are respected. If Jira gives no name, the page says "a Jira user".
async function displayNames(accountIds) {
  const names = new Map();
  for (let i = 0; i < accountIds.length; i += 100) {
    const ids = accountIds.slice(i, i + 100);
    const query = new URLSearchParams([...ids.map((id) => ['accountId', id]), ['maxResults', String(ids.length)]]);
    try {
      const res = await asUserJira(route`/rest/api/3/user/bulk?${query}`, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      for (const u of (await res.json()).values ?? []) if (u.accountId && u.displayName) names.set(u.accountId, u.displayName);
    } catch { /* shown as "a Jira user" */ }
  }
  return names;
}
const namedPhotos = async (photos) => withAdderNames(photos, await displayNames(adderIds(photos)));
const namedFindings = async (findings) => withNames(findings, await displayNames(signerIds(findings)));

// The work item an action is about. On a work item it comes from the context. On the project page the user
// names one, and Jira is asked whether it is in this project before anything is done.
async function issueFor(context, payload) {
  const projectId = projectIdOf(context);
  if (!projectId) throw new Error('This can only be done from a work item or a project page.');
  const here = context?.extension?.issue;
  if (here?.id) return { id: String(here.id), key: here.key, projectId };
  const key = String(payload?.issueKey ?? '');
  if (!/^[A-Za-z][A-Za-z0-9_]{1,19}-\d{1,9}$/.test(key)) throw new Error('Choose the work item.');
  const found = await jira(route`/rest/api/3/issue/${key}?fields=project`);
  if (!found.ok) throw new Error(`Jira could not read ${key} (HTTP ${found.status}).`);
  const body = await found.json();
  if (String(body.fields?.project?.id) !== String(projectId)) throw new Error('That work item is not in this project.');
  return { id: String(body.id), key: body.key, projectId };
}

// --- Clearing a block on evidence ---------------------------------------------------------------------
// The decision is signed by posting a comment on the work item as the user: Jira's own history then holds it,
// and the comment's author is the name recorded against the finding. Posting needs the user's own permission
// to comment, and saving the job needs their permission to edit it.
const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
// Asked of Jira before the comment is posted: a comment that went in before the job save was refused would
// leave a decision in the work item's history that never took effect.
async function mayRecordDecision(issue) {
  const res = await jira(route`/rest/api/3/mypermissions?issueId=${issue.id}&permissions=${DECISION_PERMISSIONS.join(',')}`);
  if (!res.ok) throw new Error(`Jira could not confirm your permissions on ${issue.key} (HTTP ${res.status}).`);
  const refusal = decisionRefusal((await res.json()).permissions, issue.key);
  if (refusal) throw new Error(refusal);
}
async function signWithComment(issueId, lines) {
  const res = await jira(route`/rest/api/3/issue/${issueId}/comment`, { method: 'POST', body: JSON.stringify({ body: { type: 'doc', version: 1, content: lines.map(paragraph) } }) });
  if (res.status === 403 || res.status === 401) throw new Error('You need permission to comment on this work item to record the decision.');
  if (!res.ok) throw new Error(`Jira did not record the decision (HTTP ${res.status}).`);
  const accountId = String((await res.json()).author?.accountId ?? '');
  if (!accountId) throw new Error('Jira recorded the decision without an author. Reload and look again.');
  return { accountId };
}
const jobSummary = async (record) => { const p = jobProperty(record); return { status: p.status, findings: await namedFindings(p.findings), findingsTotal: p.findingsTotal }; };

resolver.define('clearFinding', async ({ payload, context }) => {
  const issue = await issueFor(context, payload);
  const record = await kvs.get(storageKey(issue.id));
  if (!record?.findings) throw new Error('This work item has no checked job location.');
  const photo = (await projectPhotos(context)).find((p) => p.attachmentId === String(payload?.attachmentId ?? '') && p.issueId === issue.id);
  if (!photo) throw new Error('The evidence must be a field photo on this work item.');
  const layers = new Map((await allIndexed()).map(({ layer }) => [layer.id, layer]));
  const draft = { at: new Date().toISOString(), evidence: { attachmentId: photo.attachmentId, caption: photo.caption, kind: photo.kind }, note: payload?.note };
  // Checked in full before anything is written, so a refusal leaves no comment behind.
  const [finding] = clearFinding(record.findings, payload?.ref, { ...draft, by: { accountId: 'check' } }, layers).filter((f) => f.cleared && f.cleared.at === draft.at);
  await mayRecordDecision(issue);
  const by = await signWithComment(issue.id, [
    `Cleared a block on evidence: ${finding.layerName}: ${describe(finding)}.`,
    `Evidence: field photo "${photo.caption}" (${photo.fileName}), kind ${KIND_LABEL[photo.kind] ?? 'Other'}.${finding.cleared.note ? ` Note: ${finding.cleared.note}` : ''}`,
  ]);
  const next = { ...record, findings: clearFinding(record.findings, payload.ref, { ...draft, by }, layers) };
  await writeProperty(issue.id, jobProperty(next));
  await kvs.set(storageKey(issue.id), next);
  return { key: issue.key, ...(await jobSummary(next)) };
});

resolver.define('withdrawClearance', async ({ payload, context }) => {
  const issue = await issueFor(context, payload);
  const record = await kvs.get(storageKey(issue.id));
  if (!record?.findings) throw new Error('This work item has no checked job location.');
  const findings = unclearFinding(record.findings, payload?.ref);
  const was = record.findings.find((f) => f.cleared && !findings.includes(f));
  await mayRecordDecision(issue);
  await signWithComment(issue.id, [`Withdrew the clearance of: ${was.layerName}: ${describe(was)}. The block holds again.`]);
  const next = { ...record, findings };
  await writeProperty(issue.id, jobProperty(next));
  await kvs.set(storageKey(issue.id), next);
  return { key: issue.key, ...(await jobSummary(next)) };
});

resolver.define('addPhoto', async ({ payload, context }) => {
  const issue = await issueFor(context, payload);
  const projectId = issue.projectId;
  const photo = cleanPhoto(payload);
  // The attachment must really be on this work item, as Jira shows it to this user.
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/issue/${issue.id}?fields=attachment`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Jira could not read the work item (HTTP ${res.status}).`);
  const attached = ((await res.json()).fields?.attachment ?? []).find((a) => String(a.id) === photo.attachmentId);
  if (!attached) throw new Error('That photo is not attached to this work item.');
  if (!/^image\//.test(attached.mimeType ?? '')) throw new Error('That attachment is not an image.');
  const items = (await projectPhotos(context)).filter((p) => p.attachmentId !== photo.attachmentId); // the same picture placed again replaces its record
  if (items.length >= MAX_PHOTOS) throw new Error(`This project already has ${MAX_PHOTOS} photos on the map. Remove some first.`);
  // Who added it: the person Jira records as the attachment's author, kept as the account id only.
  const addedBy = attached.author?.accountId ? { accountId: String(attached.author.accountId) } : null;
  const record = { ...photo, fileName: attached.filename ?? photo.fileName, issueId: String(issue.id), issueKey: issue.key, addedBy, addedAt: new Date().toISOString() };
  await kvs.set(photosKey(projectId), { items: [...items, record] });
  const [named] = await namedPhotos([record]);
  return { photo: named, count: items.length + 1 };
});

// Takes a photo off the map. With `deleteAttachment` the picture is also deleted from the work item, as the
// user, so Jira's own permission to delete attachments decides; otherwise it stays attached.
resolver.define('removePhoto', async ({ payload, context }) => {
  const projectId = projectIdOf(context);
  const items = await projectPhotos(context);
  const photo = items.find((p) => p.attachmentId === String(payload?.attachmentId ?? ''));
  if (!projectId || !photo) throw new Error('That photo is not on this project\'s map.');
  // A work item deleted in Jira takes its attachments with it, and no one has a permission on it any more, so
  // the photo's record is left behind. Then the person needs Edit issues in the project to take it off the map.
  const itemGone = (await asAppJira(route`/rest/api/3/issue/${photo.issueId}?fields=project`, { headers: { Accept: 'application/json' } })).status === 404;
  const scope = itemGone ? route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=EDIT_ISSUES` : route`/rest/api/3/mypermissions?issueId=${photo.issueId}&permissions=EDIT_ISSUES`;
  const res = await forgeApi.asUser().requestJira(scope, { headers: { Accept: 'application/json' } });
  if (!res.ok || (await res.json()).permissions?.EDIT_ISSUES?.havePermission !== true) {
    throw new Error(itemGone ? 'You need the Edit issues permission in this project to remove a photo from the map.' : `You need the Edit issues permission on ${photo.issueKey} to remove its photo from the map.`);
  }
  let deleted = itemGone; // the picture went with the work item
  if (payload?.deleteAttachment === true && !itemGone) {
    const gone = await forgeApi.asUser().requestJira(route`/rest/api/3/attachment/${photo.attachmentId}`, { method: 'DELETE' });
    if (gone.status === 403 || gone.status === 401) throw new Error(`You do not have permission to delete this attachment from ${photo.issueKey}. You can still remove it from the map.`);
    if (!gone.ok && gone.status !== 404) throw new Error(`Jira did not delete the picture (HTTP ${gone.status}).`);
    deleted = true;
  }
  await kvs.set(photosKey(projectId), { items: items.filter((p) => p !== photo) });
  return { removed: photo.attachmentId, deleted };
});

const summary = ({ features, ...meta }) => meta;
async function requireAdmin() {
  if (!(await isAdmin())) throw new Error('Only a Jira administrator can change the map data.');
}
async function storeLayer(meta, features, index) {
  if (index.ids.length >= MAX_SITE_LAYERS && !index.ids.includes(meta.id)) throw new Error(`A site can hold ${MAX_SITE_LAYERS} added layers. Remove one first.`);
  const chunks = chunkFeatures(features);
  await Promise.all(chunks.map((piece, n) => kvs.set(siteLayerKey(meta.id, n), { features: piece })));
  const stored = { ...meta, crs: 'EPSG:7844', featureCount: features.length, chunks: chunks.length, addedAt: new Date().toISOString() };
  await kvs.set(siteLayerKey(meta.id), stored);
  await kvs.set(SITE_INDEX_KEY, { version: index.version + 1, ids: [...new Set([...index.ids, meta.id])] });
  return stored;
}

// A catalogue fetch that is too big is a matter of zooming in, not of editing a file.
const storeLayerForView = (meta, features, index) =>
  storeLayer(meta, features, index).catch((e) => {
    if (/larger than|too detailed/.test(e?.message ?? '')) throw new Error(`${meta.name}: there is too much data in this view to store. Zoom in and try again.`);
    throw e;
  });

/** What the "Map data" dialog shows: the site's layers, the catalogue, and whether this user may change them. */
resolver.define('getMapData', async () => {
  const [canEdit, site] = await Promise.all([isAdmin().catch(() => false), siteLayers().then((s) => s.layers, () => [])]);
  return {
    canEdit,
    limits: { layers: MAX_SITE_LAYERS, features: MAX_FEATURES },
    layers: site.map(summary),
    bundled: publicLayers.map((l) => ({ id: l.id, name: l.name, featureCount: l.features.length, source: l.source })),
    catalogue: CATALOGUE.map((c) => ({ id: c.id, name: c.name, about: c.about, source: c.source, licence: c.licence, attribution: c.attribution, terms: c.terms, rule: c.layer.rule, bufferM: c.layer.bufferM, context: Boolean(c.layer.context) })),
  };
});

// Upload: the page sends the description first, then the features in pieces small enough for one call, then
// asks for the layer to be switched on. Pieces wait under an upload key until then.
resolver.define('uploadLayer', async ({ payload }) => {
  await requireAdmin();
  const index = await siteIndex();
  if (payload?.step === 'start') {
    const meta = cleanLayerMeta(payload.layer);
    const uploadId = layerId(meta.name, index.ids);
    await kvs.set(`site-upload:${uploadId}`, { meta, pieces: 0, features: 0 });
    return { uploadId };
  }
  const uploadId = String(payload?.uploadId ?? '');
  const upload = /^site-[a-z0-9-]{1,48}$/.test(uploadId) ? await kvs.get(`site-upload:${uploadId}`) : null;
  if (!upload) throw new Error('The upload was not found. Start it again.');
  if (payload.step === 'piece') {
    const features = cleanFeatures(payload.features, { nameField: payload.nameField, numberFrom: upload.features });
    if (upload.features + features.length > MAX_FEATURES) throw new Error(`The layer has more than ${MAX_FEATURES} features. Split it, or cut it to the area you work in.`);
    await kvs.set(`site-upload:${uploadId}:${upload.pieces}`, { features });
    await kvs.set(`site-upload:${uploadId}`, { ...upload, pieces: upload.pieces + 1, features: upload.features + features.length });
    return { received: upload.features + features.length };
  }
  if (payload.step === 'finish') {
    const pieces = await Promise.all(Array.from({ length: upload.pieces }, (_, n) => kvs.get(`site-upload:${uploadId}:${n}`)));
    const features = pieces.flatMap((piece) => piece?.features ?? []);
    if (!features.length) throw new Error('The file has no features with a geometry.');
    const stored = await storeLayer({ id: uploadId, ...upload.meta, style: upload.meta.style ?? paletteStyle(index.ids.length), origin: 'upload', accuracyM: null }, features, index);
    await Promise.all([kvs.delete(`site-upload:${uploadId}`), ...pieces.map((_, n) => kvs.delete(`site-upload:${uploadId}:${n}`))]);
    return { layer: stored };
  }
  throw new Error('Unknown upload step.');
});

// Catalogue: fetch a listed public dataset for the area on the administrator's map and keep it as a site layer.
resolver.define('addCatalogueLayer', async ({ payload }) => {
  await requireAdmin();
  const entry = CATALOGUE.find((c) => c.id === payload?.id);
  if (!entry) throw new Error('That dataset is not in the catalogue.');
  const bbox = cleanBbox(payload.bbox);
  const crs = measureCrs(entry.zone);
  const raw = await queryService({ base: entry.base, service: entry.service, where: entry.where, fields: entry.fields, bbox, crs, fetchFn: forgeApi.fetch ?? fetch, maxFeatures: MAX_FEATURES });
  // Thinned to 2 m and rounded to 6 decimals: well inside the datasets' stated accuracy.
  const features = raw.flatMap((f) => {
    try {
      const geometry = f.geometry && esriToGeometry(f.geometry, crs.inverse);
      if (!geometry) return [];
      return [turf.truncate(turf.simplify(turf.feature(geometry, entry.props(f.attributes ?? {})), { tolerance: 2 / 111_195, highQuality: true }), { precision: 6 })];
    } catch {
      return []; // a shape that cannot be read is left out; `skipped` reports how many
    }
  });
  if (!features.length) throw new Error(`${entry.name}: nothing is published for the area on your map.`);
  const index = await siteIndex();
  const stored = await storeLayerForView({
    id: `site-${entry.id}`, name: entry.name, ...entry.layer, style: entry.style, source: entry.source, attribution: entry.attribution,
    terms: entry.terms, licence: entry.licence, filter: entry.where, origin: 'catalogue', catalogueId: entry.id, area: bbox, fetchedOn: new Date().toISOString().slice(0, 10),
  }, features, index);
  return { layer: stored, skipped: raw.length - features.length };
});

resolver.define('removeSiteLayer', async ({ payload }) => {
  await requireAdmin();
  const index = await siteIndex();
  const id = String(payload?.id ?? '');
  if (!index.ids.includes(id)) throw new Error('That layer is not one this site added.');
  const meta = await kvs.get(siteLayerKey(id));
  await kvs.set(SITE_INDEX_KEY, { version: index.version + 1, ids: index.ids.filter((x) => x !== id) });
  await Promise.all([kvs.delete(siteLayerKey(id)), ...Array.from({ length: meta?.chunks ?? 0 }, (_, n) => kvs.delete(siteLayerKey(id, n)))]);
  return { removed: id };
});

// --- Site-wide layer styles: read by everyone, changed by Jira administrators only ----------------
async function isAdmin() {
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
  return res.ok && (await res.json()).permissions?.ADMINISTER?.havePermission === true;
}
resolver.define('getStyleSettings', async () => ({
  canEdit: await isAdmin().catch(() => false),
  custom: Object.keys((await kvs.get(STYLES_STORAGE_KEY)) ?? {}),
  defaults: Object.fromEntries((await allPublic()).map((l) => [l.id, l.style])),
}));
resolver.define('saveStyles', async ({ payload }) => {
  if (!(await isAdmin())) throw new Error('Only a Jira administrator can change the layer styles.');
  // `null` puts every layer back to its default.
  if (payload?.styles == null) return (await kvs.delete(STYLES_STORAGE_KEY), { saved: 0 });
  const styles = cleanStyles(payload.styles, (await allPublic()).map((l) => l.id));
  await kvs.set(STYLES_STORAGE_KEY, styles);
  return { saved: Object.keys(styles).length };
});

resolver.define('checkGeometry', async ({ payload }) => checkJobParts(validateJob(payload?.geometry), await allIndexed()));

// --- Sequence: work items this one waits for ----------------------------------------------------------
// Read from Jira's "is blocked by" links. Open blockers are followed, a bounded number of reads, to find a
// loop back to the job; see sequence.js for the rule. `request` is asUser in a resolver or action, asApp in
// the workflow validator.
const SEQUENCE_READS = 20;
async function sequenceFor(idOrKey, request) {
  const read = async (k) => {
    const res = await request(route`/rest/api/3/issue/${k}?fields=issuelinks`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Jira could not read the links of ${k} (HTTP ${res.status}).`);
    return res.json();
  };
  const root = await read(idOrKey);
  const graph = new Map([[root.key, blockersOf(root)]]);
  const queue = graph.get(root.key).filter((b) => !b.done).map((b) => b.key);
  while (queue.length && graph.size < SEQUENCE_READS) {
    const k = queue.shift();
    if (graph.has(k)) continue;
    // A blocker that cannot be read is taken to wait for nothing: it still holds this job until it is done.
    const blockers = await read(k).then(blockersOf, () => []);
    graph.set(k, blockers);
    for (const b of blockers) if (!b.done && !graph.has(b.key)) queue.push(b.key);
  }
  return { key: root.key, ...sequenceOf(root.key, graph), done: graph.get(root.key).filter((b) => b.done) };
}
// The sequence as the "To dispatch" checklist reads it (dispatch.js): key and workflow status of each work item.
const sequenceView = (s) => {
  const brief = (list) => (list ?? []).map((b) => ({ key: b.key, summary: b.summary, status: b.status }));
  return { waitsFor: brief(s.waitsFor), loop: brief(s.loop), done: brief(s.done) };
};
const asUserJira = (path, options) => forgeApi.asUser().requestJira(path, options);
const asAppJira = (path, options) => forgeApi.asApp().requestJira(path, options);

const namedJob = async (record) => (record ? { ...record, findings: await namedFindings(record.findings) } : null);

resolver.define('getJob', async ({ context }) => {
  const id = issueIdOf(context);
  // The sequence is advice on the panel; if the links cannot be read the panel still loads.
  const s = id ? await sequenceFor(id, asUserJira).catch(() => null) : null;
  const sequence = s ? sequenceNotes(s.key, s) : [];
  return { onIssue: Boolean(id), issueKey: context?.extension?.issue?.key ?? null, onProject: !id && Boolean(projectOf(context)?.id), job: id ? await namedJob(await kvs.get(storageKey(id))) : null, sequence, waits: s ? sequenceView(s) : null };
});

resolver.define('saveJob', async ({ payload, context }) => {
  const id = issueIdOf(context);
  if (!id) throw new Error('A job can only be saved from a work item.');
  const geometry = validateJob(payload?.geometry);
  const record = {
    geometry,
    findings: checkJobParts(geometry, await allIndexed()),
    measureCrs: measureCrsOf(geometry),
    savedAt: new Date().toISOString(),
  };
  // A new shape is checked from scratch, so a clearance given for the old shape does not carry over.
  const before = await kvs.get(storageKey(id));
  const clearancesDropped = (before?.findings ?? []).filter((f) => f.cleared).length;
  await writeProperty(id, jobProperty(record));
  await kvs.set(storageKey(id), record);
  return { findings: record.findings, savedAt: record.savedAt, measureCrs: record.measureCrs, clearancesDropped };
});

// --- Re-checking saved jobs ----------------------------------------------------------------------------
// A saved job holds the findings from when its shape was last saved. When the layers change (one is added,
// removed or renamed), those findings are out of date. A re-check runs the same shape against today's
// layers; a clearance stays with a finding that is still there.
function recheckRecord(record, indexed) {
  const { findings, dropped } = carryClearances(record.findings, checkJobParts(record.geometry, indexed));
  const changed = dropped > 0 || !sameFindings(findings, record.findings);
  return { changed, dropped, next: changed ? { ...record, findings, measureCrs: measureCrsOf(record.geometry), savedAt: new Date().toISOString() } : record };
}

const RECHECK_BATCH = 8;
// From the project page: re-check the named work items, a few per call so each call stays short. A job that
// has not changed is not written, so its work item is not touched.
resolver.define('recheckJobs', async ({ payload, context }) => {
  if (issueIdOf(context)) throw new Error('Re-check jobs from the project map.');
  const keys = Array.isArray(payload?.keys) ? payload.keys.slice(0, RECHECK_BATCH) : [];
  const indexed = await allIndexed();
  const results = [];
  for (const key of keys) {
    try {
      const issue = await issueFor(context, { issueKey: key });
      const record = await kvs.get(storageKey(issue.id));
      if (!record?.geometry) { results.push({ key: issue.key, skipped: true }); continue; }
      const { changed, dropped, next } = recheckRecord(record, indexed);
      if (changed) {
        await writeProperty(issue.id, jobProperty(next));
        await kvs.set(storageKey(issue.id), next);
      }
      results.push({ key: issue.key, changed, clearancesDropped: dropped, ...(await jobSummary(next)) });
    } catch (e) {
      results.push({ key: String(key), error: e?.message ?? String(e) });
    }
  }
  return { results };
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

// A JQL search as the user, up to `limit` work items. Jira may return fewer than maxResults a page when properties
// are asked for, so the pages are followed; a page with none ends it, so a token that never runs out cannot loop.
// Returns { ok: true, issues, more } (`more`: some were left unread) or { ok: false, status }.
async function searchIssues(params, limit) {
  const found = [];
  let token;
  do {
    const query = new URLSearchParams({ ...params, maxResults: String(Math.min(200, limit)) });
    if (token) query.set('nextPageToken', token);
    const res = await jira(route`/rest/api/3/search/jql?${query}`);
    if (!res.ok) return { ok: false, status: res.status };
    const body = await res.json();
    const page = body.issues ?? [];
    found.push(...page);
    token = page.length ? body.nextPageToken : undefined;
  } while (token && found.length < limit);
  return { ok: true, issues: found.slice(0, limit), more: Boolean(token) || found.length > limit };
}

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

  // One file, one import: the label is a hash of the file. Checked when the import starts, so only on the first
  // batch: the later ones find the work items the first batches made.
  const label = await registerLabel(csv);
  if (from === 0) {
    const existing = await jira(route`/rest/api/3/search/jql?jql=${`project = ${Number(project.id)} AND labels = "${label}"`}&fields=key&maxResults=100`);
    if (!existing.ok) throw new Error(`Jira could not be searched (HTTP ${existing.status}).`);
    const already = (await existing.json()).issues ?? [];
    if (already.length) return { alreadyImported: true, count: already.length, label, keys: already.map((i) => i.key) };
  }

  const typesRes = await jira(route`/rest/api/3/issue/createmeta/${project.id}/issuetypes`);
  if (!typesRes.ok) throw new Error('You need permission to create work items in this project.');
  const types = ((await typesRes.json()).issueTypes ?? []).filter((t) => !t.subtask);
  const type = types.find((t) => t.name === 'Task') ?? types.find((t) => t.hierarchyLevel === 0) ?? types[0];
  if (!type) throw new Error('This project has no work type to create.');

  const meta = await jira(route`/rest/api/3/issue/createmeta/${project.id}/issuetypes/${type.id}?maxResults=200`);
  const available = meta.ok ? ((await meta.json()).fields ?? []).map((f) => f.fieldId) : [];
  const leaveOut = fieldsToLeaveOut(available.length ? available : null);

  const geometry = chooseGeometry(items, payload?.choices, registerAssets);
  const registerName = String(payload?.fileName ?? '').replace(/[^\w .()-]/g, '').slice(0, 80);
  const savedAt = new Date().toISOString();
  const indexed = await allIndexed();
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
      leaveOut,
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

  // Show the "Location & constraints" panel on each new work item, which Jira otherwise hides until someone adds
  // it with the Apps button. Best effort and after the create, so the import never depends on it.
  await showPanelOn(created.filter(Boolean).map((issue) => issue.id));

  // "Waits for" becomes a Blocks link: the predecessor blocks the row that waits.
  const keyOf = new Map(items.map((item, n) => [item.ref, created[n]?.key]));
  const linkResults = batched ? [] : await addLinks(items, keyOf);

  return {
    total: allItems.length,
    label,
    workType: type.name,
    leftOut: leaveOut.map((name) => ({ duedate: 'Due date', description: 'Description' })[name]),
    created: items.map((item, n) => created[n] && { ref: item.ref, key: created[n].key, placed: Boolean(records[n]), status: records[n] ? jobStatus(records[n].findings) : null }).filter(Boolean),
    failed,
    links: linkResults.filter(Boolean).length,
    linksFailed: linkResults.filter((ok) => !ok).length,
  };
});

const PANEL_MODULE = 'geo-issue-panel';
async function showPanelOn(issueIds) {
  let app;
  try {
    app = (ForgeApi.getAppContext ?? ForgeApi.default?.getAppContext)();
  } catch {
    return;
  }
  // Nothing here may throw into the import: every failure only leaves the panel to be added by hand.
  const put = async (id) => {
    try {
      const panel = panelProperty({ appId: app?.appAri?.appId, environmentId: app?.environmentAri?.environmentId, moduleKey: PANEL_MODULE });
      const path = panel && panelPropertyPath(id, panel.key);
      if (path) await jira(assumeTrustedRoute(path), { method: 'PUT', body: JSON.stringify(panel.value) });
    } catch {
      // ignored on purpose
    }
  };
  for (let i = 0; i < issueIds.length; i += 10) await Promise.all(issueIds.slice(i, i + 10).map(put));
}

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

// Delete a work item from the project page's table. The project comes from the context; the key from the page
// must belong to it, and Jira is asked which project the item is really in before anything is removed. The
// delete runs as the user, so Jira's own Delete issues permission decides.
resolver.define('deleteWorkItem', async ({ payload, context }) => {
  const project = projectOf(context);
  const key = String(payload?.key ?? '');
  if (!project?.id || !/^[A-Za-z][A-Za-z0-9_]{1,19}-\d{1,9}$/.test(key)) throw new Error('That work item is not in this project.');
  const found = await jira(route`/rest/api/3/issue/${key}?fields=project`);
  if (found.status === 404) return { deleted: key }; // already gone
  if (!found.ok) throw new Error(`Jira could not read ${key} (HTTP ${found.status}).`);
  const issue = await found.json();
  if (String(issue.fields?.project?.id) !== String(project.id)) throw new Error('That work item is not in this project.');
  const res = await jira(route`/rest/api/3/issue/${issue.id}`, { method: 'DELETE' });
  if (res.status === 403 || res.status === 401) throw new Error('You need the Delete issues permission in this project.');
  if (!res.ok) throw new Error(`Jira did not delete it (HTTP ${res.status}).`);
  await kvs.delete(storageKey(issue.id));
  // Its photos went with it: take them off the project's map too.
  const photos = await projectPhotos(context);
  const kept = photos.filter((p) => p.issueId !== String(issue.id));
  if (kept.length !== photos.length) await kvs.set(photosKey(project.id), { items: kept });
  return { deleted: key };
});

/**
 * "Clear exercise data": delete this project's work items from the bundled exercise register, a few per call so a
 * call stays inside the time limit; the page calls again while some remain. Deleted as the user, so Jira's Delete
 * issues permission applies. Their saved checks and photo records go too. Nothing else is touched.
 */
const CLEAR_BATCH = 8;
resolver.define('clearExercise', async ({ context }) => {
  const project = projectOf(context);
  if (!project?.id) throw new Error('Open the Field map of a project first.');
  const jql = `project = ${Number(project.id)} AND labels = "${EXERCISE_LABEL}" ORDER BY key ASC`;
  const res = await jira(route`/rest/api/3/search/jql?jql=${jql}&fields=project&maxResults=${CLEAR_BATCH + 1}`);
  if (!res.ok) throw new Error(`Jira could not find the exercise work items (HTTP ${res.status}).`);
  const issues = ((await res.json()).issues ?? []).filter((i) => String(i.fields?.project?.id) === String(project.id));
  const deleted = [];
  try {
    for (const issue of issues.slice(0, CLEAR_BATCH)) {
      const del = await jira(route`/rest/api/3/issue/${issue.id}`, { method: 'DELETE' });
      if (del.status === 403 || del.status === 401) throw new Error('You need the Delete issues permission in this project.');
      if (del.status === 404) continue; // already gone; the search can list a deleted work item for a moment
      if (!del.ok) throw new Error(`Jira did not delete ${issue.key} (HTTP ${del.status}).`);
      await kvs.delete(storageKey(issue.id));
      deleted.push(String(issue.id));
    }
  } finally {
    // The photos of every work item deleted so far go too, even if a later delete failed.
    if (deleted.length) {
      const photos = await projectPhotos(context);
      const kept = photos.filter((p) => !deleted.includes(String(p.issueId)));
      if (kept.length !== photos.length) await kvs.set(photosKey(project.id), { items: kept });
    }
  }
  return { deleted: deleted.length, more: issues.length > CLEAR_BATCH };
});

const MAX_LISTED_JOBS = 1000; // a sane bound on the pages read for one map

/** Every job in the project that has a location, for the project map. */
resolver.define('listJobs', async ({ context }) => {
  const project = projectOf(context);
  if (!project?.id) return [];
  // Jobs with a shape, and register rows still waiting for one (they carry the register property but no job yet):
  // those come back with no geojson and status "unplaced", so the table can say a location is needed.
  const jql = `project = ${Number(project.id)} AND (geoStatus is not EMPTY OR geoRisk is not EMPTY) ORDER BY key ASC`;
  const found = await searchIssues({ jql, fields: 'summary,status,duedate,labels,issuelinks', properties: `${JOB_PROPERTY_KEY},${REGISTER_PROPERTY_KEY}` }, MAX_LISTED_JOBS);
  if (!found.ok) throw new Error(`Jira could not list the jobs (HTTP ${found.status}).`);
  const origin = await siteOrigin({ context: { jira: {} } });
  const issues = found.issues.filter((i) => i.properties?.[JOB_PROPERTY_KEY]?.geojson || i.properties?.[REGISTER_PROPERTY_KEY]);
  const names = await displayNames([...new Set(issues.flatMap((i) => signerIds(i.properties[JOB_PROPERTY_KEY]?.findings)))]);
  // The order of work for each job's card, from the links read with the list. A loop is found among the listed
  // jobs only; the dispatch gate reads the links afresh when the job is dispatched.
  const graph = new Map(found.issues.map((i) => [i.key, blockersOf(i)]));
  return issues
    .map((i) => {
      const job = i.properties[JOB_PROPERTY_KEY]?.geojson ? i.properties[JOB_PROPERTY_KEY] : { status: 'unplaced', findingsTotal: 0, findings: [], geojson: null };
      return {
        key: i.key,
        url: origin ? `${origin}/browse/${i.key}` : null,
        summary: i.fields?.summary,
        exercise: (i.fields?.labels ?? []).includes(EXERCISE_LABEL),
        workflowStatus: i.fields?.status?.name,
        dueDate: i.fields?.duedate ?? null,
        status: job.status,
        findingsTotal: job.findingsTotal,
        findings: withNames(job.findings, names),
        risk: i.properties[REGISTER_PROPERTY_KEY]?.risk ?? null,
        ref: i.properties[REGISTER_PROPERTY_KEY]?.ref ?? null,
        geojson: job.geojson,
        geometryToleranceM: job.geometryToleranceM ?? null, // over 0 when the shape was simplified to fit the property
        sequence: sequenceView({ ...sequenceOf(i.key, graph), done: graph.get(i.key).filter((b) => b.done) }),
      };
    });
});

export const handler = resolver.getDefinitions();

// --- Personal data reporting (scheduled weekly) --------------------------------------------------
// The app keeps account ids only (who cleared a block, who added a photo). Once a cycle it reports them to
// Atlassian and erases each one Atlassian reports as closed, in app storage and in the work item's property.
// "updated" needs nothing: no copy of a name or address is kept to refresh.
const privacy = ForgeApi.privacy ?? ForgeApi.default?.privacy;
async function storedEntries(prefix) {
  const entries = [];
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    entries.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return entries;
}

export async function reportPersonalData() {
  const entries = [...(await storedEntries(JOB_PREFIX)), ...(await storedEntries(PHOTOS_PREFIX))];
  const accounts = accountsOf(entries);
  if (!accounts.length) return;
  const closed = new Set((await privacy.reportPersonalData(accounts)).filter((u) => u.status === 'closed').map((u) => u.accountId));
  let erased = 0;
  for (const { key, value } of entries) {
    const next = key.startsWith(JOB_PREFIX) ? forgetInJob(value, closed) : forgetInPhotos(value, closed);
    if (!next) continue;
    await kvs.set(key, next);
    if (key.startsWith(JOB_PREFIX)) {
      const issueId = key.slice(JOB_PREFIX.length);
      const res = await asAppJira(route`/rest/api/3/issue/${issueId}/properties/${JOB_PROPERTY_KEY}`, {
        method: 'PUT', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(jobProperty(next)),
      });
      // A deleted work item has no property left to erase from.
      if (!res.ok && res.status !== 404) console.error(`personal data: property on ${issueId} not updated (HTTP ${res.status})`);
    }
    erased += 1;
  }
  console.log(`personal data: reported ${accounts.length} account(s); ${closed.size} closed; ${erased} record(s) erased`);
}

// --- Workflow validator: the dispatch gate -------------------------------------------------------
// Jira calls this on every transition the validator is attached to. The issue id comes from Jira.
export async function validate({ issue }) {
  try {
    // Decided on the layers as they are now, not as they were when the job was saved.
    const record = issue?.id ? await kvs.get(storageKey(issue.id)) : null;
    const indexed = await allIndexed();
    const clearableIds = new Set(indexed.filter(({ layer }) => layer.clearable).map(({ layer }) => layer.id));
    const spatial = gateDecision(record?.geometry ? recheckRecord(record, indexed).next : record, (f) => clearableIds.has(f.layerId));
    if (!spatial.result) return spatial;
    // The place is clear. Then the order: held while a work item this one waits for is not done.
    return sequenceDecision(await sequenceFor(issue.id, asAppJira));
  } catch (e) {
    console.error('dispatch gate failed', e);
    return { result: false, errorMessage: 'The constraint check could not be read, so this transition is held. Try again.' };
  }
}

// --- Workflow validator: crew evidence ---------------------------------------------------------------
// For the transition a crew makes when the work is done on the ground. Held until the work item has an
// "After works" field photo whose picture is still attached. Read as the app: Jira supplies the issue id.
export async function validateEvidence({ issue }) {
  try {
    const res = await asAppJira(route`/rest/api/3/issue/${issue.id}?fields=project,attachment`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { fields } = await res.json();
    const photos = ((await kvs.get(photosKey(fields.project.id)))?.items ?? []).filter((p) => String(p.issueId) === String(issue.id));
    return evidenceDecision(photos, (fields.attachment ?? []).map((a) => a.id));
  } catch (e) {
    console.error('evidence gate failed', e);
    return { result: false, errorMessage: 'The field photos could not be read, so this transition is held. Try again.' };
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

const layersById = async () => new Map((await allIndexed()).map(({ layer }) => [layer.id, layer]));
const waitsForView = (waitsFor) => waitsFor.map((b) => ({ workItem: b.key, summary: b.summary, workflowStatus: b.status }));
const jobView = (key, p, extra = {}, origin = null, layers = new Map(), waitsFor = [], names = new Map()) => ({
  workItem: key,
  ...(origin ? { url: `${origin}/browse/${key}` } : {}),
  ...extra,
  status: p.status,
  // Whether the dispatch check holds this job, in the same sentence the job card shows.
  ...dispatchAnswer(p, waitsFor),
  ...(waitsFor.length ? { waitsFor: waitsForView(waitsFor) } : {}),
  checkedAt: p.savedAt,
  crs: p.crs,
  measuredIn: p.measureCrs ?? undefined,
  parts: p.parts ?? 1,
  findingsTotal: p.findingsTotal,
  findings: withNames(p.findings, names).map((f) => ({ rule: f.rule, part: f.part, layer: f.layerName, feature: f.featureName, detail: describe(f),
    ...(f.cleared ? { cleared: `Cleared by ${f.cleared.by.name} at ${f.cleared.at} on the ${KIND_LABEL[f.cleared.kind] ? `${KIND_LABEL[f.cleared.kind]} ` : ''}field photo "${f.cleared.caption}"` } : {}),
    // What would release this block, so "what is needed to unblock it?" has an exact answer.
    ...(howToClear(f, layers.get(f.layerId)) ? { toClear: howToClear(f, layers.get(f.layerId)) } : {}) })),
});

export async function jobFindings(payload) {
  const key = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!ISSUE_KEY.test(key)) return { error: 'Give a work item key such as WORKS-1.' };
  const res = await forgeApi.asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${JOB_PROPERTY_KEY}`, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) return { workItem: key, error: 'No saved job location on this work item, or you cannot view it.' };
  if (!res.ok) return { workItem: key, error: `Jira returned HTTP ${res.status}.` };
  const property = (await res.json()).value;
  const view = jobView(key, property, {}, await siteOrigin(payload), await layersById(), [], await displayNames(signerIds(property?.findings)));
  // The order of work: what this job waits for, from its "is blocked by" links. The gate holds on these too.
  try {
    const s = await sequenceFor(key, asUserJira);
    if (s.waitsFor.length) {
      Object.assign(view, dispatchAnswer(property, s.waitsFor), { waitsFor: waitsForView(s.waitsFor) });
    }
    const notes = sequenceNotes(key, s);
    if (notes.length) view.sequence = notes.join(' ');
  } catch (e) {
    view.sequence = `The work items this job waits for could not be read: ${e?.message ?? e}`;
  }
  return view;
}

// What each listed work item waits for, decided as the gate decides it. Only items with an open blocker are read
// further; if that read fails, every open blocker is taken to hold, so a held job is never offered as ready.
async function waitsForEach(issues) {
  const out = new Map();
  const waiting = issues.map((i) => ({ key: i.key, open: blockersOf(i).filter((b) => !b.done) })).filter((w) => w.open.length);
  for (let n = 0; n < waiting.length; n += 5) {
    await Promise.all(waiting.slice(n, n + 5).map(async ({ key, open }) => {
      out.set(key, await sequenceFor(key, asUserJira).then((s) => s.waitsFor, () => open));
    }));
  }
  return out;
}

const PLAN_JOBS = 100;
/** What can be dispatched next in a project, in order, and what is held and why. */
export async function dispatchNext(payload) {
  const project = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (!PROJECT_KEY.test(project)) return { error: 'Give a project key such as WORKS.' };
  const jql = `project = "${project}" AND geoStatus is not EMPTY AND statusCategory = "To Do" ORDER BY duedate ASC, key ASC`;
  const found = await searchIssues({ jql, fields: 'summary,status,duedate,issuelinks', properties: `${JOB_PROPERTY_KEY},${REGISTER_PROPERTY_KEY}` }, PLAN_JOBS);
  if (!found.ok) return { error: `Jira returned HTTP ${found.status}.` };
  const issues = found.issues.filter((i) => i.properties?.[JOB_PROPERTY_KEY]);
  const waits = await waitsForEach(issues);
  const origin = await siteOrigin(payload);
  const plan = dispatchPlan(issues.map((i) => ({
    key: i.key, summary: i.fields?.summary, dueDate: i.fields?.duedate ?? null,
    risk: i.properties[REGISTER_PROPERTY_KEY]?.risk ?? null, p: i.properties[JOB_PROPERTY_KEY], waitsFor: waits.get(i.key) ?? [],
  })));
  const line = (j) => ({ workItem: j.key, ...(origin ? { url: `${origin}/browse/${j.key}` } : {}), summary: j.summary, dueDate: j.dueDate, risk: j.risk, dispatchReason: j.dispatchReason, checkedAt: j.p.savedAt });
  return {
    project,
    readyCount: plan.ready.length,
    heldCount: plan.held.length,
    ready: plan.ready.map(line),
    held: plan.held.map(line),
    note: `From each job's last check; the dispatch check runs again when a job is dispatched. Work items with no job location, or already started, are not listed.${found.more ? ` Only the first ${PLAN_JOBS} jobs by due date were read.` : ''}`,
  };
}

// The projects that have SetBack jobs, with their keys: an agent outside Jira has no current project, and people
// name a project rather than give its key. Only projects the caller can see are listed (the search runs as them).
const LIST_JOBS = 1000;
export async function projectList(payload) {
  const contains = String(payload?.nameContains ?? '').trim().slice(0, 100);
  const found = await searchIssues({ jql: 'geoStatus is not EMPTY ORDER BY project ASC, key ASC', fields: 'project', properties: JOB_PROPERTY_KEY }, LIST_JOBS);
  if (!found.ok) return { error: `Jira returned HTTP ${found.status}.` };
  const projects = projectSummary(found.issues.map((i) => ({
    projectKey: i.fields?.project?.key, projectName: i.fields?.project?.name, status: i.properties?.[JOB_PROPERTY_KEY]?.status,
  })), contains);
  return {
    count: projects.length,
    projects,
    note: `Projects with at least one SetBack job (a work item with a location and a saved check)${contains ? ` whose name or key contains "${contains}"` : ''}. Pass projectKey to flagged-jobs or dispatch-next.${found.more ? ` Only the first ${LIST_JOBS} jobs in project key order were read: the last project listed may have more jobs, and projects whose keys come after it may be missing. If the project wanted is not listed, ask for its key.` : ''}`,
  };
}

export async function flaggedJobs(payload) {
  const status = String(payload?.status ?? 'blocked').trim().toLowerCase();
  if (!['blocked', 'warn', 'clear'].includes(status)) return { error: 'status must be blocked, warn or clear.' };
  const project = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (project && !PROJECT_KEY.test(project)) return { error: 'projectKey is not a valid project key.' };
  const jql = `geoStatus = "${status}"${project ? ` AND project = "${project}"` : ''} ORDER BY updated DESC`;
  const found = await searchIssues({ jql, fields: 'summary,status,duedate,issuelinks', properties: JOB_PROPERTY_KEY }, 50);
  if (!found.ok) return { error: `Jira returned HTTP ${found.status}.` };
  const { issues } = found;
  const origin = await siteOrigin(payload);
  const layers = await layersById();
  const waits = await waitsForEach(issues);
  const names = await displayNames([...new Set(issues.flatMap((i) => signerIds(i.properties?.[JOB_PROPERTY_KEY]?.findings)))]);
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
        }, origin, layers, waits.get(i.key), names),
      ),
  };
}
