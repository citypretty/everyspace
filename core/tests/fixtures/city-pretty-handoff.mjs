// Synthetic parcel and record. The two content IDs were generated with the Python exporter serialization.
export const handoff = {
  schema_version: 1,
  handoff_id: '36f1fe501d869ce72537763d',
  origin: { product: 'city-pretty', record_id: 'test-civic-site' },
  destination: { product: 'everyspace', purpose: 'parcel-context' },
  site_id: 'downtown-la:synthetic-site',
  geometry: { type: 'Point', coordinates: [-118.2427, 34.0537] },
  coordinate_reference: 'OGC:CRS84',
  parcel_match: { status: 'matched', parcel_ids: ['06037:0123456789'], unidentified_records: 0 },
  source_release: {
    id: '3df3b3366bdbbfd0aa9d5616',
    manifest_sha256: '9efd0a2b9e02dd1c0a2112ebd80709a00789ec1d2d8539ab7ad247959670b52f',
    captured_at: '2026-12-02T03:00:34+00:00',
  },
  intervention_candidate: 'Façade study',
  revision: '99f5e8f58f45b84e7715ce55',
};

export const countyParcel = {
  attributes: {
    AIN: '0123456789', SitusHouseNo: '123', SitusAddress: '123 SAMPLE AVE',
    SitusUnit: 'NO 14', SitusCity: 'LOS ANGELES CA', SitusZIP: '90012-4801',
  },
  geometry: { rings: [[[-118.243, 34.053], [-118.243, 34.054], [-118.242, 34.054], [-118.242, 34.053], [-118.243, 34.053]]] },
};
export const countyAddress = '123 SAMPLE AVE Unit 14, LOS ANGELES, CA 90012';
