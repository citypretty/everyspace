// INVENTED SAMPLE DATA for tests and examples. No real home, price or booking. The coordinates are a made-up spot.

export const SAMPLE_NOW = '2026-01-15T00:00:00Z';

const source = { name: 'Invented sample data', type: 'fixture' };
const obs = (kind, value, unit, currency = 'USD') => ({ kind, value, unit, currency, stayType: 'nightly', observedAt: '2025-12-01', source });

export const sampleSubject = () => ({
  id: 'sample-subject',
  location: { lat: 10, lng: 10 },
  neighborhood: 'Sample Hill',
  propertyType: 'house',
  sizeSqft: 1500,
  bedrooms: 3,
  amenities: ['parking', 'wifi', 'kitchen'],
  stayType: 'nightly',
  guests: 6,
  rules: { shortTermRental: 'allowed' },
});

// each id gets its own spot a few metres apart: two records on the same spot and size count as one home
const spot = (id) => [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 97, 0) * 0.00002;

export function sampleHome(id, changes = {}, asking = 200) {
  return {
    ...sampleSubject(),
    id,
    location: { lat: 10.005, lng: 10 + spot(id) },
    dataQuality: 0.8,
    observations: [
      obs('asking_price', asking, 'per_night'),
      obs('booked_price', asking - 20, 'per_night'),
      obs('assumed_occupancy', 0.5, 'fraction', null),
      obs('real_income', asking * 12, 'per_month'),
    ],
    ...changes,
  };
}

export const sampleHomes = () => [sampleHome('sample-a', {}, 180), sampleHome('sample-b', {}, 200), sampleHome('sample-c', {}, 240)];
