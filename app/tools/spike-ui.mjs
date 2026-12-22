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
// --scale=2 takes the screenshots at 2x device pixels (for sharp images on a website); checks are unchanged.
const SCALE = Number([...flags].find((f) => f.startsWith('--scale='))?.slice(8)) || 1;
const shot = NO_TILES ? shotArg.replace(/\.png$/, '-no-tiles.png') : shotArg;
// Open a tab under the map; clicking the tab that is already open would fold it.
const openTab = async (p, sel) => { if ((await p.getAttribute(sel, 'aria-selected')) !== 'true') await p.click(sel); };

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
const page = await browser.newPage({ viewport: { width: 1100, height: 640 }, deviceScaleFactor: SCALE });
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(String(e)));

if (NO_TILES) await page.route('**/*.pmtiles', (r) => r.abort());
const resp = await page.goto(url, { waitUntil: 'networkidle' });
const panelChecklistStart = await page.locator('#dispatch-list').innerText().catch(() => null); // no job drawn yet
if (!(await page.evaluate(() => !!window.__spike?.map))) {
  await page.screenshot({ path: shot });
  console.log(JSON.stringify({ booted: false, consoleErrors }, null, 2));
  await browser.close();
  process.exit(1);
}
const csp = resp.headers()['content-security-policy'];
await page.waitForFunction(() => window.__spike?.tilesLoaded > 0 || window.__spike?.tileErrors > 0, null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1500);

