import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '@geoman-io/leaflet-geoman-free';
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css';
import * as turf from '@turf/turf';
import { PMTiles, leafletRasterLayer } from 'pmtiles';
import { leafletLayer as protomapsLayer } from 'protomaps-leaflet';
import { KIND_LABEL, photoFeature, photoLayer } from '../../../src/geo/photos.js';
import { describe } from '../../../src/geo/checks.js';
import { dispatchVerdict } from '../../../src/geo/gate.js';
import { dispatchChecklist, kindToClear } from '../../../src/geo/dispatch.js';
import { clearanceLine, findingRef, photoClears, withNames } from '../../../src/geo/clearance.js';

const localNamed = (findings) => withNames(findings, new Map([['local', 'Local Planner']])); // local runs have one stand-in planner
import { measureShape, measureText } from '../../../src/geo/measure.js';
import { sequenceNotes, sequenceOf } from '../../../src/geo/sequence.js';
import { jobsCollection } from '../../../src/geo/export.js';
import './style.css';

window.L = L; // pmtiles' leafletRasterLayer extends the global L

// Spike instrumentation, read by the Playwright check and visible in the panel.
const spike = (window.__spike = { cspViolations: [], tilesLoaded: 0, tileErrors: 0, engine: '', findings: null });
document.addEventListener('securitypolicyviolation', (e) =>
  spike.cspViolations.push(`${e.violatedDirective} ← ${e.blockedURI || 'inline'}`),
);

const IN_FORGE = typeof window.__bridge?.callBridge === 'function';
// Follow Jira's light or dark theme: Forge then sets data-color-mode on <html>, and style.css swaps its colours.
// Local runs take ?theme=dark, so the dark colours can be checked outside Jira.
if (IN_FORGE) import('@forge/bridge').then(({ view }) => view.theme.enable()).catch(() => {});
else if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.dataset.colorMode = 'dark';
// Local runs stand in for a work item; add ?view=project to stand in for the project page instead.
const LOCAL_PROJECT = !IN_FORGE && new URLSearchParams(location.search).get('view') === 'project';
const status = document.getElementById('status');
// Two views of the same page. Field view is for a crew on a phone: the map, where they are, their job's findings
// and one button to add a photo. Office view has everything else. A phone starts in field view, a wide screen in
// office view; the button switches, and the choice is remembered on that device.
const appBox = document.getElementById('app');
let fieldView = (() => {
  try { const saved = localStorage.getItem('geo-view'); if (saved) return saved === 'field'; } catch { /* not remembered */ }
  // By the device's screen (a phone's shorter side is at most about 430 px), not the frame: Jira can create the frame narrow for a moment (on coming back from the
  // workflow editor, for one), and a desktop must never fall into field view because of it.
  const screenSide = Math.min(window.screen?.width || Infinity, window.screen?.height || Infinity);
  return Number.isFinite(screenSide) ? screenSide <= 500 : window.matchMedia('(max-width: 640px)').matches;
})();
appBox.classList.toggle('field', fieldView);
const setStatus = () => {
  status.textContent = `engine: ${spike.engine} · tiles ${spike.tilesLoaded} ok / ${spike.tileErrors} err · CSP violations: ${spike.cspViolations.length}`;
};

// Same check engine on both sides: the Forge resolver in Jira, a direct import for local runs.
let local;
async function api(name, payload) {
  // @forge/bridge throws on import outside Atlassian products, so load it only inside Forge.
  if (IN_FORGE) {
    try {
      return await (await import('@forge/bridge')).invoke(name, payload);
    } catch (e) {
      // Forge puts its own wording in front of the message a resolver threw; show ours alone.
      throw new Error(String(e?.message ?? e).replace(/^There was an error invoking the function - /, ''));
    }
  }
  local ??= await Promise.all([
    import('../../../src/geo/checks.js'),
    import('../../../src/geo/layers/index.js'),
    import('../../../src/geo/job-record.js'),
    import('../../../src/import/register.js'),
    import('../../../src/import/create.js'),
    import('../../../src/geo/layers/exercise-assets.js'),
    import('../../../src/geo/layers/styles.js'),
    import('../../../src/geo/site-layers.js'),
    import('../../../src/geo/sources/catalogue.js'),
    import('../../../src/geo/photos.js'),
  ]).then(([c, l, r, reg, make, assets, styles, site, cat, photos]) => ({ c, r, reg, make, assets, styles, site, cat, photos, layers: l.publicLayers, indexed: l.checkedLayers.map(c.indexLayer) }));
  // Local stand-ins for site layers: kept in localStorage and checked like any other layer. The catalogue is
  // listed, but fetching needs the server, so it reports that here.
  const siteLocal = localSite.read();
  const publicNow = [...local.layers, ...siteLocal.filter((l) => !l.restricted)];
  const indexedNow = [...local.indexed, ...siteLocal.filter((l) => !l.context).map(local.c.indexLayer)];
  if (name === 'getMapData') return {
    canEdit: true, limits: { layers: local.site.MAX_SITE_LAYERS, features: local.site.MAX_FEATURES },
    layers: siteLocal.map(({ features, ...meta }) => meta),
    bundled: local.layers.map((l) => ({ id: l.id, name: l.name, featureCount: l.features.length, source: l.source })),
    catalogue: local.cat.CATALOGUE.map((c) => ({ id: c.id, name: c.name, about: c.about, source: c.source, licence: c.licence, attribution: c.attribution, terms: c.terms })),
  };
  if (name === 'addCatalogueLayer') throw new Error('Catalogue datasets are fetched by the app\'s server, which a local run does not have.');
  if (name === 'removeSiteLayer') return localSite.write(siteLocal.filter((l) => l.id !== payload.id)), { removed: payload.id };
  if (name === 'uploadLayer') {
    if (payload.step === 'start') {
      const meta = local.site.cleanLayerMeta(payload.layer);
      localSite.pending = { id: local.site.layerId(meta.name, siteLocal.map((l) => l.id)), meta, features: [] };
      return { uploadId: localSite.pending.id };
    }
    const pending = localSite.pending;
    if (payload.step === 'piece') return pending.features.push(...local.site.cleanFeatures(payload.features, { nameField: payload.nameField, numberFrom: pending.features.length })), { received: pending.features.length };
    local.site.chunkFeatures(pending.features); // same size limits as the server
    const layer = { id: pending.id, ...pending.meta, style: pending.meta.style ?? local.site.paletteStyle(siteLocal.length), origin: 'upload', crs: 'EPSG:7844', featureCount: pending.features.length, features: pending.features };
    localSite.write([...siteLocal, layer]);
    return { layer };
  }
  if (name === 'getLayers') {
    const styled = local.styles.applyStyles(publicNow, localStyles.read());
    const photos = localPhotos.read();
    return photos.length ? [...styled, local.photos.photoLayer(photos)] : styled;
  }
  // Local stand-ins for field photos: records in localStorage, pictures kept by photo-ui.js.
  if (name === 'addPhoto') {
    const record = { ...local.photos.cleanPhoto(payload), issueId: '1', issueKey: payload.issueKey ?? 'LOCAL-ISSUE', addedAt: new Date().toISOString() };
    localPhotos.write([...localPhotos.read(), record]);
    return { photo: record };
  }
  if (name === 'removePhoto') return localPhotos.write(localPhotos.read().filter((p) => p.attachmentId !== payload.attachmentId)), { removed: payload.attachmentId };
  // Local stand-ins for the site style settings: kept in localStorage, and anyone may edit.
  // ?admin=no stands in for a person who is not a Jira administrator.
  if (name === 'getStyleSettings') return { canEdit: new URLSearchParams(location.search).get('admin') !== 'no', custom: Object.keys(localStyles.read() ?? {}), defaults: Object.fromEntries(publicNow.map((l) => [l.id, l.style])) };
  if (name === 'saveStyles') {
    const styles = payload.styles == null ? null : local.styles.cleanStyles(payload.styles, publicNow.map((l) => l.id));
    localStyles.write(styles);
    return { saved: Object.keys(styles ?? {}).length };
  }
  if (name === 'checkGeometry') return local.c.checkJobParts(local.r.validateJob(payload.geometry), indexedNow);
  // Local runs stand in for an issue and keep the job in localStorage, so save and restore can be exercised.
  if (name === 'getJob') {
    if (LOCAL_PROJECT) return { onIssue: false, onProject: true, job: null };
    // ?waits=LOCAL-5 stands in for an open "is blocked by" link, so the panel's sequence line can be seen locally.
    const waits = new URLSearchParams(location.search).get('waits');
    const job = localJob.read();
    const s = { waitsFor: waits ? [{ key: waits, status: 'To Do' }] : [], loop: [], done: [] };
    return { onIssue: true, issueKey: 'LOCAL-ISSUE', job: job && { ...job, findings: localNamed(job.findings) }, sequence: sequenceNotes('LOCAL-ISSUE', s), waits: s };
  }
  if (name === 'getPhotos') return local.photos.photoLayer(localPhotos.read()).features;
  // Local stand-in for re-checking saved jobs against the layers as they are now.
  if (name === 'recheckJobs') {
    const { carryClearances } = await import('../../../src/geo/clearance.js');
    const jobs = localJobs.read();
    const results = [];
    for (const key of payload.keys ?? []) {
      const job = jobs.find((j) => j.key === key);
      if (!job?.geojson) { results.push({ key, skipped: true }); continue; }
      const { findings, dropped } = carryClearances(job.findings, local.c.checkJobParts(local.r.validateJob(job.geojson), indexedNow));
      const plain = (list) => JSON.stringify((list ?? []).map(({ cleared, ...f }) => f));
      const changed = dropped > 0 || plain(findings) !== plain(job.findings);
      Object.assign(job, { findings, status: local.r.jobStatus(findings), findingsTotal: findings.length });
      results.push({ key, changed, clearancesDropped: dropped, status: job.status, findings, findingsTotal: findings.length });
    }
    localJobs.write(jobs);
    return { results };
  }
  // Local stand-ins for clearing a block: the same rules, signed "Local Planner", kept with the local jobs.
  // Like the server, local runs store the signer's account id and name it only when shown.
  if (name === 'clearFinding' || name === 'withdrawClearance') {
    const { clearFinding, unclearFinding } = await import('../../../src/geo/clearance.js');
    const jobs = localJobs.read();
    const own = LOCAL_PROJECT ? null : localJob.read(); // on the stand-in work item, the job is its own record
    const job = own ? { ...own, key: 'LOCAL-ISSUE' } : jobs.find((j) => j.key === payload.issueKey);
    if (!job) throw new Error('That work item is not in this project.');
    if (name === 'clearFinding') {
      const photo = localPhotos.read().find((p) => p.attachmentId === payload.attachmentId && p.issueKey === job.key);
      if (!photo) throw new Error('The evidence must be a field photo on this work item.');
      const known = new Map([...local.layers, ...siteLocal].map((l) => [l.id, l]));
      job.findings = clearFinding(job.findings, payload.ref, { by: { accountId: 'local' }, at: new Date().toISOString(), evidence: { attachmentId: photo.attachmentId, caption: photo.caption, kind: photo.kind }, note: payload.note }, known);
    } else job.findings = unclearFinding(job.findings, payload.ref);
    job.status = local.r.jobStatus(job.findings);
    if (own) localJob.write({ ...own, findings: job.findings });
    else localJobs.write(jobs);
    return { key: job.key, status: job.status, findings: localNamed(job.findings), findingsTotal: job.findings.length };
  }
  // Local stand-ins for the register import: same parsing and checks, with made-up work item keys.
  const readLocal = (p) => local.reg.readRegister(p.csv, { assessmentDate: p.assessmentDate, asapDays: p.asapDays, assets: local.assets.assetIndex });
  if (name === 'previewRegister') return { ...readLocal(payload), assets: local.assets.assetIndex };
  if (name === 'clearExercise') {
    const gone = new Set(localJobs.read().filter((j) => j.label === local.make.EXERCISE_LABEL).slice(0, 8).map((j) => j.key));
    localJobs.write(localJobs.read().filter((j) => !gone.has(j.key)));
    return { deleted: gone.size, more: localJobs.read().some((j) => j.label === local.make.EXERCISE_LABEL) };
  }
  if (name === 'listJobs') {
    // Local jobs keep the keys they wait for (from linkRegister); none is ever done here.
    const jobs = localJobs.read();
    const graph = new Map(jobs.map((j) => [j.key, (j.blockedBy ?? []).map((k) => ({ key: k, summary: jobs.find((o) => o.key === k)?.summary ?? '', status: 'To Do', done: false }))]));
    return jobs.map((j) => ({ ...j, exercise: j.label === local.make.EXERCISE_LABEL, findings: localNamed(j.findings), sequence: { ...sequenceOf(j.key, graph), done: [] } }));
  }
  if (name === 'deleteWorkItem') return localJobs.write(localJobs.read().filter((j) => j.key !== payload.key)), { deleted: payload.key };
  if (name === 'importRegister') {
    const all = readLocal(payload).items;
    const from = payload.start ?? 0;
    const items = all.slice(from, from + (payload.count ?? all.length));
    const label = await local.make.registerLabel(payload.csv);
    const existing = localJobs.read().filter((j) => j.label === label);
    if (existing.length && from === 0) return { alreadyImported: true, count: existing.length, label, keys: existing.map((j) => j.key) };
    const placed = local.make.chooseGeometry(items, payload.choices, local.assets.registerAssets);
    const jobs = items.map((item, n) => {
      const geometry = placed[n].geometry;
      const findings = geometry ? local.c.checkJobParts(geometry, indexedNow) : null;
      return { key: `LOCAL-${from + n + 1}`, url: null, summary: item.summary, dueDate: item.dueDate, risk: item.risk, ref: item.ref, label,
        status: findings ? local.r.jobStatus(findings) : null, findingsTotal: findings?.length ?? 0, findings: findings ?? [], geojson: geometry };
    });
    localJobs.write([...localJobs.read(), ...jobs.map((j) => (j.geojson ? j : { ...j, status: 'unplaced' }))]);
    return {
      total: all.length, label, workType: 'Task', failed: [], linksFailed: 0, links: 0,
      created: jobs.map((j) => ({ ref: j.ref, key: j.key, placed: Boolean(j.geojson), status: j.status })),
    };
  }
  if (name === 'linkRegister') {
    const links = readLocal(payload).items.flatMap((item) => item.waitsFor.map((ref) => [payload.keys[ref], payload.keys[item.ref]])).filter(([a, b]) => a && b);
    const jobs = localJobs.read();
    for (const [blocker, waiting] of links) {
      const job = jobs.find((j) => j.key === waiting);
      if (job) job.blockedBy = [...new Set([...(job.blockedBy ?? []), blocker])];
    }
    localJobs.write(jobs);
    return { links: links.length, linksFailed: 0 };
  }
  if (name === 'saveJob') {
    const geometry = local.r.validateJob(payload.geometry);
    const record = { geometry, findings: local.c.checkJobParts(geometry, indexedNow), measureCrs: local.c.measureCrsOf(geometry), savedAt: new Date().toISOString() };
    spike.property = local.r.jobProperty(record);
    localJob.write(record);
    return { findings: record.findings, savedAt: record.savedAt, measureCrs: record.measureCrs };
  }
  if (name === 'deleteJob') return localJob.write(null), { deleted: true };
  throw new Error(`no local stub for ${name}`);
}
const localSite = {
  pending: null,
  read() {
    try { return JSON.parse(localStorage.getItem('geo-site-layers-local')) ?? []; } catch { return []; }
  },
  write(layers) {
    try { localStorage.setItem('geo-site-layers-local', JSON.stringify(layers)); } catch { /* storage unavailable */ }
  },
};
const localPhotos = {
  read() {
    try { return JSON.parse(localStorage.getItem('geo-photos-local')) ?? []; } catch { return []; }
  },
  write(photos) {
    try { localStorage.setItem('geo-photos-local', JSON.stringify(photos)); } catch { /* storage unavailable */ }
  },
};
const localStyles = {
  read() {
    try { return JSON.parse(localStorage.getItem('geo-styles-local')); } catch { return null; }
  },
  write(styles) {
    try {
      if (styles) localStorage.setItem('geo-styles-local', JSON.stringify(styles));
      else localStorage.removeItem('geo-styles-local');
    } catch { /* storage unavailable */ }
  },
};
const localJobs = {
  read() {
    try { return JSON.parse(localStorage.getItem('geo-jobs-local')) ?? []; } catch { return []; }
  },
  write(jobs) {
    try { localStorage.setItem('geo-jobs-local', JSON.stringify(jobs)); } catch { /* storage unavailable */ }
  },
};
const localJob = {
  read() {
    try { return JSON.parse(localStorage.getItem('geo-job-local')); } catch { return null; }
  },
  write(record) {
    try {
      if (record) localStorage.setItem('geo-job-local', JSON.stringify(record));
      else localStorage.removeItem('geo-job-local');
    } catch { /* storage unavailable: the job lasts for this page only */ }
  },
};
spike.engine = IN_FORGE ? 'forge resolver' : 'local';

