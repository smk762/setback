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
    import('../../../src/geo/sample-layers.js'),
    import('../../../src/geo/job-record.js'),
  ]).then(([c, s, r]) => ({ c, r, layers: s.sampleLayers, indexed: s.sampleLayers.map(c.indexLayer) }));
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

const map = L.map('map', { zoomControl: true }).setView([-41.279, 174.768], 14);
spike.map = map;
// Jira sizes the iframe after load; keep Leaflet's idea of the container in step.
new ResizeObserver(() => map.invalidateSize()).observe(document.getElementById('map'));

// Both tile sets are PMTiles bundled with the app, read with HTTP range requests from its own origin.
const tileUrl = (name) => new URL(`tiles/${name}`, document.baseURI).href;

// Working basemap: Protomaps vector extract (z0–15), drawn on canvas, no workers or external fetches.
const basemap = protomapsLayer({
  url: tileUrl('wellington-basemap.pmtiles'),
  flavor: 'light',
  lang: 'en',
  maxDataZoom: 15,
  attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> · Protomaps',
});
basemap.on?.('tileload', () => { spike.basemapTiles = (spike.basemapTiles ?? 0) + 1; });
basemap.addTo(map);

// Relief overlay: an argus-atlas chunk (native z12), toggleable, translucent over the basemap.
const atlas = leafletRasterLayer(new PMTiles(tileUrl('atlas-antique-wellington.pmtiles')), {
  maxNativeZoom: 12,
  maxZoom: 19,
  opacity: 0.45,
  // Wording required by the Copernicus DEM licence for adapted GLO-30 data (see DATA.md). Keep it verbatim.
  attribution: 'Relief: argus-atlas, produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and '
    + '© Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; '
    + 'all rights reserved',
});
atlas.on('tileload', () => { spike.tilesLoaded++; setStatus(); });
atlas.on('tileerror', () => { spike.tileErrors++; setStatus(); });
atlas.addTo(map);
L.control.layers(null, { 'Terrain relief (argus-atlas)': atlas }, { position: 'topright' }).addTo(map);

// Constraint layers with their setback buffers drawn dashed.
// A resolver failure must not take the draw tools with it.
let layers = [];
try {
  layers = await api('getLayers');
} catch (e) {
  spike.layerError = String(e);
  document.getElementById('hint').textContent = `Could not load constraint layers: ${e.message ?? e}`;
}
for (const layer of layers) {
  const color = layer.style?.color ?? '#555';
  L.geoJSON({ type: 'FeatureCollection', features: layer.features }, {
    style: { color, weight: 3, fillOpacity: 0.15 },
    onEachFeature: (f, l) => l.bindTooltip(`${layer.name}: ${f.properties?.name ?? ''}`),
  }).addTo(map);
  if (layer.bufferM > 0) {
    L.geoJSON(turf.buffer({ type: 'FeatureCollection', features: layer.features }, layer.bufferM, { units: 'meters' }), {
      style: { color, weight: 1, dashArray: '4 4', fillOpacity: 0.05 },
      interactive: false,
    }).addTo(map);
  }
}

const bounds = L.latLngBounds([]);
map.eachLayer((l) => l instanceof L.GeoJSON && bounds.extend(l.getBounds()));
if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });

map.pm.addControls({
  position: 'topleft',
  drawCircle: false, drawCircleMarker: false, drawText: false, drawRectangle: true,
  cutPolygon: false, rotateMode: false, dragMode: false,
});

const list = document.getElementById('findings');
const RULE_COLOR = { block: '#b3261e', warn: '#b26a00', ok: '#216e4e' };

function describe(f) {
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
