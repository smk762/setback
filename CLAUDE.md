# Codegeist 2026: spatial checks for field work in Jira

The app is named **SetBack** (decided by the user on 2026-12-02), with the line "Know the ground before you send the crew." (changed by the user on 2026-12-18; was "Checks before a crew is sent.") The
Rovo agent keeps the name "Field constraints". The panel is "Location & constraints" and the project page "Field map".
The registered Forge app name is changed in Atlassian's developer console, not in this repo.

An Atlassian Forge app for Jira. Work items get real geometry and a time window; the app flags jobs that enter
hazard or protected zones or sit inside a setback, and gates dispatch on a cleared check. A clash check between
crews exists in `src/geo/checks.js` (`findClashes`) but no resolver calls it yet: do not describe it as shipped.
The demo is a scenario exercise: recovery works after a fictional bushfire.

- **Plan and decisions:** `PLAN.md` (local, untracked). Read it before starting work; it is the source of truth for scope,
  schedule, findings F1–F6, CRS rules, the interoperability roadmap and cut lines.
- **Local notes:** `CLAUDE.local.md` (local, untracked): the dev and demo site names and the rules for public-facing
  work. Follow it for anything public-facing.
- **Data sources and licences:** `DATA.md`. Add a row before shipping or importing any new layer.

## Contest rules (Codegeist 2026)

The official rules are at https://codegeist2026.devpost.com/rules; a dated local copy is `research/codegeist-rules.md`
(untracked). The rules can change at any time: re-save the page and diff it before submitting. Check every change
against this list, and raise a conflict with the user instead of working around it.

- **Forge app with a manifest and at least one module,** integrating Jira and Rovo. Keep `rovo:agent` and `rovo:mcp`
  in the manifest: the Best Agents and Atlassian MCP bonus entries depend on them.
- **It must install from an installation link and work in a judge's own site,** exactly as the video and description
  show. Nothing may depend on the dev site, on data seeded by hand, or on Rovo being present; anything a judge must
  configure (adding the workflow validator, enabling MCP, loading sample layers) goes in the judge instructions.
  Never show or describe a feature that isn't in the deployed build.
- **Third-party code, APIs and data need a licence that covers this use.** Add the `DATA.md` row before a layer or
  API goes in, and show its attribution in the app. A new npm dependency must pass `npm run notices`, which fails
  on a licence that hasn't been checked and writes the bundled `THIRD-PARTY-NOTICES.txt`.
- **Original work, solely owned by the entrant.** Don't copy code, icons, fonts, text or imagery from a source that
  doesn't permit it. No assets from Atlassian or Devpost beyond what their developer terms allow.
- **Video and write-up:** under 5 minutes, public on YouTube, in English, showing the app working. No third-party
  trademarks, music or other copyrighted material without permission; real documents are never shown, only our
  synthetic ones.
- **Submission needs:** installation link, judge instructions, text description, how the app meets the technology
  requirement, the category (Apps for Specialized Industries) and a write-up for each bonus prize selected.
- **Deadline:** 22 Dec 2026 12:00 Pacific Time. Nothing in the submission can change after it.

## Layout

