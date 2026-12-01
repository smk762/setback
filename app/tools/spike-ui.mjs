// Spike check: load the built map under a Forge-like CSP, draw a job polygon with the real geoman UI,
// and report tile loads, CSP violations, console errors and findings. Usage: node tools/spike-ui.mjs <url> <screenshot.png>
import { chromium } from 'playwright';

const [url = 'http://localhost:4173/', shot = 'spike.png'] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(String(e)));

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

// Draw a polygon across the synthetic heritage site and near the stream, using the geoman toolbar.
const ring = [[-41.2795, 174.7725], [-41.2790, 174.7765], [-41.2815, 174.7775], [-41.2822, 174.7730]];
const pts = await page.evaluate((ring) => ring.map(([lat, lng]) => window.__spike.map.latLngToContainerPoint([lat, lng])), ring);
const box = await page.locator('#map').boundingBox();
await page.locator('.leaflet-pm-icon-polygon').click();
for (const p of pts) await page.mouse.click(box.x + p.x, box.y + p.y);
await page.mouse.click(box.x + pts[0].x, box.y + pts[0].y); // close the ring
await page.waitForFunction(() => window.__spike.findings !== null, null, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(500);
// Second shape, away from the constraints, finished with a double-click on its last vertex.
const tri = [[-41.258, 174.740], [-41.258, 174.756], [-41.266, 174.748]];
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
console.log(JSON.stringify({ cspHeaderPresent: !!csp, ...s, toolKept, actionsBox: actions, mapBox: box, drawn, savedText, property, ...restore, consoleErrors }, null, 2));
await browser.close();
