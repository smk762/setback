// Dispatch gate: decides whether a job may be dispatched ("Crew dispatched"). Pure; used by the workflow validator.
import { describe } from './checks.js';
import { partCount } from './job-record.js';

const PANEL = '"Location & constraints"';

/**
 * @param job the stored job record { geometry, findings } or null
 * @param clearable whether a finding's layer lets a person clear it on evidence (`clearable` on the layer)
 * @returns {{ result: boolean, errorMessage?: string }} the shape jira:workflowValidator expects
 */
export function gateDecision(job, clearable = () => false) {
  if (!partCount(job?.geometry)) {
    return { result: false, errorMessage: `This work item has no job location. Draw it in ${PANEL} first.` };
  }
  const blocks = (job.findings ?? []).filter((f) => f.rule === 'block' && !f.cleared); // a block cleared on evidence no longer holds
  if (!blocks.length) return { result: true };
  const [first] = blocks;
  const more = blocks.length > 1 ? ` and ${blocks.length - 1} more` : '';
  // How to get past it: a block from a clearable layer can be cleared on evidence; the others need a new job area.
  const onEvidence = blocks.filter((f) => clearable(f)).length;
  const way = onEvidence === 0
    ? `Change the job area in ${PANEL} to clear it.`
    : onEvidence === blocks.length
      ? `A planner can clear ${blocks.length > 1 ? 'these' : 'it'} on evidence with "Accept as cleared…" on the job's card on the Field map, or in ${PANEL}.`
      : `Change the job area in ${PANEL}; ${onEvidence} of these can be cleared on evidence there, the rest cannot.`;
  return { result: false, errorMessage: `Blocked by ${first.layerName}: ${describe(first)}${more}. ${way}` };
}

/**
 * Evidence gate: decides whether a dispatched job may move on to review. The crew's evidence is a field photo of
 * kind "After works" added on this work item, whose picture is still attached to it. Pure.
 * @param photos        the photo records of this work item
 * @param attachmentIds ids of the attachments Jira has on the work item now
 * @returns {{ result: boolean, errorMessage?: string }}
 */
export function evidenceDecision(photos = [], attachmentIds = []) {
  const attached = new Set(attachmentIds.map(String));
  const here = photos.filter((p) => attached.has(String(p.attachmentId)));
  if (here.some((p) => p.kind === 'after')) return { result: true };
  const have = here.length ? ` It has ${here.length} field photo${here.length === 1 ? '' : 's'}, but none of that kind.` : '';
  return { result: false, errorMessage: `No evidence from the crew yet: add a field photo of kind "After works" to this work item with "Add photo" in ${PANEL}.${have}` };
}

/**
 * The one-sentence answer to "can this job be dispatched?", from its check status and finding counts.
 * The job card, the Rovo agent's action and the MCP tool all use this, so they say the same words.
 * @param status 'blocked' | 'warn' | 'clear'
 */
export function dispatchVerdict(status, { blockCount = 0, warnCount = 0, clearedCount = 0 } = {}) {
  const cleared = clearedCount ? ` ${clearedCount} block${clearedCount === 1 ? ' was' : 's were'} cleared on evidence.` : '';
  if (status === 'blocked') return `This job cannot pass the dispatch check: ${blockCount} blocking finding${blockCount === 1 ? '' : 's'}.${cleared}`;
  if (status === 'warn') return `This job can be dispatched. Read the ${warnCount === 1 ? 'warning' : `${warnCount} warnings`} first.${cleared}`;
  return `Nothing in the way: this job can be dispatched.${cleared}`;
}
