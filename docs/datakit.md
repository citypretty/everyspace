# Data fetching kit (`core/datakit/`)

One client for every public data source: rate limit per host, retries with backoff and jitter (408, 429, 500, 502-504,
network, timeout), cache with `fetched_at`, ETag / Last-Modified revalidation, a failed-sources list, adapters (ArcGIS, Socrata,
CKAN, Census), clean-up helpers and the `cp-contract/1.0` evidence envelope. Zero dependencies. It sits next to
`core/providers/`; no provider uses it yet.

## Usage

```js
import { readFile } from 'node:fs/promises';
import { queryArcgis, envelope } from './core/datakit/index.js';
import { createNodeClient } from './core/datakit/node.js'; // in a browser: createClient() from index.js
const { sources } = JSON.parse(await readFile('docs/sources/registry.json', 'utf8'));
const source = sources.find((s) => s.id === 'caltrans-park-and-ride');
const client = createNodeClient();
const r = await queryArcgis(client, { source, where: "COUNTY='LA'", outFields: ['ADDRESS', 'F__OF_SPACES'] });
const answer = envelope({
  value: r.ok && !r.truncated ? r.rows.length : null, unit: 'lots', status: 'verified', confidence: 'high',
  sources: [r.provenance], data_as_of: r.provenance.data_as_of,
  scope: { description: 'Caltrans park and ride lots, LA County' },
  warnings: r.warnings, error: r.error,
});
console.log(answer, client.failedSources());
```

## Rules to know

- Nothing throws. A failed call gives `ok:false` with `error {code, message, retryable}`; adapters keep the rows read so far.
- `truncated:true` means more rows exist. Do not count or total a truncated result (see the example).
- `pageSize` must be a number of 1 or more; anything else means the adapter's default.
- Envelope: missing value = `null` + `unavailable`. A default is `assumed`. `verified` is only set by the caller and needs
  fetched sources and no assumptions; otherwise `envelope()` downgrades it to `assumed` and adds a warning. Schema: `core/datakit/envelope.schema.json`; check with `validateEnvelope()`.
- `provenance.data_as_of` is the registry's `latest_data_date` (Socrata: the response's Last-Modified). It can be old.
- Node cache: `.cache/es-datakit/` (ignores itself for git), 24 h by default (`ttlMs`). It stores whole responses, so
  never request columns holding names, phones or e-mails.
  Old files are never deleted and response size is not limited: delete the folder to reclaim space.
- Keys: pass them per call. Query-param keys stay out of cache keys, returned URLs and messages.
  So a cached answer is served whatever key is passed, even a revoked one, until it expires. For data that depends on the
  key, pass `cache: null`.
- Nominatim's policy asks for an identifying User-Agent. The Node client sends `EverySpace-datakit` (`userAgent` to change).
- `where` strings go to the server as written: validate user input, then quote it with `sqlString()`.
- Census Geocoder has no CORS header (Node only). The Census Data API needs a key (`requires_authorization` without one).

## Source registry (`docs/sources/registry.json`)

One row per source. `commercial_reuse` is `yes` only where a licence or terms text was read; visible online is not the
same as free to reuse. Still `unclear` and worth settling before relying on them: the LA County servers on
`public.gis.lacounty.gov` (parcels, locator, LARIAC), LADOT city lots, Census geocoder and ACS, FCC, Photon, both NAIP
services, the county parcel services and RentCast.

## Tests

`npm test` runs `core/tests/datakit-*.test.mjs` offline with a mocked fetch. Live check (at most 3 requests per source,
5 rows shown): `node core/datakit/smoke.mjs`.