```
app/                      Forge app (manifest.yml, package.json, .env)
  src/index.js            resolvers, grouped by screen: the work item panel (layers, check, save, clearance), field
                          photos, Map data and layer styles, the project page (register import, job list); plus the
                          two workflow validators and the Rovo actions
  src/jql-reserved.js     JQL reserved words that must not be used as keys or names (see Conventions)
  src/import/create.js    builds the Jira work items for a register import; pure, unit-tested
  src/geo/checks.js       geometry engine (turf predicates + flatbush index); pure, unit-tested
  src/geo/crs.js          measurement grid: MGA2020 zone from the job's centre, via proj4
  src/geo/planar.js       plane measures on grid coordinates: area, separation, length inside
  src/geo/measure.js      the Field map's measure tool: length, area and perimeter on the grid; pure, unit-tested
  src/geo/job-record.js   job validation and the geo-job entity property value
  src/geo/gate.js         decisions for the two workflow validators: the dispatch gate and crew evidence
  src/geo/sequence.js     work items a job waits for ("is blocked by" links): the hold, and loops; pure, unit-tested
  src/geo/dispatch.js     the agent's dispatch answer, what can be dispatched next, and the "To dispatch" checklist of
                          the panel and job card (one line per hold with its way out); pure, unit-tested
  src/geo/clearance.js    clearing a block on evidence: which findings, what is recorded; pure, unit-tested
  src/geo/export.js       the Jobs tab's "Export GeoJSON": one feature per part of each job, flat attributes; pure, unit-tested
  src/geo/photos.js       field photos: record validation, EXIF position reader, the photo layer; pure, unit-tested
  src/geo/personal-data.js  account ids the app keeps: the weekly report to Atlassian, erasing closed accounts; pure, unit-tested
  src/geo/site-layers.js  layers an administrator adds: validation and storage pieces; pure, unit-tested
  src/geo/sources/        catalogue.js (public datasets an admin can add; each needs a DATA.md row) and arcgis.js
  src/geo/layers/         demo constraint layers: act-*.js (generated from ACTmapi), exercise.js (synthetic)
  src/import/register.js  risk register (RRAT) import core: CSV → proposed work items; pure, unit-tested
  demo/exercise-damage-photos.geojson  sample photo-point layer for Map data upload (tools/make-sample-photos.mjs)
  demo/damage-photos/     its pictures: generated with FLUX.1 [schnell] through argus-darkroom, labelled; provenance.json
                          (tools/generate-damage-photos.mjs, DARKROOM_URL)
  demo/exercise-photo-tree.jpg  our own tree photo with an exercise GPS tag on the western track, for "Add photo"
                          (tools/make-field-photo.mjs: strips the camera's metadata, labels it, writes the tag)
  demo/exercise-register.csv  synthetic 13-row register for the exercise (format of public RRAT registers)
  static/map/             Custom UI (Vite): Leaflet + geoman + pmtiles + protomaps-leaflet
    public/tiles/         bundled PMTiles (gitignored; rebuild with tools/fetch-tiles.sh)
  test/                   node --test unit tests
  tools/spike-ui.mjs      Playwright UI check under a Forge-like CSP (npm run test:ui)
  tools/check-bundle.mjs  Custom UI resource size check
  tools/build-places.mjs  rebuild static/map/public/places.json (search names) from the basemap tiles
  tools/third-party-notices.mjs  licence check and THIRD-PARTY-NOTICES.txt (npm run notices)
  tools/make-sample-photos.mjs   rebuild the sample photo layer in demo/
  tools/make-field-photo.mjs     turn one of our own photos into an exercise field photo (uses exif-segment.mjs)
  tools/fetch-act-layers.mjs  regenerate src/geo/layers/act-*.js from the ACT Government services
tools/fetch-tiles.sh      rebuild basemap and relief tiles
tools/opsec-scan.sh       pre-commit scan for text that must not be published (tools/hooks/)
.github/workflows/ci.yml  CI: tests, build, size and UI checks
```

## Commands (run from `app/`)

```bash
npm test                                   # unit tests (node --test test/*.test.js)
npm run build:ui                           # licence notices, then build the Custom UI into static/map/dist
set -a && . ./.env && set +a               # load FORGE_EMAIL / FORGE_API_TOKEN; never print them
forge lint
npm run deploy:dev                         # build, check the bundle has the basemap tiles, deploy to development
forge install --site <dev site> --product jira -e development --non-interactive  # only after scope changes (add --upgrade)
forge logs -e development --since 30m      # first stop when the UI shows nothing
```

UI check (same CSP Forge applies; exits 1 on any regression; needs `npm run build:ui` first):

```bash
npm run test:ui                  # full check with tiles (panel, then the project page import at ?view=project)
npm run test:ui -- --no-tiles    # what CI runs (tiles are gitignored); screenshots end in -no-tiles.png
npm run check:size               # Custom UI resource size against the 80 MB budget
```

- CI (`.github/workflows/ci.yml`) runs unit tests, the UI build, the size check and the UI check on every push to
  `dev`. It does not deploy and has no Atlassian credentials, so `forge lint` and `forge deploy` stay local.
- Opsec hooks: run `git config core.hooksPath tools/hooks` once per clone. `tools/opsec-scan.sh` then blocks commits
  whose added lines or message match the untracked `.opsec-patterns` list. Never print or commit that list.
- Dev site (named in `CLAUDE.local.md`): project `WORKS`, test work item `WORKS-1`. The panel is "Location & constraints";
  the project page is "Field map".
- Deploy freely to `development`. Never deploy to `production` or run `forge install` on another site without asking.
- The agent cannot drive the Jira UI. Ask the user for a screenshot of the panel to verify UI changes in real Jira;
  the status line under the findings reports the engine, tile loads and CSP violations.
