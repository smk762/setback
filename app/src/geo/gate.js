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
  const blocks = (job.findings ?? []).filter((f) => f.rule === 'block');
  if (!blocks.length) return { result: true };
  const [first] = blocks;
  const more = blocks.length > 1 ? ` and ${blocks.length - 1} more` : '';
  return {
    result: false,
    errorMessage: `Blocked by ${first.layerName}: ${describe(first)}${more}. Change the job area in ${PANEL} to clear it.`,
  };
}
