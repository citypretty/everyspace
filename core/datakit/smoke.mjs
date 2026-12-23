// Live check against two official public endpoints, gently (ArcGIS: at most 3 requests, Socrata: 1). Run: node core/datakit/smoke.mjs
import { readFile } from 'node:fs/promises';
import { queryArcgis, querySocrata, envelope, validateEnvelope } from './index.js';
import { createNodeClient } from './node.js';

const registry = JSON.parse(await readFile(new URL('../../docs/sources/registry.json', import.meta.url), 'utf8'));
const source = (id) => registry.sources.find((s) => s.id === id);
const client = createNodeClient({ retries: 0 });
const calls = {
  'caltrans-park-and-ride': (s) => queryArcgis(client, { source: s, outFields: ['ADDRESS', 'CITY', 'F__OF_SPACES'], where: "COUNTY='LA'", pageSize: 2, maxRows: 5 }),
  'la-city-metered-parking': (s) => querySocrata(client, { source: s, select: ['spaceid', 'metertype', 'timelimit'], maxRows: 5 }),
};
for (const [id, call] of Object.entries(calls)) {
  const r = await call(source(id));
  const env = envelope({ value: r.ok ? r.rows.length : null, unit: 'sample rows', status: r.ok ? 'verified' : 'unavailable', sources: [r.provenance],
    scope: { description: `sample from ${id}` }, warnings: r.warnings, error: r.error, confidence: 'high' });
  console.log(`\n${id}: ok=${r.ok} rows=${r.rows.length} requests=${r.provenance.query_urls.length} cached=${r.provenance.from_cache} envelope=${validateEnvelope(env).ok}`);
  for (const w of r.warnings) console.log('  warning:', w);
  if (r.error) { console.log('  error:', r.error.message); process.exitCode = 1; }
  console.log(r.rows.slice(0, 5));
}