// The wheel over the map scrolls the page and does not zoom; Ctrl + wheel zooms; the map says so for a moment.
// preventDefault is counted on every wheel event, so a prevented scroll shows even if no listener runs after it.
const wheel = {};
{
  await page.evaluate(() => {
    window.__wheelPrevented = 0;
    const prevent = WheelEvent.prototype.preventDefault;
    WheelEvent.prototype.preventDefault = function () { window.__wheelPrevented += 1; return prevent.call(this); };
  });
  await page.setViewportSize({ width: 1100, height: 400 }); // shorter than the page, so there is a page to scroll
  const mapBox = await page.locator('#map').boundingBox();
  const zoom = () => page.evaluate(() => window.__spike.map.getZoom());
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + 120);
  wheel.zoom0 = await zoom();
  wheel.scrollable = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 50);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  wheel.plain = { zoom: await zoom(), prevented: await page.evaluate(() => window.__wheelPrevented), scrollY: await page.evaluate(() => window.scrollY),
    hint: await page.evaluate(() => ({ on: document.querySelector('#map .wheel-hint')?.classList.contains('on'), text: document.querySelector('#map .wheel-hint')?.textContent })) };
  await page.waitForTimeout(1800);
  wheel.hintGone = await page.evaluate(() => !document.querySelector('#map .wheel-hint').classList.contains('on'));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + 120);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForTimeout(700);
  wheel.ctrl = { zoom: await zoom(), prevented: await page.evaluate(() => window.__wheelPrevented) };
  // Enlarged, the map takes the plain wheel again.
  await page.evaluate(() => document.getElementById('map').requestFullscreen = undefined); // the tall fallback, as on a phone
  await page.click('#map-enlarge');
  await page.waitForTimeout(500);
  const bigBox = await page.locator('#map').boundingBox();
  const z = await zoom();
  await page.mouse.move(bigBox.x + bigBox.width / 2, bigBox.y + 200);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(700);
  wheel.big = { before: z, after: await zoom() };
  await page.click('#map-enlarge');
  await page.setViewportSize({ width: 1100, height: 640 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
}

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
// A job saved outside the area the map covers: the panel says so and offers to clear it.
await page.evaluate(() => localStorage.setItem('geo-job-local', JSON.stringify({
  geometry: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[174.77, -41.29], [174.78, -41.29], [174.78, -41.28], [174.77, -41.29]]] } }] },
  findings: [{ rule: 'block', kind: 'intersects', layerName: 'Old layer', featureName: 'Old feature', overlapM2: 10 }], savedAt: '2026-12-01T00:00:00.000Z',
})));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__spike?.offMap, null, { timeout: 5000 }).catch(() => {});
const offMap = { text: await page.locator('#saved').textContent(), centre: await page.evaluate(() => window.__spike.map.getCenter().lat) };
await page.click('#saved button');
await page.waitForFunction(() => /removed/.test(document.getElementById('saved').textContent), null, { timeout: 5000 }).catch(() => {});
offMap.after = await page.locator('#saved').textContent();
offMap.stored = await page.evaluate(() => localStorage.getItem('geo-job-local'));
// The work item's drawing tools: draw and erase, and no edit mode (it stalled the page with the layers shown).
const toolbar = await page.evaluate(() => ({ edit: Boolean(document.querySelector('.leaflet-pm-icon-edit')), erase: Boolean(document.querySelector('.leaflet-pm-icon-delete')), line: Boolean(document.querySelector('.leaflet-pm-icon-polyline')) }));
// The eraser removes only the job's own shapes and measurements: every feature of a layer is ignored by it.
toolbar.layerLeaves = await page.evaluate(() => {
  const leaves = [];
  const walk = (l) => (l.eachLayer ? l.eachLayer(walk) : leaves.push(l));
  for (const group of Object.values(window.__spike.overlays ?? {})) walk(group);
  const shapes = leaves.filter((l) => l.getLatLng || l.getLatLngs); // features, not the relief's tile layers
  // geoman leaves a pmIgnore layer out of snapping unless its snapIgnore is false. Points and setback rings are snapped to.
  const points = shapes.filter((l) => l.options.pane === 'points');
  const rings = shapes.filter((l) => l.options.dashArray === '3 4');
  return {
    total: shapes.length, erasable: shapes.filter((l) => !l.options.pmIgnore).length,
    points: points.length, rings: rings.length, noSnap: [...points, ...rings].filter((l) => l.options.snapIgnore !== false).length,
  };
});
// Ignored by the eraser, but still a target to snap to: geoman drops a pmIgnore layer from snapping unless snapIgnore is set.
toolbar.snap = await page.evaluate(() => {
  const { map, overlays } = window.__spike;
  const dots = [];
  const outlines = []; // the dashed setback outlines
  const walk = (l) => {
    if (l.eachLayer) l.eachLayer(walk);
    else if (!map.hasLayer(l)) return;
    else if (l.options.pane === 'points' && l.getRadius) dots.push(l);
    else if (l.options.dashArray === '3 4') outlines.push(l);
  };
  for (const group of Object.values(overlays ?? {})) walk(group);
  const line = map.pm.Draw.Line;
  line._createSnapList();
  const targets = new Set(line._snapList);
  const missed = (list) => list.filter((l) => !targets.has(l) && !targets.has(l.pm?._hiddenPolyCircle)).length;
  return { dots: dots.length, dotsMissed: missed(dots), outlines: outlines.length, outlinesMissed: missed(outlines) };
});
// Add photo opens a dialog: focus moves into it, Escape closes it and focus goes back to the button.
await page.click('#photo-open');
const photoDialog = await page.evaluate(() => {
  const form = document.getElementById('photo-form');
  return { role: form.getAttribute('role'), modal: form.getAttribute('aria-modal'), title: document.getElementById(form.getAttribute('aria-labelledby'))?.textContent,
    shown: form.checkVisibility(), focusIn: form.contains(document.activeElement), close: Boolean(document.querySelector('#photo-form .close')) };
});
await page.keyboard.press('Escape');
Object.assign(photoDialog, await page.evaluate(() => ({ closed: document.getElementById('photo-form').hidden, focusBack: document.activeElement?.id })));
await page.click('#photo-open');
await page.click('#photo-sample');
await page.waitForFunction(() => /GPS tag/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
const samplePhoto = await page.locator('#photo-where').textContent();
await page.click('#photo-cancel');
// On a map in full screen only the map shows: a photo goes first to the pin, and "Confirm position" opens the
// dialog inside the full-screen map. Leaving full screen puts the dialog back in the page.
await page.click('#map-enlarge');
await page.waitForFunction(() => window.__spike.mapBig, null, { timeout: 3000 }).catch(() => {});
const bigPhoto = { full: await page.evaluate(() => document.fullscreenElement?.id ?? null) };
// The file chooser a real click opens is left out: headless Chromium leaves full screen for it, a desktop does not.
await page.evaluate(() => { const f = document.getElementById('photo-file'); f.click = () => {}; document.getElementById('photo-open').click(); }); // on the map in field view; in the bar here
await page.click('#photo-sample');
await page.waitForFunction(() => !document.getElementById('photo-placing').hidden, null, { timeout: 4000 }).catch(() => {});
Object.assign(bigPhoto, await page.evaluate(() => ({ formHidden: document.getElementById('photo-form').hidden, bar: document.getElementById('photo-placing').checkVisibility(), text: document.getElementById('photo-placing').innerText })));
await page.mouse.click(260, 420);
bigPhoto.stillPlacing = await page.evaluate(() => !document.getElementById('photo-placing').hidden && /placed on the map/.test(document.getElementById('photo-where').textContent));
await page.click('#photo-place-done');
bigPhoto.form = await page.evaluate(() => {
  const form = document.getElementById('photo-form');
  const r = form.querySelector('.card').getBoundingClientRect();
  return { shown: form.checkVisibility(), inMap: document.getElementById('map').contains(form), onScreen: r.top >= 0 && r.top < innerHeight };
});
await page.click('#photo-cancel');
if (bigPhoto.full) await page.evaluate(() => document.exitFullscreen());
else await page.click('#map-enlarge'); // the tall fallback, where full screen was refused, is undone by the button
await page.waitForFunction(() => !window.__spike.mapBig, null, { timeout: 3000 }).catch(() => {});
bigPhoto.home = await page.evaluate(() => !document.getElementById('map').contains(document.getElementById('photo-form')));
// Field photo from a work item: the position comes from the photo's GPS tag, the photo gets a camera pin,
// its picture opens from the pin, it exports as GeoJSON, and it can be taken off the map.
const { jpegWithExif } = await import('./exif-segment.mjs');
await page.click('#photo-open'); // the button opens the dialog, with the file chooser
await page.setInputFiles('#photo-file', { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpegWithExif()) });
// Wait for this photo's own position: the sample photo's "GPS tag" line may still be showing until it is read.
await page.waitForFunction(() => /35\.25833/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
const photo = { where: await page.locator('#photo-where').textContent(), openShown: await page.locator('#photo-open').isVisible() };
await page.click('#photo-save');
photo.needsCaption = await page.locator('#photo-msg').textContent();
await page.fill('#photo-caption', 'Burnt guardrail at the second bend');
await page.selectOption('#photo-kind', 'damage');
await page.evaluate(() => { window.__sameLoad = true; });
await page.click('#photo-save');
await page.waitForSelector('.photo-pin.fresh', { timeout: 5000 }).catch(() => {}); // the saved photo's pin, not the placement marker
photo.noReload = await page.evaluate(() => window.__sameLoad === true);
photo.note = await page.locator('#map-note').textContent();
photo.strip = { thumbs: await page.locator('#item-photos .thumb').count(), text: await page.locator('#item-photos').innerText().catch(() => '') };
photo.pins = await page.locator('.photo-pin').count();
photo.legend = await page.locator('#legend .key', { hasText: 'Field photos' }).count();
await page.locator('.photo-pin').first().dispatchEvent('click'); // the pin can sit under the map's credit line
await page.waitForFunction(() => window.__spike.photoShown > 0, null, { timeout: 4000 }).catch(() => {});
photo.dialog = await page.locator('#info-dialog').innerText().catch(() => '');
photo.shown = await page.evaluate(() => window.__spike.photoShown ?? 0);
await page.screenshot({ path: shot.replace(/\.png$/, '-photo.png') });
await page.keyboard.press('Escape');
await page.click('#photo-export');
photo.exported = await page.evaluate(() => window.__spike.photoExport?.features?.map((f) => ({ at: f.geometry.coordinates, ref: f.properties.photo, name: f.properties.name })));
await page.locator('.photo-pin').first().dispatchEvent('click');
await Promise.all([page.waitForEvent('load'), page.locator('#info-dialog button', { hasText: 'Remove from map' }).click()]);
await page.waitForTimeout(500);
photo.pinsAfterRemove = await page.locator('.photo-pin').count();

// Clearing a block from the work item itself: the panel offers "Accept as cleared" beside the block once a
// field photo is on the work item, and the cleared finding is signed in place. Own context: own storage.
const clearContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-AU', deviceScaleFactor: SCALE });
const cp = await clearContext.newPage();
await cp.addInitScript(() => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  localStorage.setItem('geo-job-local', JSON.stringify({
    geometry: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[149.166, -35.256], [149.170, -35.250]] } }] },
    findings: [{ rule: 'block', kind: 'intersects', layerId: 'ex-hazard-trees', layerName: 'Tree fall hazard', featureName: 'Fire-damaged trees: western track', lengthInsideM: 1155, lengthOf: 'job' }],
    savedAt: new Date().toISOString(),
  }));
  localStorage.setItem('geo-photos-local', JSON.stringify([{ attachmentId: '991', lon: 149.168, lat: -35.253, caption: 'Western track: trees assessed', kind: 'assessment', takenAt: null, positionFrom: 'map', fileName: '991.jpg', issueId: '1', issueKey: 'LOCAL-ISSUE', addedBy: { accountId: 'x', name: 'Crew Three' }, addedAt: new Date().toISOString() }]));
});
await cp.goto(new URL('?waits=LOCAL-5', url).href, { waitUntil: 'networkidle' }); // LOCAL-5 stands in for an open "is blocked by" link
const panelClear = {};
await cp.waitForSelector('#findings .clearance button', { timeout: 5000 }).catch(() => {});
panelClear.before = await cp.locator('#findings').innerText().catch(() => '');
// The "To dispatch" checklist: one line per hold with its way out; done lines are ticked (class "done").
const checklistLines = (p, scope) => p.locator(`${scope} .dispatch-list li`).evaluateAll((lis) => lis.map((li) => `${li.className}: ${li.innerText.replace(/\s*\n\s*/g, ' | ')}`)).catch(() => []);
const checklistSummary = (p, scope) => p.locator(`${scope} .dispatch-list .summary`).innerText().catch(() => '');
panelClear.checklist = { summary: await checklistSummary(cp, '#panel'), lines: await checklistLines(cp, '#panel') };
// A photo added to a work item with a clearable block says what comes next: the kind it needs, or who clears it.
const addSample = async (kindValue) => {
  await cp.click('#photo-open');
  await cp.click('#photo-sample');
  await cp.waitForFunction(() => /GPS tag/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
  // The kind the open Tree fall hazard block needs is chosen for the crew, with the reason under it.
  panelClear.kindHint ??= { kind: await cp.locator('#photo-kind').inputValue(), why: await cp.locator('#photo-kind-why').textContent(), shown: await cp.locator('#photo-kind-why').isVisible() };
  await cp.fill('#photo-caption', `Sample, ${kindValue}`);
  await cp.selectOption('#photo-kind', kindValue);
  await cp.evaluate(() => { window.__spike.photoNext = null; });
  await cp.click('#photo-save');
  await cp.waitForFunction(() => window.__spike.photoNext != null, null, { timeout: 5000 }).catch(() => {});
  return cp.locator('#map-note').textContent();
};
panelClear.wrongKind = await addSample('damage');
panelClear.rightKind = await addSample('assessment');
// The checklist's own button opens the clearance on the block.
await cp.locator('#panel .dispatch-list button', { hasText: 'Review the photo' }).click().catch(() => {});
await cp.locator('#findings .clearance button.primary').click().catch(() => {});
await cp.waitForSelector('#findings li.cleared', { timeout: 5000 }).catch(() => {});
panelClear.after = await cp.locator('#findings').innerText().catch(() => '');
panelClear.checklistAfter = { summary: await checklistSummary(cp, '#panel'), lines: await checklistLines(cp, '#panel') };
await cp.screenshot({ path: shot.replace(/\.png$/, '-panel-clearance.png') });
// The work item's own key is written on its shape, and a legend tick that is switched off stays off after a reload.
await cp.waitForTimeout(350); // a replaced label takes 200 ms to fade out
panelClear.ownLabel = await cp.locator('.leaflet-tooltip.job-label').allInnerTexts();
if (await cp.locator('#legend').isHidden()) await cp.click('#legend-toggle'); // the legend starts folded
const reliefTick = cp.locator('#legend .key', { hasText: 'Assets' }).locator('input[type=checkbox]');
await reliefTick.uncheck().catch(() => {});
await cp.locator('#legend .key', { hasText: 'Job labels' }).locator('input[type=checkbox]').uncheck().catch(() => {});
await cp.reload({ waitUntil: 'networkidle' });
await cp.waitForSelector('#findings li', { timeout: 5000 }).catch(() => {});
panelClear.kept = { layerOff: !(await reliefTick.isChecked().catch(() => true)), labelsOff: (await cp.locator('.leaflet-tooltip.job-label').count()) === 0 };
await clearContext.close();

// Photo capture on a phone (the field screen): one column, large touch targets, the map straight under the
// buttons, camera and gallery as separate choices, and the device's position for a photo without a GPS tag.
const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-AU' });
const phone = await phoneContext.newPage();
const phoneErrors = [];
phone.on('pageerror', (e) => phoneErrors.push(String(e)));
if (NO_TILES) await phone.route('**/*.pmtiles', (r) => r.abort());
await phone.goto(url, { waitUntil: 'networkidle' });
await phone.waitForSelector('#photo-open:not([hidden])', { timeout: 5000 }).catch(() => {});
const boxOf = (sel) => phone.locator(sel).boundingBox();
// Directions, on a phone with a saved job: the icon button opens the route and the map says so.
const dirContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-AU' });
const dp = await dirContext.newPage();
if (NO_TILES) await dp.route('**/*.pmtiles', (r) => r.abort());
await dp.addInitScript(() => {
  localStorage.setItem('geo-job-local', JSON.stringify({
    geometry: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[149.166, -35.256], [149.170, -35.250]] } }] },
    findings: [], savedAt: new Date().toISOString(),
  }));
  window.open = (u) => { window.__opened = u; return null; };
});
await dp.goto(url, { waitUntil: 'networkidle' });
await dp.waitForSelector('#navigate:not([hidden])', { timeout: 5000 }).catch(() => {});
const directions = { box: await dp.locator('#navigate').boundingBox().catch(() => null) };
await dp.tap('#navigate').catch(() => {});
await dp.waitForTimeout(200);
directions.opened = await dp.evaluate(() => window.__opened);
directions.note = await dp.locator('#map-note').textContent();
await dirContext.close();
// A desktop whose frame is narrow for a moment (Jira does this on coming back from the workflow editor) stays in office view.
const narrowContext = await browser.newContext({ viewport: { width: 500, height: 800 }, screen: { width: 1920, height: 1080 }, locale: 'en-AU' });
const np = await narrowContext.newPage();
await np.goto(url);
await np.waitForFunction(() => window.__spike && typeof window.__spike.fieldView === 'boolean', null, { timeout: 8000 }).catch(() => {});
const narrowDesktop = await np.evaluate(() => window.__spike?.fieldView);
await narrowContext.close();
// A phone opens in field view: the job's findings, the map, and one button to add a photo. Nothing for the office.
const shownOn = (sels) => phone.evaluate((list) => Object.fromEntries(list.map((sel) => { const e = document.querySelector(sel); return [sel, Boolean(e && e.offsetParent !== null && getComputedStyle(e).display !== 'none')]; })), sels);
const field = {
  on: await phone.evaluate(() => window.__spike.fieldView === true && document.getElementById('app').classList.contains('field')),
  shown: await shownOn(['#photo-open', '#view-toggle', '#map-enlarge', '#map', '#geo-search', '#view-here', '.leaflet-pm-toolbar .leaflet-pm-icon-polyline']),
  hidden: await shownOn(['#legend-toggle', '#legend', '.leaflet-pm-icon-marker', '.leaflet-pm-icon-edit', '#info-tool', '#data-open', '#status', '#jobs', '#photos']),
  open: await boxOf('#photo-open'), map: await boxOf('#map'), toggle: await boxOf('#view-toggle'), bar: await phone.evaluate(() => [...document.getElementById('bar').children].filter((e) => e.checkVisibility()).map((e) => e.id).join(',')),
  here: await phone.locator('#view-here').textContent().catch(() => null), toggleText: await phone.locator('#view-toggle').textContent().catch(() => null),
  labelsFar: await phone.evaluate(() => { const m = window.__spike.map; const z = m.getZoom(); m.setZoom(12, { animate: false }); const far = m.getContainer().classList.contains('labels-far'); m.setZoom(z, { animate: false }); return far; }),
  overflow: await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  // Search and the measure tools at a size for a finger, clear of each other and of the buttons on the map.
  tools: await phone.evaluate(() => {
    const r = (e) => e.getBoundingClientRect();
    const input = document.getElementById('geo-search');
    const others = [...document.querySelectorAll('#map .leaflet-control a, #map .leaflet-control button, #map .leaflet-buttons-control-button')].filter((e) => e.offsetParent && !e.closest('.geo-search'));
    const s = r(input);
    const hits = others.filter((e) => { const o = r(e); return !(o.right <= s.left || o.left >= s.right || o.bottom <= s.top || o.top >= s.bottom); }).map((e) => e.id || e.className);
    const ruler = r(document.querySelector('.leaflet-pm-icon-polyline').closest('a'));
    return { height: s.height, font: getComputedStyle(input).fontSize, hits, ruler: { w: ruler.width, h: ruler.height } };
  }),
};
// Add a photo with no GPS tag: it is placed under the fixed pin, first at the device's position, then wherever
// the crew moves the map to. The kind is a row of buttons.
await phone.tap('#photo-open');
await phone.setInputFiles('#photo-file', { name: 'IMG_0003.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpegWithExif({ gps: false })) });
await phone.waitForFunction(() => /placed on the map/.test(document.getElementById('photo-where').textContent), null, { timeout: 5000 }).catch(() => {});
field.atStart = await phone.locator('#photo-where').textContent();
field.startCentre = await phone.evaluate(() => { const c = window.__spike.map.getCenter(); return `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`; });
field.pinShown = await phone.evaluate(() => document.getElementById('map').classList.contains('placing') && getComputedStyle(document.getElementById('map'), '::after').content !== 'none');
field.dialog0 = await phone.evaluate(() => ({ shown: document.getElementById('photo-form').checkVisibility(), role: document.getElementById('photo-form').getAttribute('role') }));
await phone.waitForTimeout(700); // let the map settle on the starting position
// The dialog covers the map: "Move" puts it away, and "Confirm position" brings it back.
await phone.tap('#photo-move');
field.placing = await phone.evaluate(() => ({ formHidden: document.getElementById('photo-form').hidden, bar: document.getElementById('photo-placing').checkVisibility(), text: document.getElementById('photo-placing').innerText }));
await phone.evaluate(() => window.__spike.map.panBy([120, -80], { animate: false }));
await phone.waitForFunction((was) => !document.getElementById('photo-where').textContent.startsWith(was), field.startCentre, { timeout: 4000 }).catch(() => {});
field.afterMove = await phone.locator('#photo-where').textContent();
field.centre = await phone.evaluate(() => { const c = window.__spike.map.getCenter(); return `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`; });
await phone.screenshot({ path: shot.replace(/\.png$/, '-field-place-photo.png'), fullPage: true });
await phone.tap('#photo-place-done');
field.back = await phone.evaluate(() => ({ form: document.getElementById('photo-form').checkVisibility(), bar: document.getElementById('photo-placing').hidden }));
await phone.locator('#photo-kinds button', { hasText: 'Hazard' }).tap();
field.kind = await phone.locator('#photo-kind').inputValue();
field.chip = await phone.locator('#photo-kinds button').first().boundingBox();
await phone.fill('#photo-caption', 'Leaning tree over the track');
await phone.screenshot({ path: shot.replace(/\.png$/, '-field-add-photo.png'), fullPage: true });
// Field photos switched off, as a legend tick remembered in this browser leaves it: the field view has no legend,
// so the photo a person has just added must still show its pin.
await phone.evaluate(() => window.__spike.map.removeLayer(window.__spike.overlays['Field photos']));
await phone.tap('#photo-save');
await phone.waitForSelector('.photo-pin.fresh', { timeout: 5000 }).catch(() => {}); // the saved photo's pin, not the placement marker
field.pins = await phone.locator('.photo-pin').count();
field.ownPinShown = await phone.evaluate(() => {
  const pin = document.querySelector('.photo-pin.fresh');
  const r = pin?.getBoundingClientRect(); const box = window.__spike.map.getContainer().getBoundingClientRect();
  return Boolean(r) && r.x >= box.x && r.right <= box.right && r.y >= box.y && r.bottom <= box.bottom
    && JSON.parse(localStorage.getItem('geo-legend-keys') ?? '{}')['layer:Field photos'] === true;
});
await phone.locator('.photo-pin').first().dispatchEvent('click'); // no info tool to switch on: a tap opens what is there
await phone.waitForFunction(() => window.__spike.photoShown > 0, null, { timeout: 4000 }).catch(() => {});
field.dialog = await phone.locator('#info-dialog').innerText().catch(() => '');
await phone.screenshot({ path: shot.replace(/\.png$/, '-field-photo.png'), fullPage: true });
await Promise.all([phone.waitForEvent('load'), phone.locator('#info-dialog button', { hasText: 'Remove from map' }).tap()]);
await phone.waitForSelector('#view-toggle', { timeout: 5000 });
// The rest of the phone run is the office view on a small screen, which must still work.
await Promise.all([phone.waitForEvent('load'), phone.tap('#view-toggle')]);
await phone.waitForSelector('#photo-open:not([hidden])', { timeout: 5000 }).catch(() => {});
field.officeAfterSwitch = await phone.evaluate(() => window.__spike.fieldView === false);
// Right after the switch a note says what the office view has and where the field view is; the button now says Field view.
field.noteAfterSwitch = await phone.evaluate(() => { const n = document.getElementById('map-note'); return n && !n.hidden ? n.textContent : null; });
field.officeToggleText = await phone.locator('#view-toggle').textContent().catch(() => null);
const mobile = { open: await boxOf('#photo-open'), map: await boxOf('#map'), legendFolded: await phone.locator('#legend').isHidden(),
  overflow: await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) };
// The legend opens under its button, below the map; the enlarge button makes the map fill the screen's height.
await phone.tap('#legend-toggle');
mobile.legend = await phone.evaluate(() => {
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  return { shown: !document.getElementById('legend').hidden, belowMap: r('legend').top >= r('map').bottom - 1, underButton: r('legend').top >= r('legend-toggle').bottom - 1, height: Math.round(r('legend').height) };
});
await phone.tap('#legend-toggle');
// Every map tool must be inside the map and reachable on a phone.
mobile.toolsFit = await phone.evaluate(() => {
  const box = document.getElementById('map').getBoundingClientRect();
  return [...document.querySelectorAll('#map .leaflet-control:not(.leaflet-control-attribution) a, #map .leaflet-buttons-control-button')].filter((e) => e.offsetParent).filter((e) => { const r = e.getBoundingClientRect(); return !(r.bottom <= box.bottom - 16 && r.top >= box.top); }).map((e) => `${e.id || e.className || e.title}:${Math.round(e.getBoundingClientRect().bottom - box.top)}`);
});
const mapHeight = () => phone.evaluate(() => Math.round(document.getElementById('map').getBoundingClientRect().height));
mobile.enlarge = { before: await mapHeight() };
await phone.evaluate(() => { document.getElementById('map').requestFullscreen = undefined; }); // as on a phone without full screen
await phone.tap('#map-enlarge');
await phone.waitForTimeout(500);
mobile.enlarge.big = await mapHeight();
mobile.enlarge.flag = await phone.evaluate(() => window.__spike.mapBig);
await phone.tap('#map-enlarge');
await phone.waitForTimeout(300);
mobile.enlarge.after = await mapHeight();
await phone.tap('#photo-open');
mobile.takeGone = (await phone.locator('#photo-take').count()) === 0 && !(await phone.locator('#photo-file').getAttribute('capture'));
mobile.choose = await boxOf('#photo-choose');
await phone.setInputFiles('#photo-file', { name: 'IMG_0002.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpegWithExif({ gps: false })) });
await phone.waitForFunction(() => /no GPS position/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
mobile.noGps = await phone.locator('#photo-where').textContent();
mobile.placingAtOnce = await phone.evaluate(() => document.getElementById('photo-form').hidden && document.getElementById('photo-placing').checkVisibility());
{ const mb = await phone.locator('#map').boundingBox(); await phone.locator('#map').click({ position: { x: mb.width / 2, y: mb.height * 0.7 } }); } // below the placing bar // office view on a phone: a tap on the map places it (confirmed on a real phone; the emulated tap does not reach the map's click handler)
await phone.waitForFunction(() => /placed on the map/.test(document.getElementById('photo-where').textContent), null, { timeout: 5000 }).catch(() => {});
mobile.where = await phone.locator('#photo-where').textContent();
mobile.stillPlacing = await phone.evaluate(() => !document.getElementById('photo-placing').hidden); // a tap moves the pin; it does not end placing
await phone.tap('#photo-place-done');
await phone.fill('#photo-caption', 'Sign down at the trailhead');
mobile.caption = { ...(await boxOf('#photo-caption')), font: await phone.locator('#photo-caption').evaluate((e) => getComputedStyle(e).fontSize) };
mobile.save = await boxOf('#photo-save');
mobile.cancel = await boxOf('#photo-cancel');
mobile.formDialog = await phone.evaluate(() => {
  const form = document.getElementById('photo-form');
  const card = form.querySelector('.card').getBoundingClientRect();
  return form.getAttribute('role') === 'dialog' && form.checkVisibility() && card.left >= 0 && card.right <= window.innerWidth;
});
await phone.screenshot({ path: shot.replace(/\.png$/, '-phone-add-photo.png'), fullPage: true });
await phone.tap('#photo-save');
await phone.waitForSelector('.photo-pin.fresh', { timeout: 5000 }).catch(() => {}); // the saved photo's pin, not the placement marker
mobile.pin = await boxOf('.photo-pin');
await phone.locator('.photo-pin').first().tap();
await phone.waitForFunction(() => window.__spike.photoShown > 0, null, { timeout: 4000 }).catch(() => {});
mobile.dialog = { text: await phone.locator('#info-dialog').innerText().catch(() => ''), button: await phone.locator('#info-dialog .actions button').first().boundingBox() };
await phone.screenshot({ path: shot.replace(/\.png$/, '-phone-photo.png'), fullPage: true });
mobile.errors = NO_TILES ? phoneErrors.filter((e) => !/pmtiles|ERR_FAILED|Failed to (load|fetch)|NetworkError/i.test(e)) : phoneErrors;
await phoneContext.close();

// Project page (?view=project): read the exercise register, review, create, and see the jobs on the map.
// Dates are shown in the viewer's locale; the check pins one so it reads the same on any machine.
// Field view on a desktop, on the work item panel and the Field map: search, the measure tools and the way back.
const fieldDesk = {};
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-AU', deviceScaleFactor: SCALE });
  for (const [name, query] of [['panel', ''], ['project', '?view=project']]) {
    const p = await ctx.newPage();
    if (NO_TILES) await p.route('**/*.pmtiles', (r) => r.abort());
    await p.addInitScript(() => localStorage.setItem('geo-view', 'field'));
    await p.goto(new URL(query, url).href, { waitUntil: 'networkidle' });
    await p.waitForTimeout(500);
    fieldDesk[name] = await p.evaluate(() => ({
      field: window.__spike.fieldView === true,
      search: document.getElementById('geo-search')?.checkVisibility() ?? false,
      ruler: document.querySelector('.leaflet-pm-icon-polyline')?.closest('.button-container')?.title ?? null,
      area: Boolean(document.querySelector('.leaflet-pm-icon-polygon')?.checkVisibility()),
      draw: Boolean(document.querySelector('.leaflet-pm-icon-marker, .leaflet-pm-icon-rectangle, .leaflet-pm-icon-edit')),
      here: document.getElementById('view-here')?.checkVisibility() ? document.getElementById('view-here').textContent : null,
    }));
    await p.fill('#geo-search', 'water tank');
    fieldDesk[name].hits = await p.locator('.geo-search li').count();
    await p.screenshot({ path: shot.replace(/\.png$/, `-field-desktop-${name}.png`), fullPage: true });
    await p.close();
  }
  await ctx.close();
}
const pp = await browser.newPage({ viewport: { width: 1100, height: 900 }, locale: 'en-AU', deviceScaleFactor: SCALE });
const ppErrors = [];
pp.on('console', (m) => m.type() === 'error' && ppErrors.push(m.text()));
pp.on('pageerror', (e) => ppErrors.push(String(e)));
if (NO_TILES) await pp.route('**/*.pmtiles', (r) => r.abort());
await pp.goto(new URL('?view=project', url).href, { waitUntil: 'networkidle' });
// The project page opens on the legend, with nothing remembered: one table, in which an administrator sets styles.
const openedOn = await pp.evaluate(() => ({
  selected: document.querySelector('#map-bar [aria-selected="true"]')?.id, legend: document.getElementById('legend').checkVisibility(),
  jobs: document.getElementById('jobs').checkVisibility(), tabs: [...document.querySelectorAll('#map-bar button[role="tab"]:not([hidden])')].map((b) => b.textContent),
  stylesTab: Boolean(document.getElementById('styles-open') || document.getElementById('styles')),
}));
const formHiddenAtStart = await pp.locator('#import').isHidden();
await pp.click('#reg-open');
await pp.setInputFiles('#reg-file', new URL('../test/fixtures/register-27.csv', import.meta.url).pathname);
await pp.fill('#reg-date', '2026-12-04');
await pp.screenshot({ path: shot.replace(/\.png$/, '-import-form.png'), fullPage: true });
await pp.click('#reg-read');
await pp.waitForSelector('#reg-rows tr', { timeout: 5000 }).catch(() => {});
const imp = {
  openedOn,
  dialog: { hiddenAtStart: formHiddenAtStart, closedAfterRead: await pp.locator('#import').isHidden() },
  rows: await pp.locator('#reg-rows tr').count(),
  readMsg: await pp.locator('#reg-msg').textContent(),
  tally: await pp.locator('#reg-tally').textContent(),
  r01: await pp.locator('#reg-rows tr').first().innerText(),
  r06Choice: await pp.locator('select[data-ref="R06"]').inputValue(),
  r17Choice: await pp.locator('select[data-ref="R17"]').inputValue(),
};
await pp.screenshot({ path: shot.replace(/\.png$/, '-import-review.png'), fullPage: true });
// Backing out of the review creates nothing; the register is then read again.
await pp.click('#reg-cancel');
imp.exerciseShown = await pp.locator('#exercise-load').isVisible();
imp.cancelled = { reviewHidden: await pp.locator('#reg-review').isHidden(), msg: await pp.locator('#reg-msg').textContent() };
// The bundled exercise is created in one click, with no review, in a fresh page so its jobs stay out of the rest of
// the check (which imports the 27-row fixture: likely matches, rows with no match, four links).
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-AU' });
  const ep = await ctx.newPage();
  if (NO_TILES) await ep.route('**/*.pmtiles', (r) => r.abort());
  await ep.goto(new URL('?view=project', url).href, { waitUntil: 'networkidle' });
  // An empty project opens on the legend, so the bar's "Load the exercise" is the only one in view.
  imp.emptyStart = await ep.evaluate(() => ({
    legend: document.getElementById('legend').checkVisibility(),
    loadButtons: [...document.querySelectorAll('#exercise-load, #jobs-exercise')].filter((b) => b.checkVisibility()).length,
  }));
  await ep.evaluate(() => {
    const button = document.getElementById('exercise-load');
    window.__seen = [];
    new MutationObserver(() => window.__seen.push(button.textContent)).observe(button, { childList: true, characterData: true, subtree: true });
  });
  // With no jobs the Jobs tab says so and offers the exercise; its button starts the same load as the bar's.
  await openTab(ep, '#jobs-jump');
  imp.noJobs = { empty: await ep.locator('#jobs-empty').isVisible(), table: await ep.locator('#jobs-table').isVisible() };
  await ep.click('#jobs-exercise');
  await ep.waitForFunction(() => /^Created/.test(document.getElementById('reg-msg').textContent), null, { timeout: 10000 }).catch(() => {});
  imp.exercise = await ep.evaluate(() => ({
    seen: window.__seen, jobs: window.__spike.projectJobs, msg: document.getElementById('reg-msg').textContent,
    reviewHidden: document.getElementById('reg-review').hidden, buttonHidden: document.getElementById('exercise-load').hidden,
    needs: [...document.querySelectorAll('#jobs-rows tr')].filter((r) => r.querySelector('strong.needs')?.textContent.startsWith('Needs location')).length,
    firstNeeds: Boolean(document.querySelector('#jobs-rows tr:first-child strong.needs')),
  }));
  // With no photos yet, the Photos tab is still there; its panel says so and its button opens Add photo.
  await openTab(ep, '#photos-tab');
  imp.noPhotos = { empty: await ep.locator('#photos-empty').isVisible(), table: await ep.locator('#photos-table').isVisible() };
  await ep.click('#photos-add');
  imp.noPhotos.formOpen = await ep.locator('#photo-form').isVisible();
  // Jira's dark theme (?theme=dark stands in for it locally): the page, tables and inputs go dark, the map does not.
  await ep.goto(new URL('?view=project&theme=dark', url).href, { waitUntil: 'networkidle' });
  await ep.screenshot({ path: shot.replace(/\.png$/, '-dark.png'), fullPage: true });
  imp.dark = await ep.evaluate(() => ({
    page: getComputedStyle(document.body).backgroundColor,
    button: getComputedStyle(document.getElementById('data-open') ?? document.getElementById('photo-open')).backgroundColor,
    text: getComputedStyle(document.getElementById('app')).color,
  }));
  // Clear exercise data: the first press asks, the second deletes them all, and the page is empty again.
  await openTab(ep, '#jobs-jump');
  await ep.click('#exercise-clear');
  imp.clearEx = { asks: await ep.locator('#exercise-clear').textContent(), keep: await ep.locator('#exercise-keep').isVisible(), still: await ep.evaluate(() => window.__spike.projectJobs) };
  await ep.click('#exercise-clear');
  await ep.waitForFunction(() => /^Deleted/.test(document.getElementById('recheck-msg').textContent), null, { timeout: 8000 }).catch(() => {});
  Object.assign(imp.clearEx, await ep.evaluate(() => ({
    msg: document.getElementById('recheck-msg').textContent, jobs: window.__spike.projectJobs, unplaced: window.__spike.unplacedJobs,
    load: !document.getElementById('exercise-load').hidden, button: !document.getElementById('exercise-clear').hidden, empty: !document.getElementById('jobs-empty').hidden,
  })));
  await ctx.close();
}
// Someone who is not a Jira administrator (?admin=no stands in locally) sees the same legend read-only: tick box,
// swatch and name, with no style controls, no Save and no sentence about styles.
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-AU', deviceScaleFactor: SCALE });
  const legendOf = (p) => p.evaluate(() => ({
    rows: document.querySelectorAll('#legend tr.key').length,
    boxes: document.querySelectorAll('#legend tr.key input[type="checkbox"]').length,
    controls: document.querySelectorAll('#legend input[type="color"], #legend select, #legend input[type="number"]').length,
    styleCols: [...document.querySelectorAll('#legend .style-col')].filter((n) => n.checkVisibility()).length,
    bar: document.getElementById('styles-bar').checkVisibility(), about: document.getElementById('styles-about').checkVisibility(),
    narrow: document.getElementById('styles-narrow').checkVisibility(),
    rowHeight: Math.min(...[...document.querySelectorAll('#legend tr.key')].map((r) => r.getBoundingClientRect().height)),
    buttons: Math.min(...[...document.querySelectorAll('#legend tr.group button')].map((b) => b.getBoundingClientRect().height)),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  const open = async (query, size) => {
    const p = await ctx.newPage();
    if (size) await p.setViewportSize(size);
    if (NO_TILES) await p.route('**/*.pmtiles', (r) => r.abort());
    await p.addInitScript(() => localStorage.setItem('geo-view', 'office'));
    await p.goto(new URL(query, url).href, { waitUntil: 'networkidle' });
    await p.waitForTimeout(400);
    return p;
  };
  const rp = await open('?view=project&admin=no');
  imp.readOnly = await legendOf(rp);
  await rp.locator('#legend').screenshot({ path: shot.replace(/\.png$/, '-legend-readonly.png') });
  // The administrator's legend in Jira's dark theme: swatches keep their light chip.
  const dp = await open('?view=project&theme=dark');
  imp.darkLegend = await legendOf(dp);
  await dp.locator('#legend').screenshot({ path: shot.replace(/\.png$/, '-legend-dark.png') });
  // On a phone an administrator gets the same three columns, at a size for a finger, and a note that styles are set
  // on a wider screen.
  const mp = await open('?view=project', { width: 390, height: 844 });
  imp.phoneLegend = await legendOf(mp);
  await mp.screenshot({ path: shot.replace(/\.png$/, '-phone-legend.png'), fullPage: true });
  await ctx.close();
}
await pp.click('#reg-open');
await pp.setInputFiles('#reg-file', new URL('../test/fixtures/register-27.csv', import.meta.url).pathname);
await pp.click('#reg-read');
await pp.waitForSelector('#reg-rows tr', { timeout: 5000 }).catch(() => {});
imp.legendKeys = await pp.locator('#legend tr.key').count();
imp.legendOpenAtStart = await pp.locator('#legend').isVisible();
imp.legendSections = await pp.locator('#legend tr.group th').allTextContents();
// A real table: column headings, a row heading for each entry, and each tick box labelled by its entry's name.
imp.legendTable = await pp.evaluate(() => {
  const rows = [...document.querySelectorAll('#legend-table tr.key')];
  return {
    headings: [...document.querySelectorAll('#legend-table thead th')].map((th) => th.textContent),
    rowHeads: rows.filter((r) => r.querySelector('th[scope="row"]')).length,
    labelled: rows.every((r) => { const box = r.querySelector('input[type="checkbox"]'); return box?.labels?.[0]?.textContent === r.querySelector('th').textContent; }),
    pills: document.querySelectorAll('#legend .count').length,
  };
});
imp.patterns = await pp.evaluate(() => ({ defined: document.querySelectorAll('#patterns pattern').length, used: document.querySelectorAll('#map path[fill^="url(#pat-"]').length }));
await pp.click('#legend-toggle'); // fold it, then open it again
imp.legendFolded = await pp.locator('#legend').isHidden();
await pp.click('#legend-toggle');
imp.tips = await pp.locator('#reg-review th .tip').count();
imp.order = await pp.evaluate(() => {
  const top = (id) => document.getElementById(id).getBoundingClientRect().top;
  const under = document.getElementById(document.getElementById('legend').hidden ? 'map-bar' : 'legend').getBoundingClientRect().bottom;
  const gap = document.getElementById('reg-review').getBoundingClientRect().top - under;
  const bar = document.getElementById('bar');
  return { importAboveMap: top('bar') < top('map'), tableBelowMap: top('reg-review') > top('map'), gap,
    barBelowMap: top('map-bar') >= document.getElementById('map').getBoundingClientRect().bottom - 1,
    moved: ['legend-toggle', 'jobs-jump', 'photos-tab'].every((id) => document.getElementById('map-bar').contains(document.getElementById(id))),
    cameras: ['photo-open', 'photo-export'].every((id) => bar.contains(document.getElementById(id)) && document.querySelector(`#${id} svg`)) };
});
await pp.fill('#geo-search', 'water tank');
imp.searchHits = await pp.locator('.geo-search li').count();
await pp.press('#geo-search', 'Enter');
imp.searchedFor = await pp.evaluate(() => window.__spike.searchedFor);
await pp.fill('#geo-search', 'patey');
await pp.waitForFunction(() => window.__spike.places > 0, null, { timeout: 5000 }).catch(() => {});
await pp.fill('#geo-search', 'patey str');
imp.streetHit = await pp.locator('.geo-search li').first().innerText().catch(() => '');
await pp.press('#geo-search', 'Enter');
imp.streetView = await pp.evaluate(() => ({ found: window.__spike.searchedFor, places: window.__spike.places }));
await pp.selectOption('select[data-ref="R17"]', 'summit-lookout'); // the planner places a row the names did not
imp.tallyAfterChoice = await pp.locator('#reg-tally').textContent();
await pp.evaluate(() => {
  // Record the button's state when the spinner comes on, before the import returns.
  const button = document.getElementById('reg-create');
  // The count on the button must go up while the import runs.
  const seen = new Set();
  new MutationObserver(() => {
    seen.add(button.textContent);
    if (window.__spike.createBusy) window.__spike.createBusy.counted = seen.has('Creating… 5 / 27') && seen.has('Creating… 25 / 27');
  }).observe(button, { childList: true, characterData: true, subtree: true });
  new MutationObserver(() => {
    if (!button.classList.contains('busy') || window.__spike.createBusy) return;
    window.__spike.createBusy = { spinner: true, disabled: button.disabled, cancelOff: document.getElementById('reg-cancel').disabled, text: button.textContent };
  }).observe(button, { attributes: true, attributeFilter: ['class'] });
});
await pp.click('#reg-create');
await pp.waitForFunction(() => /^Created/.test(document.getElementById('reg-msg').textContent), null, { timeout: 8000 }).catch(() => {});
imp.createdMsg = await pp.locator('#reg-msg').textContent();
imp.exerciseHiddenAfter = await pp.locator('#exercise-load').isHidden();
imp.jobsOnMap = await pp.evaluate(() => window.__spike.projectJobs);
imp.createBusy = await pp.evaluate(() => window.__spike.createBusy);
// Jobs table under the map, and the status counts in the legend.
imp.jobsTable = {
  rows: await pp.locator('#jobs-rows tr:not(.unplaced)').count(),
  title: await pp.locator('#jobs-title').textContent(),
  legend: await pp.locator('#legend tr.key label').evaluateAll((labels) => labels.slice(0, 3).map((l) => l.textContent)),
};
// Jump links, the map's side gutter, and deleting a row (with its second confirmation).
await openTab(pp, '#jobs-jump');
await pp.waitForTimeout(500);
// The table grows with the page: no scroll box inside it (the frame is sized to its content).
imp.jobsScroll = await pp.evaluate(() => { const t = document.getElementById('jobs-table'); return { maxHeight: getComputedStyle(t).maxHeight, inner: t.scrollHeight - t.clientHeight, height: t.clientHeight }; });
imp.jump = { tableTop: await pp.evaluate(() => Math.round(document.getElementById('jobs').getBoundingClientRect().top)), gutter: await pp.evaluate(() => document.getElementById('map').getBoundingClientRect().left - document.getElementById('app').getBoundingClientRect().left) };
await pp.click('#map-jump');
await pp.waitForTimeout(400);
const firstKey = () => pp.locator('#jobs-rows tr:not(.unplaced) td:first-child .key').first().textContent();
const firstRowKey = () => pp.locator('#jobs-rows tr td:first-child .key').first().textContent();
// The work item cell: the key, then the check and risk pills under it; the row ends in a trash can.
imp.jobsCells = await pp.evaluate(() => {
  const row = document.querySelector('#jobs-rows tr:not(.unplaced)');
  const item = row.querySelector('td.item');
  const key = item.querySelector('.key').getBoundingClientRect();
  const pill = item.querySelector('.pills .check').getBoundingClientRect();
  const trash = row.querySelector('button.trash');
  return {
    heads: [...document.querySelectorAll('#jobs thead th')].map((th) => th.textContent.replace(/\s*i$/, '').trim()),
    pillsUnder: pill.top >= key.bottom - 1, risk: Boolean(item.querySelector('.pills .risk')),
    trash: trash?.getAttribute('aria-label'), trashSvg: Boolean(trash?.querySelector('svg')), trashText: trash?.textContent,
    findingsTip: Boolean(document.querySelector('#jobs th[data-sort="findings"] .tip')),
  };
});
imp.sort = { byKey: await firstKey(), firstRow: await firstRowKey() };
await pp.click('#jobs th[data-sort="findings"]', { position: { x: 12, y: 10 } });
imp.sort.byFindings = await pp.locator('#jobs-rows tr:not(.unplaced) td:nth-child(2)').first().textContent();
await pp.click('#jobs th[data-sort="findings"]', { position: { x: 12, y: 10 } });
imp.sort.reversed = await pp.locator('#jobs-rows tr:not(.unplaced) td:nth-child(2)').first().textContent();
await pp.click('#jobs th[data-sort="key"]', { position: { x: 12, y: 10 } }); // on its text, not its info tip
imp.sort.back = await firstKey();
// The Sort list orders by check (no location and blocked first) and by risk; Reverse turns the order round and
// changes the first row; the table scrolls back to its top.
await pp.selectOption('#jobs-sort', 'check');
imp.sort.byCheck = await pp.locator('#jobs-rows tr td:first-child .check').first().textContent();
await pp.click('#jobs-reverse');
imp.sort.checkReversed = { first: await pp.locator('#jobs-rows tr td:first-child .check').first().textContent(), lastUnplaced: await pp.evaluate(() => document.querySelector('#jobs-rows tr:last-child')?.classList.contains('unplaced')) };
await pp.selectOption('#jobs-sort', 'risk');
imp.sort.byRisk = await firstRowKey();
imp.sort.riskPill = await pp.locator('#jobs-rows tr td:first-child .risk').first().textContent();
await pp.click('#jobs-reverse');
imp.sort.riskReversed = await firstRowKey();
await pp.selectOption('#jobs-sort', 'key');
imp.sort.keyAgain = await firstRowKey();
// The filter box keeps the rows that contain its text, says so in the heading, and clearing it brings them back.
await pp.fill('#jobs-filter', 'summit road');
imp.filter = { rows: await pp.locator('#jobs-rows tr').count(), first: await firstKey(), title: await pp.locator('#jobs-title').textContent() };
await pp.fill('#jobs-filter', '');
imp.filter.cleared = await pp.locator('#jobs-rows tr:not(.unplaced)').count();
// Export GeoJSON downloads every job with a location, one feature per part, with flat attributes.
{
  const [download] = await Promise.all([pp.waitForEvent('download'), pp.click('#jobs-export')]);
  imp.jobsExport = await pp.evaluate(() => {
    const c = window.__spike.jobsExport;
    const f = c?.features ?? [];
    return {
      type: c?.type, features: f.length, keys: new Set(f.map((x) => x.properties.key)).size,
      flat: f.every((x) => Object.values(x.properties).every((v) => v === null || typeof v !== 'object')),
      named: f.every((x) => x.properties.name?.startsWith(x.properties.key)), msg: document.getElementById('jobs-msg').textContent,
    };
  });
  imp.jobsExport.file = download.suggestedFilename();
}
await pp.locator('#jobs-rows tr', { hasText: 'LOCAL-3' }).first().click();
await pp.waitForTimeout(600);
imp.jobsTable.wentTo = await pp.evaluate(() => ({ label: window.__spike.searchedFor, zoom: window.__spike.map.getZoom() }));
// Layer styles, in the legend (the local engine answers as a Jira administrator): change a layer's colour and fill
// in its row, save, and the reloaded map and legend use them.
await openTab(pp, '#legend-toggle');
imp.styles = {
  rows: await pp.locator('#legend tr.key:has(input[type=color])').count(),
  blankRows: await pp.locator('#legend tr.key:not(:has(input[type=color]))').evaluateAll((rows) => rows.map((r) => r.querySelector('label').textContent.replace(/ \(\d+\)$/, '')).join('|')),
  about: await pp.locator('#styles-about').isVisible(),
  saveOffAtStart: await pp.locator('#styles-save').isDisabled(),
};
const accessRow = pp.locator('#legend tr.key', { hasText: 'Restricted tracks' });
await accessRow.locator('input[type=color]').fill('#0055aa');
await accessRow.locator('select').nth(1).selectOption('cross');
imp.styles.saveOnAfterEdit = await pp.locator('#styles-save').isEnabled();
imp.styles.swatchPreview = await accessRow.locator('td.swatch rect').getAttribute('stroke');
await pp.locator('#legend').screenshot({ path: shot.replace(/\.png$/, '-styles.png') });
await Promise.all([pp.waitForEvent('load'), pp.click('#styles-save')]);
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.styles.applied = await pp.evaluate(() => ({
  pattern: Boolean(document.getElementById('pat-cross-0055aa')),
  onMap: document.querySelectorAll('#map path[stroke="#0055aa"]').length,
  legendOpen: document.getElementById('legend').checkVisibility(),
  swatch: [...document.querySelectorAll('#legend tr.key')].find((r) => /Restricted tracks/.test(r.textContent))?.querySelector('td.swatch rect')?.getAttribute('stroke'),
}));
await openTab(pp, '#legend-toggle');
await pp.click('#styles-reset');
await Promise.all([pp.waitForEvent('load'), pp.click('#styles-save')]);
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.styles.afterReset = await pp.evaluate(() => document.querySelectorAll('#map path[stroke="#0055aa"]').length);
await pp.waitForTimeout(800);
// Map data: the catalogue is listed; an uploaded GeoJSON layer is stored, drawn after reload, and can be removed.
await pp.click('#data-open');
imp.data = { catalogue: await pp.locator('#data-catalogue tr').count(), bundled: await pp.locator('#data-layers tr').count() };
const upload = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { SiteName: 'Check reserve', ha: 3 },
  geometry: { type: 'Polygon', coordinates: [[[149.2, -35.23], [149.21, -35.23], [149.21, -35.22], [149.2, -35.22], [149.2, -35.23]]] } }] };
await pp.setInputFiles('#up-file', { name: 'check-reserves.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(upload)) });
await pp.waitForFunction(() => document.querySelectorAll('#up-namefield option').length > 1, null, { timeout: 3000 }).catch(() => {});
await pp.selectOption('#up-namefield', 'SiteName');
await pp.click('#up-send');
await pp.waitForFunction(() => /licence|credited/.test(document.getElementById('up-msg').textContent), null, { timeout: 3000 }).catch(() => {});
imp.data.refused = await pp.locator('#up-msg').textContent();
imp.data.refusedBelowButton = await pp.evaluate(() => document.getElementById('up-msg').getBoundingClientRect().top >= document.getElementById('up-send').getBoundingClientRect().bottom); // no source, credit or licence tick yet
await pp.fill('#up-source', 'UI check');
await pp.fill('#up-credit', '© UI check');
await pp.check('#up-licence');
await pp.selectOption('#up-rule', 'block');
await pp.click('#up-send');
await pp.waitForFunction(() => /^Upload complete/.test(document.getElementById('up-msg').textContent), null, { timeout: 5000 }).catch(() => {});
imp.data.added = await pp.locator('#up-msg').textContent();
await pp.screenshot({ path: shot.replace(/\.png$/, '-data.png'), fullPage: true });
// A layer whose points carry pictures: the sample damage photos. Each gets a camera pin that opens its picture.
await pp.setInputFiles('#up-file', new URL('../demo/exercise-damage-photos.geojson', import.meta.url).pathname);
await pp.waitForFunction(() => /10 features read/.test(document.getElementById('up-msg').textContent), null, { timeout: 3000 }).catch(() => {});
await pp.fill('#up-name', 'Sample damage photos');
await pp.selectOption('#up-rule', 'context');
await pp.click('#up-send');
await pp.waitForFunction(() => /^Upload complete: "Sample damage photos"/.test(document.getElementById('up-msg').textContent), null, { timeout: 5000 }).catch(() => {});
imp.data.photosAdded = await pp.locator('#up-msg').textContent();
await Promise.all([pp.waitForEvent('load'), pp.click('#data-done')]);
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.data.inLegend = await pp.locator('#legend .key', { hasText: 'check reserves' }).count();
await pp.fill('#geo-search', 'Check reserve');
imp.data.searchable = await pp.locator('.geo-search li').first().innerText().catch(() => '');
await pp.fill('#geo-search', '');
imp.data.photoPins = await pp.locator('.photo-pin').count();
// The culvert photo. On a slow machine the page can still be fitting the map to the jobs, which moves the view
// away again (seen once on CI, 3 Dec), so the view is set until it holds.
for (let i = 0; i < 5; i += 1) {
  await pp.evaluate(() => window.__spike.map.setView([-35.25507, 149.17587], 17, { animate: false }));
  await pp.waitForTimeout(400);
  if (await pp.evaluate(() => window.__spike.map.getCenter().distanceTo([-35.25507, 149.17587]) < 5 && window.__spike.map.getZoom() === 17)) break;
}
// Its pin is the one at the middle of the map; the order of pins in the page is not fixed.
imp.data.culvertPin = await pp.evaluate(() => {
  const box = document.getElementById('map').getBoundingClientRect();
  const off = (el) => { const r = el.getBoundingClientRect(); return Math.hypot(r.x + r.width / 2 - (box.x + box.width / 2), r.y + r.height / 2 - (box.y + box.height / 2)); };
  const pins = [...document.querySelectorAll('.photo-pin')];
  const d = pins.map(off);
  const index = d.indexOf(Math.min(...d));
  return { index, off: Math.round(d[index]), pins: pins.length, all: d.map(Math.round) };
});
console.log('culvert pin', JSON.stringify(imp.data.culvertPin));
await pp.locator('.photo-pin').nth(imp.data.culvertPin.index).click({ timeout: 8000 }).catch((e) => { imp.data.culvertClick = String(e.message).split('\n')[0]; });
await pp.waitForFunction(() => window.__spike.photoShown > 0, null, { timeout: 4000 }).catch(() => {});
imp.data.photoDialog = { text: await pp.locator('#info-dialog').innerText().catch(() => ''), img: await pp.locator('#info-dialog img.photo').evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false) };
await pp.screenshot({ path: shot.replace(/\.png$/, '-sample-photos.png') });
await pp.keyboard.press('Escape');
await pp.click('#data-open');
await pp.locator('#data-layers tr', { hasText: 'Sample damage photos' }).locator('button').click();
await pp.waitForFunction(() => /^Removed "Sample/.test(document.getElementById('layers-msg').textContent), null, { timeout: 5000 }).catch(() => {});
await pp.locator('#data-layers tr', { hasText: 'check reserves' }).locator('button').click();
await pp.waitForFunction(() => /^Removed/.test(document.getElementById('layers-msg').textContent), null, { timeout: 5000 }).catch(() => {});
await Promise.all([pp.waitForEvent('load'), pp.click('#data-done')]);
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.data.afterRemove = await pp.locator('#legend .key', { hasText: 'check reserves' }).count();
await pp.waitForTimeout(800);
// Add photo from the project page with the sample geotagged JPEG: the nearest job is offered as its work item,
// the picture shows from its pin, and "Delete photo" asks again before removing it.
await pp.click('#photo-open');
const projectDialog = { shown: await pp.locator('#photo-form').isVisible() };
await pp.keyboard.press('Escape');
Object.assign(projectDialog, await pp.evaluate(() => ({ closed: document.getElementById('photo-form').hidden, focusBack: document.activeElement?.id })));
await pp.click('#photo-open');
await pp.setInputFiles('#photo-file', new URL('../demo/exercise-photo-tree.jpg', import.meta.url).pathname);
await pp.waitForFunction(() => /GPS tag/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
// The sample photo's GPS tag is on the Western Walking Track. The bundled exercise has one job there; this
// 27-row register has two (hazard trees and steps), so the dialog asks, and the hazard tree job is chosen.
const sampleAsk = await pp.locator('#photo-issue-ask').isVisible().catch(() => false) ? await pp.locator('#photo-issue-ask').textContent() : null;
const treeJob = await pp.locator('#photo-issue option', { hasText: 'Western Walking Track: Keep' }).first().getAttribute('value');
await pp.selectOption('#photo-issue', treeJob);
imp.photo = { where: await pp.locator('#photo-where').textContent(), ask: sampleAsk, issue: await pp.locator('#photo-issue').inputValue(), issues: await pp.locator('#photo-issue option').count(), dialog: projectDialog };
// The chosen work item's key and summary are written out in full, wrapping inside the dialog. The longest summary is
// chosen to make the point.
imp.photo.fullText = await pp.evaluate(() => {
  const select = document.getElementById('photo-issue');
  const was = select.value;
  const longest = [...select.options].sort((a, b) => b.textContent.length - a.textContent.length)[0];
  select.value = longest.value;
  select.dispatchEvent(new Event('change'));
  const card = document.querySelector('#photo-form .card').getBoundingClientRect();
  const box = select.getBoundingClientRect();
  const out = { option: longest.textContent, text: select.title, inside: box.left >= card.left && box.right <= card.right };
  select.value = was;
  select.dispatchEvent(new Event('change'));
  return out;
});
await pp.screenshot({ path: shot.replace(/\.png$/, '-project-add-photo.png') });
await pp.fill('#photo-caption', 'Hazard trees assessed along the track');
await pp.click('#photo-save');
await pp.waitForSelector('.photo-pin.fresh', { timeout: 5000 }).catch(() => {}); // the saved photo's pin, not the placement marker
imp.photo.pins = await pp.locator('.photo-pin').count();
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
// A photo placed where two jobs' shapes meet: neither is chosen, the dialog says which jobs are there, and
// "Add to map" waits for a choice. Choosing a job with a Tree fall hazard block chooses the Assessment kind.
const meeting = await pp.evaluate(() => {
  const jobs = JSON.parse(localStorage.getItem('geo-jobs-local') ?? '[]').filter((j) => j.geojson);
  const points = (g) => JSON.stringify(g).match(/-?\d+\.\d+,-?\d+\.\d+/g).map((t) => t.split(',').map(Number));
  const metres = ([a, b], [c, d]) => Math.hypot((a - c) * 91000, (b - d) * 111000);
  for (const a of jobs) for (const b of jobs) {
    if (a.key >= b.key) continue;
    for (const p of points(a.geojson)) if (points(b.geojson).some((q) => metres(p, q) < 5)) return { at: p, keys: [a.key, b.key] };
  }
  return null;
});
imp.ambiguous = { meeting };
if (meeting) {
  await pp.click('#photo-open');
  await pp.click('#photo-sample');
  await pp.waitForFunction(() => /GPS tag/.test(document.getElementById('photo-where').textContent), null, { timeout: 4000 }).catch(() => {});
  await pp.click('#photo-move');
  await pp.evaluate(([lon, lat]) => window.__spike.map.setView([lat, lon], 17, { animate: false }), meeting.at);
  const box = await pp.locator('#map').boundingBox();
  await pp.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await pp.waitForFunction(() => /placed on the map/.test(document.getElementById('photo-where').textContent), null, { timeout: 3000 }).catch(() => {});
  await pp.click('#photo-place-done');
  await pp.waitForSelector('#photo-form:not([hidden])', { timeout: 3000 }).catch(() => {});
  Object.assign(imp.ambiguous, {
    ask: await pp.locator('#photo-issue-ask').isVisible() ? await pp.locator('#photo-issue-ask').textContent() : null,
    value: await pp.locator('#photo-issue').inputValue(), saveDisabled: await pp.locator('#photo-save').isDisabled(),
  });
  await pp.screenshot({ path: shot.replace(/\.png$/, '-photo-ambiguous.png') });
  await pp.selectOption('#photo-issue', meeting.keys[1]);
  Object.assign(imp.ambiguous, { chosen: await pp.locator('#photo-issue').inputValue(), saveAfter: await pp.locator('#photo-save').isDisabled(), askAfter: await pp.locator('#photo-issue-ask').isVisible() });
  // The kind follows the work item: LOCAL-2 has an open Tree fall hazard block; a job with none puts the default back.
  const plain = await pp.evaluate(() => JSON.parse(localStorage.getItem('geo-jobs-local')).find((j) => j.geojson && !j.findings.some((f) => f.layerId === 'ex-hazard-trees'))?.key);
  await pp.selectOption('#photo-issue', 'LOCAL-2');
  imp.ambiguous.hinted = { kind: await pp.locator('#photo-kind').inputValue(), why: await pp.locator('#photo-kind-why').isVisible() ? await pp.locator('#photo-kind-why').textContent() : null };
  await pp.screenshot({ path: shot.replace(/\.png$/, '-photo-kind.png') });
  await pp.selectOption('#photo-issue', plain);
  imp.ambiguous.unhinted = { key: plain, kind: await pp.locator('#photo-kind').inputValue(), why: await pp.locator('#photo-kind-why').isVisible() };
  await pp.click('#photo-cancel');
}
// A job that waits for another work item ("is blocked by", from the register's sequence): its card says so,
// with a link to that work item.
const waiting = await pp.evaluate(() => JSON.parse(localStorage.getItem('geo-jobs-local') ?? '[]').find((j) => j.geojson && j.blockedBy?.length));
if (waiting) {
  await pp.evaluate((k) => window.__spike.openJob(k), waiting.key);
  imp.sequenceCard = { key: waiting.key, blockedBy: waiting.blockedBy, summary: await checklistSummary(pp, '#info-dialog'), lines: await checklistLines(pp, '#info-dialog'), links: await pp.locator('#info-dialog .dispatch-list button.link').allTextContents() };
  await pp.keyboard.press('Escape');
}
// The photos table lists it with its work item, the jobs table counts it, and a row click opens it on the map.
imp.photo.table = { maxHeight: await pp.evaluate(() => getComputedStyle(document.getElementById('photos-table')).maxHeight), rows: await pp.locator('#photos-rows tr').count(), title: await pp.locator('#photos-title').textContent(), row: await pp.locator('#photos-rows tr').first().innerText(),
  jobCount: await pp.locator('#jobs-rows tr', { hasText: new RegExp(`^${imp.photo.issue}(?!\\d)`) }).first().locator('td.photo-cell').getAttribute('data-count').catch(() => null) };
// The jobs table shows the job's first photo as a small picture.
await openTab(pp, '#jobs-jump');
await pp.evaluate(() => Promise.all(window.__spike.photoThumbs()));
imp.photo.thumb = await pp.locator('#jobs-rows tr', { hasText: new RegExp(`^${imp.photo.issue}(?!\\d)`) }).first().locator('td.photo-cell .job-thumb').evaluate((b) => {
  const img = b.querySelector('img');
  return { imgs: b.querySelectorAll('img').length, pictured: b.classList.contains('pictured'), w: Math.round(b.getBoundingClientRect().width), loaded: img?.naturalWidth > 0, badgeShown: b.querySelector('.count')?.checkVisibility() };
}).catch(() => null);
await pp.locator('#jobs-rows tr', { hasText: new RegExp(`^${imp.photo.issue}(?!\\d)`) }).first().screenshot({ path: shot.replace(/\.png$/, '-jobs-thumb.png') }).catch(() => {});
await pp.waitForTimeout(900); // the view settles on the jobs first
await openTab(pp, '#photos-tab');
await pp.locator('#photos-rows tr td').first().click();
await pp.waitForFunction(() => window.__spike.photoShown > 0, null, { timeout: 4000 }).catch(() => {});
imp.photo.table.went = await pp.evaluate(() => ({ name: window.__spike.photoRowWent, zoom: window.__spike.map.getZoom() }));
imp.photo.picture = await pp.locator('#info-dialog img.photo').evaluate((i) => i.decode().then(() => i.naturalWidth, () => 0)).catch(() => 0);
imp.photo.text = await pp.locator('#info-dialog').innerText().catch(() => '');
await pp.screenshot({ path: shot.replace(/\.png$/, '-project-photo.png') });
await pp.locator('#info-dialog button', { hasText: 'Delete photo' }).click();
imp.photo.asksAgain = await pp.locator('#info-dialog button.danger').count();
await pp.waitForLoadState('networkidle'); // the map has just moved to the photo; let its tiles finish before the reload
await pp.waitForTimeout(500);
await Promise.all([pp.waitForEvent('load'), pp.locator('#info-dialog button.danger').click()]);
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.photo.pinsAfterDelete = await pp.locator('.photo-pin').count();
await pp.waitForTimeout(800);
// The office has the map open; a crew adds a photo from somewhere else. At the next look it arrives: a pulsing
// pin, a note on the map, a tinted row in the photos table, and a count on its job.
await pp.evaluate(() => {
  localStorage.setItem('geo-photos-local', JSON.stringify([{ attachmentId: '777', lon: 149.17587, lat: -35.25507, caption: 'Culvert inlet from the field', kind: 'damage', takenAt: null,
    positionFrom: 'device', fileName: 'field.jpg', issueId: '1', issueKey: 'LOCAL-12', addedBy: { accountId: 'x', name: 'Crew Two' }, addedAt: new Date().toISOString() }]));
  window.__sameLoad = true;
});
imp.arrival = { found: await pp.evaluate(() => window.__spike.checkPhotos()) };
imp.arrival.note = await pp.locator('#map-note').textContent();
imp.arrival.freshPins = await pp.locator('.photo-pin.fresh').count();
imp.arrival.row = await pp.locator('#photos-rows tr.arrived').innerText().catch(() => '');
imp.arrival.jobCount = await pp.locator('#jobs-rows tr', { hasText: /^LOCAL-12(?!\d)/ }).first().locator('td.photo-cell').getAttribute('data-count').catch(() => null);
imp.arrival.noReload = await pp.evaluate(() => window.__sameLoad === true);
imp.arrival.again = await pp.evaluate(() => window.__spike.checkPhotos()); // nothing new the second time
await pp.screenshot({ path: shot.replace(/\.png$/, '-photo-arrived.png'), fullPage: true });
await pp.click('#map-note');
await pp.waitForFunction(() => window.__spike.photoRowWent, null, { timeout: 3000 }).catch(() => {});
imp.arrival.noteWent = await pp.evaluate(() => window.__spike.photoRowWent);
await pp.keyboard.press('Escape');
const savedPhotos = await pp.evaluate(() => localStorage.getItem('geo-photos-local'));
await pp.evaluate(() => localStorage.removeItem('geo-photos-local'));
// A photo removed elsewhere goes from this open page at the next look: its pin and its row.
imp.arrival.gone = await pp.evaluate(async () => {
  await window.__spike.checkPhotos();
  return { count: window.__spike.photosGone ?? 0, left: window.__spike.photosOnMap, pins: document.querySelectorAll('.photo-pin').length };
});
await pp.waitForLoadState('networkidle'); // tiles still loading would be cut off by the reload and logged as errors
await pp.waitForTimeout(600);
// The same for a pin that was already drawn when the page loaded (seen in Jira, 3 Dec: the pin stayed).
await pp.evaluate((v) => localStorage.setItem('geo-photos-local', v), savedPhotos);
await pp.reload({ waitUntil: 'networkidle' });
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
await pp.waitForTimeout(900);
imp.arrival.goneLoaded = await pp.evaluate(async () => {
  const before = document.querySelectorAll('.photo-pin').length;
  localStorage.removeItem('geo-photos-local');
  await window.__spike.checkPhotos();
  return { before, pins: document.querySelectorAll('.photo-pin').length };
});
// Office: a click on a blocked job opens its card with the reason, with no tool switched on.
const onJob = await pp.evaluate(() => {
  const path = [...document.querySelectorAll('#map path.leaflet-interactive')].find((p) => p.getAttribute('stroke') === '#b3261e' && p.getAttribute('stroke-width') === '4');
  if (!path) return null;
  const at = path.getPointAtLength(path.getTotalLength() / 2);
  const m = path.getScreenCTM();
  return { x: at.x * m.a + at.y * m.c + m.e, y: at.x * m.b + at.y * m.d + m.f };
});
if (onJob) await pp.mouse.click(onJob.x, onJob.y);
await pp.waitForSelector('#info-dialog .card', { timeout: 3000 }).catch(() => {});
imp.jobCard = await pp.locator('#info-dialog').innerText().catch(() => '');
await pp.screenshot({ path: shot.replace(/\.png$/, '-job-card.png'), fullPage: true });
await pp.keyboard.press('Escape');
// Clearing a block on evidence. LOCAL-2 is blocked only by a zone of fire-damaged trees; LOCAL-3 by a zone and a hotspot
// cordon. Photos arrive for both. Accepting the photo clears LOCAL-2; LOCAL-3 stays blocked by its cordon, which
// cannot be cleared. Withdrawing puts LOCAL-2's block back.
const jobsBefore = await pp.evaluate(() => localStorage.getItem('geo-jobs-local'));
await pp.evaluate(() => {
  const photo = (id, key, caption) => ({ attachmentId: id, lon: 149.168, lat: -35.253, caption, kind: 'assessment', takenAt: null, positionFrom: 'map', fileName: `${id}.jpg`, issueId: '1', issueKey: key, addedBy: { accountId: 'x', name: 'Crew Three' }, addedAt: new Date().toISOString() });
  localStorage.setItem('geo-photos-local', JSON.stringify([photo('881', 'LOCAL-2', 'Western track: trees assessed, two felled'), photo('882', 'LOCAL-3', 'Summit road: trees assessed')]));
});
await pp.evaluate(() => window.__spike.checkPhotos());
const card = () => pp.locator('#info-dialog').innerText().catch(() => '');
const legendCounts = () => pp.locator('#legend tr.key label').evaluateAll((labels) => labels.slice(0, 3).map((l) => l.textContent).join(', '));
imp.clear = { countsBefore: await legendCounts() };
await pp.evaluate(() => window.__spike.openJob('LOCAL-2'));
imp.clear.before = await card();
await pp.locator('#info-dialog button', { hasText: 'Accept as cleared' }).click();
await pp.fill('#info-dialog .clearance input[type=text]', 'Checked against the arborist sheet');
await pp.screenshot({ path: shot.replace(/\.png$/, '-clearance-choose.png'), fullPage: true });
await pp.locator('#info-dialog button', { hasText: 'Accept photo as evidence and clear' }).click();
await pp.waitForFunction(() => window.__spike.cleared === 1, null, { timeout: 5000 }).catch(() => {});
imp.clear.after = await card();
imp.clear.countsAfter = await legendCounts();
await openTab(pp, '#jobs-jump');
imp.clear.row = await pp.locator('#jobs-rows tr', { hasText: /^LOCAL-2(?!\d)/ }).first().innerText().catch(() => '');
await pp.screenshot({ path: shot.replace(/\.png$/, '-clearance-done.png'), fullPage: true });
await pp.evaluate(() => { window.__spike.cleared = 0; window.__spike.openJob('LOCAL-3'); });
imp.clear.second = { before: await card(), checklist: { summary: await checklistSummary(pp, '#info-dialog'), lines: await checklistLines(pp, '#info-dialog') } };
await pp.locator('#info-dialog .dispatch-list button', { hasText: 'Review the photo' }).click();
await pp.locator('#info-dialog button', { hasText: 'Accept photo as evidence and clear' }).click();
await pp.waitForFunction(() => window.__spike.cleared === 1, null, { timeout: 5000 }).catch(() => {});
imp.clear.second.after = await card();
imp.clear.second.checklistAfter = { summary: await checklistSummary(pp, '#info-dialog'), lines: await checklistLines(pp, '#info-dialog') };
await pp.screenshot({ path: shot.replace(/\.png$/, '-checklist-card.png'), fullPage: true });
imp.clear.second.acceptButtons = await pp.locator('#info-dialog button', { hasText: 'Accept as cleared' }).count();
await pp.evaluate(() => window.__spike.openJob('LOCAL-2'));
await pp.locator('#info-dialog button', { hasText: 'Withdraw' }).click();
await pp.waitForFunction(() => /cannot pass the dispatch check/.test(document.getElementById('info-dialog').innerText), null, { timeout: 5000 }).catch(() => {});
imp.clear.withdrawn = await card();
await pp.keyboard.press('Escape');
await pp.evaluate((jobs) => { localStorage.setItem('geo-jobs-local', jobs); localStorage.removeItem('geo-photos-local'); }, jobsBefore);
await pp.waitForLoadState('networkidle');
await pp.reload({ waitUntil: 'networkidle' });
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
await pp.waitForTimeout(900);
// Job labels: each shown job's key is written on the map; a status unticked in the legend takes its labels
// with it, and the "Job labels" tick box takes them all.
await openTab(pp, '#legend-toggle');
const tick = (text) => pp.locator('#legend .key', { hasText: text }).locator('input[type=checkbox]');
const labels = { on: await pp.locator('.job-label').count(), text: await pp.locator('.job-label').first().innerText().catch(() => '') };
await pp.screenshot({ path: shot.replace(/\.png$/, '-job-labels.png') });
await tick('Blocked').uncheck();
await pp.waitForTimeout(350); // labels fade out over 200 ms
labels.blockedAfterHide = await pp.locator('.job-label.blocked').count();
labels.restAfterHide = await pp.locator('.job-label').count();
await tick('Blocked').check();
await pp.waitForTimeout(350); // labels fade out over 200 ms
await tick('Job labels').uncheck();
await pp.waitForTimeout(350); // labels fade out over 200 ms
labels.off = await pp.locator('.job-label').count();
await tick('Job labels').check();
await pp.waitForTimeout(350); // labels fade out over 200 ms
labels.backOn = await pp.locator('.job-label').count();
// Re-check: a job whose saved finding names a feature that no longer exists is brought up to date.
const recheck = await pp.evaluate(() => {
  const jobs = JSON.parse(localStorage.getItem('geo-jobs-local'));
  const job = jobs.find((j) => j.findings?.some((f) => f.layerId === 'ex-hazard-trees'));
  for (const f of job?.findings ?? []) if (f.layerId === 'ex-hazard-trees') f.featureName = 'Exercise: a name from before';
  localStorage.setItem('geo-jobs-local', JSON.stringify(jobs));
  return { key: job?.key, jobs: jobs.filter((j) => j.geojson).length };
});
await pp.reload({ waitUntil: 'networkidle' });
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
await openTab(pp, '#jobs-jump');
await pp.click('#jobs-recheck');
await pp.waitForFunction(() => /^Re-checked|stopped/.test(document.getElementById('recheck-msg').textContent), null, { timeout: 8000 }).catch(() => {});
recheck.msg = await pp.locator('#recheck-msg').textContent();
recheck.stale = await pp.evaluate(() => /a name from before/.test(localStorage.getItem('geo-jobs-local')));
await pp.waitForTimeout(600);
// Info tool: click the middle of the first job's first shape and read the dialog.
await pp.waitForTimeout(800); // let the view settle on the new jobs
// Legend tick boxes: unticking "Warnings" takes those jobs off the map; unticking a layer removes its shapes.
await openTab(pp, '#legend-toggle');
const warnBox = pp.locator('#legend .key', { hasText: 'Warnings' }).locator('input[type=checkbox]');
const heritageBox = pp.locator('#legend .key', { hasText: 'Historic heritage' }).locator('input[type=checkbox]');
const shapes = () => pp.evaluate(() => document.querySelectorAll('#map path.leaflet-interactive, #map path').length);
imp.toggle = { jobsBefore: await pp.evaluate(() => window.__spike.jobsDrawn), shapesBefore: await shapes() };
await warnBox.uncheck();
await heritageBox.uncheck();
imp.toggle.jobsWithoutWarn = await pp.evaluate(() => window.__spike.jobsDrawn);
imp.toggle.shapesWithoutHeritage = await shapes();
await warnBox.check();
await heritageBox.check();
imp.toggle.jobsAfter = await pp.evaluate(() => window.__spike.jobsDrawn);
await pp.click('#info-tool');
const at = await pp.evaluate(() => {
  const map = window.__spike.map;
  map.setView([-35.262, 149.165], 14, { animate: false });
  return map.latLngToContainerPoint([-35.262, 149.165]);
});
await pp.waitForTimeout(300);
const mapBox2 = await pp.locator('#map').boundingBox();
await pp.mouse.click(mapBox2.x + at.x, mapBox2.y + at.y);
imp.info = { titles: await pp.evaluate(() => window.__spike.info), open: await pp.locator('#info-dialog .card').isVisible().catch(() => false), text: await pp.locator('#info-dialog').innerText().catch(() => '') };
await pp.screenshot({ path: shot.replace(/\.png$/, '-info.png') });
// With the info tool still on, the button in a job's entry opens the job card, and the card stays: the click must
// not fall through to the map and be answered as a new "what is here".
await pp.keyboard.press('Escape');
const jobAt = await pp.evaluate(() => {
  const map = window.__spike.map;
  const c = [-35.253, 149.168]; // on the seeded western track jobs
  map.setView(c, 15, { animate: false });
  return map.latLngToContainerPoint(c);
});
await pp.waitForTimeout(300);
imp.infoJob = { buttons: 0, cardKept: null };
for (const [dx, dy] of [[0, 0], [0, 6], [6, 0], [-6, 0], [0, -6]]) {
  await pp.mouse.click(mapBox2.x + jobAt.x + dx, mapBox2.y + jobAt.y + dy);
  imp.infoJob.buttons = await pp.locator('#info-dialog button', { hasText: 'Dispatch check' }).count();
  if (imp.infoJob.buttons) break;
  await pp.keyboard.press('Escape');
}
if (imp.infoJob.buttons) {
  await pp.locator('#info-dialog button', { hasText: 'Dispatch check' }).first().click();
  await pp.waitForTimeout(200);
  imp.infoJob.cardKept = await pp.locator('#info-dialog .card.job').isVisible().catch(() => false);
}
await pp.keyboard.press('Escape');
imp.infoClosed = await pp.locator('#info-dialog').isHidden();
await pp.click('#info-tool');
await pp.fill('#geo-search', 'LOCAL-3');
await pp.press('#geo-search', 'Enter');
imp.jobSearch = await pp.evaluate(() => window.__spike.searchedFor);
await pp.screenshot({ path: shot.replace(/\.png$/, '-import-done.png'), fullPage: true });
await pp.reload({ waitUntil: 'networkidle' });
await pp.waitForFunction(() => window.__spike?.projectJobs > 0, null, { timeout: 5000 }).catch(() => {});
imp.jobsAfterReload = await pp.evaluate(() => window.__spike.projectJobs);
await pp.click('#reg-open');
await pp.setInputFiles('#reg-file', new URL('../test/fixtures/register-27.csv', import.meta.url).pathname);
await pp.fill('#reg-date', '2026-12-04');
await pp.click('#reg-read');
await pp.waitForSelector('#reg-rows tr', { timeout: 5000 }).catch(() => {});
await pp.click('#reg-create');
await pp.waitForFunction(() => /already been imported/.test(document.getElementById('reg-msg').textContent), null, { timeout: 5000 }).catch(() => {});
imp.secondImportMsg = await pp.locator('#reg-msg').textContent();
// Deleting a row asks a second time, then removes the work item (last, so the counts above are not disturbed).
await pp.click('#reg-cancel').catch(() => {});
await openTab(pp, '#legend-toggle');
imp.tabs = { legend: await pp.evaluate(() => [...document.querySelectorAll('#legend, #jobs')].map((n) => n.checkVisibility())) };
await openTab(pp, '#jobs-jump');
imp.tabs.jobs = await pp.evaluate(() => [...document.querySelectorAll('#legend, #jobs')].map((n) => n.checkVisibility()));
await pp.click('#jobs-jump');
imp.tabs.folded = await pp.evaluate(() => [...document.querySelectorAll('#legend, #jobs, #photos')].map((n) => n.checkVisibility()));
await pp.click('#jobs-jump');
const lastRow = pp.locator('#jobs-rows tr', { hasText: 'LOCAL-27' });
await lastRow.locator('button.trash').click();
imp.del = { stillThere: await pp.locator('#jobs-rows tr:not(.unplaced)').count(), asks: await lastRow.locator('button.danger').textContent() };
await lastRow.locator('button', { hasText: 'Keep' }).click();
await lastRow.locator('button.trash').click();
await lastRow.locator('button.danger').click();
await pp.waitForFunction(() => /was deleted/.test(document.getElementById('jobs-msg').textContent), null, { timeout: 5000 }).catch(() => {});
imp.del.after = await pp.locator('#jobs-rows tr:not(.unplaced)').count();
imp.del.msg = await pp.locator('#jobs-msg').textContent();
// Field map: the line tool measures. A 3-4-5 line laid out on the grid (300 m east, 400 m north) reads 500 m.
// Nothing is checked or saved, and the job-drawing tools are not offered here.
imp.measure = { tools: await pp.evaluate(() => ({ line: !!document.querySelector('.leaflet-pm-icon-polyline'), marker: !!document.querySelector('.leaflet-pm-icon-marker'), rect: !!document.querySelector('.leaflet-pm-icon-rectangle'), edit: !!document.querySelector('.leaflet-pm-icon-edit'), ownIcons: ['polyline', 'polygon'].every((k) => getComputedStyle(document.querySelector(`.leaflet-pm-toolbar .leaflet-pm-icon-${k}`)).backgroundImage.includes('172b4d')), title: document.querySelector('.leaflet-pm-icon-polyline')?.closest('.button-container')?.title })) };
await pp.evaluate(() => { window.scrollTo(0, 0); window.__spike.map.setView([-35.262, 149.19], 15, { animate: false }); });
await pp.waitForTimeout(600);
{
  const ends = [[-35.264, 149.188], [-35.2603362, 149.1911988]]; // 300 m east and 400 m north on MGA2020 zone 55
  const at = await pp.evaluate((r) => r.map(([lat, lng]) => window.__spike.map.latLngToContainerPoint([lat, lng])), ends);
  const mb = await pp.locator('#map').boundingBox();
  await pp.locator('.leaflet-pm-icon-polyline').click();
  await pp.mouse.click(mb.x + at[0].x, mb.y + at[0].y);
  await pp.mouse.click(mb.x + at[1].x, mb.y + at[1].y);
  await pp.waitForTimeout(300);
  await pp.mouse.click(mb.x + at[1].x, mb.y + at[1].y); // a click on the last vertex finishes the line
  await pp.waitForFunction(() => window.__spike.measured, null, { timeout: 3000 }).catch(() => {});
  imp.measure.got = await pp.evaluate(() => window.__spike.measured);
  imp.measure.label = (await pp.locator('.job-label.measure').textContent().catch(() => null))?.replace('×', '').trim();
  await pp.mouse.click(mb.x + 500, mb.y + 60, { button: 'right' }); // put the tool down
  await pp.screenshot({ path: shot.replace(/\.png$/, '-measure.png') });
  // The eraser forgives a miss: a click 6 px beside the line, in removal mode, removes the measurement. The click is a
  // quarter of the way along, clear of the label at the middle, which removes the measurement on its own.
  const mid = { x: mb.x + at[0].x + (at[1].x - at[0].x) / 4, y: mb.y + at[0].y + (at[1].y - at[0].y) / 4 };
  const dx = at[1].x - at[0].x, dy = at[1].y - at[0].y, len = Math.hypot(dx, dy);
  await pp.locator('.leaflet-pm-icon-delete').click();
  await pp.mouse.click(mid.x - (dy / len) * 6, mid.y + (dx / len) * 6);
  await pp.waitForTimeout(300);
  imp.measure.erasedNear = await pp.locator('.job-label.measure').count() === 0;
  await pp.locator('.leaflet-pm-icon-delete').click(); // put the eraser down
  // The × on a measurement's label removes it in one click, with no tool in hand.
  await pp.locator('.leaflet-pm-icon-polyline').click();
  await pp.mouse.click(mb.x + at[0].x, mb.y + at[0].y);
  await pp.mouse.click(mb.x + at[1].x, mb.y + at[1].y);
  await pp.waitForTimeout(300);
  await pp.mouse.click(mb.x + at[1].x, mb.y + at[1].y);
  await pp.mouse.click(mb.x + 500, mb.y + 60, { button: 'right' });
  await pp.locator('.job-label.measure .measure-x').click().catch(() => {});
  await pp.waitForTimeout(300);
  imp.measure.closedByX = await pp.locator('.job-label.measure').count() === 0;
}
imp.brokenImages = await pp.evaluate(() => [...document.querySelectorAll('#map img')].filter((i) => i.complete && i.naturalWidth === 0 && i.style.display !== 'none').length);
// This run reloads the page several times. A tile request cut off by a reload is logged by the map library as
// "TypeError: Failed to fetch"; that is the reload, not a fault. Tiles that really fail are counted separately
// (tileErrors, checked above for the panel).
imp.errors = ppErrors.filter((e) => (NO_TILES ? !/pmtiles|ERR_FAILED|Failed to (load|fetch)|NetworkError/i.test(e) : e !== 'TypeError: Failed to fetch'));
imp.tileErrors = await pp.evaluate(() => window.__spike.tileErrors);

// A point drawn on a work item is a dot, not Leaflet's default marker image (which the bundle does not carry).
const points = {};
{
  const ptp = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  if (NO_TILES) await ptp.route('**/*.pmtiles', (r) => r.abort());
  await ptp.goto(url, { waitUntil: 'networkidle' });
  const mb = await ptp.locator('#map').boundingBox();
  await ptp.locator('.leaflet-pm-icon-marker').click();
  await ptp.mouse.click(mb.x + mb.width * 0.45, mb.y + mb.height * 0.5);
  await ptp.waitForTimeout(400);
  await ptp.mouse.click(mb.x + mb.width * 0.2, mb.y + 40, { button: 'right' }); // put the tool down
  await ptp.waitForTimeout(300);
  Object.assign(points, await ptp.evaluate(() => ({ dots: document.querySelectorAll('.leaflet-marker-pane .job-point').length, images: document.querySelectorAll('img.leaflet-marker-icon').length })));
  await ptp.close();
}
// A job drawn inside a layer that starts off: its finding switches the layer on, above the job. The eraser must
// still reach the job (the layer ignores the click), because removing a shape is the only way to change it.
const eraseUnder = {};
{
  const ep = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  if (NO_TILES) await ep.route('**/*.pmtiles', (r) => r.abort());
  await ep.goto(url, { waitUntil: 'networkidle' });
  eraseUnder.layerOffAtStart = await ep.evaluate(() => {
    const group = window.__spike.overlays['Regrowth monitoring'];
    let plot;
    const walk = (l) => (l.eachLayer ? l.eachLayer(walk) : (plot ??= l.options.interactive && l.getBounds ? l : undefined));
    walk(group);
    window.__spike.map.setView(plot.getBounds().getCenter(), 18, { animate: false });
    return !window.__spike.map.hasLayer(group);
  });
  await ep.waitForTimeout(400);
  const eb = await ep.locator('#map').boundingBox();
  const [ex, ey] = [eb.x + eb.width / 2, eb.y + eb.height / 2];
  await ep.locator('.leaflet-pm-icon-polygon').click();
  for (const [dx, dy] of [[-30, -30], [30, -30], [30, 30]]) await ep.mouse.click(ex + dx, ey + dy);
  await ep.mouse.dblclick(ex - 30, ey + 30);
  await ep.waitForFunction(() => window.__spike.findings?.some((f) => f.layerName === 'Regrowth monitoring'), null, { timeout: 5000 }).catch(() => {});
  await ep.mouse.click(ex + 300, ey + 300, { button: 'right' }); // put the tool down
  await ep.waitForTimeout(300);
  Object.assign(eraseUnder, await ep.evaluate(() => ({ drawn: window.__spike.job?.features.length ?? 0, layerOn: window.__spike.map.hasLayer(window.__spike.overlays['Regrowth monitoring']) })));
  await ep.locator('.leaflet-pm-icon-delete').click();
  await ep.mouse.click(ex, ey);
  await ep.waitForFunction(() => !window.__spike.job?.features.length, null, { timeout: 3000 }).catch(() => {});
  eraseUnder.left = await ep.evaluate(() => window.__spike.job?.features.length ?? 0);
  await ep.close();
}

const report = { cspHeaderPresent: !!csp, ...s, toolKept, actionsBox: actions, mapBox: box, drawn, savedText, property, ...restore, consoleErrors, photo, field, mobile, import: imp, labels, recheck, panelClear, photoDialog, points, bigPhoto, toolbar, eraseUnder };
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
  'job labels: shown jobs carry their key on the map': labels.on > 0 && /LOCAL-\d+/.test(labels.text),
  'job labels: unticking Blocked removes the blocked labels and leaves the rest': labels.blockedAfterHide === 0 && labels.restAfterHide > 0 && labels.restAfterHide < labels.on,
  'job labels: the legend tick box turns them all off and on again': labels.off === 0 && labels.backOn === labels.on,
  're-check: every job is checked against the current layers and the stale one is corrected': new RegExp(`^Re-checked ${recheck.jobs} jobs against the current layers: 1 changed\\.`).test(recheck.msg ?? '') && recheck.stale === false,
  'clearance on the work item: the block offers "Accept as cleared" when a field photo is there': /Accept as cleared/.test(panelClear.before ?? ''),
  'photo: added to a job with a Tree fall hazard block, the wrong kind is told the kind it needs': /^Photo added to LOCAL-ISSUE\. To clear the Tree fall hazard block, the photo's kind must be Assessment\.$/.test(panelClear.wrongKind ?? ''),
  'photo: an Assessment photo says a planner can now clear the block, and how': /^Photo added to LOCAL-ISSUE\. A planner can now clear the Tree fall hazard block: use "Accept as cleared…" on the block below\.$/.test(panelClear.rightKind ?? ''),
  'work item map: the job carries its key as a label': panelClear.ownLabel?.length === 1 && panelClear.ownLabel[0] === 'LOCAL-ISSUE',
  'legend: a layer and the job labels switched off stay off after a reload': panelClear.kept?.layerOff === true && panelClear.kept?.labelsOff === true,
  'clearance on the work item: accepting signs the finding in place and offers Withdraw': /CLEARED BLOCK/i.test(panelClear.after ?? '') && /Cleared by Local Planner/.test(panelClear.after) && /Withdraw/.test(panelClear.after),
  'the entity property is blocked, 2 parts, under 30 kB': property?.status === 'blocked' && property?.parts === 2 && property?.bytes < 30_000,
  'both shapes and the finding come back after reload': restore.restored === 2 && restore.findingsAfterReload === s.findings.length && !restore.jobError,
  'a job saved outside the map area is reported, the view stays on the working area, and it can be cleared': /outside the area this map covers/.test(offMap.text) && offMap.centre > -35.4 && /removed/.test(offMap.after) && offMap.stored === null,
  'photo: the position is read from the photo, and a caption is required': /35\.25833, 149\.17000 · from the photo's GPS tag/.test(photo.where) && photo.openShown && /what the photo shows/i.test(photo.needsCaption ?? ''),
  'photo: it gets a camera pin and a legend entry, and the pin opens its picture': photo.pins === 1 && photo.legend === 1 && photo.shown > 0 && /Burnt guardrail at the second bend/.test(photo.dialog) && /Damage/.test(photo.dialog),
  'photo: it is added without reloading the page, with a note on the map': photo.noReload === true && /Photo added to LOCAL-ISSUE/.test(photo.note ?? ''),
  'photo: the work item shows its own photos beside the findings': photo.strip?.thumbs === 1 && /Photos from the field \(1\)/i.test(photo.strip.text) && /Burnt guardrail at the second bend/.test(photo.strip.text),
  'photo: the layer exports as GeoJSON points that reference the attachment': photo.exported?.length === 1 && photo.exported[0].at[0] === 149.17 && /^attachment:\d+$/.test(photo.exported[0].ref),
  'photo: Remove from map takes it off': photo.pinsAfterRemove === 0,
  'photo: Add photo opens a titled dialog with a close button; focus moves into it, and Escape closes it and returns focus': photoDialog.role === 'dialog' && photoDialog.modal === 'true' && photoDialog.title === 'Add a field photo' && photoDialog.shown && photoDialog.focusIn && photoDialog.close && photoDialog.closed && photoDialog.focusBack === 'photo-open',
  'field view: a phone opens in it, with the map, Add photo, locate and enlarge, and nothing for the office': field.on && Object.values(field.shown).every(Boolean) && !Object.values(field.hidden).some(Boolean) && field.overflow <= 0,
  'field view: the bar holds only the view strip; Add photo is a round camera button of at least 56 px on the map, bottom left, and the map is at least 600 px tall': field.bar === 'view-here,view-toggle' && field.open?.height >= 56 && field.open.width === field.open.height && field.open.x < 40 && field.open.y > field.map.y + field.map.height / 2 && field.open.y + field.open.height < field.map.y + field.map.height && field.map.height >= 600,
  'field view: the switch to office view is a button of at least 44 px in a strip above the map; work item labels are hidden when zoomed out': field.toggle?.width >= 44 && field.toggle.height >= 44 && field.toggle.y + field.toggle.height <= field.map.y && field.labelsFar === true,
  'field view: Directions is a 44 px icon button that opens the route and says so on the map': (/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=-35\.\d+,149\.\d+$/.test(directions.opened ?? '') && /Opening directions/.test(directions.note ?? '') && directions.box?.width >= 44),
  'field view: a photo with no GPS tag starts under a fixed pin at the middle of the map': (field.atStart ?? '').startsWith(field.startCentre) && /placed on the map/.test(field.atStart) && field.pinShown === true,
  'field view: Add photo is a dialog; "Move" puts it away and "Confirm position" brings it back': field.dialog0?.shown && field.dialog0.role === 'dialog' && field.placing?.formHidden && field.placing.bar && /Move the map until the pin sits/.test(field.placing.text) && field.back?.form && field.back.bar,
  'field view: moving the map moves the photo to the middle of the map': /placed on the map/.test(field.afterMove ?? '') && (field.afterMove ?? '').startsWith(field.centre) && field.centre !== field.startCentre,
  'field view: the kind is chosen with buttons at least 44 px tall': field.kind === 'hazard' && field.chip?.height >= 44,
  'field view: a photo just added shows its pin even with Field photos switched off, and the layer is remembered on': field.ownPinShown === true,
  'field view: the photo is saved, and a tap on its pin opens it without an info tool': field.pins === 1 && /^×\n1 thing here/.test(field.dialog) && /Leaning tree over the track/.test(field.dialog) && /Hazard/.test(field.dialog),
  'field view: Office view switches the page over': field.officeAfterSwitch === true,
  'field view: the strip says "Field view, for a crew on a phone" and the way back reads "Office view"': field.here === 'Field view, for a crew on a phone' && field.toggleText === 'Office view',
  'view switch: after switching, a note says what office view has and where field view is, and the button reads "Field view"': /^Office view: .*Field view, at the end of the bar/.test(field.noteAfterSwitch ?? '') && field.officeToggleText === 'Field view',
  'office view: a desktop screen stays in office view even when the frame starts narrow': narrowDesktop === false,
  'phone: Add photo is a full-width button at least 44 px tall, above a map that fits the screen': mobile.open?.width >= 350 && mobile.open.height >= 44 && mobile.open.y < mobile.map.y && mobile.map.width <= 390 && mobile.overflow <= 0,
  'phone: the legend starts folded, and Add photo opens a dialog that fits the screen': mobile.legendFolded === true && mobile.formDialog === true,
  'phone: the legend opens under its button, below the map': mobile.legend?.shown && mobile.legend.belowMap && mobile.legend.underButton,
  'phone: the enlarge button makes the map at least 600 px tall, and pressing it again puts it back': mobile.enlarge?.before === 400 && mobile.enlarge.big >= 600 && mobile.enlarge.flag === true && mobile.enlarge.after === 400 && mobile.toolsFit?.length === 0,
  'phone: one "Choose a photo" button of at least 44 px, no camera button and no forced camera': mobile.choose?.height >= 44 && mobile.choose.width > 100 && mobile.takeGone === true,
  'phone: a photo without a GPS tag puts the dialog away; a tap on the map places the pin and stays on the map until "Confirm position"': /no GPS position/.test(mobile.noGps ?? '') && mobile.placingAtOnce === true && /placed on the map/.test(mobile.where ?? '') && mobile.stillPlacing === true,
  'phone: fields use 16 px text and are at least 44 px tall; Add to map shares a row with Cancel': mobile.caption?.font === '16px' && mobile.caption.height >= 44 && mobile.save?.height >= 44 && mobile.save.width >= 140 && Math.abs(mobile.save.y - mobile.cancel?.y) < 1,
  'phone: the camera pin is at least 32 px, and the photo dialog has 44 px buttons': mobile.pin?.width >= 32 && mobile.dialog?.button?.height >= 44 && /Sign down at the trailhead/.test(mobile.dialog.text) && /placed on the map/.test(mobile.dialog.text),
  'phone: no page errors': mobile.errors?.length === 0,
  'import: the exercise register reads as 27 rows (9 extreme, 14 high, 4 medium)':
    imp.rows === 27 && /^27 treatments read: 9 extreme, 14 high, 4 medium, 0 low\./.test(imp.readMsg ?? ''),
  'import: 23 rows get a location by name, 4 are left to place': imp.tally === '27 work items: 23 with a location, 4 to place later.',
  'import: row R01 shows its risk, due date and asset': /R01/.test(imp.r01) && /EXTREME/i.test(imp.r01) && /18 Dec 2026/.test(imp.r01) && /Saddle Fire Trail/.test(imp.r01),
  'import: a reworded name is pre-selected, a weak one is not': imp.r06Choice === 'eastern-boundary-fence' && imp.r17Choice === '',
  'import: the planner can place a row by hand': imp.tallyAfterChoice === '27 work items: 24 with a location, 3 to place later.',
  'import: 27 work items are created, 24 on the map, with 4 links':
    /^Created 27 work items \(LOCAL-1 to LOCAL-27\) as Task\. 24 are on the map: \d+ blocked, \d+ with warnings, \d+ clear\. 3 still need a location\. 4 links added/.test(imp.createdMsg ?? ''),
  'import: the created jobs are drawn on the project map and survive a reload': imp.jobsOnMap === 24 && imp.jobsAfterReload === 24,
  'import: the same file cannot be imported twice': /already been imported: 27 work items/.test(imp.secondImportMsg ?? ''),
  'dark: in the Jira dark theme the page, buttons and text follow it': imp.dark.page === 'rgb(31, 31, 33)' && imp.dark.button === 'rgb(36, 37, 40)' && imp.dark.text === 'rgb(206, 207, 210)',
  'jobs: with none yet, the tab says so and its Load the exercise button works': imp.noJobs.empty && !imp.noJobs.table && imp.exercise.jobs === 11,
  'jobs: the 2 work items with no location are listed first, marked "Needs location"': imp.exercise.needs === 2 && imp.exercise.firstNeeds,
  'clear exercise: asks once, then deletes all 13 exercise work items and the page is empty again': imp.clearEx.asks === 'Delete 13 exercise work items' && imp.clearEx.keep && imp.clearEx.still === 11
    && /^Deleted 13 exercise work items/.test(imp.clearEx.msg) && imp.clearEx.jobs === 0 && imp.clearEx.unplaced === 0 && imp.clearEx.load && !imp.clearEx.button && imp.clearEx.empty,
  'photos: with none yet, the tab stays and its panel offers Add photo': imp.noPhotos.empty && !imp.noPhotos.table && imp.noPhotos.formOpen,
  'exercise: one click creates the 13 work items (11 placed) with no review, counting on the bar button, which then goes': imp.exerciseShown && /^Created 13 work items/.test(imp.exercise.msg) && imp.exercise.jobs === 11
    && imp.exercise.seen.includes('Creating… 5 / 13') && imp.exercise.reviewHidden && imp.exercise.buttonHidden && imp.exerciseHiddenAfter,
  'draw: the work item has draw and erase tools and no edit mode': toolbar.line && toolbar.erase && !toolbar.edit,
  'erase: no feature of a map layer can be removed with the eraser': toolbar.layerLeaves?.total > 50 && toolbar.layerLeaves.erasable === 0,
  'draw: a shape still snaps to the points and setback outlines of a map layer': toolbar.snap?.dots > 0 && toolbar.snap.outlines > 0 && toolbar.snap.dotsMissed === 0 && toolbar.snap.outlinesMissed === 0,
  "snap: a layer's points and setback rings are still snapped to, though the eraser ignores them": toolbar.layerLeaves?.points > 0 && toolbar.layerLeaves.rings > 0 && toolbar.layerLeaves.noSnap === 0,
  'erase: a job under a layer that its finding switched on is still removed by the eraser': eraseUnder.layerOffAtStart && eraseUnder.drawn === 1 && eraseUnder.layerOn && eraseUnder.left === 0,
  'photo: on an enlarged map the pin comes first, a click moves it, and "Confirm position" opens the dialog in view': bigPhoto.formHidden && bigPhoto.bar && /Is the pin where the photo was taken/.test(bigPhoto.text) && bigPhoto.stillPlacing && bigPhoto.form?.shown && bigPhoto.form.onScreen && (!bigPhoto.full || bigPhoto.form.inMap) && bigPhoto.home,
  'exercise: the bundled sample photo is placed from its GPS tag': /from the photo's GPS tag/.test(samplePhoto),
  'import: Cancel backs out of the review and says nothing was created': imp.cancelled?.reviewHidden && /Nothing was created/.test(imp.cancelled.msg),
  'import: the controls are above the map and the table starts within 12 px under the map\'s button row and legend': imp.order?.importAboveMap && imp.order.tableBelowMap && imp.order.gap < 12,
  'tabs: one section under the map at a time, and the open tab folds it': imp.tabs?.legend?.join() === 'true,false' && imp.tabs.jobs?.join() === 'false,true' && imp.tabs.folded?.every((v) => !v),
  'layout: the Legend, Jobs and Photos tabs sit in a row under the map; Add and Export in the top bar carry a camera': imp.order?.barBelowMap && imp.order.moved && imp.order.cameras,
  'import: every column heading has an info tip': imp.tips === 6,
  'import: Create shows a spinner and locks the buttons while it runs': imp.createBusy?.spinner && imp.createBusy.disabled && imp.createBusy.cancelOff && /^Creating… \d+ \/ 27$/.test(imp.createBusy.text) && imp.createBusy.counted,
  'legend: job colours, job labels and every layer are listed': imp.legendKeys === 15,
  'legend: unticking a job status or a layer takes it off the map, and ticking brings it back': imp.toggle?.jobsBefore === 24 && imp.toggle.jobsWithoutWarn === 6 && imp.toggle.shapesWithoutHeritage < imp.toggle.shapesBefore - 500 && imp.toggle.jobsAfter === 24,
  'legend: each job status shows its count in brackets': JSON.stringify(imp.jobsTable?.legend) === JSON.stringify(['Blocked (5)', 'Warnings (18)', 'Clear (1)']),
  'jobs table: lists the 24 jobs, and a row click moves the map to that job': imp.jobsTable?.rows === 24 && /\(24\)/.test(imp.jobsTable.title) && imp.jobsTable.wentTo?.label === 'LOCAL-3' && imp.jobsTable.wentTo.zoom >= 13,
  'styles: an edit in the legend is saved and drawn after reload, on the map and in its swatch, and Defaults puts it back': imp.styles?.rows === 10 && imp.styles.applied?.pattern && imp.styles.applied.onMap > 0 && imp.styles.applied.legendOpen && imp.styles.applied.swatch === '#0055aa' && imp.styles.afterReset === 0,
  'jobs table: Export GeoJSON downloads setback-jobs.geojson with all 24 placed jobs, flat attributes, named by key': imp.jobsExport?.type === 'FeatureCollection' && imp.jobsExport.file === 'setback-jobs.geojson' && imp.jobsExport.keys === 24 && imp.jobsExport.features >= 24 && imp.jobsExport.flat && imp.jobsExport.named && /^Exported 24 jobs/.test(imp.jobsExport.msg),
  'jobs table: the filter box keeps the matching rows, says so, and clearing it shows them all again': imp.filter?.rows >= 1 && imp.filter.rows < 24 && imp.filter.first === 'LOCAL-3' && /match the filter/.test(imp.filter.title ?? '') && imp.filter.cleared === 24,
  'jobs table: a heading click sorts by that column, and a second click reverses it': imp.sort?.byKey === 'LOCAL-1' && Number(imp.sort.byFindings) >= 4 && imp.sort.reversed === '0' && imp.sort.back === 'LOCAL-1',
  'jobs table: the check and risk pills sit under the key, with no Check or Risk column, and the Findings tip stays': imp.jobsCells?.pillsUnder && imp.jobsCells.risk && imp.jobsCells.findingsTip
    && JSON.stringify(imp.jobsCells.heads) === JSON.stringify(['Work item', 'Findings', 'Due', 'Summary', 'Status', 'Photos', 'Delete']),
  'jobs table: each row ends in a trash can labelled with its work item': /^Delete LOCAL-\d+ from Jira$/.test(imp.jobsCells?.trash ?? '') && imp.jobsCells.trashSvg && imp.jobsCells.trashText === '',
  'jobs table: the Sort list orders by check and by risk, Reverse changes the first row, and work item order puts no-location rows first': imp.sort?.byCheck === 'No location'
    && imp.sort.checkReversed.first === 'Clear' && imp.sort.checkReversed.lastUnplaced && /^(Extreme|High)$/i.test(imp.sort.riskPill ?? '')
    && imp.sort.byRisk !== imp.sort.riskReversed && imp.sort.keyAgain === imp.sort.firstRow,
  'map data: the catalogue lists 5 datasets and the dialog lists the built-in layers': imp.data?.catalogue === 5 && imp.data.bundled === 10,
  'map data: an upload without a source, credit and licence tick is refused, and the reason shows under the Upload button': /credited|licence/.test(imp.data?.refused ?? '') && imp.data.refusedBelowButton === true,
  'map data: an uploaded layer is stored, shown in the legend, searchable by feature name, and removable': /^Upload complete: "check reserves" added with 1 feature\./.test(imp.data?.added ?? '') && imp.data.inLegend === 1 && /Check reserve/.test(imp.data.searchable) && imp.data.afterRemove === 0,
  'layout: Jobs table jumps to the table, and the map has a gutter on each side': imp.jump?.tableTop < 700 && imp.jump.gutter >= 20,
  'jobs table: the trash can asks again, Keep backs out, and confirming removes the row': imp.del?.stillThere === 24 && imp.del.asks === 'Delete LOCAL-27' && imp.del.after === 23 && /LOCAL-27 was deleted/.test(imp.del.msg ?? ''),
  'sample photos: the sample layer uploads, shows 10 camera pins, and a pin opens its drawing': /10 features/.test(imp.data?.photosAdded ?? '') && imp.data.photoPins === 10 && imp.data.photoDialog?.img === true && /EXERCISE|Culvert|culvert|Sample damage photos/.test(imp.data.photoDialog.text),
  'photo (project page): the sample JPEG is placed from its GPS tag; where two jobs meet the dialog asks, and one is chosen': /35\.25341, 149\.16814 · from the photo's GPS tag/.test(imp.photo?.where ?? '') && /2 jobs are here/.test(imp.photo.ask ?? '') && /^LOCAL-\d+$/.test(imp.photo.issue) && imp.photo.issues === 24,
  'photo (project page): Escape closes the dialog and returns focus to Add photo': imp.photo?.dialog?.shown && imp.photo.dialog.closed && imp.photo.dialog.focusBack === 'photo-open',
  'photo (project page): the chosen work item is given in full as the dropdown\'s tooltip, and the dropdown stays inside the dialog': imp.photo?.fullText?.text === imp.photo.fullText.option && imp.photo.fullText.option.length > 60 && imp.photo.fullText.inside,
  'photo (project page): the picture shows from its pin, naming its work item': imp.photo?.pins === 1 && imp.photo.picture > 0 && imp.photo.text.includes(imp.photo.issue),
  'photo (project page): Delete photo asks again, then removes it': imp.photo?.asksAgain === 1 && imp.photo.pinsAfterDelete === 0,
  'photos table: lists the photo, a row click zooms to it and opens it, and the jobs table counts it': imp.photo?.table?.rows === 1 && /Hazard trees assessed along the track/.test(imp.photo.table.row) && /Field photo/.test(imp.photo.table.row) && imp.photo.table.went?.name === 'Hazard trees assessed along the track' && imp.photo.table.went.zoom >= 17 && imp.photo.table.jobCount === '1',
  'jobs table: the photos column shows the job\'s first photo as a 40 px picture, with no badge for one photo': imp.photo?.thumb?.pictured && imp.photo.thumb.imgs === 1 && imp.photo.thumb.loaded && imp.photo.thumb.w === 40 && !imp.photo.thumb.badgeShown,
  'arrival: a photo added elsewhere appears on the open office map without a reload': imp.arrival?.found === 1 && imp.arrival.freshPins === 1 && imp.arrival.noReload === true && imp.arrival.again === 0,
  'arrival: the map says what arrived, the photos table marks the row, and the job counts it': /New photo on LOCAL-12: Culvert inlet from the field/.test(imp.arrival?.note ?? '') && /Crew Two/.test(imp.arrival.row) && imp.arrival.jobCount === '1',
  'office: a click on a blocked job opens its card: the verdict, then each finding with its measurement': /^×\nLOCAL-\d+ ·/.test(imp.jobCard ?? '') && /BLOCKED/i.test(imp.jobCard) && /cannot pass the dispatch check: \d blocking finding/.test(imp.jobCard) && /\d m (of|from)|m² inside/.test(imp.jobCard) && !/things here/.test(imp.jobCard),
  'removal elsewhere: a photo deleted on another page leaves this one, pin and all': imp.arrival?.gone?.count >= 1 && imp.arrival.gone.left === 0 && imp.arrival.gone.pins === 0,
  'removal elsewhere: a pin drawn at page load goes too': imp.arrival?.goneLoaded?.before >= 1 && imp.arrival.goneLoaded.pins === 0,
  'arrival: pressing the note goes to the photo': imp.arrival?.noteWent === 'Culvert inlet from the field',
  'clearance: a fire-damaged trees block offers "Accept as cleared" once a field photo has arrived': /cannot pass the dispatch check: 1 blocking finding\./.test(imp.clear?.before ?? '') && /Accept as cleared/.test(imp.clear.before) && /Western track: trees assessed/.test(imp.clear.before),
  'clearance: accepting the photo clears the job, signed with a name, the photo and the note': /This job can be dispatched\. Read the 2 warnings first\. 1 block was cleared on evidence\./.test(imp.clear?.after ?? '') && /Cleared by Local Planner, .* on the Assessment photo "Western track: trees assessed, two felled"\. Checked against the arborist sheet/.test(imp.clear.after),
  'clearance: the map legend and the jobs table follow': imp.clear?.countsBefore === 'Blocked (5), Warnings (18), Clear (1)' && imp.clear.countsAfter === 'Blocked (4), Warnings (19), Clear (1)' && /WARNINGS/.test(imp.clear.row),
  'clearance: a job with a cordon stays blocked, and the cordon cannot be cleared': /cannot pass the dispatch check: 2 blocking findings\./.test(imp.clear?.second?.before ?? '') && /cannot pass the dispatch check: 1 blocking finding\. 1 block was cleared on evidence\./.test(imp.clear.second.after) && /This block cannot be cleared here/.test(imp.clear.second.after) && imp.clear.second.acceptButtons === 0,
  'clearance: withdrawing it makes the block hold again': /cannot pass the dispatch check: 1 blocking finding\.$/m.test(imp.clear?.withdrawn ?? '') && /Accept as cleared/.test(imp.clear.withdrawn),
  'legend: the project page opens on it, and the Legend button folds and opens it': imp.openedOn?.selected === 'legend-toggle' && imp.openedOn.legend && !imp.openedOn.jobs && imp.legendOpenAtStart === true && imp.legendFolded === true,
  'legend: an empty project opens on it, so "Load the exercise" shows once': imp.emptyStart?.legend === true && imp.emptyStart.loadButtons === 1,
  'legend: one tab holds the legend and the layer styles; there is no Layer styles tab': imp.openedOn?.tabs.join('|') === 'Legend|Jobs|Photos' && imp.openedOn.stylesTab === false,
  'legend: sections for jobs, access restrictions and the other layers; relief is not listed': /^Jobs/i.test(imp.legendSections?.[0] ?? '') && /Show everything/.test(imp.legendSections[0]) && imp.legendSections.slice(1).join('|') === 'Access restrictions|Layers',
  'legend: a table with headings, a row heading per entry, and each tick box labelled by its entry': imp.legendTable?.headings.slice(0, 3).join('|') === 'Show|Key|Entry' && imp.legendTable.rowHeads === imp.legendKeys && imp.legendTable.labelled === true && imp.legendTable.pills === 0,
  'legend: someone who is not an administrator sees tick boxes, swatches and names only': imp.readOnly?.rows === 15 && imp.readOnly.boxes === 15 && imp.readOnly.controls === 0 && imp.readOnly.styleCols === 0 && !imp.readOnly.bar && !imp.readOnly.about,
  'legend: an administrator sees the style controls, the sentence about styles, and Save only once something changed': imp.styles?.about === true && imp.styles.saveOffAtStart === true && imp.styles.saveOnAfterEdit === true && imp.styles.swatchPreview === '#0055aa' && imp.darkLegend?.controls === 40 && imp.darkLegend.bar,
  'legend: job statuses, job labels and field photos have rows with no style controls': imp.styles?.blankRows === 'Blocked|Warnings|Clear|Job labels|Field photos',
  'phone: an administrator\'s legend shows tick boxes, swatches and names at 44 px, and says styles are set on a wider screen': imp.phoneLegend?.styleCols === 0 && !imp.phoneLegend.bar && !imp.phoneLegend.about && imp.phoneLegend.narrow && imp.phoneLegend.rowHeight >= 44 && imp.phoneLegend.buttons >= 44 && imp.phoneLegend.overflow <= 0,
  // The access restrictions carry the patterns; Cultural heritage is a light tint, so far fewer shapes are patterned than before.
  'symbology: layers are drawn with fill patterns': imp.patterns?.defined >= 5 && imp.patterns.used >= 6,
  'checklist (panel): with no job drawn, the one hold is the location': /To dispatch 1 hold left: no job location\./.test(panelChecklistStart ?? '') && /Draw the job's location\./.test(panelChecklistStart ?? ''),
  'checklist (panel): the clearable block offers its photo, and the work item it waits for is named': panelClear.checklist?.summary === 'To dispatch 2 holds left: Tree fall hazard and LOCAL-5.'
    && /^open: .*Tree fall hazard · Fire-damaged trees: western track \| An Assessment photo from this work item has arrived: a planner can accept it as cleared\. \| Review the photo…$/.test(panelClear.checklist.lines[0] ?? '')
    && /^open: .*Waits for LOCAL-5 \(To Do\) \| Finish it first\.$/.test(panelClear.checklist.lines[1] ?? ''),
  'checklist (panel): after the clearance the block is ticked, signed, and the sequence still holds': panelClear.checklistAfter?.summary === 'To dispatch 1 hold left: LOCAL-5.'
    && /^done: .*Tree fall hazard · Fire-damaged trees: western track \| Cleared by Local Planner on the Assessment photo "Sample, assessment"\.$/.test(panelClear.checklistAfter.lines[0] ?? ''),
  'photo kind: a work item with a Tree fall hazard block gets the Assessment kind, and says why': panelClear.kindHint?.kind === 'assessment' && panelClear.kindHint.shown && panelClear.kindHint.why === "LOCAL-ISSUE's Tree fall hazard block needs an Assessment photo.",
  'photo kind: changing the work item chooses the kind again, and back to the default where no block needs one': imp.ambiguous?.hinted?.kind === 'assessment' && imp.ambiguous.hinted.why === "LOCAL-2's Tree fall hazard block needs an Assessment photo." && imp.ambiguous.unhinted?.kind === 'damage' && imp.ambiguous.unhinted.why === false,
  'photo (project page): where two jobs meet, none is chosen and "Add to map" waits for a choice': Boolean(imp.ambiguous?.meeting) && /^\d jobs are here \(.+\): choose one\.$/.test(imp.ambiguous.ask ?? '') && imp.ambiguous.value === '' && imp.ambiguous.saveDisabled === true
    && imp.ambiguous.chosen === imp.ambiguous.meeting.keys[1] && imp.ambiguous.saveAfter === false && imp.ambiguous.askAfter === false,
  'checklist (card): a job that waits for another work item names it, with a link': Boolean(imp.sequenceCard) && imp.sequenceCard.lines.some((l) => l.startsWith('open: ') && l.includes(`Waits for ${imp.sequenceCard.blockedBy[0]} (To Do) | Finish it first.`)) && imp.sequenceCard.links.includes(`Waits for ${imp.sequenceCard.blockedBy[0]} (To Do)`),
  'checklist (card): a tree zone and a cordon each give their way out; after the clearance the zone is ticked and the cordon still holds':
    /^To dispatch 2 holds left: (Tree fall hazard and Hotspot cordon|Hotspot cordon and Tree fall hazard)\.$/.test(imp.clear?.second?.checklist?.summary ?? '')
    && imp.clear.second.checklist.lines.some((l) => /^open: .*Tree fall hazard · .* \| An Assessment photo from this work item has arrived: a planner can accept it as cleared\./.test(l))
    && imp.clear.second.checklist.lines.some((l) => /^open: .*Hotspot cordon · .* \| Cannot be cleared on evidence: change the job area, or wait for the layer to change\.$/.test(l))
    && imp.clear.second.checklistAfter?.summary === 'To dispatch 1 hold left: Hotspot cordon.'
    && imp.clear.second.checklistAfter.lines.some((l) => /^done: .*Tree fall hazard · .* \| Cleared by Local Planner on the Assessment photo "Summit road: trees assessed"\.$/.test(l))
    && imp.clear.second.checklistAfter.lines.some((l) => /^open: .*Hotspot cordon · .* \| Cannot be cleared on evidence/.test(l)),
  'measure: the Field map offers measure tools in place of the job-drawing tools': imp.measure?.tools.line && !imp.measure.tools.marker && !imp.measure.tools.rect && imp.measure.tools.title === 'Measure a distance',
  'measure: no edit tool, and the two measure tools carry their own icons': imp.measure?.tools.edit === false && imp.measure.tools.ownIcons === true,
  'measure: a 3-4-5 line reads 500 m on the grid, labelled on the map': Math.abs((imp.measure?.got?.lengthM ?? 0) - 500) < 6 && /^(49\d|50\d) m$/.test(imp.measure?.label ?? ''),
  'measure: the eraser removes a measurement from a click 6 px beside its line': imp.measure?.erasedNear === true,
  'measure: the × on a measurement label removes it': imp.measure?.closedByX === true,
  'draw: a point drawn on a work item is a dot, with no marker image': points.dots >= 1 && points.images === 0,
  'import: the form is a dialog, closed until asked for and closed again once the register is read': imp.dialog.hiddenAtStart && imp.dialog.closedAfterRead,
  'search: finds a mapped asset by name and a job by its key': imp.searchHits >= 1 && /Ridge Water Tank/.test(imp.searchedFor ?? '') && /^LOCAL-3 /.test(imp.jobSearch ?? ''),
  'info tool: the job entry\'s button opens the job card and it stays open': imp.infoJob?.buttons > 0 && imp.infoJob.cardKept === true,
  'info tool: a layer from a public source links its terms of use': /Terms of use/.test(imp.info?.text ?? ''),
  'info tool: a click opens a dialog listing what is at that point, and Escape closes it': imp.info?.open && imp.info.titles?.length > 0 && /Rule/.test(imp.info.text) && imp.infoClosed,
  'search: finds a street by name, with its suburb': /Patey Street/.test(imp.streetHit) && /Street · Campbell/.test(imp.streetHit) && imp.streetView?.found === 'Patey Street' && imp.streetView.places > 5000,
  'import: no console errors on the project page, and no failed tiles': imp.errors.length === 0 && (NO_TILES || imp.tileErrors === 0),
  'import: no broken images on the map': NO_TILES || imp.brokenImages === 0,
};
Object.assign(checks, {
  'wheel: a plain wheel over the map scrolls the page, is not prevented and does not zoom': wheel.plain?.zoom === wheel.zoom0 && wheel.plain.prevented === 0 && wheel.scrollable && wheel.plain.scrollY > 0,
  'wheel: the map says "Use Ctrl + scroll to zoom the map" for a moment': wheel.plain?.hint?.on === true && wheel.plain.hint.text === 'Use Ctrl + scroll to zoom the map' && wheel.hintGone === true,
  'wheel: Ctrl + wheel zooms the map': wheel.ctrl?.zoom > wheel.zoom0 && wheel.ctrl.prevented > 0,
  'wheel: an enlarged map zooms with a plain wheel': wheel.big?.after > wheel.big?.before,
  'jobs and photos tables: no scroll box inside the page; the tables grow with it': imp.jobsScroll?.maxHeight === 'none' && imp.jobsScroll.inner <= 1 && imp.jobsScroll.height > 420 && imp.photo?.table?.maxHeight === 'none',
  'field view (phone): search is 44 px tall with 16 px text, the ruler is 44 px, and neither covers another button': field.tools?.height >= 44 && field.tools.font === '16px' && field.tools.hits.length === 0 && field.tools.ruler.w >= 44 && field.tools.ruler.h >= 44,
  'field view (desktop): search and the measure tools on the work item panel and the Field map, no drawing tools, and the "Field view" strip': ['panel', 'project'].every((n) => fieldDesk[n]?.field && fieldDesk[n].search && fieldDesk[n].hits >= 1
    && fieldDesk[n].ruler === 'Measure a distance' && fieldDesk[n].area && !fieldDesk[n].draw && fieldDesk[n].here === 'Field view, for a crew on a phone'),
});
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✔' : '✖'} ${name}`);
stopServer();
if (failed.length) {
  console.error(`\n${failed.length} UI check(s) failed. Screenshots: ${shot}`);
  process.exit(1);
}
