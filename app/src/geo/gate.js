// Dispatch gate: decides whether a job may move to a scheduled status. Pure; used by the workflow validator.
import { describe } from './checks.js';
import { partCount } from './job-record.js';

const PANEL = '"Location & constraints"';

/**
 * @param job the stored job record { geometry, findings } or null
 * @returns {{ result: boolean, errorMessage?: string }} the shape jira:workflowValidator expects
 */
export function gateDecision(job) {
  if (!partCount(job?.geometry)) {
    return { result: false, errorMessage: `This work item has no job location. Draw it in ${PANEL} first.` };
  }
  const blocks = (job.findings ?? []).filter((f) => f.rule === 'block' && !f.cleared); // a block cleared on evidence no longer holds
  if (!blocks.length) return { result: true };
  const [first] = blocks;
  const more = blocks.length > 1 ? ` and ${blocks.length - 1} more` : '';
  return {
    result: false,
    errorMessage: `Blocked by ${first.layerName}: ${describe(first)}${more}. Change the job area in ${PANEL} to clear it.`,
  };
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
