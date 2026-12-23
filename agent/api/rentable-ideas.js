// @ts-check
// Calls the money engine's sibling core/opportunities.js read-only. No prices or income here.
import { identifyOpportunities, missingEvidence } from '../../core/opportunities.js';
import { createProfile, setAttribute } from '../../core/profile.js';
import { ownerConfirmed } from '../../core/provenance.js';
import { envelope } from '../schemas/envelope.js';

const count = { type: 'integer', minimum: 0, maximum: 500 };
const area = { type: 'number', minimum: 0, maximum: 1000000 };
const yesNo = { type: 'boolean' };
const YES_NO = ['pool_present', 'garage_present', 'adu_present', 'attic_present', 'basement_present', 'shed_present',
  'workspace_available', 'rv_parking_available', 'ev_charging_available', 'sport_court_available', 'film_location_available',
  'kitchen_available', 'yard_campsite_available', 'waterfront_access', 'storage_unit_present'];
const NUMBERS = { bedrooms: count, units: count, units_available_to_rent: count, parking_spaces: count, assigned_parking_spaces: count,
  yard_area_sqft: area, driveway_area_sqft: area, roof_area_sqft: area };
const place = { type: 'string', maxLength: 80 };

const MAX_IDEAS = 25;
const MAX_QUESTIONS = 8;

export const rentableIdeas = {
  name: 'rentable_ideas',
  title: 'Spaces that could be rented (from facts you describe)',
  description: 'Lists kinds of space that could be rented at a property the user DESCRIBES, with what is known about local rules and what still has to be asked. It does not look up any address or record, gives no price or income, and is not legal advice: rules are only on file for some places.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['property_type'],
    properties: {
      property_type: { type: 'string', enum: ['single_family', 'condo', 'multi_family', 'commercial', 'land'] },
      state: place, county: place, city: place,
      hoa_allows_rentals: { type: 'string', enum: ['yes', 'no', 'unsure'] },
      ...NUMBERS,
      ...Object.fromEntries(YES_NO.map((k) => [k, yesNo])),
    },
  },
  /** @param {Record<string, any>} args @param {{now:string}} ctx */
  run(args, { now }) {
    const { state, county, city, ...facts } = args;
    let profile = createProfile();
    for (const [k, v] of Object.entries(facts)) profile = setAttribute(profile, k, ownerConfirmed(v, { at: now }));
    if (state) profile = setAttribute(profile, 'jurisdiction', ownerConfirmed({ state, ...(county ? { county } : {}), ...(city ? { city } : {}) }, { at: now }));

    const all = identifyOpportunities(profile, { now });
    const sources = new Map();
    const ideas = all.slice(0, MAX_IDEAS).map((o) => {
      const rules = (o.feasibility.rules ?? []).filter((r) => r.verified && r.sourceUrl).slice(0, 2);
      for (const r of rules) sources.set(r.sourceUrl, { id: r.ruleId, title: r.ruleId, url: r.sourceUrl ?? '', license: 'unclear', fetched_at: r.verifiedAt ?? null });
      return {
        id: o.id, label: o.label, needs: o.basis, rule_status: o.feasibility.status,
        requirements: (o.feasibility.requirements ?? []).slice(0, 3),
        rule_summaries: rules.map((r) => r.summary),
      };
    });
    const questions = missingEvidence(profile).slice(0, MAX_QUESTIONS).map((q) => ({ id: q.categoryKey, question: q.question, fields: q.needs }));
    const warnings = ['This is not legal advice. Check with the city or county, any HOA, the lease and insurance before renting.'];
    if (!state) warnings.push('No state given, so local rules could not be checked.');
    else if (!sources.size) warnings.push('No verified local rule is on file for this place.');
    if (all.length > MAX_IDEAS) warnings.push(`Only ${MAX_IDEAS} of ${all.length} ideas are shown.`);
    return envelope({
      now,
      value: ideas.length ? { ideas, questions_to_ask: questions } : null,
      status: ideas.length ? 'estimated' : 'unavailable',
      scope: 'Ideas from Everyspace\'s category rules applied to caller-described facts. No address lookup, price or income.',
      sources: [...sources.values()],
      assumptions: ['The described facts are correct; none of them was checked.'],
      missing_inputs: [...new Set(questions.flatMap((q) => q.fields))],
      warnings,
      next_actions: ['Ask the user the questions_to_ask, then call again with the answers.'],
    });
  },
};