- Forge CLI is 16.0.0 and needs Node ^24.22.1 (nvm default is 24.23.0). Credentials come from `.env` (keytar is blocked).
- Rovo site: the free dev site has no Rovo. The demo site from `forge site provision` (name and
  expiry in `CLAUDE.local.md`) has its own `WORKS` project and `WORKS-1`. Test the agent, MCP
  tools and anything Rovo there; after a deploy it runs the same development build. Re-run
  `forge install --demo-site --product jira -e development --non-interactive --upgrade` only after scope changes.

## Forge gotchas already hit

- `@forge/resolver` is CommonJS. Under ESM bundling, import it as a namespace and unwrap `.default`
  (see `src/index.js`); a plain default import throws "is not a constructor" at startup.
- `@forge/bridge` throws on import outside Atlassian products. Import it dynamically only when
  `window.__bridge?.callBridge` exists; local runs use the engine directly.
- The Custom UI CSP blocks external URLs. Tiles are bundled in the resource and read with range requests from
  Forge's CDN (verified working). Keep the resource well under 100 MB.
- The Custom UI frame is given camera, clipboard-write, display-capture, fullscreen and microphone, and its sandbox
  allows downloads. It is **not** given geolocation, so `navigator.geolocation` always fails inside Jira (confirmed on
  a phone, 2 Dec 2026; see the Forge "Custom UI iframe" page). Do not build on the device's position.
- Forge sizes the iframe to its content: use fixed px heights, never `vh`. Leaflet needs `invalidateSize()` on resize
  (a ResizeObserver is in place).
- A resolver failure must not stop the draw tools from loading; keep UI setup independent of resolver calls.
- Right-click on the map cancels a part-drawn shape and leaves edit or removal mode; the browser menu is suppressed.

## Conventions

- **Detection is deterministic:** no LLM in the checks. Every finding cites the layer, the feature and the measured
  distance, overlap area or length. Rovo and MCP only explain and query.
