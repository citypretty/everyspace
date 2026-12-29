#!/usr/bin/env python3
"""Builds core/data/adu-declared-costs.json: what ADUs were declared to cost on City of Los Angeles building permits, by ZIP code and kind.

  python3 -I scripts/build-adu-declared-costs.py --permits P.parquet --roll NEWEST.parquet [--roll OLDER.parquet ...] --downloaded YYYY-MM-DD --built YYYY-MM-DD --out core/data/adu-declared-costs.json

--permits: data.lacity.org pi9x-tg5x (permits issued from 2020, CC BY 4.0), residential building permits, with these columns: permit_nbr, apn, permit_type,
  permit_sub_type, use_desc, issue_date, status_desc, adu_changed, square_footage, valuation, work_desc. The older table (dyxf-7hc4, 2010 to 2019) is not used:
  its dollars are too old to stand beside today's.
--roll: Los Angeles County Assessor parcel rolls (columns ain, zipcode), newest first. The permits carry no ZIP code; the roll gives the parcel's own.
Only totals are written, never a permit. Needs pandas and pyarrow. The same files give the same table."""
import argparse, json, re
import pandas as pd

MIN = 10  # a ZIP code with fewer permits of a kind gets no figure of its own
COLUMNS = ["permits", "p25", "median", "p75", "firstYear", "lastYear", "withFloorArea", "medianSqft", "perSqftP25", "perSqftMedian", "perSqftP75"]
JUNIOR = r"\bJ-?ADU|JUNIOR|\bJR\.? ACC"
ADU = r"(?:ADU|ACC?ESS?[A-Z]* DWELL?ING)"
# a permit that changes, renews or corrects another one declares only the difference
CHANGES = r"SUPP?L[EI]?M|\bSUPPL?\b|\bREVIS|\bRENEW|RE-?CHECK|\bCORRECT|\bRE-?ISSUE|\bEXPIRED PERMIT|\bCOMPLETE WORK|\bINCREASE (?:THE )?(?:PROJECT )?VALUATION|\bCHANGE (?:OF )?(?:SCOPE|CONTRACTOR|ENGINEER)"
DEAD = r"expired|revoke|refund|cancel|withdrawn"  # as in core/providers/la-city-property.js
# a new house or duplex with an ADU in it: the value is for both
HOUSE_TOO = rf"(?:DUPLEX|(?:SINGLE|ONE|TWO).FAM[A-Z]*(?: DWELL?ING| RESIDENCE)?|\bSFD|\bSFR)\b[^.]{{0,90}}?(?:\bW/|\bWITH\b|\bAND\b|[+&])[^.]{{0,60}}?{ADU}|\bATT(?:ACHED|\.)? (?:[^ ]+ ){{0,2}}?{ADU}"
BESIDE = r"\b(?:OVER|ABOVE|WITH|ATTACHED TO)(?: (?:A|AN|THE|\(E\)|EXISTING|ATT[A-Z.]*|DET[A-Z.]*|[0-9A-Z]+.CAR))* GARAGE|\bW/ ?(?:(?:\(E\)|EXISTING|ATT[A-Z.]*|DET[A-Z.]*|[0-9A-Z]+.CAR) )*GARAGE"  # a garage named only for where the converted room is
GARAGE = rf"CONV[A-Z]*\b[^.]{{0,90}}?\bGARAGE|GARAGE CONV|GARAGE[^.]{{0,60}}?\b(?:CONV[A-Z]*|TO|INTO)\b[^.]{{0,60}}?{ADU}"
STAYS = r"GARAGE[^.]{0,40}\bREMAIN"
RULES = {
    "detached": "new building (Bldg-New) whose recorded use is Accessory Dwelling Unit, 1 ADU added by the City's own count, and the description does not attach it to another new building",
    "garage": "alteration (Bldg-Alter/Repair), 1 ADU added by the City's own count, description says a garage is converted",
    "conversion": "alteration (Bldg-Alter/Repair), 1 ADU added by the City's own count, any other existing space",
    "addition": "addition (Bldg-Addition), 1 ADU added by the City's own count",
    "junior": "alteration (Bldg-Alter/Repair), description says part of the house is converted to a junior ADU, no garage named, no full ADU in the City's own count",
}


