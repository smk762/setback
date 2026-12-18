---
title: SetBack
---

# SetBack

Know the ground before you send the crew. SetBack is an app for Jira that puts field jobs on a map, checks each one against hazard, heritage and environmental layers, and holds dispatch until the check is clear.

## Contents
{: .no_toc}

* TOC
{:toc}

## What it does

- **Location & constraints**, a panel on every work item. Draw the job's area, line or point. SetBack checks it against the constraint layers and lists each finding with the layer, the feature and the measured distance, overlap area or length inside.
- **Dispatch gate.** The workflow validator "Constraint check cleared" holds a job while it has no location, has a blocking finding, or waits for a work item that isn't done.
- **Evidence gate.** The workflow validator "Field evidence attached" holds a job until it has an "After works" field photo.
- **Field photos.** A crew adds a geotagged photo from a phone, and SetBack places it on the map from the photo's own GPS tag.
- **Field map**, a project page. Import a risk register as work items, see every job on one map with its verdict, and re-check every job when the layers change.
- **Field constraints agent** for Rovo, with the same tools over MCP. It answers why a job is held, what would clear it, and what can be dispatched next, quoting the app's findings.

Findings are computed by a deterministic geometry engine. No language model decides a finding.

## Requirements

- Jira Cloud. The app is installed by a Jira administrator.
- The Field constraints agent and the MCP tools need a site with Rovo. Everything else works without it.

## Use it from your own AI agent

A Jira administrator turns on SetBack's tools in Atlassian Administration: **Apps → Sites → *your site* → Connected apps → SetBack**. Any MCP client can then connect to `https://mcp.atlassian.com/forge/d2eea4a6-20d8-4618-a09b-01afe62ddd85` and sign in with an Atlassian account. The [SetBack skill](https://github.com/smk762/setback/blob/dev/skills/setback/SKILL.md) tells an agent how to use the tools and how to report their findings.

## Support

Questions, problems and feedback: [dragonhound.dev/contact](https://dragonhound.dev/contact/). See [Support](support.html) for what to include.

## Privacy

SetBack runs entirely on Atlassian's Forge platform and keeps its data in your own Jira site. It has no servers of its own. See the [Privacy policy](privacy.html).

## Data credits

- Basemap and place names © OpenStreetMap contributors · Protomaps (ODbL).
- ACT layers (CC BY 4.0), used without any endorsement by the ACT Government: "ACTGOV Heritage Register from ACTmapi ©Australian Capital Territory" (historic places and the Aboriginal heritage consult area) and "ACTGOV Access Restrictions from ACTmapi ©Australian Capital Territory" (restricted tracks). Datasets an administrator adds from the catalogue in Map data are credited the same way, for example "ACTGOV Tree Register from ACTmapi ©Australian Capital Territory".
- Relief: argus-atlas, produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
- The exercise layers, register and photos are synthetic. The bushfire in the demo is fictional.
