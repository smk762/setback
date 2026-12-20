# Data sources and attribution

Every layer the app ships or imports is listed here with its licence and required attribution.
Public government portals come first (data.gov.au and the state and territory portals); OpenStreetMap only fills gaps.

| Layer | Source | Licence | Attribution | Status |
|---|---|---|---|---|
| Basemap (vector) | Protomaps daily build of OpenStreetMap | ODbL | © OpenStreetMap contributors · Protomaps | in use |
| Search names (streets, suburbs, places) | The same basemap extract, read by `app/tools/build-places.mjs` into `places.json` | ODbL | © OpenStreetMap contributors · Protomaps (the map's credit line) | in use |
| Exercise asset damage photos (sample layer for upload: `app/demo/exercise-damage-photos.geojson`) | Images generated for this entry with FLUX.1 [schnell] through argus-darkroom (`app/tools/generate-damage-photos.mjs`; prompt, seed and record id of each in `app/demo/damage-photos/provenance.json`), embedded by `app/tools/make-sample-photos.mjs` and placed on the fictional exercise assets. No real place or event | Model: Apache-2.0 (Black Forest Labs, FLUX.1 [schnell]), which places no restriction on outputs; the images are our own | Labelled "EXERCISE PHOTO · generated image, not a real event" in each image | sample |
| Exercise field photo for "Add photo" (`app/demo/exercise-photo-tree.jpg`) | The entrant's own photograph of an unburnt tree, redrawn by `app/tools/make-field-photo.mjs`: every camera metadata block removed, then an exercise GPS tag on the western track written | Own work | Labelled "EXERCISE PHOTO · not a real event" in the image | sample |
| ACTGOV Tree Register (catalogue: fetched on request by an administrator for their map area) | ACTmapi `ACTGOV_Tree_Register_public_view` | CC BY 4.0 | ACTGOV Tree Register from ACTmapi ©Australian Capital Territory | in catalogue |
| ACTGOV Potential Threatened Woodland (catalogue: fetched on request by an administrator for their map area) | ACTmapi `ACTGOV_Woodland_Threatened` | CC BY 4.0 | ACTGOV Potential Threatened Woodland from ACTmapi ©Australian Capital Territory | in catalogue |
| ACTGOV Grasslands (catalogue: fetched on request by an administrator for their map area) | ACTmapi `ACTGOV_Grasslands` | CC BY 4.0 | ACTGOV Grasslands from ACTmapi ©Australian Capital Territory | in catalogue |
| ACTGOV WATER BODY LINE (catalogue: fetched on request by an administrator for their map area) | ACTmapi `ACTGOV_WATER_BODY_LINE` | CC BY 4.0 | ACTGOV WATER BODY LINE from ACTmapi ©Australian Capital Territory | in catalogue |
| ACTGOV Gate Assets (catalogue: fetched on request by an administrator for their map area) | ACTmapi `ACTGOV_Gate_Assets` | CC BY 4.0 | ACTGOV Gate Assets from ACTmapi ©Australian Capital Territory | in catalogue |
| Relief overlay | argus-atlas, derived from Copernicus GLO-30 DEM | Copernicus DEM licence (free; GLO-30 may be distributed to the public, adapted or not) | Relief: argus-atlas, produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved | in use |
| Weather forecast | Open-Meteo | Data: CC BY 4.0. Free API tier: non-commercial use only, under 10,000 calls a day | "Weather data by Open-Meteo.com", as a link to https://open-meteo.com/ next to wherever the data is shown | deferred (not in the app; revisit at polish) |
| ACTGOV Heritage Register | ACTmapi via data.gov.au | CC BY 4.0 (ACT) | ACTGOV Heritage Register from ACTmapi ©Australian Capital Territory | in use |
| ACTGOV Access Restrictions | ACTmapi via data.gov.au | CC BY 4.0 (ACT) | ACTGOV Access Restrictions from ACTmapi ©Australian Capital Territory | in use |
| Bushfire Prone Area Overview 2026 | ACTmapi via data.gov.au | CC BY 4.0 (ACT) | Bushfire Prone Area Overview 2026 from ACTmapi ©Australian Capital Territory | removed from the demo map 12 Dec 2026 |
| ACTGOV Vegetation Map 2026 | ACTmapi via data.gov.au | CC BY 4.0 (ACT) | ACTGOV Vegetation Map 2026 from ACTmapi ©Australian Capital Territory | candidate |
| ACTGOV Tree Assets | ACTmapi via data.gov.au | CC BY 4.0 (ACT) | ACTGOV Tree Assets from ACTmapi ©Australian Capital Territory | candidate |
| ACTGOV RFMP layers (Helipads, Trail Upgrades, Fuel Break Upgrades, Fuel Management, Proposed Aboriginal Fire Management Zone) | ACTmapi via data.gov.au | **Not confirmed.** data.gov.au lists "Other" and the ArcGIS item records are not publicly readable | n/a | **do not use** unless the ACT Government confirms the licence in writing |
| Exercise layers (burnt area, hotspot cordon, tree fall hazard, unstable ground, unexploded ordnance, regrowth plots, point assets) | Synthetic, made for the scenario exercise | — | Credited in the app as "Exercise data: not a real event"; names read as on an operations map, without an "Exercise" prefix (user, 12 Dec 2026) | in use |
| Open-source packages (Leaflet, leaflet-geoman, Turf, Flatbush, PMTiles, protomaps-leaflet and their dependencies) | npm | MIT, BSD, ISC, Apache-2.0 and similar | Licence texts in `THIRD-PARTY-NOTICES.txt`, generated by `npm run notices` and shipped with the app | in use |

## Licence checks (1 Dec 2026, issue #1)

- **Copernicus GLO-30.** The Copernicus Data Space page for COP-DEM says GLO-30 and GLO-90 are "available worldwide
  with a free license" and gives the notice to use when adapted GLO-30 data goes to the public. The relief overlay
  is adapted data, so the map shows that notice verbatim. Use the same wording in the video and write-up credits.
  Source: https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM
- **Open-Meteo.** The terms (https://open-meteo.com/en/terms) give "private or non-profit websites or apps that do
  not have subscriptions or advertising" as non-commercial, and "commercial products or promotional activities" and
  apps with subscriptions or advertisements as commercial. The contest entry is free, with no subscription and no
  advertising, so the free tier applies. The terms do not mention competitions or prizes. A paid Marketplace listing
  would be commercial and needs a paid Open-Meteo plan, or the weather check must use a different source.
- **ACTmapi.** Data must be acknowledged wherever it is used, in the form "<dataset name> from ACTmapi ©Australian
  Capital Territory", without suggesting the ACT Government endorses the app. The data terms also ask that shared
  material keeps a reference to the terms of use and their disclaimer: https://www.actmapi.act.gov.au/terms-and-conditions
  Show that link in the layer information for every ACT layer.

Licences shown as CC BY 4.0 (ACT) were confirmed in the public ArcGIS item records; data.gov.au lists them as "Other".

## How the layers are used

The ACT layers are fetched by `app/tools/fetch-act-layers.mjs` for the working area only (149.12,-35.31 to
149.23,-35.20), in GDA2020. The Heritage Register is used as two layers:

- **Historic places:** registered, unrestricted records, with their names.
- **Aboriginal heritage consult area:** the register publishes Aboriginal places and objects generalised to land
  blocks, without site locations. Those blocks are dissolved into one area with no names, ids or attributes. It
  is shown on the map, and a job that meets it gets advice to consult before ground disturbance, with no site
  detail and no measurement.

The relief overlay is two argus-atlas "fieldsheet" mosaics baked from Copernicus GLO-30 with OpenStreetMap water
and forest masks: a 3×3 block at native z12 (15.3 MB) and a finer layer over the working area at native z14 (5.7 MB).
