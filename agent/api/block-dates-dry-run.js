// @ts-check
// The pattern for a write tool: it only describes the change. Nothing is written anywhere; the idempotency
// answers and the audit log live in memory and vanish when the process stops.
import { envelope } from '../schemas/envelope.js';
import { instant, DAY_PATTERN } from './dates.js';

const MAX_KEPT = 200;
const day = { type: 'string', pattern: DAY_PATTERN };

/** @returns {{seen: Map<string, {request:string, answer:any}>, audit: any[]}} */
export function createStore() {
  return { seen: new Map(), audit: [] };
}

export const blockDatesDryRun = {
  name: 'block_dates_dry_run',
  title: 'Preview blocking dates (changes nothing)',
  description: 'DRY RUN ONLY: shows what blocking dates WOULD do and returns a summary to show the user. It never blocks, writes or sends anything, and there is no tool here that does. end_date is exclusive.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['space_label', 'start_date', 'end_date', 'idempotency_key'],
    properties: {
      space_label: { type: 'string', minLength: 1, maxLength: 80 },
      start_date: day, end_date: day,
      idempotency_key: { type: 'string', minLength: 8, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' },
    },
  },
  /** @param {Record<string,string>} a @param {{now:string, store:ReturnType<typeof createStore>}} ctx */
  run(a, { now, store }) {
    const request = JSON.stringify([a.space_label, a.start_date, a.end_date]);
    const log = (outcome) => {
      store.audit.push({ at: now, tool: 'block_dates_dry_run', idempotency_key: a.idempotency_key, outcome, written: false });
      if (store.audit.length > MAX_KEPT) store.audit.shift();
    };
    const fail = (code, message) => {
      log(code);
      return envelope({ now, status: 'unsupported', scope: 'Dry run. Nothing was changed.', error: { code, message, retryable: false } });
    };
    const before = store.seen.get(a.idempotency_key);
    if (before) {
      if (before.request !== request) return fail('idempotency_conflict', 'This idempotency_key was already used for a different request.');
      log('replayed');
      return before.answer;
    }
    const start = instant(a.start_date), end = instant(a.end_date);
    if (start === null || end === null || end <= start) return fail('invalid_input', 'The dates must exist and end_date must be after start_date.');
    const nights = Math.round((end - start) / 86400000);
    if (nights > 730) return fail('invalid_input', 'At most 730 days at a time.');
    const answer = envelope({
      now,
      value: {
        dry_run: true, written: false, untrusted_label: true,
        would_change: { action: 'block_dates', space_label: a.space_label, start_date: a.start_date, end_date_exclusive: a.end_date, days: nights },
        confirmation_summary: `Would block ${nights} day(s), from ${a.start_date} up to but not including ${a.end_date}, on the space named in would_change.space_label. Nothing has been changed.`,
      },
      status: 'requires_authorization',
      scope: 'Dry run. Nothing was changed anywhere.',
      warnings: ['This tool cannot block dates. The user must do it themselves in their calendar.', 'Existing bookings were not checked.'],
      next_actions: ['Show confirmation_summary to the user; they make the change themselves in Everyspace or on the rental site.'],
    });
    store.seen.set(a.idempotency_key, { request, answer });
    if (store.seen.size > MAX_KEPT) store.seen.delete(/** @type {string} */ (store.seen.keys().next().value));
    log('previewed');
    return answer;
  },
};
