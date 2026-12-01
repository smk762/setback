import * as ResolverModule from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { checkJob, indexLayer } from './geo/checks.js';
import { sampleLayers } from './geo/sample-layers.js';

// @forge/resolver is CommonJS; under ESM bundling the class can sit on .default or .default.default.
const Resolver = ResolverModule.default?.default ?? ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
const indexed = sampleLayers.map(indexLayer); // spike: static sample layers; later from storage

const issueKeyOf = (context) => context?.extension?.issue?.key;

resolver.define('getLayers', () => sampleLayers);

resolver.define('checkGeometry', ({ payload }) => checkJob(payload.geometry, indexed));

resolver.define('getJob', async ({ context }) => {
  const key = issueKeyOf(context);
  return key ? (await kvs.get(`job:${key}`)) ?? null : null;
});

resolver.define('saveJob', async ({ payload, context }) => {
  const key = issueKeyOf(context); // never trust an issue key from the payload
  if (!key) throw new Error('saveJob is only available on an issue');
  const findings = checkJob(payload.geometry, indexed);
  await kvs.set(`job:${key}`, { geometry: payload.geometry, findings, savedAt: new Date().toISOString() });
  return findings;
});

export const handler = resolver.getDefinitions();
