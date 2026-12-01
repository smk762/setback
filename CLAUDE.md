# Codegeist 2026: spatial checks for field work in Jira

An Atlassian Forge app for Jira. Work items get real geometry and a time window; the app flags jobs that enter
hazard or protected zones, sit inside a setback, or clash with other crews, and gates dispatch on a cleared check.
The demo is a scenario exercise: recovery works after a fictional bushfire.

- **Plan and decisions:** `PLAN.md` (local, untracked). Read it before starting work; it is the source of truth for scope,
  schedule, findings F1–F6, CRS rules, the interoperability roadmap and cut lines.
- **Personal constraints:** `CLAUDE.local.md` (local, untracked). Follow it for anything public-facing.
- **Data sources and licences:** `DATA.md`. Add a row before shipping or importing any new layer.

## Layout

```
app/                      Forge app (manifest.yml, package.json, .env)
  src/index.js            resolver: getLayers, checkGeometry, getJob, saveJob
  src/geo/checks.js       geometry engine (turf + flatbush); pure, unit-tested
  src/geo/sample-layers.js synthetic layers for the spike (to be replaced)
  static/map/             Custom UI (Vite): Leaflet + geoman + pmtiles + protomaps-leaflet
    public/tiles/         bundled PMTiles (gitignored; rebuild with tools/fetch-tiles.sh)
  test/                   node --test unit tests
  tools/spike-ui.mjs      Playwright check under a Forge-like CSP
tools/fetch-tiles.sh      rebuild basemap and relief tiles
```

## Commands (run from `app/`)

```bash
npm test                                   # unit tests (node --test test/*.test.js)
npm run build:ui                           # build the Custom UI into static/map/dist
set -a && . ./.env && set +a               # load FORGE_EMAIL / FORGE_API_TOKEN; never print them
forge lint
forge deploy -e development --non-interactive
forge install --site dragonhound.atlassian.net --product jira -e development --non-interactive  # only after scope changes (add --upgrade)
forge logs -e development --since 30m      # first stop when the UI shows nothing
```

Local UI check (same CSP Forge applies):

```bash
cd static/map && (npx vite preview --port 4173 --strictPort > /tmp/preview.log 2>&1 &)
cd ../.. && node tools/spike-ui.mjs http://localhost:4173/ /tmp/spike.png
pkill -f 'vite preview --port 4173'
```

- Dev site: dragonhound.atlassian.net, project `FIELD`, test work item `FIELD-1`. The panel is "Location & constraints";
  the project page is "Field map".
- Deploy freely to `development`. Never deploy to `production` or run `forge install` on another site without asking.
- The agent cannot drive the Jira UI. Ask the user for a screenshot of the panel to verify UI changes in real Jira;
  the status line under the findings reports the engine, tile loads and CSP violations.
- Forge CLI is 14.2.0 (npm min-release-age held back 16.x; keytar is blocked, so credentials come from `.env`).
  Upgrade if `rovo:mcp` or another module needs it.

## Forge gotchas already hit

- `@forge/resolver` is CommonJS. Under ESM bundling, import it as a namespace and unwrap `.default`
  (see `src/index.js`); a plain default import throws "is not a constructor" at startup.
- `@forge/bridge` throws on import outside Atlassian products. Import it dynamically only when
  `window.__bridge?.callBridge` exists; local runs use the engine directly.
- The Custom UI CSP blocks external URLs. Tiles are bundled in the resource and read with range requests from
  Forge's CDN (verified working). Keep the resource well under 100 MB.
- Forge sizes the iframe to its content: use fixed px heights, never `vh`. Leaflet needs `invalidateSize()` on resize
  (a ResizeObserver is in place).
- A resolver failure must not stop the draw tools from loading; keep UI setup independent of resolver calls.
- Right-click on the map cancels a part-drawn shape and leaves edit or removal mode; the browser menu is suppressed.

## Conventions

- **Detection is deterministic:** no LLM in the checks. Every finding cites the layer, the feature and the measured
  distance, overlap area or length. Rovo and MCP only explain and query.
- **Trust boundaries:** the issue key always comes from the resolver `context`, never from the payload.
- **Geometry:** stored as GeoJSON longitude/latitude, labelled GDA2020 (EPSG:7844). Web Mercator is display only.
  Measurement moves to the project's MGA2020 zone via `proj4` (see PLAN.md "Datums, CRS and accuracy").
- **Tests:** geometry checks are tested against hand-computed values in metres. Add a test with every new check.
- **Commits:** only when the user asks. End messages with the attribution line the harness provides.
- **Writing:** user-facing copy and docs use plain, precise language; facts and numbers must be exact.
