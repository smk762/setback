# SetBack

**Know the ground before you send the crew.**

SetBack is an Atlassian Forge app for Jira. It puts field jobs on a map, checks each one against hazard, heritage
and environmental layers, and holds dispatch until the check is clear. It is an entry in Codegeist 2026 (Apps for
Specialized Industries). The demo is a scenario exercise: recovery works in Canberra, ACT, after a fictional
bushfire.

Public page, with support and privacy: [dragonhound.dev/setback](https://dragonhound.dev/setback/)
([support](https://dragonhound.dev/setback/contact/), [privacy](https://dragonhound.dev/setback/privacy/)).

## What it does

- **Location & constraints**, a panel on every work item. Draw the job's area, line or point. SetBack checks it
  against the constraint layers and lists each finding with the layer, the feature and the measured distance,
  overlap area or length inside.
- **Dispatch gate.** The workflow validator "Constraint check cleared" holds a job while it has no location, has a
  blocking finding, or waits for a work item (an "is blocked by" link) that isn't done. Links that form a loop are
  reported, never enforced.
- **Evidence gate.** The workflow validator "Field evidence attached" holds a job until it has an "After works"
  field photo whose picture is still attached.
- **Field photos.** A crew adds a geotagged photo from a phone, and SetBack places it on the map from the photo's
  own GPS tag. A block from a layer marked clearable (in the demo, the tree fall hazard zones) can be cleared by a
  person on a field photo of the kind the layer names; the clearance records who, when and which photo, and can be
  withdrawn. Heritage consult areas and cordons are never clearable.
- **Field map**, a project page. Import a risk register (CSV) as work items, see every job on one map with its
  verdict, re-check every job when the layers change, and export the jobs (or the field photos) as GeoJSON for
  GIS software.
- **Map data and layer styles.** A Jira administrator adds layers from a catalogue of public ACT datasets or from a
  GeoJSON file, and sets each layer's colours for the site in the Field map's legend, where everyone else ticks
  layers and job statuses on and off.
- **Field constraints agent** for Rovo, with the same tools over MCP. It answers why a job is held, what would clear
  it, and what can be dispatched next, quoting the app's findings.

Not built yet: a clash check between crews exists in the geometry engine (`findClashes`) but is not wired to any
screen or tool, and there is no weather check.

## Forge modules

From [`app/manifest.yml`](app/manifest.yml):

| Module | Key | What it is |
|---|---|---|
| `jira:issuePanel` | `geo-issue-panel` | Location & constraints panel (Custom UI) |
| `jira:projectPage` | `geo-project-map` | Field map page (Custom UI) |
| `jira:workflowValidator` | `geo-dispatch-gate`, `geo-evidence-gate` | Constraint check cleared; Field evidence attached |
| `jira:entityProperty` | `geo-job-property`, `geo-register-property` | JQL fields: `geoStatus`, `geoBlocks`, `geoWarnings`, `geoCheckedAt`, `geoRisk`, `geoRegisterRef`, `geoPriority` |
| `rovo:agent` | `geo-agent` | Field constraints agent |
| `rovo:mcp` | `geo-mcp` | The same four tools over MCP |
| `action` | `project-list`, `job-findings`, `flagged-jobs`, `dispatch-next` | The agent's and MCP server's tools |
| `scheduledTrigger` | `report-personal-data` | Weekly personal-data report to Atlassian |

The app has no servers of its own and keeps its data in the Jira site (entity properties and Forge storage). Its
only outbound fetch is to the ACTmapi feature services, when an administrator adds a catalogue layer.

## How detection works

- **Deterministic.** Findings come from a geometry engine (Turf predicates and a Flatbush spatial index) in
  [`app/src/geo/checks.js`](app/src/geo/checks.js). No language model decides a finding; Rovo and MCP only explain
  and query.
- **Measured on a grid.** Geometry is stored as GeoJSON longitude/latitude, labelled GDA2020 (EPSG:7844). Every
  reported distance, area and length is measured on the MGA2020 grid of the zone under the job's centre
  ([`crs.js`](app/src/geo/crs.js), [`planar.js`](app/src/geo/planar.js)). Web Mercator is for display only.
- **Cited.** Every finding names the layer, the feature and the measurement: a distance, an overlap area or a
  length inside.
- **Stale results are re-checked.** A saved job keeps its last findings; the dispatch gate checks the saved shape
  against the layers as they are at the transition.

## Heritage data

People cannot plan around what is not on their map, so nothing protective is dropped, and nothing restricted is
exposed.

- Historic places from the ACT Heritage Register are an ordinary named layer.
- The register publishes Aboriginal places and objects generalised to land blocks. SetBack dissolves those blocks
  into one consult area with no names, ids or attributes. It is shown on the map, and a job that meets it gets
  advice to consult before ground disturbance, with no site name and no measurement.
- Precise site data, if an agency supplies it, goes in a layer flagged restricted: it is checked on the server and
  never sent to a browser.

## Use it from your own AI agent

A Jira administrator turns on SetBack's tools in Atlassian Administration: **Apps → Sites → *your site* →
Connected apps → SetBack → Details**, then under **Tools** at the bottom, **Enable tools** beside "Expose tools to
MCP-compatible apps". Any MCP client can then connect to:

```
https://mcp.atlassian.com/forge/d2eea4a6-20d8-4618-a09b-01afe62ddd85
```

and sign in with an Atlassian account. The skill file [`skills/setback/SKILL.md`](skills/setback/SKILL.md) tells an
agent how to use the tools and how to report their findings.

## Build and test

Needs Node 24.22.1 or a later 24.x and the Forge CLI. Run from `app/`:

```bash
npm ci && npm ci --prefix static/map
npm test                       # unit tests (node --test)
npm run build:ui               # licence notices, then build the Custom UI into static/map/dist
npx playwright install chromium
npm run test:ui -- --no-tiles  # UI check under a Forge-like CSP (after build:ui)
npm run check:size             # Custom UI resource size check
forge lint
forge deploy -e development
```

The basemap and relief tiles are not in the repository; rebuild them with `tools/fetch-tiles.sh`. Without them the
UI check runs with `--no-tiles`, as CI does ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

## Layout

```
app/manifest.yml        Forge modules and permissions
app/src/index.js        resolvers, workflow validators and Rovo actions
app/src/geo/            geometry engine, CRS, gates, sequence, clearance, photos, layers and catalogue
app/src/import/         risk register import
app/static/map/         Custom UI (Vite, Leaflet, geoman, PMTiles)
app/demo/               synthetic register, sample photo layer and geotagged JPEG
app/test/               unit tests
app/tools/              build, notices, UI check and data tools
skills/setback/         skill file for MCP clients
```

## Data and licences

- Code: [MIT](LICENSE).
- Data sources, licences and attribution: [`DATA.md`](DATA.md). The map shows each credit.
  - Basemap and place names © OpenStreetMap contributors · Protomaps (ODbL).
  - ACT layers shipped with the app: "ACTGOV Heritage Register from ACTmapi ©Australian Capital Territory" and
    "ACTGOV Access Restrictions from ACTmapi ©Australian Capital Territory" (CC BY 4.0). Catalogue datasets are
    credited the same way when an administrator adds them. Used without any endorsement by the ACT Government.
  - Relief: argus-atlas, produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space
    GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
  - The exercise layers, register and photos are synthetic. The bushfire in the demo is fictional.
- Third-party packages: `npm run notices` checks every production dependency's licence and writes
  `THIRD-PARTY-NOTICES.txt`, which ships in the Custom UI.
