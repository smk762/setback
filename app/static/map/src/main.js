import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '@geoman-io/leaflet-geoman-free';
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css';
import * as turf from '@turf/turf';
import { PMTiles, leafletRasterLayer } from 'pmtiles';
import { leafletLayer as protomapsLayer } from 'protomaps-leaflet';
import './style.css';

window.L = L; // pmtiles' leafletRasterLayer extends the global L

// Spike instrumentation, read by the Playwright check and visible in the panel.
const spike = (window.__spike = { cspViolations: [], tilesLoaded: 0, tileErrors: 0, engine: '', findings: null });
document.addEventListener('securitypolicyviolation', (e) =>
  spike.cspViolations.push(`${e.violatedDirective} ← ${e.blockedURI || 'inline'}`),
);

const IN_FORGE = typeof window.__bridge?.callBridge === 'function';
const status = document.getElementById('status');
const setStatus = () => {
  status.textContent = `engine: ${spike.engine} · tiles ${spike.tilesLoaded} ok / ${spike.tileErrors} err · CSP violations: ${spike.cspViolations.length}`;
};

// Same check engine on both sides: the Forge resolver in Jira, a direct import for local runs.
let local;
async function api(name, payload) {
  // @forge/bridge throws on import outside Atlassian products, so load it only inside Forge.
  if (IN_FORGE) return (await import('@forge/bridge')).invoke(name, payload);
  local ??= await Promise.all([
    import('../../../src/geo/checks.js'),
    import('../../../src/geo/layers/index.js'),
    import('../../../src/geo/job-record.js'),
  ]).then(([c, l, r]) => ({ c, r, layers: l.publicLayers, indexed: l.checkedLayers.map(c.indexLayer) }));
  if (name === 'getLayers') return local.layers;
  if (name === 'checkGeometry') return local.c.checkJobParts(local.r.validateJob(payload.geometry), local.indexed);
  // Local runs stand in for an issue and keep the job in localStorage, so save and restore can be exercised.
  if (name === 'getJob') return { onIssue: true, job: localJob.read() };
  if (name === 'saveJob') {
    const geometry = local.r.validateJob(payload.geometry);
    const record = { geometry, findings: local.c.checkJobParts(geometry, local.indexed), measureCrs: local.c.measureCrsOf(geometry), savedAt: new Date().toISOString() };
    spike.property = local.r.jobProperty(record);
    localJob.write(record);
    return { findings: record.findings, savedAt: record.savedAt, measureCrs: record.measureCrs };
  }
  if (name === 'deleteJob') return localJob.write(null), { deleted: true };
  throw new Error(`no local stub for ${name}`);
}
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
// Context layers (burnt area, bushfire prone area) go underneath and stay faint; checked layers sit on top.
// Setback rings are drawn for small layers only: they are a display aid, and the finding is measured exactly.
// Area layers (context and consult areas) cover much of the map, so they go underneath, faint and non-interactive.
const isArea = (layer) => Boolean(layer.context || layer.consult);
for (const layer of [...layers].sort((a, b) => isArea(b) - isArea(a))) {
  const color = layer.style?.color ?? '#555';
  const group = L.featureGroup();
  L.geoJSON({ type: 'FeatureCollection', features: layer.features }, {
    style: layer.consult
      ? { color, weight: 1.5, dashArray: '6 4', fillOpacity: 0.07 }
      : layer.context ? { color, weight: 1, fillOpacity: 0.08 } : { color, weight: 2, fillOpacity: 0.15 },
    interactive: !isArea(layer),
    onEachFeature: (f, l) => l.bindTooltip(f.properties?.name ? `${layer.name}: ${f.properties.name}` : layer.name),
  }).addTo(group);
  if (layer.bufferM > 0 && layer.features.length <= 100) {
    L.geoJSON(turf.buffer({ type: 'FeatureCollection', features: layer.features }, layer.bufferM, { units: 'meters' }), {
      style: { color, weight: 1, dashArray: '4 4', fillOpacity: 0.05 },
      interactive: false,
    }).addTo(group);
  }
  group.addTo(map);
  overlays[layer.name] = group;
}
if (Object.keys(overlays).length) L.control.layers(null, overlays, { position: 'topright', collapsed: true }).addTo(map);

map.pm.addControls({
  position: 'topleft',
  drawCircle: false, drawCircleMarker: false, drawText: false, drawRectangle: true,
  cutPolygon: false, rotateMode: false, dragMode: false,
});

// Tap or click the credit line to keep it expanded (hover does the same on a desktop).
map.attributionControl.getContainer().addEventListener('click', (e) => {
  if (e.target.tagName !== 'A') e.currentTarget.classList.toggle('open');
});

