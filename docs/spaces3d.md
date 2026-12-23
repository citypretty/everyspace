# Spaces in 3D (prototype)

A lab page where an owner ticks the parts of a lot they could rent and sees what clashes. One made-up lot, no real address.
It is not linked from the site and is marked `noindex`. Open it with `npm run serve`, then `/lab/spaces3d/`.

## Files

| Where | What |
|---|---|
| `core/spatial/contract.js` | The shared object format `cp-contract/1.0`, the four labels, a validator |
| `core/spatial/geometry.js` | Area, overlap, gap, side by side, resize, triangles (metres, flat) |
| `core/spatial/access.js` | Who can reach what from the street |
| `core/spatial/conflicts.js` | The seven rules |
| `core/spatial/edits.js` | Owner changes, each one recorded in `edits` |
| `core/spatial/export.js` | GeoJSON, project JSON, glTF |
| `lab/spaces3d/` | The page, the picture engine, the sample lot |

No library, no build step, no outside request. The page sets its own strict Content-Security-Policy.

## The four labels

| In the data | On screen | Pattern |
|---|---|---|
| `observed` | seen | plain, solid line |
| `owner_confirmed` | confirmed by the owner | dots, thick line |
| `estimated` | estimated | stripes, dashed line |
| `hypothetical` | imagined | crosses, dotted line, see-through |

- Changing a size turns "seen" or "confirmed" into "estimated" until the owner presses "I confirm this".
- An imagined part can never be confirmed, and must name its `scenario_id`. Its label is in every clash sentence and every file.
- Buildings are closed blocks. The page says "No floor plan provided". There is no plan upload yet; a source
  `{ kind: 'floor_plan', provided_by: 'owner' }` is the only thing that changes that sentence.

## The rules

| Rule | Fires when |
|---|---|
| Shared entrance | two ticked parts have no way in except the same entrance |
| Shared amenity | two ticked parts use it, or it is rented while another ticked part uses it |
| Parking | more cars than free spots; or a car on a spot blocks a rented part |
| Privacy | a recorded view (`overlooks`), or a home within 3 m of a rented yard, pool or event area |
| Two bookings at once | times overlap and the ground overlaps |
| Access limits | every way in crosses another ticked part |
| Overlap | two ticked parts share 0.5 m² or more; or a ticked part's size runs into something else ("to check") |

The rules read recorded facts only: `access_via`, `uses`, `blocks`, `overlooks`, `part_of`, and `keys.parking_needed`.
They do not guess doors or windows. The parking needs and the 3 m limit are our own assumptions, not a law or a standard.
"No clash found" means nothing recorded clashes; it is not a promise, and it says nothing about local rules.

## Picture

Footprints are pushed up into blocks and painted from back to front on a 2D canvas. The flat plan is the same view from
straight above, and is the default on small screens and with reduced motion. It redraws only after a change. Names
disappear when zoomed out, except on imagined parts and the open one. The list does everything the picture does.

Speed, 500 made-up blocks, 860 x 600 px, headless Chromium on the development Mac: about 9 ms per picture (p95 13 ms); with
the processor slowed 4 times, about 36 ms (p95 40 ms). `tests/spaces3d.e2e.mjs` prints this each run. Not measured on a real phone.

## Limits and next steps

- Blocks are sorted by their middle. Long blocks side by side, or overlapping ones, can be painted in the wrong order.
- One ring per shape: no holes, no sloped roofs, flat ground.
- Nothing is saved between visits. The only way to keep work is to download the project; there is no import yet.
- glTF: plain blocks, no normals (viewers shade them flat). Structure is tested; it was not opened in an outside viewer.
- CityJSON is not built. Path: each `building` becomes a `Building` with an LoD1 `Solid` made from the same block as the
  glTF export, `parcel` and `space` become `LandUse` or `GenericCityObject`, and the label goes in `attributes`. It needs a
  metric coordinate system instead of EPSG:4326.
- Then: owner plans and photos as sources, and a real lot from the parcel and building data with its labels kept.

Tests: `npm test` (files `core/tests/spatial-*.test.mjs`) and `node tests/run-e2e.mjs spaces3d`.
