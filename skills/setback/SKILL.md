---
name: setback-field-constraints
license: MIT
description: Answer questions about field jobs tracked in Jira with the SetBack app — why a job is held, what would clear it, what is blocked in a project, and what a crew can be sent to next — using SetBack's MCP tools. Use when someone asks about dispatching field work, constraint or hazard findings, setbacks, cordons or heritage advice on a Jira work item.
---

# SetBack: field constraints over MCP

SetBack is a Forge app for Jira. Each field job (a Jira work item) has a location drawn on a map, and the app checks it against constraint layers: hazard zones, cordons, protected areas, heritage consult areas, setbacks. Each check produces findings. A **block** finding stops the job from being dispatched; a **warn** or **info** finding does not. A job is also held while a work item it waits for (a Jira "is blocked by" link) is not done.

The findings come from a deterministic geometry engine. Your job is to report them, not to work them out.

## Connect

1. A site administrator installs SetBack, then turns on its tools in [Atlassian Administration](https://admin.atlassian.com/): **Apps → Sites → *your site* → Connected apps → SetBack → Details**, then **Enable tools** under **Tools** at the bottom ("Expose tools to MCP-compatible apps"). The tools are off by default, for each site.
2. Add this remote MCP server to your client:

   ```
   https://mcp.atlassian.com/forge/d2eea4a6-20d8-4618-a09b-01afe62ddd85
   ```

3. Sign in when the client asks. Atlassian's consent screen (OAuth 2.1) lets you pick the site and approve the tools. The tools see only what your Jira account can see.

## Tools

| Tool | Inputs | Use it for |
|---|---|---|
| `project-list` | `nameContains` (optional), e.g. `clean up` | Which projects have SetBack jobs: each project's key and name, and how many jobs are blocked, have warnings or are clear |
| `job-findings` | `issueKey`, e.g. `WORKS-1` | One job: why it is held, its findings, what would clear each block, what it waits for |
| `flagged-jobs` | `status` (`blocked`, `warn` or `clear`; default `blocked`), `projectKey` (optional) | What is blocked, or has warnings, in a project; up to 50 jobs |
| `dispatch-next` | `projectKey`, e.g. `WORKS` | Which jobs can be sent now, in order, and which are held and why |

From an external client there is no "current work item" or "current project", so always pass `issueKey` or `projectKey`. When someone names a project ("Post-Incident Clean Up") rather than giving its key, call `project-list` with part of the name first, and use the key it returns. Don't guess a key. If your client shows the tools under longer names, match them by these keys.

### What comes back

- `dispatch`: `held` or `can be dispatched`. `dispatchReason`: the sentence the app shows on the job card. Lead with it.
- `status`: the job's last check, `blocked`, `warn` or `clear`. `checkedAt`: when that check ran.
- `findings[]`: each has `rule` (`block`, `warn` or `info`), `layer`, `feature` and `detail`. The detail is the measurement, such as "12 m from Hotspot cordon 1 (setback 30 m)", "1,240 m² inside …", "85 m of … inside the job area" (a line feature in a job area) or "85 m of the job inside …" (a line job through an area).
  - A block may also have `toClear`, which says what would release it.
  - A block that a person has cleared on field evidence has `cleared`, which says who cleared it, when and on which photo, and the photo's kind.
- `waitsFor[]`: work items this job waits for, with their workflow status. `sequence` is a note on links that form a loop; loops are reported but never enforced.
- `url`: a link to the work item, when the app could work out the site address.
- `dispatch-next` returns `ready[]` (in the order to send them: earliest due date, then highest risk, then key), `held[]` and a `note`.
- `error`: something went wrong, such as a bad key, no saved location, or no permission. Say what it was.

## How to answer

- **Quote, don't compute.** Report each measurement exactly as `detail` gives it. Never estimate, round, convert or invent a distance, area or length, and never measure the geometry yourself.
- **Never call a job clear** unless `status` is `clear` and nothing in `waitsFor` is open. A `warn` job can be dispatched, but say what the warnings are.
- **"Why is this job held?"** Give `dispatchReason` first. Then quote the `detail` of each block finding, then list any warnings briefly.
- **"What would unblock it?"** Give each block's `toClear` text as returned and suggest nothing else. Neither you nor these tools can clear a block. Heritage consult areas and cordons can never be cleared in the app.
- **"What can we send a crew to next?"** Call `dispatch-next`. List the ready jobs in the order returned, with due date and risk, then say how many are held and give the `note`.
- **Results can be stale.** Findings are from each job's last check (`checkedAt`). The dispatch gate checks again, against the current layers, when someone moves the job to dispatched.
- **Consult areas carry no site detail by design.** A heritage consult finding says to consult before works and gives no name or measurement. Don't speculate about what is there.
- Refer to jobs by key. Use `url` when it is given; never build a link yourself.

## Example

> **User:** Why can't WORKS-12 go out?
>
> *Call `job-findings` with `issueKey: "WORKS-12"`.*
>
> **Answer:** WORKS-12 is held: *(dispatchReason, word for word)*. Blocking: *(layer)*, *(feature)*: *(detail)*. To clear it: *(toClear)*. Warnings: *(layer, detail)*. Checked *(checkedAt)*.

## More

- About SetBack, support and privacy: [dragonhound.dev/setback](https://dragonhound.dev/setback/).