const list = document.getElementById('findings');
const RULE_COLOR = { block: '#b3261e', warn: '#b26a00', info: '#44546f', ok: '#216e4e' };

function describe(f) {
  if (f.kind === 'consult') return f.advice ?? 'Consult before works. Details of this layer are restricted.';
  if (f.kind === 'intersects') {
    if (f.overlapM2 > 0) return `${f.overlapM2.toLocaleString('en')} m² inside ${f.featureName}`;
    if (f.overlapM2 === 0) return `Touches the edge of ${f.featureName} (overlap under 1 m²)`;
    if (f.lengthInsideM != null) return `${f.lengthInsideM.toLocaleString('en')} m of ${f.featureName} inside the job area`;
    return `Touches ${f.featureName}`;
  }
  return `${f.distanceM} m from ${f.featureName} (setback ${f.bufferM} m)`;
}

function render(findings) {
  list.replaceChildren();
  const items = findings.length ? findings : [{ rule: 'ok' }];
  for (const f of items) {
    const li = document.createElement('li');
    li.className = f.rule;
    const rule = document.createElement('div');
    rule.className = 'rule';
    rule.textContent = f.rule === 'ok' ? 'Clear' : `${f.rule} · ${f.layerName}${f.part ? ` · shape ${f.part}` : ''}`;
    const text = document.createElement('div');
    text.textContent = f.rule === 'ok' ? 'No constraints within their setbacks.' : describe(f);
    li.append(rule, text);
    list.append(li);
  }
}

const hint = document.getElementById('hint');
const saved = document.getElementById('saved');
const setSaved = (text) => {
  saved.textContent = text;
  saved.hidden = !text;
};
const savedLine = (savedAt, crs) => `Saved to this work item · ${when(savedAt)}${crs?.name ? ` · measured on ${crs.name}` : ''}`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// A job is every shape drawn on the map, in drawing order. On a work item it is saved with each change;
// elsewhere it is checked but not kept.
let onIssue = false;
const shapes = new Set();
const jobGeoJSON = () => ({ type: 'FeatureCollection', features: [...shapes].map((l) => l.toGeoJSON()) });

// Colour each shape by its own worst finding. Findings carry `part` only when there are several shapes.
function show(findings) {
  spike.findings = findings;
  [...shapes].forEach((layer, i) => {
    const worst = findings.find((f) => (f.part ?? 1) === i + 1)?.rule ?? 'ok';
    layer.setStyle?.({ color: RULE_COLOR[worst] ?? '#555', weight: 3 });
  });
  render(findings);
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
    const { findings, savedAt, measureCrs } = await api('saveJob', { geometry });
    show(findings);
    setSaved(savedLine(savedAt, measureCrs));
  } catch (e) {
    spike.saveError = String(e?.message ?? e);
    setSaved(`Not saved: ${e?.message ?? e}`);
    await api('checkGeometry', { geometry }).then(show).catch(() => {});
  }
}

function track(layer) {
  shapes.add(layer);
  layer.on('pm:edit', sync);
  layer.on('pm:remove', () => {
    shapes.delete(layer);
    sync();
  });
}

// Double-click places the last vertex and finishes a polygon or line; clicking the first vertex still works.
// The draw tool stays selected after a shape is finished, so several shapes can be drawn in a row.
// Global options are set first because they overwrite the per-shape ones.
map.pm.setGlobalOptions({ continueDrawing: true });
map.pm.Draw.Polygon.setOptions({ finishOn: 'dblclick' });
map.pm.Draw.Line.setOptions({ finishOn: 'dblclick' });

// Right-click is "cancel", not the browser menu: it abandons a part-drawn shape and leaves any active mode.
map.getContainer().addEventListener('contextmenu', (e) => {
  e.preventDefault();
  map.pm.disableDraw();
  if (map.pm.globalEditModeEnabled()) map.pm.disableGlobalEditMode();
  if (map.pm.globalRemovalModeEnabled()) map.pm.disableGlobalRemovalMode();
});

map.on('pm:create', ({ layer }) => {
  track(layer);
  sync();
});

// Restore the saved job. Runs after the draw tools are set up, so a failure here cannot block drawing.
api('getJob')
  .then((r) => {
    onIssue = Boolean(r?.onIssue);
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
    setSaved(savedLine(job.savedAt, job.measureCrs));
    map.fitBounds(bounds, { padding: [60, 60], maxZoom: 17 });
    spike.restored = restored.length;
  })
  .catch((e) => {
    spike.jobError = String(e?.message ?? e);
    setSaved(`Could not load the saved job: ${e?.message ?? e}`);
  });

setStatus();
