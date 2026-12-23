// @ts-check
// The one API layer: pure apart from the injected clock and the in-memory dry-run store. No network, no files.
import { validate } from '../schemas/validate.js';
import { envelope } from '../schemas/envelope.js';
import { comparePlatforms } from './compare-platforms.js';
import { rentableIdeas } from './rentable-ideas.js';
import { listingDraft } from './listing-draft.js';
import { recogniseListingLink } from './recognise-link.js';
import { bookingConflicts } from './booking-conflicts.js';
import { blockDatesDryRun, createStore } from './block-dates-dry-run.js';

export { createStore };
export const READ_TOOLS = [comparePlatforms, rentableIdeas, listingDraft, recogniseListingLink, bookingConflicts];
export const DRY_RUN_TOOLS = [blockDatesDryRun];
export const TOOLS = [...READ_TOOLS, ...DRY_RUN_TOOLS];
export const MAX_OUTPUT_CHARS = 40000;

const defaultStore = createStore();

/**
 * @param {string} name @param {unknown} args
 * @param {{now?:string, store?:ReturnType<typeof createStore>}} [ctx]
 * @returns {ReturnType<typeof envelope>|null} null when there is no such tool
 */
export function callTool(name, args, ctx = {}) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  const now = ctx.now ?? new Date().toISOString();
  const fail = (code, message, retryable = false) => envelope({ now, status: 'unsupported', scope: tool.title,
    error: { code, message, retryable } });
  const problems = validate(tool.inputSchema, args);
  if (problems.length) return fail('invalid_input', problems.join('; '));
  try {
    const out = tool.run(/** @type {any} */ (args), { now, store: ctx.store ?? defaultStore });
    return JSON.stringify(out).length > MAX_OUTPUT_CHARS ? fail('output_too_large', 'The answer is too large. Ask for less.') : out;
  } catch {
    // never echo internals to the caller
    return fail('internal_error', 'The tool could not compute an answer.');
  }
}
