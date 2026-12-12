---
title: Support · SetBack
---

# Support

[← SetBack](./)

## Contents
{: .no_toc}

* TOC
{:toc}

## Contact

Use the contact form at [dragonhound.dev/contact](https://dragonhound.dev/contact/).

## What to include

- What you did, what you expected, and what happened instead.
- The status line under the findings on the Location & constraints panel. It reports the check engine, map tile loads and any blocked requests.
- Whether you were on a phone or a desktop browser.

Please don't send personal data, real site records or screenshots that show other people's names.

## Common questions

### The agent or MCP tools are missing

They need Rovo on your Jira site. The panel, the Field map and both workflow validators work without it.

### The dispatch transition is not held

The validators are added by hand in Jira's workflow editor. Add **Constraint check cleared** to the transition that dispatches a crew, and **Field evidence attached** to the transition where the crew reports the work done.

### A photo has no position

SetBack reads the position from the photo's GPS tag. If the camera did not record one, place the photo by clicking the map. Jira does not give apps the device's location.

### A name shows as "a Jira user"

Names are looked up from Jira each time they are shown. Jira gives no name when the account is closed or its profile is hidden from you.