// Demo region: Canberra, ACT. The view opens on the working area (Mount Ainslie and Mount Majura) and cannot
// leave the extent the bundled basemap covers.
const BASEMAP_EXTENT = L.latLngBounds([-35.42, 149.0], [-35.14, 149.32]);
const WORKING_AREA = L.latLngBounds([-35.31, 149.12], [-35.2, 149.23]);
// Relief: argus-atlas "fieldsheet" mosaics. The block covers the whole extent at native z12; the fine archive
// covers the working area at native z14. Set RELIEF to null to run without relief.
const RELIEF = {
  block: { file: 'act-relief.pmtiles', maxNativeZoom: 12 },
  fine: { file: 'act-relief-z14.pmtiles', minZoom: 13, maxNativeZoom: 14, bounds: L.latLngBounds([-35.317366, 149.0625], [-35.173808, 149.238281]) },
  opacity: 0.45,
};

const map = L.map('map', { zoomControl: true, maxBounds: BASEMAP_EXTENT, maxBoundsViscosity: 1, minZoom: 11 });
map.fitBounds(WORKING_AREA);
spike.map = map;
// Jira sizes the iframe after load; keep Leaflet's idea of the container in step.
new ResizeObserver(() => map.invalidateSize()).observe(document.getElementById('map'));

// Tile sets are PMTiles bundled with the app, read with HTTP range requests from its own origin.
const tileUrl = (name) => new URL(`tiles/${name}`, document.baseURI).href;

// Basemap: Protomaps vector extract (z0–15), drawn on canvas, no workers or external fetches.
const basemap = protomapsLayer({
  url: tileUrl('act-basemap.pmtiles'),
  flavor: 'light',
  lang: 'en',
  maxDataZoom: 15,
  attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> · Protomaps',
});
basemap.on('tileload', () => { spike.tilesLoaded++; setStatus(); });
basemap.on('tileerror', () => { spike.tileErrors++; setStatus(); });
basemap.addTo(map);

// Relief overlay, toggleable. Both archives draw at full strength into one pane and the pane carries the
// opacity, so the fine tiles replace the block tiles under them instead of darkening them.
const overlays = {}; // everything the layer control can switch on and off
spike.overlays = overlays; // the UI check switches a layer off as a remembered legend tick would
if (RELIEF) {
  const pane = map.createPane('relief');
  pane.style.zIndex = 250; // above the basemap tiles (200), below shapes (400)
  pane.style.opacity = RELIEF.opacity;
  pane.style.pointerEvents = 'none';
  // Wording required by the Copernicus DEM licence for adapted GLO-30 data (see DATA.md). Keep it verbatim.
  const attribution =
    'Relief: argus-atlas, produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and ' +
    '© Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; ' +
    'all rights reserved';
  const archive = ({ file, ...options }) => {
    const layer = leafletRasterLayer(new PMTiles(tileUrl(file)), { pane: 'relief', maxZoom: 19, ...options });
    layer.on('tileload', () => { spike.reliefTiles = (spike.reliefTiles ?? 0) + 1; });
    layer.on('tileerror', () => { spike.tileErrors++; setStatus(); });
    return layer;
  };
  overlays['Terrain relief'] = L.layerGroup([archive({ ...RELIEF.block, attribution }), archive(RELIEF.fine)]).addTo(map);
}

// Constraint layers with their setback buffers drawn dashed.
// A resolver failure must not take the draw tools with it.
let layers = [];
try {
  layers = await api('getLayers');
} catch (e) {
  spike.layerError = String(e);
  document.getElementById('hint').textContent = `Could not load constraint layers: ${e.message ?? e}`;
}
// Field photos always have a layer, even before the first one, so a photo added later has somewhere to go.
let photosLayer = layers.find((l) => l.photos);
if (!photosLayer) layers.push((photosLayer = photoLayer([])));

// Fill patterns live in one hidden SVG; map shapes and legend swatches both point at them by id.
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};
const defs = svgEl('defs');
document.body.append(Object.assign(svgEl('svg', { width: 0, height: 0, 'aria-hidden': 'true' }), { id: 'patterns' }));
document.getElementById('patterns').style.position = 'absolute';
document.getElementById('patterns').append(defs);
const PATTERN_LINES = {
  diagonal: ['M-2,2 l4,-4 M0,8 l8,-8 M6,10 l4,-4'],
  backdiagonal: ['M-2,6 l4,4 M0,0 l8,8 M6,-2 l4,4'],
  horizontal: ['M0,4 h8'],
  vertical: ['M4,0 v8'],
  cross: ['M0,4 h8', 'M4,0 v8'],
};
/** The SVG fill for a style: a pattern reference, a colour, or none. One pattern is made per look and reused. */
function fillOf({ style }) {
  const { pattern, color, fillOpacity } = style;
  if (pattern === 'none') return { fill: false };
  if (pattern === 'solid' || !pattern) return { fillColor: color, fillOpacity: fillOpacity ?? 0.15 };
  const id = `pat-${pattern}-${color.slice(1)}`;
  if (!document.getElementById(id)) {
    const tile = svgEl('pattern', { id, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
    tile.append(svgEl('rect', { width: 8, height: 8, fill: color, 'fill-opacity': 0.06 }));
    if (pattern === 'dots') tile.append(svgEl('circle', { cx: 4, cy: 4, r: 1.1, fill: color, 'fill-opacity': 0.7 }));
    for (const d of PATTERN_LINES[pattern] ?? []) tile.append(svgEl('path', { d, stroke: color, 'stroke-width': 1.1, 'stroke-opacity': 0.7 }));
    defs.append(tile);
  }
  return { fillColor: `url(#${id})`, fillOpacity: 1 };
}
const DASH = { solid: null, dashed: '8 5', dotted: '1 5', dashdot: '10 4 2 4' };
const strokeOf = ({ style }) => ({ color: style.color, weight: style.weight, dashArray: DASH[style.line] ?? null });

const CAMERA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4 7.5 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.500L15 4zm3 5a4.500 4.500 0 1 1 0 9 4.500 4.500 0 0 1 0-9zm0 2a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z"/></svg>';
const PIN = window.matchMedia('(max-width: 640px)').matches ? [36, 36] : [26, 26]; // a bigger target for a finger
// The photo buttons in the bar read "Add" and "Export" beside a camera.
for (const id of ['photo-open', 'photo-export', 'photos-add']) {
  const button = document.getElementById(id);
  button.innerHTML = `<span>${button.textContent}</span>${CAMERA}`;
  button.classList.add('with-icon');
}
// A point is drawn as a dot. Leaflet's default marker is an image file the bundle does not carry, so a point drawn on
// a job, the draw tool's preview and a saved point read back from the work item all showed a broken image.
const POINT_ICON = L.divIcon({ className: 'job-point', iconSize: [18, 18], iconAnchor: [9, 9], tooltipAnchor: [0, 0] });
L.Marker.prototype.options.icon = POINT_ICON;
const photoIcon = (extra = '', color = '') => L.divIcon({ className: '', html: `<div class="photo-pin ${extra}"${/^#[0-9a-f]{6}$/i.test(color) ? ` style="background:${color}"` : ''}>${CAMERA}</div>`, iconSize: PIN, iconAnchor: [PIN[0] / 2, PIN[1] / 2] });

// A feature with a picture gets a camera pin; clicking it opens the picture without the info tool.
function photoPin(feature, latlng, color, extra = '') {
  const pin = L.marker(latlng, { icon: photoIcon(extra, color), pmIgnore: true, keyboard: true, title: feature.properties.name ?? 'Photo' });
  pin.on('click', () => showInfo(latlng, { photosOnly: true }));
  pin.photoId = feature.properties.photo;
  return pin;
}

// Area layers (context and consult areas) cover much of the map, so they go underneath and do not take clicks.
// Setback rings are drawn for small layers only: they are a display aid, and the finding is measured exactly.
const isArea = (layer) => Boolean(layer.context || layer.consult);
// Leaflet writes a string tooltip as HTML: names from uploaded layers and work item summaries are escaped first.
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const featureLabel = (layer, f) => escapeHtml(f.properties?.name ? `${layer.name}: ${f.properties.name}` : layer.name);
// A line is only as wide as its stroke, 2 to 4 px, which is hard to land on with a mouse and harder with a finger. Each
// line gets a wide transparent copy on top that carries its label and its click. The label follows the pointer, so
// Leaflet puts it on the side with room, and it wraps (the "wrap" class) instead of running off the map's edge.
const HIT_WEIGHT = 18;
map.createPane('points').style.zIndex = 450; // above the overlay pane (400) where lines and their hit strips are
const geojsonFeatures = (g) => (g?.type === 'FeatureCollection' ? g.features : g?.type === 'Feature' ? [g] : g ? [{ type: 'Feature', properties: {}, geometry: g }] : []);
const isLine = (f) => /LineString$/.test(f?.geometry?.type ?? '');
const lineHit = (features, label, opts = {}) => L.geoJSON({ type: 'FeatureCollection', features: features.filter(isLine) }, {
  pmIgnore: true, snapIgnore: true,
  style: { weight: HIT_WEIGHT, opacity: 0, fill: false, lineCap: 'round' },
  onEachFeature: (f, l) => l.bindTooltip(label(f), { sticky: true, className: 'wrap', ...opts }),
});
for (const layer of [...layers].sort((a, b) => isArea(b) - isArea(a))) {
  const { color } = layer.style;
  const group = L.featureGroup();
  L.geoJSON({ type: 'FeatureCollection', features: layer.features }, {
    // Layer data is shown, never edited here: the eraser leaves it alone (it changes only in Map data).
    pmIgnore: true,
    // A point keeps a fill even when its layer has "No fill" (transparent then): the whole dot answers the pointer,
    // not just its 2 px ring.
    style: (f) => {
      const fill = fillOf(layer);
      return { ...strokeOf(layer), ...(/Point$/.test(f?.geometry?.type ?? '') && fill.fill === false ? { fill: true, fillColor: color, fillOpacity: 0 } : fill) };
    },
    interactive: !isArea(layer),
    snapIgnore: isArea(layer), // a measurement does not jump to the edge of a broad area such as a consult area
    // Points are drawn as dots: Leaflet's default marker needs image files the bundle does not carry.
    // Points sit in a pane above the lines' wide hit strips, so a point next to a job line keeps its own label and click.
    // A point takes none of the options above, so it names its own. geoman leaves a pmIgnore layer out of snapping
    // unless snapIgnore is false: a drawn shape or a measurement still snaps to a gate or a water point.
    pointToLayer: (f, latlng) => (f.properties?.photo ? photoPin(f, latlng, color) : L.circleMarker(latlng, { pane: 'points', pmIgnore: true, snapIgnore: false, radius: 5, color, weight: 2, fillColor: color, fillOpacity: 0.7 })),
    onEachFeature: (f, l) => l.bindTooltip(featureLabel(layer, f), { sticky: isLine(f), className: 'wrap' }),
  }).addTo(group);
  if (!isArea(layer)) lineHit(layer.features, (f) => featureLabel(layer, f)).addTo(group);
  if (layer.bufferM > 0 && layer.features.length <= 100) {
    L.geoJSON(turf.buffer({ type: 'FeatureCollection', features: layer.features }, layer.bufferM, { units: 'meters' }), {
      pmIgnore: true, snapIgnore: false, // not erased, and still snapped to, as before
      style: { color, weight: 1, dashArray: '3 4', fill: false },
      interactive: false,
    }).addTo(group);
  }
  // Layers that share a name are one class on the map, with one legend entry. Each keeps its own rules in the checks.
  if (overlays[layer.name]) { group.eachLayer((l) => overlays[layer.name].addLayer(l)); continue; }
  // Background layers (burnt area, regrowth plots) start off; a person's own choice in the legend wins.
  if (layer.shown !== false) group.addTo(map);
  overlays[layer.name] = group;
}
// The synthetic layers are named as an operations map would name them, so the credit line says what they are.
// It goes first, so a narrow map that cuts the credit line short still shows it.
if (layers.some((l) => l.exercise)) map.attributionControl.setPrefix(`<b>Exercise data: not a real event</b> · ${map.attributionControl.options.prefix}`);

// Search: names of mapped features and of the project's jobs, or a "latitude, longitude" pair. It reads only what
// the page already holds, because the Custom UI cannot call an outside geocoder.
const searchIndex = []; // { label, sub, text, feature }
for (const layer of layers) {
  for (const feature of layer.features) {
    const name = feature.properties?.name;
    if (name) searchIndex.push({ label: name, sub: layer.name, text: `${name} ${layer.name}`.toLowerCase(), feature });
  }
}
let jobIndex = [];
// Street, suburb and place names from the basemap's own data (tools/build-places.mjs), fetched on first use.
let placeIndex = [];
let placesAsked;
const loadPlaces = () => (placesAsked ??= fetch(new URL('places.json', document.baseURI))
  .then((r) => (r.ok ? r.json() : { places: [] }))
  .then(({ places }) => {
    placeIndex = places.map(([name, kind, suburb, w, s, e, n]) => ({
      label: name, sub: suburb ? `${kind} · ${suburb}` : kind, text: `${name} ${suburb}`.toLowerCase(), box: [w, s, e, n],
    }));
    spike.places = placeIndex.length;
  })
  .catch(() => {}));
function searchFor(query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const pair = q.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/);
  if (pair) {
    let [lat, lon] = [Number(pair[1]), Number(pair[2])];
    if (Math.abs(lat) > 90) [lat, lon] = [lon, lat];
    if (!BASEMAP_EXTENT.contains([lat, lon])) return [{ label: 'That position is outside this map', sub: 'Enter latitude, longitude' }];
    return [{ label: `${lat}, ${lon}`, sub: 'Position (latitude, longitude)', feature: turf.point([lon, lat]) }];
  }
  const words = q.split(/\s+/);
  // Jobs and mapped features come first; names from the basemap fill the rest of the list.
  const match = (list) => list.filter((e) => words.every((w) => e.text.includes(w))).sort((a, b) => b.text.startsWith(q) - a.text.startsWith(q));
  return [...match([...jobIndex, ...searchIndex]).slice(0, 8), ...match(placeIndex)].slice(0, 10);
}
let found;
function goTo(entry) {
  if (!entry?.feature && !entry?.box) return;
  found?.remove();
  // A basemap name has only the box it covers: ring a point, and outline the extent of a street or area.
  const [w, s, e, n] = entry.box ?? [];
  const shape = entry.feature ?? (e - w < 1e-4 && n - s < 1e-4 ? turf.point([w, s]) : turf.bboxPolygon(entry.box));
  found = L.geoJSON(shape, {
    pmIgnore: true, interactive: false,
    style: entry.box ? { color: '#0c66e4', weight: 2, dashArray: '6 5', fillOpacity: 0 } : { color: '#0c66e4', weight: 6, opacity: 0.8, fillOpacity: 0 },
    pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 12, color: '#0c66e4', weight: 4, fillOpacity: 0 }),
  }).addTo(map);
  map.fitBounds(found.getBounds(), { padding: [60, 60], maxZoom: entry.box ? 17 : 16 });
  const mark = found;
  setTimeout(() => mark.remove(), 4000);
  spike.searchedFor = entry.label;
}
const SearchControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const box = L.DomUtil.create('div', 'geo-search leaflet-control');
    const input = L.DomUtil.create('input', '', box);
    input.type = 'search';
    input.id = 'geo-search';
    input.placeholder = 'Find a street, place, asset or job';
    input.setAttribute('aria-label', 'Find a street, place, asset or job on the map, or enter latitude, longitude');
    input.title = 'Searches this project\'s jobs, mapped features, and the street, suburb and place names on the map. A "latitude, longitude" pair also works. House numbers are not searched.';
    const results = L.DomUtil.create('ul', '', box);
    let hits = [];
    const pick = (entry) => {
      if (!entry?.feature && !entry?.box) return;
      goTo(entry);
      results.replaceChildren();
    };
    const draw = () => {
      hits = searchFor(input.value);
      if (!hits.length && input.value.trim().length >= 2) hits = [{ label: 'Nothing on this map has that name', sub: 'Try a street, suburb, asset or work item key' }];
      results.replaceChildren(...hits.map((hit, i) => {
        const li = document.createElement('li');
        li.className = i === 0 && (hit.feature || hit.box) ? 'active' : '';
        li.textContent = hit.label;
        const sub = document.createElement('small');
        sub.textContent = hit.sub;
        li.append(sub);
        li.addEventListener('click', () => pick(hit));
        return li;
      }));
    };
    input.addEventListener('input', draw);
    input.addEventListener('focus', () => loadPlaces().then(() => input.value && draw()));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') pick(hits[0]);
      if (e.key === 'Escape') { input.value = ''; draw(); }
    });
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    return box;
  },
});
map.addControl(new SearchControl());

