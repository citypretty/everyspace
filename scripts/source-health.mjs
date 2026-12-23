// Check every source in docs/sources/registry.json and write docs/SOURCE_HEALTH.md and .json. See docs/source-health.md.
// Gentle: one source after the other, at most 2 data requests each, no retries, no disk cache, about 1 request a second per host.
import { readFile, writeFile } from 'node:fs/promises';
import { createClient, memoryCache } from '../core/datakit/index.js';
import { PARCEL_SERVICES } from '../core/data/parcel-services.js';
import { checkSource, countByStatus, toMarkdown } from '../core/datakit-health/health.js';

const at = (p) => new URL(`../${p}`, import.meta.url);
const HASHES = 'core/datakit-health/terms-hashes.json';
const MAX_REQUESTS = 80;

const { sources } = JSON.parse(await readFile(at('docs/sources/registry.json'), 'utf8'));
let termsHashes = {};
try { termsHashes = JSON.parse(await readFile(at(HASHES), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }

let requests = 0;
const client = createClient({
  // the memory cache lasts one run: a terms page or catalogue shared by several sources is fetched once
  cache: memoryCache(), retries: 0, timeoutMs: 20000, userAgent: 'EverySpace-datakit', conditional: false,
  limits: { default: { ratePerSec: 1, burst: 1 } },
  fetch: (url, init) => {
    if (requests >= MAX_REQUESTS) throw new Error(`request budget of ${MAX_REQUESTS} used up`);
    requests++;
    return fetch(url, init);
  },
});

const results = [];
for (const source of sources) {
  const r = await checkSource({ client, source, services: PARCEL_SERVICES, termsHashes });
  console.log(`${r.status.padEnd(12)} ${r.id}  ${r.reason}`);
  results.push(r);
}
const report = { generated_at: new Date().toISOString(), requests, counts: countByStatus(results), sources: results };
await writeFile(at('docs/SOURCE_HEALTH.json'), `${JSON.stringify(report, null, 2)}\n`);
await writeFile(at('docs/SOURCE_HEALTH.md'), toMarkdown(report));
await writeFile(at(HASHES), `${JSON.stringify(termsHashes, null, 2)}\n`);
console.log(`\n${requests} requests`, report.counts);
