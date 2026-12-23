// @ts-check
import { CHANNEL_CAPABILITIES, connectLevel, connectSentence } from '../../core/data/channel-capabilities.js';
import { envelope } from '../schemas/envelope.js';

export const PLATFORMS = Object.keys(CHANNEL_CAPABILITIES).filter((k) => k !== 'other');
const FACTS = /** @type {const} */ ({ calendar_export: 'calendarExport', calendar_import: 'calendarImport', listing_by_api: 'listingByApi' });

export const comparePlatforms = {
  name: 'compare_platforms',
  title: 'Compare rental sites (calendar links and software access)',
  description: 'For up to 6 rental sites: can it export and import calendar links, and can outside software create listings. Built-in, dated facts from each site\'s own pages; unconfirmed facts are null. Does NOT give fees, prices, demand or rules, and is not live.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['platforms'],
    properties: { platforms: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', enum: PLATFORMS } } },
  },
  /** @param {{platforms:string[]}} args @param {{now:string}} ctx */
  run({ platforms }, { now }) {
    const sources = new Map();
    const missing = [];
    let asked = 0, verified = 0, assumed = 0;
    const value = [...new Set(platforms)].map((key) => {
      const c = CHANNEL_CAPABILITIES[key];
      /** @type {Record<string, {value:string|null, status:string}>} */
      const facts = {};
      for (const [out, field] of Object.entries(FACTS)) {
        const f = c[field];
        asked++;
        if (f.value === 'unknown') {
          facts[out] = { value: null, status: 'unavailable' };
          missing.push(`${key}.${out}`);
        } else if (f.source) {
          facts[out] = { value: f.value, status: 'verified' };
          verified++;
          sources.set(f.source, { id: f.source, title: `${c.name} own page`, url: f.source, license: 'unclear', fetched_at: f.retrieved ?? null });
        } else {
          facts[out] = { value: f.value, status: 'assumed' };
          assumed++;
        }
      }
      return { platform: key, name: c.name, ...facts, calendar_link: connectLevel(key), summary: connectSentence(key) };
    });
    const dates = [...sources.values()].map((s) => s.fetched_at).filter(Boolean).sort();
    return envelope({
      now, value,
      status: verified === asked ? 'verified' : verified + assumed ? 'assumed' : 'unavailable',
      scope: 'Calendar links and software access for the named rental sites only. No fees, prices, demand or local rules.',
      data_as_of: dates[0] ?? null,
      sources: [...sources.values()],
      confidence: verified === asked ? 'high' : verified * 2 >= asked ? 'medium' : 'low',
      missing_inputs: missing,
      warnings: [
        `${verified} of ${asked} facts confirmed on the site's own page.`,
        'Facts were read on the date shown in sources and may have changed since.',
        ...(missing.length ? ['Some facts are unconfirmed (null). Unconfirmed does not mean "no".'] : []),
      ],
      next_actions: ['Check the site\'s own calendar settings before relying on a calendar link.'],
    });
  },
};
