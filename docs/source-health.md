# Source health monitor

`node scripts/source-health.mjs` asks every source in `docs/sources/registry.json` a small question and says whether the
answer can be trusted. It writes [SOURCE_HEALTH.md](SOURCE_HEALTH.md) and `SOURCE_HEALTH.json` (same content, for code).
Code: `core/datakit-health/`, built on the [data kit](datakit.md). Node only, no dependencies.

## How gentle it is

- One source after the other, at most 2 data requests each, about 1 request a second per host, no retries, no disk cache.
- On top of that, each licence/terms page is read once per run (many sources share one).
- A run stops making requests at 80. User-Agent: `EverySpace-datakit`.
- A source that needs a key is not queried. A login or refusal is reported as `restricted`, never worked around.
- One dead source never stops the run. No row values are written to the reports.

## Statuses

| Status | Meaning |
|---|---|
| working | the small sample passed the checks (not proof that every record is right) |
| degraded | it answers, but a check failed or one of the two questions failed |
| stale | checks passed, but the newest date is older than the update frequency allows |
| restricted | needs a key or login, or the service refused access |
| unavailable | no usable answer: dead endpoint, unreadable format or empty dataset |

`degraded` wins over `stale`; the reason lists both.

## Checks

Dead endpoint; changed format (answer shape, or a registry field missing or of another type); empty dataset; stale data;
impossible coordinates; duplicates; wrong units (values outside a believable range); impossible money values; the same
answer for two different places; missing attribution text; changed licence/terms page.

Which checks apply to a source depends on what it returns. The per-source sample query, second place and believable ranges
are in `core/datakit-health/profiles.js`. A new registry source needs a profile there (a test fails otherwise).

Age comes from the newest date in the sample, else the server's `Last-Modified`, else the registry's `latest_data_date`.
No age is judged for static, rare or unknown update frequencies.

## Terms pages

Each `license_url` is asked for in English and the visible text of its main content is hashed into `core/datakit-health/terms-hashes.json` the first time it is seen.
A later change is a **warning**, not a status: a person reads the page, then deletes that entry so the new text is recorded.
Some pages (data portal dataset pages in particular) serve slightly different text from one visit to the next or change
when the data is updated, so a warning means "look", not "the terms changed". Commit the hash file. Pages that are empty without scripts, unreadable, or a code repository are not watched; the report
says so.

## Running it on a schedule

No workflow is set up. If someone wants one, this is a starting point (`.github/workflows/source-health.yml`):

```yaml
name: source health
on:
  schedule: [{ cron: '17 9 * * 1' }]   # Mondays
  workflow_dispatch:
permissions: { contents: read }
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: node scripts/source-health.mjs
      - run: cat docs/SOURCE_HEALTH.md >> "$GITHUB_STEP_SUMMARY"
```

It does not commit anything, so a changed terms page is warned about on every run until the hash file is updated by hand.

## Tests

`npm test` runs `core/tests/source-health-*.test.mjs` offline with a mocked fetch.
