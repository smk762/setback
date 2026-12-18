---
title: Privacy policy · SetBack
---

# Privacy policy

[← SetBack](./)

Effective 12 December 2026.

## Contents
{: .no_toc}

* TOC
{:toc}

## Summary

SetBack is a Forge app for Jira, published by dragonhound. It runs on Atlassian's Forge platform and keeps its data in Atlassian's cloud, with the Jira site it is installed on. It has no servers, database or analytics of its own, and the publisher cannot read your data.

## What the app stores

All of this is stored in Forge app storage for your site, in Jira entity properties on your work items, or as ordinary Jira attachments and comments:

- **Jobs:** the location drawn for a work item, the findings of its last check, and a summary of the check (status, counts, check time) that Jira can search.
- **Layers and styles** that a Jira administrator adds or changes.
- **Field photos:** for each photo placed on the map, the attachment it refers to, its position, caption, kind, the time the camera recorded, the file name, when it was added, and the Atlassian account ID of the person who added it. The picture itself is a Jira attachment on the work item.
- **Clearances:** when a person clears a block on a field photo, the Atlassian account ID of that person, the time, the photo and any note. The decision is also posted as a comment on the work item, as that person.
- **Imported registers:** each row becomes an ordinary Jira work item, with its reference and risk kept in a work item property.

## Personal data

- **Account IDs.** The app stores Atlassian account IDs only to record who added a photo or cleared a block. It does not store names or email addresses. A name is looked up from Jira each time it is shown, as the person viewing, so Jira's profile visibility settings apply.
- **Photo positions and times.** A photo's position and time come from its GPS tag, read in your browser. The picture is then scaled down and re-encoded in the browser before it is uploaded, which removes the rest of its embedded metadata. A picture the browser cannot decode is uploaded as the original file.
- **Your browser** remembers how you last left the map: the field or office view, the legend entries you ticked, whether job labels are shown and which tab was open. For a moment after you switch view or change Map data, it also keeps a flag so the reloaded page can show a note or re-check the jobs. Nothing else is kept in it.

## Who else receives data

- **Atlassian** hosts and runs the app, and holds everything above under its own terms and privacy policy. When you use the Field constraints agent or the MCP tools, Atlassian's Rovo receives the findings it is answering about.
- **ACT Government (ACTmapi).** Only when a Jira administrator adds a layer from the public catalogue, the app asks the ACT Government's ArcGIS service for that dataset within the map area. The request carries the area's bounding box and nothing about your jobs or people.
- **No one else.** The app sends no data to the publisher or to any analytics, advertising or tracking service. Map tiles come with the app, so map views reach no outside tile server.

## Keeping and deleting data

- Removing a job's location, a photo from the map, or a layer deletes the matching record.
- A clearance can be withdrawn. The signing comment stays in the work item's history, as Jira keeps it.
- Data in Forge app storage is held, and deleted after the app is uninstalled, by Atlassian under its terms for Forge apps.
- To have data removed, a Jira administrator of the site can delete the work items, photos or layers, or uninstall the app.

## Changes to this policy

Changes are published on this page with a new effective date.

## Contact

[dragonhound.dev/contact](https://dragonhound.dev/contact/)
