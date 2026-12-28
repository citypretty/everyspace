// Address suggestions never present another address as the one typed; a place outside the area covered says so first (baseline rerun D2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestionDiffers, completePlace } from '../../estimate/address-suggest.js';
import { placeInCoverage } from '../property-identity.js';

test('a same-numbered street in another place is labelled as different: street, city, ZIP, house number', () => {
  assert.deepEqual(suggestionDiffers('3300 W Example Ave, Otherton, CA', '3300 Sample St, CA 90001'), ['street']);
  assert.deepEqual(suggestionDiffers('3300 Example Ave, Otherton, CA', '3300 Example Ave, Sampleville, CA 90001'), ['city']);
  assert.deepEqual(suggestionDiffers('3300 Example Ave, Sampleville, CA 90002', '3300 Example Ave, Sampleville, CA 90001'), ['ZIP']);
  assert.deepEqual(suggestionDiffers('3302 Example Ave', '3300 Example Ave, Sampleville, CA 90001'), ['house number']);
  assert.deepEqual(suggestionDiffers('3300 Example Ave', '3300 Example St, Sampleville, CA 90001'), ['street type']);
});

test('the typed address, still being typed, is not labelled', () => {
  assert.deepEqual(suggestionDiffers('3300 Exam', '3300 Example Ave, Sampleville, CA 90001'), []);
  assert.deepEqual(suggestionDiffers('3300 Example Ave, Samp', '3300 Example Ave, Sampleville, CA 90001'), []);
  assert.deepEqual(suggestionDiffers('3300 Example Ave, Sampleville, CA 90001', '3300 EXAMPLE AVE, SAMPLEVILLE, CA, 90001'), []);
  assert.deepEqual(suggestionDiffers('33', '3300 Example Ave'), [], 'too little typed to tell');
});

test('the same without commas: the city still being typed is not labelled; another city is', () => {
  const S = '3300 Example Ave, Los Angeles, CA 90001';
  for (const t of ['3300 Example Ave L', '3300 Example Ave Lo', '3300 Example Ave Los Ang', '3300 Example Ave Los Angeles', '3300 Example Ave Los Angeles C', '3300 Example Ave Los Angeles Calif', '3300 Example Ave Los Angeles CA 90001', '3300 Example Ave LA']) assert.deepEqual(suggestionDiffers(t, S), [], t);
  assert.deepEqual(suggestionDiffers('3300 Example Ave La', '3300 Example Ave, La Mirada, CA 90638'), []);
  assert.deepEqual(suggestionDiffers('3300 Example Ave Otherton', S), ['city']);
  assert.deepEqual(suggestionDiffers('3300 Example Ave Los Angeles CA 90002', S), ['ZIP']);
});

test('only a complete place is checked: a five-digit ZIP, or a city followed by a state or another comma', () => {
  assert.deepEqual(completePlace('3300 Example Ave, Otherton, CA'), { zip: null, city: 'OTHERTON' });
  assert.deepEqual(completePlace('3300 Example Ave, Otherton, CA 92704'), { zip: '92704', city: null });
  assert.equal(completePlace('3300 Example Ave, Othert'), null);
  assert.equal(completePlace('3300 Example Ave'), null);
  assert.equal(completePlace('3300 Example Ave, Othertown, IL'), null, 'another state is not checked against Los Angeles County');
});

test('placeInCoverage: no parcel with that place -> outside, said in words; a parcel -> inside; no answer -> null (nothing said)', async () => {
  const urls = [];
  const fetchCount = (n) => async (u) => { urls.push(String(u)); return new Response(JSON.stringify(n === null ? { error: { code: 500 } } : { count: n }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const out = await placeInCoverage({ city: 'Otherton' }, { fetch: fetchCount(0) });
  assert.equal(out.inside, false);
  assert.match(out.reason, /Otherton is not a place name on any Los Angeles County parcel.*no address is suggested/);
  assert.match(decodeURIComponent(urls[0]), /returnCountOnly=true/);
  assert.deepEqual(await placeInCoverage({ zip: '90001' }, { fetch: fetchCount(12) }), { inside: true });
  assert.match((await placeInCoverage({ zip: '92704' }, { fetch: fetchCount(0) })).reason, /ZIP 92704/);
  assert.equal(await placeInCoverage({ city: 'Otherton' }, { fetch: fetchCount(null) }), null);
  assert.equal(await placeInCoverage({}, { fetch: fetchCount(0) }), null);
  assert.equal(await placeInCoverage({ city: "O'Brien; DROP" }, { fetch: fetchCount(0) }), null, 'only letters and spaces are ever put in the query');
});

test('review #14: the full street name and the state are compared', () => {
  assert.deepEqual(suggestionDiffers('100 Example St', '100 Example View St, Sampleville, CA 90001'), ['street'], 'a longer street name with the same first word and type');
  assert.deepEqual(suggestionDiffers('100 Example St, Sampleville, OR', '100 Example St, Sampleville, ME'), ['state']);
  assert.deepEqual(suggestionDiffers('100 Example', '100 Example View St, Sampleville, CA 90001'), [], 'still being typed: not labelled');
  assert.deepEqual(suggestionDiffers('100 Example St, Sampleville, CA', '100 Example St, Sampleville, CA 90001'), []);
});