if (Object.keys(overlays).length) L.control.layers(null, overlays, { position: 'topright', collapsed: true }).addTo(map);

// Drawing tools are for the office: a crew in the field looks at the job, and should not reshape it by accident.
// There is no edit mode: it puts handles on every shape on the map at once, which stalls the page with the demo
// layers shown. A shape is changed by erasing it and drawing it again.
map.pm.setLang('jobs', { buttonTitles: {
  drawMarkerButton: 'Draw a point', drawPolyButton: 'Draw an area', drawLineButton: 'Draw a line', drawRectButton: 'Draw a rectangle',
  deleteButton: 'Remove a shape: choose the eraser, then the shape. To change a shape, remove it and draw it again.',
} }, 'en');
if (!fieldView) map.pm.addControls({
  position: 'topleft',
  drawCircle: false, drawCircleMarker: false, drawText: false, drawRectangle: true,
  editMode: false, cutPolygon: false, rotateMode: false, dragMode: false,
});

// Tap or click the credit line to keep it expanded (hover does the same on a desktop).
map.attributionControl.getContainer().addEventListener('click', (e) => {
  if (e.target.tagName !== 'A') e.currentTarget.classList.toggle('open');
});

const list = document.getElementById('findings');
const RULE_COLOR = { block: '#b3261e', warn: '#b26a00', info: '#44546f', ok: '#216e4e' };
// Legend ticks are remembered in this browser, so a reload shows the map as it was left.
const legendMemory = (() => { try { return JSON.parse(localStorage.getItem('geo-legend-keys')) ?? {}; } catch { return {}; } })();
const rememberKey = (id, on) => {
  legendMemory[id] = on;
  try { localStorage.setItem('geo-legend-keys', JSON.stringify(legendMemory)); } catch { /* not remembered */ }
};
const hiddenStatuses = new Set(['blocked', 'warn', 'clear'].filter((s) => legendMemory[`job:${s}`] === false)); // job statuses unticked in the legend
let jobLabels = (() => { try { return localStorage.getItem('geo-job-labels') !== 'off'; } catch { return true; } })();
const countLabels = []; // legend rows that show how many jobs have each status
let photoCount = () => {}; // the Field photos row shows how many field photos there are
let drawJobs = () => {};
let swatchOf = () => document.createElement('span');
const styleRows = []; // layer rows whose style a Jira administrator can set (style-ui.js): { row, layers, mark }

