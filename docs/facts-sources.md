# Free sources for property facts (checked 2026-12-23)

| source | facts it can give | reuse terms | checked |
|---|---|---|---|
| [LA County Assessor parcel layer](https://public.gis.lacounty.gov/public/rest/services/LACounty_Cache/LACounty_Parcel/MapServer/0) (already used) | living area, beds, baths, year, units, use code (pool), lot outline | County of LA eGIS [Terms of Use](https://egis-lacounty.hub.arcgis.com/pages/terms-of-use): licence to copy, adapt and use commercially; no implied County endorsement. The County's [assessor roll dataset](https://www.arcgis.com/home/item.html?id=70d93266f45a4080a97b285a471493cd) says its REST addresses fall under these terms. The layer itself carries no licence text | queried live |
| LARIAC building outlines (already used) | buildings, footprint | no licence text on the service; County terms above likely apply, not confirmed | queried live |
| [LA City building permits, 2020 to now](https://data.lacity.org/resource/pi9x-tg5x.json) | ADU and junior ADU flags, zone, work description (pool, garage) | **CC BY 4.0** (stated in the dataset metadata) | queried live; not wired in. Permits before 2020 are in separate datasets; City of Los Angeles only |
| [LA City zoning](https://maps.lacity.org/lahub/rest/services/City_Planning_Department/MapServer/8) | zoning | **no licence text on the service: confirm before use** | layer answers queries |
| [LA County zoning, unincorporated](https://arcgis.gis.lacounty.gov/arcgis/rest/services/DRP/Open_Data/MapServer/3) | zoning | County terms above likely apply, not confirmed | layer description read; says last updated 2014 |
| [Culver City open GIS data](https://www.culvercity.gov/Explore/City-Maps/Open-GIS-Data) | zoning (shapefile download) | licence not found | page answers; file not downloaded |
| Santa Monica, Inglewood, West Hollywood, Beverly Hills | zoning | not checked | not checked |
| Overture Maps buildings (already used) | outlines outside LA County, nationwide | ODbL, attribution required | already in the product |

## The pool fact
The assessor use code has four characters. On the Assessor's [parcel page](https://portal.assessor.lacounty.gov/parceldetail/2004006029) data, code 0101 is labelled: Residential / Single Family Residence / Open / **Pool**. `core/facts/` reads a trailing 1 on single-family codes (01x1) from the LA County Assessor as "has a pool". The label was checked on 0101 only; other 01x1 codes are assumed to follow the same digit. Nothing else is read as "no pool". The code is already in the parcel answer, so this costs no request.
