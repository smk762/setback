// The jobs of a project as one GeoJSON file, for GIS software or for Map data in another site.
// Pure: it takes the job list the Field map already has.
import { describe } from './checks.js';

const CHECK_WORD = { blocked: 'Blocked', warn: 'Warnings', clear: 'Clear' };

/** The findings of a job as one line of text: a GIS shows a flat attribute better than a list. */
function findingsText(job) {
  const shown = (job.findings ?? []).map((f) => `${f.layerName}: ${describe(f)}${f.rule ? ` [${f.rule}${f.cleared ? ', cleared' : ''}]` : ''}`);
  const more = (job.findingsTotal ?? shown.length) - shown.length;
  if (more > 0) shown.push(`and ${more} more (open the work item)`);
  return shown.join('; ');
}

/**
 * A FeatureCollection with one feature per part of each job's shape, so each feature has a single geometry type
 * that a GIS can read. Every part carries the job's attributes as plain values. Jobs with no location are left out.
 * Coordinates stay GDA2020 longitude/latitude (EPSG:7844), as stored.
 */
export function jobsCollection(jobs) {
  const features = [];
  let jobsOut = 0;
  for (const job of jobs ?? []) {
    const parts = (job.geojson?.features ?? []).filter((f) => f?.geometry);
    if (!parts.length) continue;
    jobsOut += 1;
    parts.forEach((part, i) => {
      features.push({
        type: 'Feature',
        geometry: part.geometry,
        properties: {
          name: job.summary ? `${job.key}: ${job.summary}` : job.key,
          key: job.key,
          summary: job.summary ?? null,
          check: CHECK_WORD[job.status] ?? job.status ?? null,
          risk: job.risk ?? null,
          status: job.workflowStatus ?? null,
          due: job.dueDate ?? null,
          findings: job.findingsTotal ?? 0,
          findings_text: findingsText(job),
          register_ref: job.ref ?? null,
          part: i + 1,
          parts: parts.length,
          // The shape comes from the work item's property, which simplifies a large shape to fit (to this many metres).
          simplified_m: job.geometryToleranceM ?? null,
          url: job.url ?? null,
        },
      });
    });
  }
  return {
    collection: { type: 'FeatureCollection', name: 'Jobs', crs_note: 'GDA2020 longitude/latitude (EPSG:7844)', features },
    jobs: jobsOut,
    left: (jobs ?? []).length - jobsOut,
  };
}