def kinds(d):
    """One kind for each permit, or none; and how many rows each step takes away."""
    t = d.work_desc.fillna("").str.upper().str.replace(r"\s+", " ", regex=True).str.replace(r"\bA\.? ?D\.? ?U\b\.?", "ADU", regex=True).str.replace(r"\bGARGE\b", "GARAGE", regex=True)
    n = pd.to_numeric(d.adu_changed, errors="coerce")
    has = lambda rx: t.str.contains(rx, regex=True)
    junior = has(JUNIOR)
    home = d.permit_sub_type.eq("1 or 2 Family Dwelling")
    alter = d.permit_type.eq("Bldg-Alter/Repair")
    one = home & n.eq(1) & ~junior
    k = pd.Series(pd.NA, index=d.index, dtype="string")
    k[one & d.permit_type.eq("Bldg-New") & d.use_desc.eq("Accessory Dwelling Unit") & ~has(HOUSE_TOO)] = "detached"
    k[one & d.permit_type.eq("Bldg-Addition")] = "addition"
    k[one & alter] = "conversion"
    k[one & alter & t.str.replace(BESIDE, " ", regex=True).str.contains(GARAGE, regex=True) & ~has(STAYS)] = "garage"
    k[home & alter & junior & (n.isna() | n.eq(0)) & has(r"CONV") & ~has(r"GARAGE|CARPORT")] = "junior"
    changes, dead = has(CHANGES), d.status_desc.fillna("").str.contains(DEAD, case=False, regex=True)
    steps = {"cityCountAboveZero": int((n > 0).sum()), "ofAKind": int(k.notna().sum()), "changeAnotherPermit": int((k.notna() & changes).sum()), "expiredOrRefunded": int((k.notna() & ~changes & dead).sum())}
    return k.mask(changes | dead), steps


def row(g):
    q = lambda s: [round(float(x)) for x in s.quantile([.25, .5, .75])]
    a = g[g.sqft > 0]
    size = [len(a), round(float(a.sqft.median())), *q(a.value / a.sqft)] if len(a) >= MIN else [len(a), None, None, None, None]
    return [len(g), *q(g.value), int(g.year.min()), int(g.year.max()), *size]


def load(args):
    d = pd.read_parquet(args.permits)
    zips = pd.concat([pd.read_parquet(f, columns=["ain", "zipcode"]) for f in args.roll])
    zips = zips[zips.zipcode.astype("string").str.match(r"^9\d{4}$", na=False)].drop_duplicates("ain").set_index("ain").zipcode.astype("string")
    d["kind"], steps = kinds(d)
    d = d[d.kind.notna()].drop_duplicates("permit_nbr").copy()
    d["value"], d["sqft"] = (pd.to_numeric(d[c], errors="coerce").astype("float64") for c in ("valuation", "square_footage"))
    d["year"], d["zip"] = d.issue_date.str[:4].astype(int), d.apn.map(zips)
    return d, steps


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--permits", required=True); p.add_argument("--roll", action="append", required=True)
    p.add_argument("--downloaded", required=True); p.add_argument("--built", required=True); p.add_argument("--out", required=True)
    args = p.parse_args()
    d, steps = load(args)
    steps["noDeclaredValue"] = int((~(d.value > 0)).sum())
    d = d[d.value > 0]
    steps.update(used=len(d), usedWithNoZip=int(d.zip.isna().sum()))
    city = {k: row(d[d.kind == k]) for k in RULES}
    cells, thin = {}, 0
    for (z, k), g in d.groupby(["zip", "kind"]):
        if len(g) >= MIN: cells.setdefault(z, {})[k] = row(g)
        else: thin += 1
    head = {
        "source": "City of Los Angeles building permits", "dataset": "pi9x-tg5x", "url": "https://data.lacity.org/d/pi9x-tg5x", "license": "CC BY 4.0",
        "what": "Dollars declared on the permit, usually below the final cost. One- and two-family lots. Not adjusted for inflation.",
        "zipFrom": "Los Angeles County Assessor parcel roll, joined by parcel number",
        "issuedFrom": d.issue_date.min()[:10], "issuedTo": d.issue_date.max()[:10], "downloaded": args.downloaded, "built": args.built,
        "minPermits": MIN, "rows": steps, "kinds": RULES, "columns": COLUMNS,
    }
    J = lambda x: json.dumps(x, separators=(",", ":"))
    lines = [f'  "{k}": {json.dumps(v)}' for k, v in head.items()] + ['  "city": {\n' + ",\n".join(f'    "{k}": {J(v)}' for k, v in city.items()) + "\n  }"]
    lines.append('  "zips": {\n' + ",\n".join(f'    "{z}": {J({k: c[k] for k in RULES if k in c})}' for z, c in sorted(cells.items())) + "\n  }")
    with open(args.out, "w") as f: f.write("{\n" + ",\n".join(lines) + "\n}\n")
    print(json.dumps(steps), "\ncity", city, "\ncells published", {k: sum(k in c for c in cells.values()) for k in RULES}, "thin cells", thin, "zips", len(cells))
    print("thin by kind", {k: int((d[d.kind == k].groupby("zip").size() < MIN).sum()) for k in RULES})


if __name__ == "__main__":
    main()