- **Clearing a block:** a finding is never edited or deleted. A block from a layer marked `clearable` (only the
  "Tree fall hazard" zones of fire-damaged trees in the demo) can be cleared by a person on a field photo from that work item, of the kind the layer names (`clearKind`: an "Assessment" photo for the tree fall zones; #42, 13 Dec 2026); the
  clearance records who, when and which photo, is signed by a comment on the work item, and can be withdrawn. It is
  dropped when the job's shape changes. Consult areas, heritage and cordons are never clearable.
- **Stale results:** a saved job keeps the findings from its last check. The dispatch gate checks the saved shape
  against the layers as they are at the transition. "Re-check jobs" on the Field map does the same for every job
  in the project and runs by itself after Map data changes; a clearance stays with a finding that is still there.
- **Workflow (the flow we demonstrate; set by the user on 2026-12-03):** Unassigned → Dispatched ("Crew
  dispatched") → Evidence ("Crew evidence provided") → Confirmed ("Office confirms completed"), each transition from
  its one source status, plus any status → Unassigned. Statuses and transitions are made by hand in Jira's workflow
  editor; the app supplies two validators and the judge instructions must say where each goes.
  - "Constraint check cleared" goes on "Crew dispatched" only. It is a dispatch check: never put it on later
    transitions, where a layer added after dispatch would hold finished work.
  - "Field evidence attached" goes on "Crew evidence provided". It holds until the work item has a field photo of
    kind "After works" whose picture is still attached (`evidenceDecision` in `src/geo/gate.js`).
  - Confirmed must be in Jira's Done category: the sequence hold reads the category, not the status name.
- **Sequence:** after the place is clear, the dispatch gate also holds a job while a work item it waits for (Jira's
  "is blocked by" link) is not done. A link that is part of a loop is reported on the panel and by the agent and is
  never enforced, so the enforced links always leave an order of work. (Set by the user on 2026-12-03.)
- **Trust boundaries:** the issue key always comes from the resolver `context`, never from the payload.
- **Geometry:** stored as GeoJSON longitude/latitude, labelled GDA2020 (EPSG:7844). Web Mercator is display only.
  Every measure is taken on the MGA2020 grid of the zone under the job's centre (`crs.js`, `planar.js`); never call
  turf's `distance`, `area`, `length` or `buffer` for a reported value. See PLAN.md "Datums, CRS and accuracy".
- **Never use JQL reserved words** as a project key, search alias, entity property key or custom field name. The
  list is `app/src/jql-reserved.js` (195 words, including `field`, `start`, `date`, `user`, `view`, `order`, `set`,
  `size`, `file`, `index`, `resource`, `group`, `number`, `string`, `object`). The first demo project was keyed
  `FIELD`, and `project = FIELD` is a JQL syntax error unless quoted. A test checks the manifest and the project key;
  quote keys in any JQL the app builds.
- **Demo region:** Canberra, ACT. Working area W,S,E,N = 149.12,-35.31,149.23,-35.20 (Mount Ainslie and Mount
  Majura); the basemap covers 149.00,-35.42,149.32,-35.14 and the map is bounded to it. The fire is fictional.
  Synthetic layers and features are named as an operations map would name them, without an "Exercise" prefix (user,
  12 Dec 2026); each carries `exercise: true` and the credit "Exercise data: not a real event", which leads the map's
  credit line. The register, sample photos and their files keep "exercise" in their names.
- **Demo arena (user, 12 Dec 2026):** the map reads clean. Legend sections: Jobs, Access restrictions (hotspot cordon,
  tree fall hazard, unstable ground, unexploded ordnance, restricted tracks), Layers (Historic heritage, Cultural heritage, point Assets, Field
  photos, then burnt area and regrowth monitoring, which start off), and Loaded data for what an administrator adds.
  Heritage is two entries (user, 13 Dec 2026): Historic heritage (the register's historic places) and Cultural heritage (the consult area), in one colour. Relief stays on and is not in the legend. No
  bushfire prone area. Assets on the map are points (gates, signs, bridges, toilets, water points); the tracks and
  fences a register row is placed on are import shapes only. Legend and Layer styles are one tab, and the Field map
  opens on it (user, 18 Dec 2026): a table with a row per entry (tick box, swatch, name; job statuses show their
  count in brackets, as "Blocked (5)"), and for a Jira administrator the layer rows carry the style controls, set at
  desktop width. On the work item panel the legend starts folded. "Load the exercise" creates
  its work items in one click with no review (user, 13 Dec 2026); a register file still goes through the review.
  "Clear exercise data" in the Jobs tab deletes, as the user, only the work items carrying the exercise register's
  label (`EXERCISE_LABEL` in `src/import/create.js`, tested against the CSV) and their photo records. The bundled register has 13
  rows; the 27-row original is `app/test/fixtures/register-27.csv` for the tests.
- **Heritage data:** people cannot plan around what is not on their map, so nothing protective is silently dropped.
  - Historic places are an ordinary named layer.
  - The register's Aboriginal places and objects are published generalised to land blocks. They are dissolved into
    one attribute-free **consult** area (`consult: true`): shown on the map, and a job that meets it gets yes/no
    advice with no site name and no measurement. Never add attributes to it.
  - Precise site data, if an agency supplies it, goes in a layer flagged `restricted`: checked on the server, never
    sent to a browser (`publicLayers` excludes it; `npm run check:size` fails if one reaches the UI bundle).
  - Publicly visible places such as communities and occupied land are ordinary visible layers with a
    "contact before entry" rule.
- **Theme:** the Custom UI follows Jira's light or dark theme (`view.theme.enable()`; colours are variables in
  `style.css`, and `?theme=dark` shows the dark set locally). Screenshots for the docs and the video are taken in the
  dark theme. The map tiles keep their own colours. (User, 13 Dec 2026.)
- **Two devices:** field screens (adding a photo, looking at a job on the map) are designed for a phone first: one
  column, touch targets of at least 44 px, 16 px text in fields. Office screens (register import, tables, Map data,
  layer styles in the legend) are designed for a desktop. Every screen must still work on the other. The UI check has a phone run.
  (Set by the user on 2026-12-02.)
- **Shipped means wired:** a feature is described as shipped (in the description, write-up, video, agent prompt or
  these docs) only once a resolver or a UI path calls it in the deployed build. Code that exists but is not called,
  such as `findClashes`, is "not wired yet". (Set by the user on 2026-12-03.)
- **Tests:** geometry checks are tested against hand-computed values in metres. Add a test with every new check.
- **Commits:** only when the user asks. End messages with the attribution line the harness provides.
- **Writing:** user-facing copy and docs use plain, precise language; facts and numbers must be exact.