// Legend under the map: one table, in sections. Each row is an entry with a tick box that shows or hides it on the
// map, its swatch and its name: the job colours, the job labels, then each layer drawn as it is on the map. For a
// Jira administrator, a layer's row also carries its style controls (style-ui.js). It is one of the tabs under the map.
{
  const table = document.getElementById('legend-table');
  const swatch = (stroke, fill) => {
    const svg = svgEl('svg', { width: 26, height: 16, viewBox: '0 0 26 16' });
    svg.append(svgEl('rect', { x: 2, y: 2, width: 22, height: 12, rx: 2, 'stroke-width': Math.min(stroke.weight, 3), stroke: stroke.color,
      'stroke-dasharray': stroke.dashArray ?? '', fill: fill.fill === false ? 'none' : fill.fillColor, 'fill-opacity': fill.fillOpacity ?? 1 }));
    return svg;
  };
  const make = (tag, props = {}, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  // A section is a body of its own, headed by a row that spans the table.
  let section;
  const group = (text, buttons = []) => {
    section = table.appendChild(document.createElement('tbody'));
    const th = make('th', { scope: 'rowgroup', colSpan: 3 }, [text]);
    if (buttons.length) th.append(' ', make('span', { className: 'all' }, buttons.flatMap((b, i) => (i ? [' ', b] : [b]))));
    section.append(make('tr', { className: 'group' }, [th]));
  };
  // Each entry's tick box is labelled by its name: untick it to take that layer, or jobs of that status, off the map.
  const boxes = [];
  let count = 0;
  const key = (svg, text, isOn, set) => {
    const id = `legend-key-${count++}`;
    const box = make('input', { type: 'checkbox', id, checked: isOn() });
    box.addEventListener('change', () => set(box.checked));
    boxes.push({ box, isOn, set });
    const label = make('label', { htmlFor: id, textContent: text });
    const mark = make('td', { className: 'swatch' }, [svg]);
    const row = make('tr', { className: 'key' }, [make('td', { className: 'tick' }, [box]), mark, make('th', { scope: 'row' }, [label])]);
    section.append(row);
    return { row, box, label, mark };
  };
  const job = (status, rule, text) => {
    const { label } = key(
      swatch({ color: RULE_COLOR[rule], weight: 3 }, { fillColor: RULE_COLOR[rule], fillOpacity: 0.2 }), text,
      () => !hiddenStatuses.has(status),
      (on) => { hiddenStatuses[on ? 'delete' : 'add'](status); rememberKey(`job:${status}`, on); drawJobs(); },
    );
    countLabels.push((jobs) => { label.textContent = `${text} (${jobs.filter((j) => j.status === status).length})`; });
  };
  const overlay = (svg, name, title) => {
    const group = overlays[name];
    const kept = legendMemory[`layer:${name}`];
    if (kept === false && map.hasLayer(group)) map.removeLayer(group);
    else if (kept === true && !map.hasLayer(group)) map.addLayer(group);
    const entry = key(svg, name, () => map.hasLayer(group), (on) => { if (on) map.addLayer(group); else map.removeLayer(group); rememberKey(`layer:${name}`, on); });
    // The layer control on the map is the other place a person switches a layer.
    map.on('overlayadd overlayremove', (e) => { if (e.layer === group) rememberKey(`layer:${name}`, e.type === 'overlayadd'); });
    entry.row.title = title;
    // The layer control on the map switches the same layers; keep the tick in step with it.
    map.on('layeradd layerremove', (e) => { if (e.layer === group) entry.box.checked = map.hasLayer(group); });
    return entry;
  };
  const all = (text, on) => {
    const button = make('button', { type: 'button', textContent: text });
    button.addEventListener('click', () => { for (const b of boxes) if (b.isOn() !== on) { b.set(on); b.box.checked = on; } });
    return button;
  };
  group('Jobs (thick outline)', [all('Show everything', true), all('Hide everything', false)]);
  job('blocked', 'block', 'Blocked');
  job('warn', 'warn', 'Warnings');
  job('clear', 'ok', 'Clear');
  // Work item keys written on the map beside the jobs that are shown.
  const tag = make('span', { className: 'label-swatch', textContent: 'A-1' });
  key(tag, 'Job labels', () => jobLabels, (on) => {
    jobLabels = on;
    try { localStorage.setItem('geo-job-labels', on ? 'on' : 'off'); } catch { /* not remembered */ }
    drawJobs();
    labelOwnJob();
  }).row.title = 'Write each job\'s work item key on the map. Only jobs that are shown get a label.';
  // Sections: the access restrictions, the app's other layers, then data an administrator loaded (Map data).
  // Layers that share a name share one entry. Relief is not listed: it stays on, and the layer button switches it.
  const sectionOf = (layer) => (layer.origin ? 'Loaded data' : layer.group ?? 'Layers');
  const pointSwatch = (color) => {
    const svg = svgEl('svg', { width: 26, height: 16, viewBox: '0 0 26 16' });
    svg.append(svgEl('circle', { cx: 13, cy: 8, r: 5, stroke: color, 'stroke-width': 2, fill: color, 'fill-opacity': 0.7 }));
    return svg;
  };
  const cameraSwatch = (color) => {
    const span = make('span', { className: 'legend-pin', innerHTML: CAMERA });
    if (/^#[0-9a-f]{6}$/i.test(color ?? '')) span.style.background = color;
    return span;
  };
  const isPoints = (layer) => layer.features.length > 0 && layer.features.every((f) => f.geometry?.type === 'Point');
  // A layer's swatch, drawn as it is on the map. The style editor redraws it from the style being edited.
  swatchOf = (layer) => (layer.photos ? cameraSwatch(layer.style.color) : isPoints(layer) ? pointSwatch(layer.style.color) : swatch(strokeOf(layer), fillOf(layer)));
  for (const name of ['Access restrictions', 'Layers', 'Loaded data']) {
    const seen = new Set();
    const members = layers.filter((l) => sectionOf(l) === name && !seen.has(l.name) && seen.add(l.name));
    if (!members.length) continue;
    group(name);
    for (const layer of members) {
      const same = layers.filter((l) => l.name === layer.name);
      const rules = [...new Set(same.map((l) => (l.consult ? 'consult first' : l.context ? 'shown only' : { block: 'blocks', warn: 'warns', info: 'notes' }[l.rule])))];
      const setback = Math.max(0, ...same.map((l) => l.bufferM ?? 0));
      const entry = overlay(swatchOf(layer), layer.name, `${layer.name}: ${rules.join(' or ')}${setback ? `, with a setback of up to ${setback} m (thin dashed outline)` : ''}.`);
      // Field photos keep their own look; every other layer can be styled.
      const styled = same.filter((l) => !l.photos);
      if (styled.length) styleRows.push({ row: entry.row, layers: styled, mark: entry.mark });
      if (layer.photos) photoCount = (n) => { entry.label.textContent = `${layer.name} (${n})`; };
    }
  }
}

// Under the map, a row of tabs: Legend, Jobs and Photos. One is open at a time; clicking the open tab folds it, so the
// page can be just the map. A tab's own section still hides itself when it has nothing to show.
// The open tab is remembered in this browser. Without a remembered one the work item panel's legend stays folded;
// the project page opens on the legend.
let selectTab = () => {};
let preferTab = () => {};
{
  const tabs = ['legend-toggle', 'jobs-jump', 'photos-tab'].map((id) => {
    const button = document.getElementById(id);
    return { button, panel: document.getElementById(button.getAttribute('aria-controls')) };
  });
  let current = null;
  // The tab to open once its button shows: some appear only after the page has asked the server (photos).
  let wanted = null;
  try { wanted = localStorage.getItem('geo-tab'); } catch { /* storage unavailable */ }
  if (wanted === 'styles-open') wanted = 'legend-toggle'; // Layer styles was a tab of its own; it is part of the legend now
  const show = (tab) => {
    current = tab;
    for (const t of tabs) {
      t.panel.classList.toggle('tab-off', t !== current);
      t.button.setAttribute('aria-selected', String(t === current));
    }
  };
  selectTab = (id) => {
    wanted = id ?? '';
    show(tabs.find((t) => t.button.id === id && !t.button.hidden) ?? null);
    try { localStorage.setItem('geo-tab', wanted); } catch { /* not remembered */ }
  };
  const settle = () => {
    if (current?.button.hidden) show(null); // a tab that disappears (no photos left, say) takes its section with it
    if (!current && wanted) show(tabs.find((t) => t.button.id === wanted && !t.button.hidden) ?? null);
  };
  preferTab = (id) => { if (wanted === null) { wanted = id; settle(); } };
  for (const t of tabs) t.button.addEventListener('click', () => selectTab(current === t ? null : t.button.id));
  new MutationObserver(settle).observe(document.getElementById('map-bar'), { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  show(null);
  settle();
}

// A clearance as stored in full (by: { name }, evidence: { caption }) or as mirrored into the Jira property
// (by: name, caption), in one shape for display.
const normalCleared = (c) => ({ by: { name: c.by?.name ?? c.by }, at: c.at, evidence: { caption: c.evidence?.caption ?? c.caption, attachmentId: c.evidence?.attachmentId ?? c.attachmentId, kind: c.evidence?.kind ?? c.kind }, note: c.note });

// On a saved work item, in office view, a block carries its clearance controls: accept a field photo as
// evidence, or withdraw. The same controls are on the job card of the project map.
let shownFindings = null;
// The order of work: what this work item waits for ("is blocked by" links), as the dispatch gate reads it. It is
// shown in the "To dispatch" checklist at the top of the panel.
let panelWaits = null;
function showSequence(r) {
  panelWaits = r?.waits ?? null;
  spike.sequence = (r?.sequence ?? []).join(' ');
  showPanelChecklist();
}
const layersById = () => new Map(layers.map((l) => [l.id, l]));
const photosOf = (key) => photosLayer.features.filter((f) => f.properties.workItem === key).map((f) => ({ kind: f.properties.kind }));

/**
 * The "To dispatch" checklist (dispatch.js): one line per hold with its way out, ticked when it no longer holds.
 * `clear(n)` opens the clearance of finding n where it is shown; `open(key)` opens a work item the job waits for.
 */
function checklistBox(checklist, { clear = null, open = null } = {}) {
  const make = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
  const box = make('div', '', `dispatch-list ${checklist.holds ? 'held' : 'ready'}`);
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'To dispatch');
  const head = make('p', '', 'summary');
  head.append(make('b', 'To dispatch'), ` ${checklist.summary}`);
  box.append(head);
  const list = make('ul');
  for (const item of checklist.items) {
    const li = make('li', '', item.done === true ? 'done' : item.done === false ? 'open' : 'note');
    // The mark is drawn by the stylesheet; screen readers get the word.
    li.append(make('span', item.done === true ? 'Done:' : item.done === false ? 'To do:' : 'Note:', 'mark'));
    const body = make('div');
    if (item.key && open) {
      const link = make('button', item.text, 'link');
      link.type = 'button';
      link.title = `Open ${item.key}`;
      link.addEventListener('click', () => open(item.key));
      body.append(link);
    } else body.append(make('b', item.text));
    if (item.way) body.append(make('div', item.way, 'way'));
    if (item.action === 'clear' && clear) {
      const go = make('button', 'Review the photo…');
      go.type = 'button';
      go.addEventListener('click', () => clear(item.finding));
      body.append(go);
    }
    li.append(body);
    list.append(li);
  }
  if (checklist.items.length) box.append(list);
  return box;
}
// Open the clearance of finding n in a list of findings: its "Accept as cleared…" step, brought into view.
function openClearance(listEl, n) {
  const li = listEl.children[n];
  const start = [...(li?.querySelectorAll('.clearance button') ?? [])].find((b) => /^Accept as cleared/.test(b.textContent));
  start?.click();
  (li?.querySelector('.clearance') ?? li)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  li?.querySelector('.clearance input[type=radio]:checked, .clearance button')?.focus({ preventScroll: true });
}
function showPanelChecklist() {
  const el = document.getElementById('dispatch-list');
  if (!onIssue) { el.replaceChildren(); spike.checklist = null; return; }
  const checklist = dispatchChecklist({
    located: shapes.size > 0, findings: shapes.size ? (shownFindings ?? []) : [], layers: layersById(), photos: photosOf(itemKey), sequence: panelWaits, key: itemKey ?? 'This work item',
  });
  const canClear = !fieldView && Boolean(itemKey);
  el.replaceChildren(checklistBox(checklist, {
    clear: canClear ? (n) => openClearance(list, n) : null,
    open: IN_FORGE ? (key) => openWorkItem({ key, url: `/browse/${key}` }) : null,
  }));
  spike.checklist = el.innerText;
}
async function afterClearance() {
  const r = await api('getJob');
  showSequence(r);
  show(r?.job?.findings ?? []);
  spike.cleared = (r?.job?.findings ?? []).filter((f) => f.cleared).length;
}
function render(findings) {
  shownFindings = findings;
  // A layer that starts off (burnt area, regrowth plots) comes on when a shown finding cites it, unless the person
  // turned it off themselves.
  for (const f of findings) {
    const group = overlays[f.layerName];
    if (group && !map.hasLayer(group) && legendMemory[`layer:${f.layerName}`] === undefined) map.addLayer(group);
  }
  const canClear = onIssue && !fieldView && Boolean(itemKey);
  list.replaceChildren();
  const items = findings.length ? findings : [{ rule: 'ok' }];
  for (const f of items) {
    const li = document.createElement('li');
    li.className = f.rule;
    const rule = document.createElement('div');
    rule.className = 'rule';
    rule.textContent = f.rule === 'ok' ? 'Clear' : `${f.cleared ? 'cleared block' : f.rule} · ${f.layerName}${f.part ? ` · shape ${f.part}` : ''}`;
    const text = document.createElement('div');
    text.textContent = f.rule === 'ok' ? 'No constraints within their setbacks.' : describe(f);
    li.append(rule, text);
    if (f.cleared) li.className = 'cleared';
    if (f.rule === 'block' && canClear) li.append(clearanceControls({ key: itemKey }, f, { done: afterClearance, redraw: () => render(shownFindings) }));
    else if (f.cleared) li.append(Object.assign(document.createElement('div'), { className: 'signed', textContent: clearanceLine(normalCleared(f.cleared), when) }));
    list.append(li);
  }
  showPanelChecklist();
}

let photoPick = null; // while a photo is being placed, map clicks set its position
// Info tool: with it on, a click lists everything under that point (jobs first, then layer features) in a
// dialog over the map. It tests the click against the data, so faint area layers answer as well.
let projectJobs = []; // the jobs with a shape, drawn on the map
let unplacedJobs = []; // register rows created without a location; listed in the table until one is drawn
const PRETTY = { category: 'Kind', workItem: 'Work item', takenAt: 'Taken', addedBy: 'Added by', addedAt: 'Added', positionFrom: 'Position', fileName: 'File', asset: 'Asset', severity: 'Severity', action: 'Action', ref: 'Register reference', block: 'Land block', type: 'Type', access: 'Access', vehicleRestriction: 'Vehicle restriction' };
const ruleText = (layer) => {
  if (layer.consult) return 'A job that meets this area gets advice to consult first. No site detail is held here.';
  if (layer.context) return 'Shown for context. Jobs are not checked against it.';
  const verb = { block: 'Blocks dispatch of', warn: 'Warns on', info: 'Notes' }[layer.rule] ?? 'Checks';
  return `${verb} a job that ${layer.bufferM ? `comes within ${layer.bufferM} m of` : 'touches'} a feature.`;
};
// Display-only hit test: polygons by containment, lines and points by distance from the click in screen pixels.
function hits(feature, latlng, tolM) {
  const point = [latlng.lng, latlng.lat];
  return turf.flatten(feature).features.some((part) => {
    const type = part.geometry.type;
    if (type === 'Polygon') return turf.booleanPointInPolygon(point, part);
    if (type === 'LineString') return turf.pointToLineDistance(point, part, { units: 'meters' }) <= tolM;
    return map.distance(latlng, L.latLng(part.geometry.coordinates[1], part.geometry.coordinates[0])) <= tolM;
  });
}
function whatIsAt(latlng, { photosOnly = false, skipBackground = false } = {}) {
  const centre = map.latLngToContainerPoint(latlng);
  const tolM = map.distance(latlng, map.containerPointToLatLng(centre.add([8, 0]))); // 8 px on screen
  const pinM = tolM * 1.8; // a camera pin is bigger than a dot
  const found = [];
  for (const job of photosOnly ? [] : projectJobs) {
    if (hiddenStatuses.has(job.status) || !hits(job.geojson, latlng, tolM)) continue;
    const state = { blocked: 'Blocked', warn: 'Warnings', clear: 'Clear' }[job.status] ?? job.status;
    found.push({
      title: `${job.key} · ${job.summary ?? ''}`, kind: 'Work item', url: job.url, job,
      rows: [['Constraint check', `${state}${job.findingsTotal ? ` (${job.findingsTotal} finding${job.findingsTotal === 1 ? '' : 's'})` : ''}`],
        ['Risk', job.risk], ['Register row', job.ref], ['Due', job.dueDate ? new Date(`${job.dueDate}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null], ['Workflow status', job.workflowStatus]],
      notes: (job.findings ?? []).map((f) => `${f.cleared ? 'CLEARED BLOCK' : f.rule.toUpperCase()} · ${f.layerName}: ${describe(f)}`),
    });
  }
  for (const layer of layers) {
    if (!map.hasLayer(overlays[layer.name])) continue;
    // Field view: broad background areas (burnt area, bushfire prone area) cover everything and say little.
    if (skipBackground && layer.context && layer.features.every((f) => /Polygon$/.test(f.geometry.type))) continue;
    for (const feature of layer.features) {
      const picture = !layer.consult && feature.properties?.photo;
      if (photosOnly && !picture) continue;
      if (!hits(feature, latlng, picture ? pinM : tolM)) continue;
      const props = layer.consult ? {} : (feature.properties ?? {}); // a consult area never shows attributes
      found.push({
        title: props.name ?? layer.name, kind: layer.name, photo: picture || null,
        removePhoto: layer.photos && picture ? picture.replace('attachment:', '') : null,
        rows: [
          ...Object.entries(props).filter(([k, v]) => !['name', 'id', 'kind', 'photo'].includes(k) && v != null && v !== '')
            .map(([k, v]) => [PRETTY[k] ?? k, typeof v === 'boolean' ? (v ? 'Yes' : 'No') : (k === 'takenAt' || k === 'addedAt') && !Number.isNaN(Date.parse(v)) ? when(v) : String(v)]),
          ['Rule', ruleText(layer)],
          ['Positional accuracy', layer.accuracyM ? `about ${layer.accuracyM} m` : null],
          ['Source', layer.attribution ?? layer.source],
          ['Fetched', layer.fetchedOn],
        ],
        notes: layer.consult && layer.advice ? [layer.advice] : [],
        terms: layer.terms ?? null, licence: layer.licence ?? null,
      });
    }
  }
  return found;
}
const infoDialog = document.createElement('div');
infoDialog.id = 'info-dialog';
infoDialog.hidden = true;
infoDialog.setAttribute('role', 'dialog');
infoDialog.setAttribute('aria-label', 'What is here');
map.getContainer().append(infoDialog);
L.DomEvent.disableClickPropagation(infoDialog);
L.DomEvent.disableScrollPropagation(infoDialog);
const closeInfo = () => { infoDialog.hidden = true; };
infoDialog.addEventListener('click', (e) => { if (e.target === infoDialog) closeInfo(); }); // the dimmed surround
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeInfo(); });
// The two ways to take a field photo away, used in its dialog and in the photos table: off the map only (the
// picture stays on the work item), or deleted from Jira as well, which asks a second time.
function photoActions(attachmentId) {
  const actions = Object.assign(document.createElement('div'), { className: 'actions' });
  const act = (text, cls, onClick) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: cls });
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(b); });
    return b;
  };
  const send = async (button, deleteAttachment) => {
    for (const b of actions.querySelectorAll('button')) b.disabled = true;
    button.classList.add('busy');
    try {
      await api('removePhoto', { attachmentId, deleteAttachment });
      location.reload();
    } catch (e) {
      // Already removed somewhere else: bring this page up to date and say so, instead of offering it again.
      if (await checkPhotos().then(() => !photosLayer.features.some((f) => f.properties.photo === `attachment:${attachmentId}`), () => false)) {
        closeInfo();
        return noteOnMap('That photo had already been removed.', 8000);
      }
      offer();
      actions.append(Object.assign(document.createElement('p'), { className: 'bad', textContent: e?.message ?? String(e) }));
    }
  };
  const offer = () => actions.replaceChildren(
    Object.assign(act('Remove from map', '', (b) => send(b, false)), { title: 'Takes the photo off the map. The picture stays attached to the work item.' }),
    Object.assign(act('Delete photo', '', () => actions.replaceChildren(
      act('Delete the picture from Jira too', 'danger', (b) => send(b, true)),
      act('Keep', '', offer),
    )), { title: 'Takes the photo off the map and deletes the picture from the work item.' }),
  );
  offer();
  return actions;
}

function showInfo(latlng, options) {
  const found = whatIsAt(latlng, options);
  if (!found.length && options?.quietIfEmpty) return;
  spike.info = found.map((f) => f.title);
  const make = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
  const card = make('div', '', 'card');
  const close = make('button', '×', 'close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', closeInfo);
  card.append(close, make('h3', found.length ? `${found.length} thing${found.length === 1 ? '' : 's'} here` : 'Nothing mapped here'),
    make('p', `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)} (GDA2020)${found.length ? '' : '. Layers that are switched off are not searched.'}`, 'muted'));
  for (const item of found) {
    const section = make('section');
    const title = make('h4');
    if (item.url) {
      const link = make('a', item.title);
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener';
      // Inside Jira the iframe cannot open a tab by itself; the bridge does it.
      link.addEventListener('click', async (e) => {
        if (!IN_FORGE) return;
        e.preventDefault();
        (await import('@forge/bridge')).router.open(item.url);
      });
      title.append(link);
    } else title.textContent = item.title;
    section.append(title, make('div', item.kind, 'muted'));
    if (item.photo) {
      const img = Object.assign(document.createElement('img'), { className: 'photo', alt: item.title });
      const note = make('p', 'Loading the picture…', 'muted');
      section.append(img, note);
      import('./photo-ui.js')
        .then(({ loadPhoto }) => loadPhoto(item.photo))
        .then((url) => { img.src = url; note.remove(); spike.photoShown = (spike.photoShown ?? 0) + 1; })
        .catch((e) => { img.remove(); note.textContent = e?.message ?? 'The picture could not be loaded.'; });
    }
    const table = make('dl');
    for (const [k, v] of item.rows) if (v != null && v !== '') table.append(make('dt', k), make('dd', v));
    section.append(table);
    if (item.terms) {
      // The publisher's terms, linked beside the credit as their licence asks.
      const terms = make('p', '', 'muted terms');
      const link = Object.assign(make('a', 'Terms of use'), { href: item.terms, target: '_blank', rel: 'noopener' });
      link.addEventListener('click', async (e) => {
        if (!IN_FORGE) return;
        e.preventDefault();
        (await import('@forge/bridge')).router.open(item.terms);
      });
      terms.append(item.licence ? `Licence: ${item.licence}. ` : '', link);
      section.append(terms);
    }
    section.append(...item.notes.map((n) => make('p', n)));
    if (item.job && !fieldView) {
      const open = make('button', item.job.status === 'blocked' ? 'Dispatch check and clearance' : 'Dispatch check');
      open.type = 'button';
      open.title = 'Open this job\'s card: whether it can be dispatched, and what can be done about each block.';
      open.addEventListener('click', () => showJobCard(item.job));
      section.append(open);
    }
    if (item.removePhoto) section.append(photoActions(item.removePhoto));
    else if (item.photo) section.append(make('p', `This photo came in with the layer "${item.kind}". It goes when that layer is removed in Map data.`, 'muted'));
    card.append(section);
  }
  infoDialog.replaceChildren(card);
  infoDialog.hidden = false;
  close.focus();
}
let infoOn = false;
let infoButton;
function setInfo(on) {
  infoOn = on;
  infoButton?.classList.toggle('on', on);
  infoButton?.setAttribute('aria-pressed', String(on));
  map.getContainer().classList.toggle('info-mode', on);
  if (on) {
    map.pm.disableDraw();
    if (map.pm.globalEditModeEnabled()) map.pm.disableGlobalEditMode();
    if (map.pm.globalRemovalModeEnabled()) map.pm.disableGlobalRemovalMode();
  }
}
map.addControl(new (L.Control.extend({
  options: { position: 'topleft' },
  onAdd() {
    const bar = L.DomUtil.create('div', 'leaflet-bar leaflet-control info-tool');
    infoButton = L.DomUtil.create('a', '', bar);
    infoButton.href = '#';
    infoButton.id = 'info-tool';
    infoButton.textContent = 'i';
    infoButton.title = 'What is here? Turn this on, then click the map to see the jobs and layer features at that point.';
    infoButton.setAttribute('role', 'button');
    infoButton.setAttribute('aria-pressed', 'false');
    L.DomEvent.disableClickPropagation(bar);
    L.DomEvent.on(infoButton, 'click', (e) => { L.DomEvent.preventDefault(e); setInfo(!infoOn); });
    return bar;
  },
}))());
// Listen on the container, not with map.on('click'): Leaflet gives a click on a shape to that shape only.
// A press that moved was a pan, not a click.
{
  const box = map.getContainer();
  let down = null;
  box.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; }, true);
  box.addEventListener('click', (e) => {
    // A button that replaced its own card is no longer on the page by now: that click was not on the map.
    if (!e.target.isConnected || e.target.closest('.leaflet-control, #info-dialog, #photo-placing, #photo-form, .photo-pin')) return; // a camera pin opens its own photo; the photo dialog sits in a full-screen map
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const at = map.mouseEventToLatLng(e);
    if (photoPick && !fieldView) return photoPick(at.lng, at.lat); // office view: a click sets the photo's position
    if (photoPick) return; // field view: the position is the middle of the map, under the fixed pin
    if (infoOn) showInfo(at);
    else if (fieldView && !toolInHand()) showInfo(at, { quietIfEmpty: true, skipBackground: true }); // field view: a tap on a thing says what it is
  });
}
// Enlarge the map. Real full screen is used where the browser and the page Jira puts the app in allow it.
// Where they do not (an iPhone, for one), the map is made as tall as the screen instead, and the page is
// scrolled so it fills the view. Pressing the button again puts it back.
{
  let button;
  const mapBox = map.getContainer();
  const isBig = () => document.fullscreenElement === mapBox || mapBox.classList.contains('tall');
  const mark = () => {
    const on = isBig();
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'Shrink the map back' : 'Enlarge the map';
    button.textContent = on ? '⤡' : '⤢';
    spike.mapBig = on;
    map.invalidateSize();
  };
  const tall = (on) => {
    mapBox.classList.toggle('tall', on);
    // Fixed pixels, not vh: Jira sizes the app's frame to its content, so a viewport unit would feed back.
    mapBox.style.height = on ? `${Math.max(420, Math.min(1100, (window.screen?.availHeight ?? 800) - 110))}px` : '';
    if (on) mapBox.scrollIntoView({ block: 'start', behavior: 'smooth' });
    mark();
  };
  const toggle = async () => {
    if (document.fullscreenElement === mapBox) return document.exitFullscreen();
    if (mapBox.classList.contains('tall')) return tall(false);
    try {
      if (!document.fullscreenEnabled || !mapBox.requestFullscreen) throw new Error('no full screen here');
      await mapBox.requestFullscreen();
    } catch {
      tall(true);
    }
  };
  document.addEventListener('fullscreenchange', mark);
  // The wheel over the map scrolls the page, as on most maps set in a page, so the page can be scrolled past it;
  // Ctrl + wheel (⌘ on a Mac, and a trackpad pinch, which arrives as Ctrl + wheel) zooms. Leaflet listens for the
  // wheel on the map's container; this listener runs before it, in the capture phase, and stops a plain wheel from
  // reaching it without preventing the scroll. An enlarged map takes the whole wheel, as before.
  const MAC = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || '');
  const wheelHint = L.DomUtil.create('div', 'wheel-hint', mapBox);
  wheelHint.textContent = `Use ${MAC ? '⌘' : 'Ctrl'} + scroll to zoom the map`;
  wheelHint.setAttribute('aria-hidden', 'true');
  let wheelTimer;
  mapBox.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey || isBig()) return;
    e.stopPropagation();
    if (e.target.closest?.('.leaflet-control')) return; // a list in a control scrolls itself
    wheelHint.classList.add('on');
    spike.wheelHint = wheelHint.textContent;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => wheelHint.classList.remove('on'), 1500);
  }, { capture: true, passive: true });
  map.addControl(new (L.Control.extend({
    options: { position: 'topright' }, // the left column is full on a phone
    onAdd() {
      const bar = L.DomUtil.create('div', 'leaflet-bar leaflet-control enlarge-tool');
      button = L.DomUtil.create('a', '', bar);
      button.href = '#';
      button.id = 'map-enlarge';
      button.setAttribute('role', 'button');
      L.DomEvent.disableClickPropagation(bar);
      L.DomEvent.on(button, 'click', (e) => { L.DomEvent.preventDefault(e); toggle(); });
      mark();
      return bar;
    },
  }))());
}
// Picking a draw, edit or removal tool puts the info tool down.
map.on('pm:drawstart pm:globaleditmodetoggled pm:globalremovalmodetoggled', (e) => { if (e.enabled !== false) setInfo(false); });

const hint = document.getElementById('hint');
const saved = document.getElementById('saved');
const setSaved = (text) => {
  saved.textContent = text;
  saved.hidden = !text;
};
const savedLine = (savedAt, crs, dropped = 0) => `Saved to this work item · ${when(savedAt)}${crs?.name ? ` · measured on ${crs.name}` : ''}${dropped ? ` · ${dropped} clearance${dropped === 1 ? ' was' : 's were'} dropped: the shape changed, so the job was checked afresh` : ''}`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// A job is every shape drawn on the map, in drawing order. On a work item it is saved with each change;
// elsewhere it is checked but not kept.
let onIssue = false;
const shapes = new Set();
const jobGeoJSON = () => ({ type: 'FeatureCollection', features: [...shapes].map((l) => l.toGeoJSON()) });
// The job's shapes stay on top. A layer switched on after a shape was drawn (a tick in the legend, or a layer that
// starts off and comes on when a finding cites it) is added above the shape and takes the eraser's click, which
// it ignores: the job under it could not be removed, and removing it is the only way to change it.
map.on('layeradd', (e) => { if (shapes.size && Object.values(overlays).includes(e.layer)) for (const shape of shapes) shape.bringToFront?.(); });

// Colour each shape by its own worst finding. Findings carry `part` only when there are several shapes.
// On a work item: its key written beside each of its shapes, as on the project map. The "Job labels" tick box
// in the legend switches it.
const ownLabels = L.layerGroup().addTo(map);
function labelOwnJob() {
  ownLabels.clearLayers();
  spike.ownLabels = 0;
  if (!jobLabels || !onIssue || !itemKey) return;
  [...shapes].forEach((layer, i) => {
    let at;
    try { at = turf.pointOnFeature(layer.toGeoJSON()).geometry.coordinates; } catch { return; } // display only
    const rule = (shownFindings ?? []).find((f) => (f.part ?? 1) === i + 1 && !f.cleared)?.rule;
    L.tooltip({ permanent: true, direction: 'top', offset: [0, -6], interactive: false, className: `job-label ${{ block: 'blocked', warn: 'warn' }[rule] ?? 'clear'}` })
      .setLatLng([at[1], at[0]]).setContent(itemKey).addTo(ownLabels);
    spike.ownLabels += 1;
  });
}
function show(findings) {
  spike.findings = findings;
  [...shapes].forEach((layer, i) => {
    const worst = findings.find((f) => (f.part ?? 1) === i + 1 && !f.cleared)?.rule ?? 'ok'; // a cleared block no longer holds the job
    layer.setStyle?.({ color: RULE_COLOR[worst] ?? '#555', weight: 3 });
    const dot = layer.getElement?.(); // a point is a dot (POINT_ICON), coloured like the other shapes
    if (dot?.classList.contains('job-point')) dot.style.background = RULE_COLOR[worst] ?? '#555';
  });
  render(findings);
  labelOwnJob();
  setStatus();
  return findings;
}

// Saves are serialised: the last change always wins, and an older reply cannot overwrite a newer one.
let queue = Promise.resolve();
const sync = () => (queue = queue.then(syncNow, syncNow));
spike.sync = sync;

async function syncNow() {
  const geometry = jobGeoJSON();
  spike.job = geometry;
  if (!shapes.size) {
    list.replaceChildren();
    shownFindings = [];
    showPanelChecklist();
    labelOwnJob();
    spike.findings = [];
    hint.hidden = false;
    if (!onIssue) return setSaved('');
    try {
      await api('deleteJob');
      setSaved('Job location removed from this work item.');
    } catch (e) {
      setSaved(`Not removed: ${e?.message ?? e}`);
    }
    return;
  }
  hint.hidden = true;
  if (!onIssue) return show(await api('checkGeometry', { geometry }));
  setSaved('Saving…');
  try {
    const { findings, savedAt, measureCrs, clearancesDropped } = await api('saveJob', { geometry });
    show(findings);
    setSaved(savedLine(savedAt, measureCrs, clearancesDropped));
  } catch (e) {
    spike.saveError = String(e?.message ?? e);
    setSaved(`Not saved: ${e?.message ?? e}`);
    await api('checkGeometry', { geometry }).then(show).catch(() => {});
  }
}

function track(layer) {
  shapes.add(layer);
  if (fieldView) layer.options.pmIgnore = true; // "Remove a measurement" must not remove the job's shape
  layer.on('pm:edit', sync);
  layer.on('pm:remove', () => {
    shapes.delete(layer);
    sync();
  });
}

// Double-click places the last vertex and finishes a polygon or line; clicking the first vertex still works.
// The draw tool stays selected after a shape is finished, so several shapes can be drawn in a row.
// Global options are set first because they overwrite the per-shape ones.
map.pm.setGlobalOptions({ continueDrawing: true, markerStyle: { draggable: true, icon: POINT_ICON } }); // geoman sets its own image icon otherwise
map.pm.Draw.Polygon.setOptions({ finishOn: 'dblclick' });
map.pm.Draw.Line.setOptions({ finishOn: 'dblclick' });

// Right-click is "cancel", not the browser menu: it abandons a part-drawn shape and leaves any active mode.
map.getContainer().addEventListener('contextmenu', (e) => {
  e.preventDefault();
  map.pm.disableDraw();
  if (map.pm.globalEditModeEnabled()) map.pm.disableGlobalEditMode();
  if (map.pm.globalRemovalModeEnabled()) map.pm.disableGlobalRemovalMode();
  setInfo(false);
});

// On the Field map the line and polygon tools measure; nothing is saved and no job is made. (A job's location is
// drawn on its own work item.) The figure is taken on the same grid as the checks. There is no edit tool: geoman's
// edit mode puts handles on every shape on the map, which stalls the page here; a measurement is removed and redrawn.
// The two tools carry their own icons (style.css), so they do not look like the drawing tools on a work item.
let measuring = false;
// While a measure tool is in use, a click on a job is a point on the measurement, not a request for its card.
const toolInHand = () => map.pm.globalDrawModeEnabled() || map.pm.globalEditModeEnabled() || map.pm.globalRemovalModeEnabled();
const MEASURE_STYLE = { color: '#172b4d', weight: 2, dashArray: '6 4', fillOpacity: 0.08 };
function asMeasure(layer) {
  layer.setStyle?.(MEASURE_STYLE);
  const m = measureShape(layer.toGeoJSON());
  // The label carries a ×: a click on it removes the measurement, which is easier to hit than a 2 px line.
  if (m) {
    layer.bindTooltip(`${measureText(m)} <span class="measure-x" title="Remove this measurement">×</span>`, { permanent: true, direction: 'center', className: 'job-label measure', interactive: true });
    // stopPropagation on the Leaflet event marks it stopped, so the map does not also take the click (a measure tool in
    // hand would add a vertex there). Stopping the DOM event alone does not stop Leaflet's own dispatch.
    layer.getTooltip().on('click', (e) => { L.DomEvent.stopPropagation(e); layer.remove(); spike.measured = null; });
  }
  spike.measured = m ? { ...m, text: measureText(m) } : null;
  layer.on('pm:remove', () => { spike.measured = null; });
  // The eraser forgives a miss: a line measurement gets the same wide transparent strip as the map's lines.
  if (isLine(layer.toGeoJSON())) {
    const strip = L.polyline(layer.getLatLngs(), { pmIgnore: true, snapIgnore: true, weight: HIT_WEIGHT, opacity: 0, lineCap: 'round' })
      .on('click', () => { if (map.pm.globalRemovalModeEnabled()) { layer.remove(); spike.measured = null; } })
      .addTo(map);
    layer.on('remove', () => strip.remove());
  }
}
function startMeasureTools() {
  if (measuring) return;
  measuring = true;
  map.pm.removeControls();
  map.pm.setPathOptions(MEASURE_STYLE);
  map.pm.setLang('measure', { buttonTitles: { drawLineButton: 'Measure a distance', drawPolyButton: 'Measure an area', deleteButton: 'Remove a measurement' } }, 'en');
  map.pm.addControls({
    position: 'topleft',
    drawMarker: false, drawCircle: false, drawCircleMarker: false, drawText: false, drawRectangle: false,
    editMode: false, cutPolygon: false, rotateMode: false, dragMode: false,
  });
  map.getContainer().classList.add('measuring');
  const info = document.querySelector('.leaflet-control.info-tool'); // keep the info tool below the toolbar, as before
  info?.parentNode.append(info);
}
// Field view measures too, on a work item as on the Field map. It never draws or edits a job there.
if (fieldView) startMeasureTools();

map.on('pm:create', ({ layer }) => {
  if (measuring) return asMeasure(layer);
  track(layer);
  sync();
});

// Project page: every job in the project, coloured by its check status, and the register import.
const jobsOnMap = L.featureGroup().addTo(map);
// One label per place: jobs that share a shape (two tasks on the same track) share a label.
const WORST = { blocked: 2, warn: 1, clear: 0 };
function labelJobs(jobs) {
  const places = new Map();
  for (const job of jobs) {
    let at;
    try { at = turf.pointOnFeature(job.geojson).geometry.coordinates; } catch { continue; } // display only
    const id = at.map((n) => n.toFixed(5)).join(',');
    const place = places.get(id) ?? places.set(id, { at, keys: [], status: 'clear' }).get(id);
    place.keys.push(job.key);
    if (WORST[job.status] > WORST[place.status]) place.status = job.status;
  }
  for (const { at, keys, status } of places.values()) {
    L.tooltip({ permanent: true, direction: 'top', offset: [0, -6], interactive: false, className: `job-label ${status}` })
      .setLatLng([at[1], at[0]])
      .setContent(keys.length > 3 ? `${keys.slice(0, 3).join(', ')} +${keys.length - 3}` : keys.join(', '))
      .addTo(jobsOnMap);
  }
  spike.jobLabels = places.size;
}
// Draws the listed jobs, leaving out any status unticked in the legend. Returns the bounds of what it drew.
drawJobs = () => {
  jobsOnMap.clearLayers();
  jobIndex = [];
  const bounds = L.latLngBounds([]);
  for (const job of projectJobs) {
    if (hiddenStatuses.has(job.status)) continue;
    const color = RULE_COLOR[{ blocked: 'block', warn: 'warn' }[job.status] ?? 'ok'];
    const label = `${job.key} · ${job.summary ?? ''}`;
    jobIndex.push({ label, sub: `Work item${job.risk ? ` · ${job.risk} risk` : ''}`, text: label.toLowerCase(), feature: job.geojson });
    // A white casing under the status colour sets a job apart from the layers around it.
    L.geoJSON(job.geojson, {
      pmIgnore: true, interactive: false,
      style: { color: '#fff', weight: 8, opacity: 0.9, fill: false },
      pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 9, color: '#fff', weight: 3, fill: false }),
    }).addTo(jobsOnMap);
    const jobTip = escapeHtml(`${job.key}${job.risk ? ` · ${job.risk}` : ''} · ${job.summary ?? ''}`.slice(0, 140));
    const drawn = L.geoJSON(job.geojson, {
      pmIgnore: true, // shown, not edited: a job is changed from its own work item
      style: { color, weight: 4, fillOpacity: 0.2 },
      pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 7, color, weight: 3, fillOpacity: 0.6 }),
    })
      .bindTooltip(jobTip, { sticky: true, className: 'wrap' })
      .addTo(jobsOnMap);
    const hit = lineHit(geojsonFeatures(job.geojson), () => jobTip).addTo(jobsOnMap);
    // A click on a job opens its card: the check result and the reason, with no tool to switch on.
    for (const target of [drawn, hit]) target.on('click', () => { if (!infoOn && !fieldView && !photoPick && !toolInHand()) showJobCard(job); });
    // A job outside the basemap cannot be shown and must not drag the view out to it; the table says so.
    job.offMap = !BASEMAP_EXTENT.intersects(drawn.getBounds());
    if (BASEMAP_EXTENT.contains(drawn.getBounds())) bounds.extend(drawn.getBounds());
  }
  spike.jobsDrawn = jobIndex.length;
  spike.jobLabels = 0;
  if (jobLabels) labelJobs(projectJobs.filter((j) => !hiddenStatuses.has(j.status) && !j.offMap));
  listJobsUnderMap();
  return bounds;
};

// The same jobs as a table under the map. Clicking a row moves the map to that job.
const STATUS_WORD = { blocked: 'Blocked', warn: 'Warnings', clear: 'Clear', unplaced: 'No location' };
const shortDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
// Every photo on the map as a table: field photos first, then photos that came in with a layer. A row click
// moves the map to the photo and opens it.
const photosByIssue = new Map();
document.getElementById('photos-add').addEventListener('click', () => document.getElementById('photo-open').click());
function listPhotosUnderMap() {
  const photoRows = layers.flatMap((layer) => layer.features.filter((f) => f.properties?.photo).map((feature) => ({ layer, feature })))
    .sort((a, b) => Boolean(b.layer.photos) - Boolean(a.layer.photos));
  photosByIssue.clear();
  for (const { layer, feature } of photoRows) if (layer.photos) photosByIssue.set(feature.properties.workItem, (photosByIssue.get(feature.properties.workItem) ?? 0) + 1);
  // The tab stays when there are none: its panel says so and offers the same Add as the bar.
  document.getElementById('photos').hidden = false;
  document.getElementById('photos-tab').hidden = false;
  document.getElementById('photos-empty').hidden = photoRows.length > 0;
  document.getElementById('photos-table').hidden = !photoRows.length;
  const field = photoRows.filter((r) => r.layer.photos).length;
  photoCount(field);
  document.getElementById('photos-title').textContent = `Photos on the map (${photoRows.length}${field < photoRows.length ? `: ${field} field photo${field === 1 ? '' : 's'}, ${photoRows.length - field} from layers` : ''})`;
  const cell = (text) => Object.assign(document.createElement('td'), { textContent: text || '–' });
  const time = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
  document.getElementById('photos-rows').replaceChildren(...photoRows.map(({ layer, feature }) => {
    const p = feature.properties;
    const row = document.createElement('tr');
    row.tabIndex = 0;
    row.title = 'Show this photo on the map';
    if (feature.arrived) row.className = 'arrived';
    const actions = document.createElement('td');
    if (layer.photos) actions.append(photoActions(p.photo.replace('attachment:', '')));
    row.append(cell(p.name), cell(p.category ?? p.severity), cell(p.workItem), cell(time(p.takenAt)), cell(p.addedBy), cell(layer.photos ? 'Field photo' : `Layer: ${layer.name}`), actions);
    const go = () => showPhoto(feature, layer);
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === row) go(); });
    return row;
  }));
}
/** Move the map to a photo and open it. */
function showPhoto(feature, layer = photosLayer) {
  const [lon, lat] = feature.geometry.coordinates;
  if (!map.hasLayer(overlays[layer.name])) map.addLayer(overlays[layer.name]);
  map.setView([lat, lon], Math.max(map.getZoom(), 17), { animate: false });
  document.getElementById('map').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  showInfo(L.latLng(lat, lon), { photosOnly: true });
  spike.photoRowWent = feature.properties.name;
}
listPhotosUnderMap();

// A field photo that was not on this page when it loaded: one this user has just added, or one a crew added
// while the office had the map open. It gets its pin at once, marked as new, and the tables are brought up to date.
let updateExport = () => {};
function addFieldPhoto(feature, { arrived = false } = {}) {
  if (photosLayer.features.some((f) => f.properties.photo === feature.properties.photo)) return false;
  feature.arrived = arrived;
  photosLayer.features.push(feature);
  const [lon, lat] = feature.geometry.coordinates;
  photoPin(feature, L.latLng(lat, lon), photosLayer.style.color, 'fresh').addTo(overlays[photosLayer.name]);
  searchIndex.push({ label: feature.properties.name, sub: photosLayer.name, text: `${feature.properties.name} ${photosLayer.name}`.toLowerCase(), feature });
  listPhotosUnderMap();
  if (projectJobs.length) listJobsUnderMap();
  showItemPhotos();
  updateExport();
  spike.photosOnMap = photosLayer.features.length;
  return true;
}
// A photo removed somewhere else (another tab, another person) goes from this page too: its pin, its rows and
// its thumbnail. Returns how many went.
function dropGonePhotos(features) {
  const still = new Set(features.map((f) => f.properties.photo));
  const gone = photosLayer.features.filter((f) => f.properties.photo && !still.has(f.properties.photo));
  if (!gone.length) return 0;
  const ids = new Set(gone.map((f) => f.properties.photo));
  photosLayer.features = photosLayer.features.filter((f) => !ids.has(f.properties.photo));
  // Pins drawn when the page loaded sit one level down, inside the layer's GeoJSON group; later ones sit directly in it.
  const sweep = (group) => group?.eachLayer((l) => { if (ids.has(l.photoId)) group.removeLayer(l); else if (l.eachLayer) sweep(l); });
  sweep(overlays[photosLayer.name]);
  for (let i = searchIndex.length - 1; i >= 0; i -= 1) if (ids.has(searchIndex[i].feature?.properties?.photo)) searchIndex.splice(i, 1);
  listPhotosUnderMap();
  if (projectJobs.length) listJobsUnderMap();
  showItemPhotos();
  updateExport();
  spike.photosOnMap = photosLayer.features.length;
  spike.photosGone = (spike.photosGone ?? 0) + gone.length;
  return gone.length;
}
// Ask now and then whether the project has photos this page has not shown yet. Only while the page is in view.
async function checkPhotos() {
  if (document.hidden) return 0;
  const features = await api('getPhotos').catch(() => null);
  if (!features) return 0; // no answer this time: leave the map as it is
  dropGonePhotos(features);
  const fresh = features.filter((f) => addFieldPhoto(f, { arrived: true }));
  if (fresh.length) {
    const last = fresh.at(-1);
    noteOnMap(fresh.length === 1 ? `New photo on ${last.properties.workItem}: ${last.properties.name}` : `${fresh.length} new photos have arrived`, 20_000, () => showPhoto(last));
    spike.arrived = (spike.arrived ?? 0) + fresh.length;
  }
  return fresh.length;
}
spike.checkPhotos = checkPhotos;
setInterval(checkPhotos, 15_000);
// A tab that was in the background did not ask while it was hidden: ask as soon as it is looked at again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkPhotos(); });

// On a work item: its own photos as thumbnails beside the findings, so the hold and the picture read together.
let itemKey = null;
/** Thumbnail buttons for a work item's field photos. A click moves the map to the photo and opens it. */
function photoThumbs(key) {
  return photosLayer.features.filter((f) => f.properties.workItem === key).map((feature) => {
    const p = feature.properties;
    const card = Object.assign(document.createElement('button'), { type: 'button', className: 'thumb', title: 'Show this photo on the map' });
    const img = Object.assign(document.createElement('img'), { alt: p.name });
    const text = document.createElement('span');
    text.append(Object.assign(document.createElement('b'), { textContent: p.name }), ` ${[p.category, p.addedBy].filter(Boolean).join(' · ')}`);
    card.append(img, text);
    card.addEventListener('click', () => showPhoto(feature));
    import('./photo-ui.js').then(({ loadPhoto }) => loadPhoto(p.photo)).then((url) => { img.src = url; }).catch(() => { img.remove(); });
    return card;
  });
}
function showItemPhotos() {
  const strip = document.getElementById('item-photos');
  const thumbs = itemKey ? photoThumbs(itemKey) : [];
  // A block that was waiting for a photo can now be cleared. Leave an open evidence form alone.
  if (onIssue && shownFindings && !list.querySelector('.clearance .evidence')) render(shownFindings);
  strip.hidden = !thumbs.length;
  if (!thumbs.length) return;
  strip.replaceChildren(Object.assign(document.createElement('div'), { className: 'rule', textContent: `Photos from the field (${thumbs.length})` }), ...thumbs);
}

spike.openJob = (key) => { const job = projectJobs.find((j) => j.key === key); if (job) showJobCard(job); return Boolean(job); }; // for the UI check
// The card for one job, opened by clicking it on the project map. It answers the planner's question in order:
// can this go, why not, and what has come back from the field.
// What can be done about one blocking finding on a job card. A block from a clearable layer can be accepted as
// cleared on a field photo from that job; the decision is signed and can be withdrawn. Any other block says
// plainly that it cannot be cleared here.
function clearanceControls(job, finding, on = {}) {
  // On the project map the job card is redrawn; on a work item the panel passes its own `done` and `redraw`.
  const done = on.done ?? ((update) => {
    Object.assign(job, { status: update.status, findings: update.findings, findingsTotal: update.findingsTotal });
    for (const count of countLabels) count(projectJobs);
    drawJobs();
    showJobCard(job);
    spike.cleared = job.findings.filter((f) => f.cleared).length;
  });
  const redraw = on.redraw ?? (() => showJobCard(job));
  const make = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
  const box = make('div', '', 'clearance');
  const layer = layers.find((l) => l.id === finding.layerId);
  const apply = async (button, name, payload) => {
    for (const b of box.querySelectorAll('button, input')) b.disabled = true;
    button.classList.add('busy');
    try {
      await done(await api(name, { issueKey: job.key, ref: findingRef(finding), ...payload }));
    } catch (e) {
      for (const b of box.querySelectorAll('button, input')) b.disabled = false;
      button.classList.remove('busy');
      box.querySelector('.bad')?.remove();
      box.append(make('p', e?.message ?? String(e), 'bad'));
    }
  };
  if (finding.cleared) {
    const withdraw = make('button', 'Withdraw');
    withdraw.type = 'button';
    withdraw.title = 'Withdraw the clearance: the block holds again. Recorded as a comment on the work item.';
    withdraw.addEventListener('click', () => apply(withdraw, 'withdrawClearance', {}));
    box.append(make('div', clearanceLine(normalCleared(finding.cleared), when), 'signed'), withdraw);
    return box;
  }
  if (!layer?.clearable) {
    box.append(make('div', 'This block cannot be cleared here. Change the job area, or wait for the layer to change.', 'muted'));
    return box;
  }
  // Only photos of the kind the layer accepts are offered as evidence.
  const own = photosLayer.features.filter((f) => f.properties.workItem === job.key);
  const photos = own.filter((f) => !layer.clearKind || f.properties.kind === layer.clearKind);
  if (!photos.length) {
    const kindName = layer.clearKind ? `"${KIND_LABEL[layer.clearKind]}" ` : '';
    const others = own.length ? ` This job has ${own.length} field photo${own.length === 1 ? '' : 's'}, none of kind ${kindName.trim()}.` : '';
    box.append(make('div', `Can be cleared on evidence. ${layer.clearBy ?? ''} No ${kindName}field photo has arrived for this job yet.${others}`, 'muted'));
    return box;
  }
  const start = make('button', 'Accept as cleared…');
  start.type = 'button';
  start.addEventListener('click', () => {
    // Choose the photo that is the evidence, add a note if wanted, and sign.
    const pick = make('div', '', 'evidence');
    photos.forEach((photo, n) => {
      const id = photo.properties.photo.replace('attachment:', '');
      const option = make('label');
      const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'evidence', value: id, checked: n === photos.length - 1 });
      const img = Object.assign(document.createElement('img'), { alt: '' });
      import('./photo-ui.js').then(({ loadPhoto }) => loadPhoto(photo.properties.photo)).then((url) => { img.src = url; }).catch(() => img.remove());
      option.append(radio, img, make('span', `${photo.properties.name}${photo.properties.addedBy ? ` · ${photo.properties.addedBy}` : ''}`));
      pick.append(option);
    });
    const note = Object.assign(document.createElement('input'), { type: 'text', maxLength: 200, placeholder: 'Note (optional)' });
    note.setAttribute('aria-label', 'Note for the clearance');
    const accept = make('button', 'Accept photo as evidence and clear', 'primary');
    accept.type = 'button';
    accept.addEventListener('click', () => apply(accept, 'clearFinding', { attachmentId: pick.querySelector('input:checked')?.value, note: note.value }));
    const cancel = make('button', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', redraw);
    const buttons = make('div', '', 'actions');
    buttons.append(accept, cancel);
    box.replaceChildren(make('div', `${layer.clearBy ?? 'Choose the evidence.'} Your name and the time are recorded with it, and a comment is added to the work item.`, 'muted'), pick, note, buttons);
  });
  box.append(start);
  return box;
}

function showJobCard(job) {
  const make = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
  const findings = job.findings ?? [];
  const card = make('div', '', 'card job');
  const close = make('button', '×', 'close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => { infoDialog.hidden = true; });
  const title = make('h3');
  if (job.url) {
    const link = Object.assign(make('a', job.key), { href: job.url, target: '_blank', rel: 'noopener', title: 'Open the work item' });
    link.addEventListener('click', (e) => {
      if (!IN_FORGE) return;
      e.preventDefault();
      openWorkItem(job);
    });
    title.append(link, ` · ${job.summary ?? ''}`);
  } else title.textContent = `${job.key} · ${job.summary ?? ''}`;
  const badges = make('p', '', 'badges');
  badges.append(make('span', STATUS_WORD[job.status] ?? job.status, `check ${job.status}`));
  if (job.risk) badges.append(make('span', `${job.risk} risk`, `risk ${job.risk.toLowerCase()}`));
  if (job.dueDate) badges.append(make('span', `Due ${shortDate(job.dueDate)}`, 'plain'));
  if (job.workflowStatus) badges.append(make('span', job.workflowStatus, 'plain'));
  // The same sentence the agent and the MCP tool give for this job.
  const counts = { blockCount: findings.filter((f) => f.rule === 'block' && !f.cleared).length, warnCount: findings.filter((f) => f.rule === 'warn').length, clearedCount: findings.filter((f) => f.cleared).length };
  card.append(close, title, badges, make('p', dispatchVerdict(job.status, counts), `verdict ${job.status}`));
  // What holds it, one line each with its way out.
  const list = make('ul', '', 'findings');
  const checklist = dispatchChecklist({ located: Boolean(job.geojson), findings, layers: layersById(), photos: photosOf(job.key), sequence: job.sequence, key: job.key });
  card.append(checklistBox(checklist, {
    clear: (n) => openClearance(list, n),
    open: (key) => { const other = projectJobs.find((j) => j.key === key) ?? unplacedJobs.find((j) => j.key === key); openWorkItem(other ?? { key, url: job.url ? job.url.replace(/[^/]+$/, key) : null }); },
  }));
  if (findings.length) {
    for (const f of findings) {
      const li = make('li', '', f.cleared ? 'cleared' : f.rule);
      li.append(make('div', `${f.cleared ? 'cleared block' : f.rule} · ${f.layerName}`, 'rule'), make('div', describe(f)));
      if (f.rule === 'block') li.append(clearanceControls(job, f));
      list.append(li);
    }
    card.append(list);
    if (job.findingsTotal > findings.length) card.append(make('p', `${job.findingsTotal - findings.length} more on the work item.`, 'muted'));
  }
  const thumbs = photoThumbs(job.key);
  if (thumbs.length) {
    const strip = make('div', '', 'photos');
    strip.append(make('div', `Photos from the field (${thumbs.length})`, 'rule'), ...thumbs);
    card.append(strip);
  }
  infoDialog.replaceChildren(card);
  infoDialog.hidden = false;
  spike.jobCard = job.key;
  close.focus();
}

/**
 * Open a work item over the page in Jira's own issue view, and bring what is shown up to date when it closes: the
 * person may have changed it there. Should Jira not offer the modal, it opens the work item instead. Outside
 * Jira the link opens in a new tab.
 */
async function openWorkItem(job) {
  if (!IN_FORGE) {
    if (job.url) window.open(job.url, '_blank', 'noopener');
    return;
  }
  try {
    const { ViewIssueModal } = await import('@forge/jira-bridge');
    // On the Field map the job list is read again; on a work item only its own "To dispatch" checklist is, so the
    // panel never draws the project's jobs or shows the jobs table.
    const onClose = () => {
      if (appBox.classList.contains('project')) showProjectJobs({ keepView: true }).catch(() => {});
      else if (onIssue) api('getJob').then(showSequence).catch(() => {});
    };
    await new ViewIssueModal({ context: { issueKey: job.key }, onClose }).open();
  } catch {
    if (job.url) (await import('@forge/bridge')).router.open(job.url);
  }
}

// Sort by the Sort list or by a column heading; a second click on the same heading, or Reverse, turns the
// order round. Work item order is the default.
const SORT_VALUE = {
  key: (j) => Number(String(j.key).split('-').pop()) || 0,
  // Worst first. A job with no location cannot be dispatched, so it comes before the blocked ones.
  check: (j) => ({ unplaced: 0, blocked: 1, warn: 2, clear: 3 })[j.status] ?? 4,
  findings: (j) => -(j.findingsTotal ?? 0), // most first
  risk: (j) => ({ extreme: 0, high: 1, medium: 2, low: 3 })[String(j.risk).toLowerCase()] ?? 4, // highest first
  due: (j) => j.dueDate ?? '9999', // soonest first, undated last
  summary: (j) => String(j.summary ?? '').toLowerCase(),
  status: (j) => String(j.workflowStatus ?? '').toLowerCase(),
  photos: (j) => -(photosByIssue.get(j.key) ?? 0), // most first
};
const jobSort = { by: 'key', reverse: false };
const jobsSortList = document.getElementById('jobs-sort');
const jobsReverse = document.getElementById('jobs-reverse');
const sortJobs = (by, reverse) => {
  Object.assign(jobSort, { by, reverse });
  listJobsUnderMap();
};
jobsSortList.addEventListener('change', () => sortJobs(jobsSortList.value, false));
jobsReverse.addEventListener('click', () => sortJobs(jobSort.by, !jobSort.reverse));
for (const th of document.querySelectorAll('#jobs th[data-sort]')) {
  th.tabIndex = 0;
  th.title = 'Sort by this column';
  const sortBy = (e) => {
    if (e.target.closest('.tip')) return; // the info tip is not a sort click
    sortJobs(th.dataset.sort, jobSort.by === th.dataset.sort ? !jobSort.reverse : false);
  };
  th.addEventListener('click', sortBy);
  th.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === th) sortBy(e); });
}
// The first photo of a job as a small picture, fetched only when its row scrolls into view.
const thumbWatch = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) if (isIntersecting) { thumbWatch.unobserve(target); target.load(); }
}, { rootMargin: '200px' }) : null;
function jobPhotoCell(key) {
  const td = document.createElement('td');
  td.className = 'photo-cell';
  const photos = photosLayer.features.filter((f) => f.properties.workItem === key);
  td.dataset.count = String(photos.length);
  if (!photos.length) { td.textContent = '–'; return td; }
  const first = photos[0];
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'job-thumb', title: `Show ${first.properties.name} on the map` });
  button.setAttribute('aria-label', `${photos.length} photo${photos.length === 1 ? '' : 's'}: show ${first.properties.name} on the map`);
  const count = Object.assign(document.createElement('span'), { className: 'count', textContent: String(photos.length) });
  button.append(count);
  button.addEventListener('click', (e) => { e.stopPropagation(); showPhoto(first); });
  // Until the picture arrives, or when it cannot be shown, the button carries the count.
  let loading;
  button.load = () => (loading ??= import('./photo-ui.js').then(({ loadPhoto }) => loadPhoto(first.properties.photo)).then((url) => {
    const img = Object.assign(document.createElement('img'), { alt: '', src: url });
    img.addEventListener('load', () => { button.classList.add('pictured'); count.hidden = photos.length < 2; }, { once: true });
    button.prepend(img);
    return img.decode().catch(() => {});
  }).catch(() => {}));
  td.append(button);
  if (thumbWatch) thumbWatch.observe(button);
  else button.load();
  return td;
}
// The trash can on a row: an open bin with a lid, drawn for this app.
const TRASH_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 3h4a1 1 0 0 1 1 1v3H9V4a1 1 0 0 1 1-1zM6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M10 11v6M14 11v6"/></svg>';
// The empty Jobs panel's buttons do what the bar's do; the exercise counts up on the bar's button.
document.getElementById('jobs-exercise').addEventListener('click', () => document.getElementById('exercise-load').click());
document.getElementById('jobs-import').addEventListener('click', () => document.getElementById('reg-open').click());
// The filter box over the jobs table: rows whose key, summary, check, risk or workflow status contain the text.
const jobsFilter = document.getElementById('jobs-filter');
const filterText = () => jobsFilter.value.trim().toLowerCase();
const matchesFilter = (j) => {
  const q = filterText();
  return !q || [j.key, j.summary, STATUS_WORD[j.status] ?? j.status, j.risk, j.workflowStatus].join(' ').toLowerCase().includes(q);
};
jobsFilter.addEventListener('input', () => listJobsUnderMap());
// Export: every job with a location as GeoJSON, one feature per part, for a GIS or for Map data elsewhere.
document.getElementById('jobs-export').addEventListener('click', () => {
  const { collection, jobs, left: noShape } = jobsCollection(projectJobs);
  const left = unplacedJobs.length + noShape; // the unplaced jobs, and any whose stored shape has no geometry
  spike.jobsExport = collection; // for the UI check
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([JSON.stringify(collection, null, 1)], { type: 'application/geo+json' })), download: 'setback-jobs.geojson' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  const note = document.getElementById('jobs-msg');
  note.className = 'muted';
  note.textContent = `Exported ${jobs} job${jobs === 1 ? '' : 's'} to setback-jobs.geojson (GDA2020 longitude/latitude, EPSG:7844).${left ? ` ${left} without a location ${left === 1 ? 'is' : 'are'} not in the file.` : ''}`;
});
spike.photoThumbs = () => [...document.querySelectorAll('#jobs-rows .job-thumb')].map((b) => b.load?.()); // for the UI check
function listJobsUnderMap() {
  const section = document.getElementById('jobs');
  const value = SORT_VALUE[jobSort.by];
  const visible = projectJobs.filter((j) => !hiddenStatuses.has(j.status));
  const order = (a, b) => {
    const [x, y] = [value(a), value(b)];
    return (x < y ? -1 : x > y ? 1 : SORT_VALUE.key(a) - SORT_VALUE.key(b)) * (jobSort.reverse ? -1 : 1);
  };
  const shown = visible.filter(matchesFilter).sort(order);
  for (const th of document.querySelectorAll('#jobs th[data-sort]')) {
    th.setAttribute('aria-sort', th.dataset.sort !== jobSort.by ? 'none' : jobSort.reverse ? 'descending' : 'ascending');
  }
  jobsSortList.value = jobSort.by;
  jobsReverse.setAttribute('aria-pressed', String(jobSort.reverse));
  // With no jobs the tab stays: its panel says so and offers the same two ways in as the bar.
  section.hidden = false;
  const any = projectJobs.length + unplacedJobs.length > 0;
  document.getElementById('jobs-empty').hidden = any;
  document.getElementById('jobs-table').hidden = !any;
  document.getElementById('jobs-tools').hidden = !any;
  for (const id of ['jobs-recheck', 'map-jump', 'jobs-export']) document.getElementById(id).hidden = !projectJobs.length;
  const unplacedShown = unplacedJobs.filter(matchesFilter);
  const hiddenNote = visible.length < projectJobs.length ? '; the rest are unticked in the legend' : '';
  document.getElementById('jobs-title').textContent = !any ? 'Jobs on the map' :
    `Jobs on the map (${shown.length}${shown.length < projectJobs.length ? ` of ${projectJobs.length}${filterText() ? ' match the filter' : ''}${hiddenNote}` : ''})`
    + (unplacedJobs.length ? `, ${filterText() ? `${unplacedShown.length} of ` : ''}${unplacedJobs.length} without a location` : '');
  const cell = (text, cls) => Object.assign(document.createElement('td'), { textContent: text ?? '–', className: cls ?? '' });
  // In work item order, the ones with no location come first: they cannot be dispatched until one is drawn.
  // Any other order places them with the rest.
  const rows = jobSort.by === 'key' && !jobSort.reverse ? [...unplacedShown, ...shown] : [...unplacedShown, ...shown].sort(order);
  document.getElementById('jobs-rows').replaceChildren(...rows.map((job) => {
    const row = document.createElement('tr');
    row.tabIndex = 0;
    row.title = 'Show this job on the map';
    // The key, with the check result and the risk under it.
    const key = document.createElement('td');
    key.className = 'item';
    if (job.url) {
      const link = Object.assign(document.createElement('a'), { className: 'key', textContent: job.key, href: job.url, target: '_blank', rel: 'noopener', title: 'Open the work item' });
      link.addEventListener('click', (e) => {
        e.stopPropagation(); // the link opens the work item; the rest of the row moves the map
        if (!IN_FORGE) return;
        e.preventDefault();
        openWorkItem(job);
      });
      key.append(link);
    } else key.append(Object.assign(document.createElement('span'), { className: 'key', textContent: job.key }));
    const pills = Object.assign(document.createElement('div'), { className: 'pills' });
    pills.append(Object.assign(document.createElement('span'), { className: `check ${job.status}`, textContent: STATUS_WORD[job.status] ?? job.status }));
    if (job.risk) pills.append(Object.assign(document.createElement('span'), { className: `risk ${job.risk.toLowerCase()}`, textContent: job.risk, title: `${job.risk} risk` }));
    key.append(pills);
    const summary = cell(job.summary, 'summary');
    if (!job.geojson) {
      row.classList.add('unplaced');
      // The summary leads with what is missing, and says where to add it.
      row.title = 'Open the work item to draw its location';
      summary.prepend(Object.assign(document.createElement('strong'), { className: 'needs', textContent: 'Needs location: ' }));
      summary.append(Object.assign(document.createElement('div'), { className: 'muted', textContent: 'Open the work item and draw its shape in "Location & constraints". The dispatch check holds it until then.' }));
    }
    if (job.offMap) {
      row.title = 'This job is outside the area this map covers';
      summary.append(Object.assign(document.createElement('div'), { className: 'bad', textContent: 'Outside the area this map covers, so it is not drawn. Open the work item to replace its location.' }));
    }
    // Delete asks once more in the row itself: the work item is removed from Jira, not just from the map.
    const actions = document.createElement('td');
    const button = (text, cls, onClick) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: cls });
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(b); });
      return b;
    };
    const offer = () => {
      const bin = button('', 'trash', () => {
        actions.replaceChildren(
          button(`Delete ${job.key}`, 'danger', async (b) => {
            b.disabled = true;
            b.classList.add('busy');
            const note = document.getElementById('jobs-msg');
            try {
              await api('deleteWorkItem', { key: job.key });
              note.className = 'muted';
              note.textContent = `${job.key} was deleted from Jira.`;
              await showProjectJobs({ keepView: true });
            } catch (e) {
              note.className = 'bad';
              note.textContent = `${job.key} was not deleted: ${e?.message ?? e}`;
              offer();
            }
          }),
          button('Keep', '', offer),
        );
        actions.querySelector('button.danger').focus();
      });
      bin.innerHTML = TRASH_SVG;
      bin.title = `Delete ${job.key} from Jira`;
      bin.setAttribute('aria-label', `Delete ${job.key} from Jira`);
      actions.replaceChildren(bin);
    };
    offer();
    row.append(key, cell(String(job.findingsTotal ?? 0)), cell(shortDate(job.dueDate), 'nowrap'), summary, cell(job.workflowStatus), jobPhotoCell(job.key), actions);
    const go = () => {
      // Nothing to show on the map: open the work item, where its location is drawn.
      if (!job.geojson) { openWorkItem(job); return; }
      if (job.offMap) return;
      goTo({ label: job.key, feature: job.geojson });
      document.getElementById('map').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return row;
  }));
}
// Check every job again against the layers as they are now, a few per call, and redraw what changed.
const RECHECK_BATCH = 8;
async function recheckJobs() {
  const button = document.getElementById('jobs-recheck');
  const msg = document.getElementById('recheck-msg');
  if (button.disabled || !projectJobs.length) return;
  button.disabled = true;
  msg.className = 'muted';
  const keys = projectJobs.map((j) => j.key);
  const tally = { done: 0, changed: 0, dropped: 0, failed: [] };
  try {
    for (let i = 0; i < keys.length; i += RECHECK_BATCH) {
      msg.textContent = `Re-checking ${Math.min(i + RECHECK_BATCH, keys.length)} of ${keys.length}…`;
      const { results } = await api('recheckJobs', { keys: keys.slice(i, i + RECHECK_BATCH) });
      for (const r of results) {
        if (r.error) { tally.failed.push(`${r.key}: ${r.error}`); continue; }
        if (r.skipped) continue;
        const job = projectJobs.find((j) => j.key === r.key);
        if (job) Object.assign(job, { status: r.status, findings: r.findings, findingsTotal: r.findingsTotal });
        tally.done += 1;
        if (r.changed) tally.changed += 1;
        tally.dropped += r.clearancesDropped ?? 0;
      }
    }
    for (const update of countLabels) update(projectJobs);
    drawJobs();
    const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    msg.textContent = `Re-checked ${n(tally.done, 'job')} against the current layers: ${tally.changed ? `${tally.changed} changed` : 'no change'}.`
      + (tally.dropped ? ` ${n(tally.dropped, 'clearance')} no longer applied and ${tally.dropped === 1 ? 'was' : 'were'} dropped.` : '')
      + (tally.failed.length ? ` ${n(tally.failed.length, 'job')} could not be re-checked (${tally.failed[0]}).` : '');
    if (tally.failed.length) msg.className = 'bad';
  } catch (e) {
    msg.className = 'bad';
    msg.textContent = `The re-check stopped: ${e?.message ?? e}`;
  } finally {
    button.disabled = false;
    spike.recheck = { ...tally, failed: tally.failed.length };
  }
}
document.getElementById('jobs-recheck').addEventListener('click', recheckJobs);

// Clear exercise data: delete the work items the exercise created, after one more press to confirm. The server
// deletes a few per call; the page calls again while some remain, and then lists the jobs again.
let exerciseCount = 0;
const clearButton = document.getElementById('exercise-clear');
const keepButton = document.getElementById('exercise-keep');
function resetClear() {
  clearButton.hidden = !exerciseCount;
  clearButton.classList.remove('danger', 'busy');
  clearButton.disabled = false;
  clearButton.textContent = 'Clear exercise data';
  keepButton.hidden = true;
}
keepButton.addEventListener('click', resetClear);
clearButton.addEventListener('click', async () => {
  if (!clearButton.classList.contains('danger')) {
    clearButton.classList.add('danger');
    clearButton.textContent = `Delete ${exerciseCount} exercise work item${exerciseCount === 1 ? '' : 's'}`;
    keepButton.hidden = false;
    return;
  }
  const msg = document.getElementById('recheck-msg');
  keepButton.hidden = true;
  clearButton.disabled = true;
  clearButton.classList.add('busy');
  let done = 0;
  try {
    for (let round = 0; round < 20; round += 1) {
      clearButton.textContent = `Deleting… ${done} / ${exerciseCount}`;
      const { deleted, more } = await api('clearExercise');
      done += deleted;
      if (!more || !deleted) break;
    }
    msg.className = 'muted';
    msg.textContent = `Deleted ${done} exercise work item${done === 1 ? '' : 's'} from Jira, with their photos.`;
  } catch (e) {
    msg.className = 'bad';
    msg.textContent = `${done ? `Deleted ${done}, then stopped` : 'Nothing was deleted'}: ${e?.message ?? e}`;
  }
  await showProjectJobs({ keepView: true }).catch(() => {});
  resetClear();
});

async function showProjectJobs({ keepView = false } = {}) {
  const all = await api('listJobs');
  projectJobs = all.filter((j) => j.geojson);
  unplacedJobs = all.filter((j) => !j.geojson);
  spike.projectJobs = projectJobs.length;
  spike.unplacedJobs = unplacedJobs.length;
  document.getElementById('exercise-load').hidden = all.length > 0;
  exerciseCount = all.filter((j) => j.exercise).length;
  resetClear();
  for (const update of countLabels) update(projectJobs);
  const bounds = drawJobs();
  if (bounds.isValid() && !keepView) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
  return projectJobs;
}
async function startProjectPage() {
  appBox.classList.add('project');
  appBox.classList.remove('starting');
  startMeasureTools();
  document.getElementById('jobs-jump').hidden = false;
  preferTab('legend-toggle'); // the project page opens on its legend, unless another tab was left open
  document.getElementById('map-jump').addEventListener('click', () => document.getElementById('bar').scrollIntoView({ block: 'start', behavior: 'smooth' }));
  const { setupImport } = await import('./import-ui.js');
  setupImport({ api, onImported: showProjectJobs });
  startAddPhoto(true);
  // Map data: adding and removing layers. Also for administrators only, and checked again on the server.
  api('getMapData')
    .then(async (data) => {
      if (!data?.canEdit) return;
      const { setupMapData } = await import('./data-ui.js');
      const view = () => {
        const b = map.getBounds();
        return [Math.max(b.getWest(), BASEMAP_EXTENT.getWest()), Math.max(b.getSouth(), BASEMAP_EXTENT.getSouth()), Math.min(b.getEast(), BASEMAP_EXTENT.getEast()), Math.min(b.getNorth(), BASEMAP_EXTENT.getNorth())];
      };
      setupMapData({ api, data, getView: view });
    })
    .catch(() => {});
  // Layer styles: the legend's layer rows get style controls for Jira administrators only; the server checks again on save.
  api('getStyleSettings')
    .then(async (settings) => {
      if (!settings?.canEdit) return;
      const { setupStyles } = await import('./style-ui.js');
      setupStyles({ api, settings, rows: styleRows, swatchOf, selectTab });
    })
    .catch(() => {});
  // The first call after an install can take several seconds: say so, and say plainly if the list cannot be read.
  const regMsg = document.getElementById('reg-msg');
  regMsg.className = 'muted';
  regMsg.textContent = 'Loading the jobs…';
  try {
    await showProjectJobs();
    regMsg.textContent = projectJobs.length || unplacedJobs.length ? '' : 'No jobs here yet. Load the exercise to try 13 sample jobs, or import your own register.';
  } catch (e) {
    regMsg.className = 'bad';
    regMsg.textContent = `The jobs could not be loaded: ${e?.message ?? e} Reload the page to try again.`;
  }
  // After Map data changed the layers, the saved jobs are checked against the new set straight away.
  let due = false;
  try { due = sessionStorage.getItem('geo-recheck') === '1'; sessionStorage.removeItem('geo-recheck'); } catch { /* not available */ }
  if (due) recheckJobs();
  // The list comes from Jira's search, which can trail a change made a moment ago (a transition, a clearance on
  // the work item): read it again a few seconds after the page opens, and whenever the page is looked at again.
  let lastRead = Date.now();
  const readAgain = () => {
    if (Date.now() - lastRead < 10_000) return;
    lastRead = Date.now();
    showProjectJobs({ keepView: true }).catch(() => {});
  };
  setTimeout(() => { lastRead = 0; readAgain(); }, 5_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) readAgain(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) readAgain(); });
}

// Restore the saved job. Runs after the draw tools are set up, so a failure here cannot block drawing.
// Switch between field view and office view.
{
  const toggle = document.getElementById('view-toggle');
  // Icons drawn for this app: a desktop screen (go to office view), a phone (go to field view), a turn arrow.
  const DESKTOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v2h3v2H7v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm1 2v9h16V6z"/></svg>';
  const PHONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 3v13h8V5zm4 14a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/></svg>';
  const TURN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20v-8a4 4 0 0 1 4-4h6.200l-2.600-2.600L14 4l5 5-5 5-1.400-1.400 2.600-2.600H9a2 2 0 0 0-2 2v8z"/></svg>';
  const iconButton = (button, svg, label) => { button.innerHTML = svg; button.setAttribute('aria-label', label); button.classList.add('icon'); };
  // The switch says in words where it goes: an icon alone was not read as a change of view.
  const mark = () => {
    toggle.innerHTML = `${fieldView ? DESKTOP : PHONE}<span>${fieldView ? 'Office view' : 'Field view'}</span>`;
    toggle.title = fieldView ? 'Switch to office view: drawing tools, legend, tables and import'
      : 'Switch to field view: a simple map and Add photo, for a crew on a phone';
    spike.fieldView = fieldView;
  };
  if (fieldView) {
    // Field view is the map, as tall as the screen allows (a fixed height: Forge sizes the frame to its content).
    // Its actions sit on the map as icon buttons: add a photo and directions at the bottom left, clear of the
    // credit line and of Jira's own floating button; the switch to office view under the map's own buttons.
    const mapBox = map.getContainer();
    mapBox.style.height = `${Math.max(460, Math.min(820, (window.screen?.availHeight ?? 0) - 190))}px`;
    const onMap = (position, className, buttons) => {
      const control = L.control({ position });
      control.onAdd = () => {
        const box = L.DomUtil.create('div', `leaflet-control ${className}`);
        box.append(...buttons);
        L.DomEvent.disableClickPropagation(box);
        return box;
      };
      control.addTo(map);
    };
    const photoOpen = document.getElementById('photo-open');
    const navigate = document.getElementById('navigate');
    iconButton(photoOpen, CAMERA, 'Add photo');
    iconButton(navigate, TURN, 'Directions');
    onMap('bottomleft', 'field-actions', [navigate, photoOpen]);
    // A strip across the top says which view this is and holds the way back, for someone who did not mean to be
    // here (a phone starts in field view, and the choice is remembered on the device).
    toggle.before(Object.assign(document.createElement('span'), { id: 'view-here', textContent: 'Field view, for a crew on a phone' }));
  }
  {
    // Work item keys crowd a small map: in field view, and on any narrow screen, they show from the zoom where
    // places stand apart.
    const mapBox = map.getContainer();
    const thin = () => mapBox.classList.toggle('labels-far', (fieldView || mapBox.clientWidth < 640) && map.getZoom() < 14);
    map.on('zoomend resize', thin);
    thin();
  }
  toggle.addEventListener('click', () => {
    fieldView = !fieldView;
    try { localStorage.setItem('geo-view', fieldView ? 'field' : 'office'); } catch { /* not remembered */ }
    try { sessionStorage.setItem('geo-view-switched', '1'); } catch { /* no note after the switch */ }
    location.reload(); // tools, legend and tables are set up for one view or the other
  });
  mark();
}
// A short message over the map, for things that happen on it (a photo added, a photo arriving).
const mapNote = Object.assign(document.createElement('div'), { id: 'map-note', hidden: true });
mapNote.setAttribute('role', 'status');
map.getContainer().append(mapNote);
// The bar that says how to place a photo, while the Add photo dialog is put away (photo-ui.js).
{
  const placing = document.getElementById('photo-placing');
  map.getContainer().append(placing);
  L.DomEvent.disableClickPropagation(placing);
  L.DomEvent.disableScrollPropagation(placing);
  // In full screen only the map is shown, so the Add photo dialog goes into it, and back to the page after.
  const form = document.getElementById('photo-form');
  const home = form.parentElement;
  const next = form.nextElementSibling;
  L.DomEvent.disableClickPropagation(form);
  L.DomEvent.disableScrollPropagation(form);
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === map.getContainer()) map.getContainer().append(form);
    else if (form.parentElement !== home) home.insertBefore(form, next);
  });
}
let noteTimer;
function noteOnMap(text, ms = 5000, onClick = null) {
  mapNote.textContent = text;
  mapNote.hidden = false;
  // A note about something on the map can be pressed to go to it.
  mapNote.classList.toggle('link', Boolean(onClick));
  mapNote.onclick = onClick ? (e) => { e.stopPropagation(); mapNote.hidden = true; onClick(); } : null;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { mapNote.hidden = true; }, ms);
}
// Right after a switch of view, say once what changed and where the way back is.
try {
  if (sessionStorage.getItem('geo-view-switched')) {
    sessionStorage.removeItem('geo-view-switched');
    noteOnMap(fieldView
      ? 'Field view: the map, the findings and Add photo, sized for a phone. Drawing, the legend and the tables are in Office view, at the top. This device remembers the choice.'
      : 'Office view: drawing tools, legend, tables and import. Field view, at the end of the bar, is the simple map for a crew on a phone. This device remembers the choice.', 12000);
  }
} catch { /* no note */ }
// Directions to the job, in the phone's own maps app. Shown on a work item that has a location.
// The frame may not open a window itself; Jira opens the link for us, after asking the person. Jira's question
// appears on the page, so full screen is left first, and the map says what is happening and why if it fails.
let directionsUrl = null;
document.getElementById('navigate').addEventListener('click', async () => {
  if (!directionsUrl) return;
  spike.directionsAsked = (spike.directionsAsked ?? 0) + 1;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    noteOnMap('Opening directions. Jira asks before it opens another site.', 6000);
    if (IN_FORGE) await (await import('@forge/bridge')).router.open(directionsUrl);
    else window.open(directionsUrl, '_blank', 'noopener');
  } catch (e) {
    // Declined, or the browser stopped the new tab. Offer the link itself instead.
    const copied = await navigator.clipboard?.writeText(directionsUrl).then(() => true, () => false);
    noteOnMap(copied ? 'Directions were not opened. The link is copied: paste it into your maps app or browser.' : `Directions were not opened${e?.message ? ` (${e.message})` : ''}.`, 9000);
  }
});
function offerDirections(bounds) {
  const button = document.getElementById('navigate');
  if (!bounds?.isValid() || !BASEMAP_EXTENT.intersects(bounds)) return;
  const { lat, lng } = bounds.getCenter();
  directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}`;
  button.hidden = false;
  spike.directions = directionsUrl;
}

// Field photos: export for everyone once there are some; adding is from a work item.
import('./photo-ui.js').then(({ setupPhotoExport }) => { updateExport = setupPhotoExport(photosLayer); });
let photoMark = null;
// Field view places a photo by moving the map under a fixed pin. Each time the map comes to rest, its middle
// is the photo's position, unless the app itself moved the map to show a position it was given.
let movedByApp = false;
function followCentre() {
  if (movedByApp) { movedByApp = false; return; }
  if (photoPick && fieldView) photoPick(map.getCenter().lng, map.getCenter().lat);
}
// A photo this close to more than one job's shape could belong to any of them: the person chooses.
const PHOTO_NEAR_M = 30;
// Metres from a position to the nearest part of a job's shape; 0 inside an area. Display only (see CLAUDE.md).
function metresFrom(geojson, lon, lat) {
  const point = turf.point([lon, lat]);
  let best = Infinity;
  for (const part of turf.flatten(geojson).features) {
    const type = part.geometry.type;
    if (type === 'Polygon' && turf.booleanPointInPolygon(point, part)) return 0;
    const lines = type === 'Polygon' ? turf.flatten(turf.polygonToLine(part)).features : type === 'LineString' ? [part] : [];
    for (const line of lines) best = Math.min(best, turf.pointToLineDistance(point, line, { units: 'meters' }));
    if (type === 'Point') best = Math.min(best, map.distance([lat, lon], [part.geometry.coordinates[1], part.geometry.coordinates[0]]));
  }
  return best;
}
function startAddPhoto(project = false) {
  import('./photo-ui.js').then(({ setupAddPhoto }) => setupAddPhoto({
    api,
    // On the project page: the jobs to choose from, those whose shape is within PHOTO_NEAR_M of a position, and the
    // nearest one. Distances here only choose a work item; nothing measured is reported.
    issues: project ? () => projectJobs : null,
    issuesNear: project ? (lon, lat) => {
      const by = projectJobs.filter((j) => j.geojson).map((j) => ({ key: j.key, d: metresFrom(j.geojson, lon, lat) })).sort((a, b) => a.d - b.d);
      return { near: by.filter((j) => j.d <= PHOTO_NEAR_M).map((j) => j.key), nearest: by[0]?.key ?? null };
    } : null,
    // The kind of photo an open block of the work item needs, so a crew does not send a Damage photo where an
    // Assessment one is the evidence.
    kindHint: (key) => {
      const hint = kindToClear(project ? projectJobs.find((j) => j.key === key)?.findings : shownFindings, layersById());
      return hint && { ...hint, key: project ? key : itemKey ?? 'This work item' };
    },
    // The server's record becomes a pin at once; the page does not reload.
    onAdded: (record) => {
      const feature = photoFeature(record);
      addFieldPhoto(feature);
      // The person has just added this photo, so its pin shows even where Field photos was switched off in the
      // legend (the field view has no legend to switch it back on). The choice is remembered, as a tick would be.
      const photoGroup = overlays[photosLayer.name];
      if (photoGroup && !map.hasLayer(photoGroup)) {
        map.addLayer(photoGroup);
        rememberKey(`layer:${photosLayer.name}`, true);
      }
      // The block a photo of this kind can clear stays until a person accepts it: the note says who and where.
      const job = project ? projectJobs.find((j) => j.key === record.issueKey) : null;
      const { ready, otherKind } = photoClears(project ? job?.findings : shownFindings, record.kind, new Map(layers.map((l) => [l.id, l])));
      const names = (list) => list.map((l) => l.layerName).join(' and ');
      const blocks = (list) => `${names(list)} block${list.length === 1 ? '' : 's'}`;
      const where = !project ? `use "Accept as cleared…" on the block${fieldView ? ' in office view' : ' below'}`
        : fieldView ? `in office view, select ${record.issueKey} on the map and use "Accept as cleared…" on its card`
          : `press this note, or select ${record.issueKey} on the map, and use "Accept as cleared…" on its card`;
      const next = ready.length ? ` A planner can now clear the ${blocks(ready)}: ${where}.`
        : otherKind.length ? ` To clear the ${blocks(otherKind)}, the photo's kind must be ${[...new Set(otherKind.map((l) => KIND_LABEL[l.clearKind]))].join(' or ')}.` : '';
      noteOnMap(`Photo added to ${record.issueKey}.${next}`, next ? 15000 : 6000, project && !fieldView && ready.length && job ? () => showJobCard(job) : null);
      spike.photoNext = next;
      // On the work item, the block now offers "Accept as cleared…" with this photo.
      if (!project && ready.length) render(shownFindings);
      map.setView([record.lat, record.lon], Math.max(map.getZoom(), 16), { animate: false });
    },
    fieldView: () => fieldView,
    mapBig: () => Boolean(spike.mapBig),
    mapCentre: () => [map.getCenter().lng, map.getCenter().lat],
    pickOnMap: (handler) => {
      photoPick = handler;
      if (handler) { map.pm.disableDraw(); setInfo(false); }
      map.getContainer().classList.toggle('placing', Boolean(handler));
      map.off('moveend', followCentre);
      if (handler) map.on('moveend', followCentre);
    },
    showAt: (lonLat) => {
      photoMark?.remove();
      photoMark = null;
      if (!lonLat) return;
      if (fieldView) {
        // The fixed pin in the middle of the map is the marker: bring the position under it.
        const to = L.latLng(lonLat[1], lonLat[0]);
        const zoom = Math.max(map.getZoom(), 17);
        if (map.getZoom() === zoom && map.latLngToContainerPoint(to).distanceTo(map.latLngToContainerPoint(map.getCenter())) < 2) return;
        movedByApp = true; // this move is ours, not the crew's finger
        map.setView(to, zoom, { animate: false });
        return;
      }
      photoMark = L.marker([lonLat[1], lonLat[0]], { icon: photoIcon('new'), pmIgnore: true, interactive: false }).addTo(map);
      // Close enough to see what the photo is beside; a position already in view at that scale is left alone.
      if (map.getZoom() < 16 || !map.getBounds().pad(-0.2).contains(photoMark.getLatLng())) map.setView(photoMark.getLatLng(), Math.max(map.getZoom(), 16));
    },
    inExtent: (lon, lat) => BASEMAP_EXTENT.contains([lat, lon]),
  }));
}

api('getJob')
  .then((r) => {
    onIssue = Boolean(r?.onIssue);
    itemKey = r?.issueKey ?? null;
    showSequence(r);
    showItemPhotos();
    if (onIssue) startAddPhoto();
    if (r?.onProject) return startProjectPage();
    appBox.classList.remove('starting');
    const job = r?.job;
    if (!job?.geometry || shapes.size) return;
    const restored = L.geoJSON(job.geometry).getLayers(); // a FeatureCollection, or one Feature in older records
    if (!restored.length) return;
    const bounds = L.latLngBounds([]);
    for (const layer of restored) {
      layer.addTo(map);
      track(layer);
      bounds.extend(layer.getBounds?.() ?? layer.getLatLng());
    }
    show(job.findings ?? []);
    hint.hidden = true;
    spike.restored = restored.length;
    if (!BASEMAP_EXTENT.intersects(bounds)) {
      // Saved somewhere this map does not cover: say so, and offer to clear it, instead of showing an empty corner.
      spike.offMap = true;
      setSaved('This work item has a saved job location outside the area this map covers, so it cannot be shown here. Its findings below are from when it was saved. ');
      const clear = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Remove the saved location' });
      clear.addEventListener('click', () => {
        for (const layer of [...shapes]) layer.remove();
        shapes.clear();
        sync();
      });
      saved.append(clear);
      return;
    }
    setSaved(savedLine(job.savedAt, job.measureCrs));
    map.fitBounds(bounds, { padding: [60, 60], maxZoom: 17 });
    offerDirections(bounds);
  })
  .catch((e) => {
    appBox.classList.remove('starting');
    spike.jobError = String(e?.message ?? e);
    setSaved(`Could not load the saved job: ${e?.message ?? e}`);
  });

setStatus();
