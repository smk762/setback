// UI check: load the built map under a Forge-like CSP, draw a job with the real geoman UI, reload, and
// fail (exit 1) on any regression: CSP violations, console errors, a missing finding, a lost shape.
//
//   node tools/spike-ui.mjs [url] [screenshot.png] [--serve] [--no-tiles]
//
//   --serve     start `vite preview` on port 4173 for the run (needs `npm run build:ui` first)
//   --no-tiles  block tile requests and skip tile assertions (CI has no PMTiles; they are gitignored)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith('--')));
const NO_TILES = flags.has('--no-tiles');
const [url = 'http://localhost:4173/', shotArg = 'spike.png'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
// The two modes write different files, so a no-tiles run never overwrites the screenshots of a full run.
const shot = NO_TILES ? shotArg.replace(/\.png$/, '-no-tiles.png') : shotArg;

let server;
if (flags.has('--serve')) {
  server = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], {
    cwd: new URL('../static/map/', import.meta.url),
    stdio: 'ignore',
    detached: true,
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const stopServer = () => {
  if (server) try { process.kill(-server.pid); } catch { /* already gone */ }
};
process.on('exit', stopServer);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(String(e)));

if (NO_TILES) await page.route('**/*.pmtiles', (r) => r.abort());
const resp = await page.goto(url, { waitUntil: 'networkidle' });
if (!(await page.evaluate(() => !!window.__spike?.map))) {
  await page.screenshot({ path: shot });
  console.log(JSON.stringify({ booted: false, consoleErrors }, null, 2));
  await browser.close();
  process.exit(1);
}
const csp = resp.headers()['content-security-policy'];
await page.waitForFunction(() => window.__spike?.tilesLoaded > 0 || window.__spike?.tileErrors > 0, null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1500);

// Zoom to a fixed view, then draw a 200 m square over exercise hotspot cordon 1 with the geoman toolbar.
await page.evaluate((c) => window.__spike.map.setView(c, 14, { animate: false }), [[-35.240937,149.159563]][0]);
await page.waitForTimeout(800);
const ring = [[-35.249192,149.176816],[-35.249152,149.179013],[-35.24735,149.178964],[-35.24739,149.176768]];
const pts = await page.evaluate((ring) => ring.map(([lat, lng]) => window.__spike.map.latLngToContainerPoint([lat, lng])), ring);
const box = await page.locator('#map').boundingBox();
await page.locator('.leaflet-pm-icon-polygon').click();
for (const p of pts) await page.mouse.click(box.x + p.x, box.y + p.y);
await page.mouse.click(box.x + pts[0].x, box.y + pts[0].y); // close the ring
await page.waitForFunction(() => window.__spike.findings !== null, null, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(500);
// Second shape, a 200 m triangle clear of every checked layer, finished with a double-click on its last vertex.
const tri = [[-35.230897,149.141168],[-35.230858,149.143365],[-35.23268,149.142314]];
const tp = await page.evaluate((r) => r.map(([lat, lng]) => window.__spike.map.latLngToContainerPoint([lat, lng])), tri);
// The polygon tool is still selected after the first shape, so no toolbar click here.
const toolKept = await page.evaluate(() => window.__spike.map.pm.Draw.Polygon._enabled);
await page.mouse.click(box.x + tp[0].x, box.y + tp[0].y);
await page.mouse.click(box.x + tp[1].x, box.y + tp[1].y);
await page.screenshot({ path: shot.replace(/\.png$/, '-drawing.png') });
const actions = await page.locator('.leaflet-pm-actions-container:visible').boundingBox();
await page.mouse.dblclick(box.x + tp[2].x, box.y + tp[2].y);
await page.waitForFunction(() => window.__spike.job?.features.length === 2, null, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(500);
await page.mouse.click(box.x + 600, box.y + 300, { button: 'right' }); // put the tool down
const drawn = await page.evaluate(() => ({
  toolAfterRightClick: window.__spike.map.pm.Draw.Polygon._enabled,
  parts: window.__spike.job?.features.length,
  ringSizes: window.__spike.job?.features.map((f) => f.geometry.coordinates[0].length),
  zoomAfterDblclick: window.__spike.map.getZoom(),
  findingParts: window.__spike.findings?.map((f) => f.part),
}));
await page.screenshot({ path: shot });

const s = await page.evaluate(() => ({
  engine: window.__spike.engine,
  tilesLoaded: window.__spike.tilesLoaded,
  tileErrors: window.__spike.tileErrors,
  reliefTiles: window.__spike.reliefTiles ?? 0,
  cspViolations: window.__spike.cspViolations,
  findings: window.__spike.findings,
}));
// Reload: the saved job must come back with its findings (local runs keep it in localStorage).
const savedText = await page.locator('#saved').textContent();
const property = await page.evaluate(() => window.__spike.property && { status: window.__spike.property.status, parts: window.__spike.property.parts, bytes: JSON.stringify(window.__spike.property).length });
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__spike?.restored, null, { timeout: 5000 }).catch(() => {});
const restore = await page.evaluate(() => ({
  restored: window.__spike.restored ?? 0,
  findingsAfterReload: window.__spike.findings?.length ?? null,
  jobError: window.__spike.jobError,
}));
await page.screenshot({ path: shot.replace(/\.png$/, '-reload.png') });
const report = { cspHeaderPresent: !!csp, ...s, toolKept, actionsBox: actions, mapBox: box, drawn, savedText, property, ...restore, consoleErrors };
console.log(JSON.stringify(report, null, 2));
await browser.close();

// Assertions. With --no-tiles the aborted tile requests log errors of their own, so those are not counted.
const errors = NO_TILES ? consoleErrors.filter((e) => !/pmtiles|ERR_FAILED|Failed to (load|fetch)|NetworkError/i.test(e)) : consoleErrors;
const checks = {
  'CSP header is served': !!csp,
  'no CSP violations': s.cspViolations.length === 0,
  'no console errors': errors.length === 0,
  'basemap tiles load without errors': NO_TILES || (s.tilesLoaded > 0 && s.tileErrors === 0),
  'relief tiles load': NO_TILES || s.reliefTiles > 0,
  'the first shape is blocked by the exercise hotspot cordon; nothing else but consult advice':
    s.findings?.[0]?.rule === 'block' && s.findings[0].layerId === 'ex-hotspot-cordon' && (s.findings[0].part ?? 1) === 1 &&
    s.findings.slice(1).every((f) => f.kind === 'consult' && !f.featureName && f.overlapM2 === undefined),
  'the draw tool stays selected after a shape': toolKept === true,
  'right-click puts the tool down': drawn.toolAfterRightClick === false,
  'double-click finishes a triangle with no duplicate vertex': drawn.parts === 2 && drawn.ringSizes?.[1] === 4,
  'double-click does not zoom the map': Number.isInteger(drawn.zoomAfterDblclick),
  'the finish buttons sit at the bottom-left of the map':
    !!actions && actions.x - box.x < 20 && box.y + box.height - (actions.y + actions.height) < 20,
  'the job is saved': /^Saved to this work item/.test(savedText ?? ''),
  'the entity property is blocked, 2 parts, under 30 kB': property?.status === 'blocked' && property?.parts === 2 && property?.bytes < 30_000,
  'both shapes and the finding come back after reload': restore.restored === 2 && restore.findingsAfterReload === s.findings.length && !restore.jobError,
};
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✔' : '✖'} ${name}`);
stopServer();
if (failed.length) {
  console.error(`\n${failed.length} UI check(s) failed. Screenshots: ${shot}`);
  process.exit(1);
}
