#!/usr/bin/env python3
"""Builds core/data/adu-declared-costs.json: what ADUs were declared to cost on City of Los Angeles building permits, by ZIP code and kind.

  python3 -I scripts/build-adu-declared-costs.py --permits P.parquet --roll NEWEST.parquet [--roll OLDER.parquet ...] --downloaded YYYY-MM-DD --built YYYY-MM-DD --out core/data/adu-declared-costs.json

--permits: data.lacity.org pi9x-tg5x (permits issued from 2020, CC BY 4.0), residential building permits, with these columns: permit_nbr, apn, permit_type,
  permit_sub_type, use_desc, issue_date, status_desc, adu_changed, square_footage, valuation, work_desc. The older table (dyxf-7hc4, 2010 to 2019) is not used:
  its dollars are too old to stand beside today's.
--roll: Los Angeles County Assessor parcel rolls (columns ain, zipcode), newest first. The permits carry no ZIP code; the roll gives the parcel's own.
A permit whose description shows work besides the one ADU is left out (OTHER_WORK): its value covers all of the work.
Only totals are written, never a permit. Needs pandas and pyarrow. The same files give the same table."""
import argparse, json, re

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
# Work besides the one ADU. The declared value covers the whole permit, so such a permit does not say what the ADU was declared to cost.
# Read on words(): the main house is SFD, an ADU of either sort is ADU.
_A = r"(?:(?:THE|AN?|ONE|TWO|NEW|FULL|HALF|1/2|3/4|ADDITIONAL|MASTER|EXISTING|\(E\)|\(N\)|[0-9]+.STORY) )*"
HOUSE_WORK = rf"REMODEL|REMODE\b|RENOVAT|REHAB|RECONFIG|RE-?LOCAT|RE-?ROOF|RE-?STUCCO|(?:INTERIOR|EXTERIOR|INT/EXT) ALTER|ALTERATIONS? TO {_A}SFD|\bSB ?-? ?9|SENATE BILL|65852\.21|\bTWO.UNIT|(?:2ND|SECOND) (?:DWELLING )?UNIT" \
    rf"|\bTO (?:(?:AN?|NEW|\(N\)) )*DUPLEX|(?:INTO|CREAT[A-Z]*|RESULT[A-Z ]*|\bCONV[A-Z]*|ALTER) {_A}DUPLEX|(?:INTO|\bCONV(?:(?!\bADU|ATT[A-Z.]* TO).){{0,60}}\bTO) {_A}SFD\b(?! INTO)" \
    rf"|(?:BATH[A-Z]*|BEDR[A-Z]*|LAUNDRY|PANTRY|CLOSET|KITCHEN|POWDER|STORAGE|SPACE|AREA|ROOM)S? (?:FOR|TO) {_A}SFD"
GONE = rf"\bCONV[A-Z]* (?:(?:THE|PORTION|PART|OF|A|\(E\)|EXISTING|ATT[A-Z.]*|DET[A-Z.]*) )*ADU\b.{{0,40}}?\b(?:IN)?TO\b|\bADU (?:BACK )?(?:IN)?TO {_A}(?:ADU|SFD|LIVING|PART|PORTION|REC|GARAGE|BED|STORAGE)|(?:REMOV|DEMO|ELIMINAT|UPGRAD)[A-Z]* {_A}ADU"
MORE_ROOMS = rf"(?:\bTO|INTO|\bADD[A-Z]*|CREAT[A-Z]*|NEW|\(N\)|ENLARGE|EXTEND) {_A}(?:BATH|POWDER|REST ?ROOM|BEDR|LAUNDRY|WET ?BAR|BAR SINK|LIVING|DINING|DEN\b|REC|STUDY)"
JUNIOR_TOO = rf"{MORE_ROOMS}|KITCHEN\b|DUPLEX|\bADDITION|\bADD\b|\bEXTEND|ENCLOS|\bREPLAC|\bREMOV|\bREPAIR|DAMAGE|REFRAME|\bNEW PATIO|\bALTER"
STRUCTURE = r"\bG[AR]{2,3}[AE]*G[AE]{1,2}|\bGARG|\bGRAGE|\bCARP(?:OR)?T|\bCAR ?PO[RT]|\b(?:REC|RECREATION(?:AL)?|GAME|POOL|HOBBY|PLAY)\.? ?R(?:OO)?M|\bREC\b|\bPOOL|STORAGE|WORK ?SHOP|\bSHED|CABANA|ACCESSORY (?:BUILDING|LIVING|STRUCTURE)|\bGYM|\bOFFICE|BREEZEWAY|\b(?:[0-9]|ONE|TWO|THREE).CAR\b|PARKING"
NEW_STRUCTURE = r"(?:\bNEW|\(N\)|PROPOSED|\bADD|ADDITION OF|BUILD|CONSTRUCT|\bW/|\bWITH|\bAND|&) (?:(?:AN?|NEW|\(N\)|ATT[A-Z.]*|DET[A-Z.]*|[0-9A-Z]+.CAR) )*(?:GARAGE|CARPORT|REC[A-Z]*\.? ?R(?:OO)?M)(?! (?:TO|INTO|CONV))|\b(?:CARPORT|REC[A-Z]*\.? ?R(?:OO)?M) ADD(?:ITION|N)(?! TO)"
HOUSE_GROWS = rf"(?:\bAND|&|;|,|\+|[0-9]\.) ?[^.;]{{0,50}}ADD(?:ITION|N)?S?\b[^.;]{{0,30}} TO (?:THE REAR OF )?{_A}SFD|\bADD(?:ITION|N)S?\b[^.;]{{0,50}} TO (?:THE REAR OF )?{_A}SFD\b[^.;]{{0,50}}(?:\bAND\b|&|;|\bWITH\b|,)|STORY SFD\b.{{0,30}}(?:\bWITH|\bW/|\bAND)|\bNEW SFD|ADD(?:ITION|N)? (?:TO|AND)[^.;]{{0,40}}SFD FOR" \
    r"|(?:^|;|\.(?![0-9])|\bAND (?=ADD))(?:(?!\bADU|;|\.(?![0-9])).)*\bADD(?:(?!\bADU|;|\.(?![0-9])).)*\bSFD\b(?:(?!\bADU|;|\.(?![0-9])).)*(?:$|;|\.(?![0-9]))"  # a sentence that adds to the main house and names no ADU
OTHER_WORK = {
    "detached": rf"{STRUCTURE}|\bSB ?-? ?9|65852\.21|DUPLEX|\bREMODEL",
    "garage": rf"{HOUSE_WORK}|{GONE}|{NEW_STRUCTURE}|ADD(?:ITION|N)?\b[^.;]{{0,60}} TO {_A}SFD",
    "conversion": rf"{HOUSE_WORK}|{GONE}|{NEW_STRUCTURE}|ADD(?:ITION|N)?\b[^.;]{{0,60}} TO {_A}SFD",
    "addition": rf"{HOUSE_WORK}|{GONE}|{NEW_STRUCTURE}|{HOUSE_GROWS}",
    "junior": rf"{HOUSE_WORK}|{GONE}|{JUNIOR_TOO}",
}
ONE_ADU = "; permits whose description shows other work are left out: "
RULES = {
    "detached": "new building (Bldg-New) whose recorded use is Accessory Dwelling Unit, 1 ADU added by the City's own count, and the description does not attach it to another new building" + ONE_ADU + "a garage, carport, parking, recreation room, storage, workshop, pool building or other structure besides the ADU",
    "garage": "alteration (Bldg-Alter/Repair), 1 ADU added by the City's own count, description says a garage is converted" + ONE_ADU + "remodeling, adding to or splitting the main house, a second conversion, a new garage, carport or recreation room",
    "conversion": "alteration (Bldg-Alter/Repair), 1 ADU added by the City's own count, any other existing space" + ONE_ADU + "as for garage",
    "addition": "addition (Bldg-Addition), 1 ADU added by the City's own count, often a garage converted and made larger" + ONE_ADU + "as for garage",
    "junior": "alteration (Bldg-Alter/Repair), description says part of the house is converted to a junior ADU, no garage named (misspelled ones included), no full ADU in the City's own count" + ONE_ADU + "remodeling or adding to the main house, new kitchens, baths or bedrooms, a duplex or a second home, a second conversion, a junior unit removed or changed to something else",
}


def words(text):
    """The description in capitals, common misspellings mended."""
    t = re.sub(r"\s+", " ", (text or "").upper())
    t = re.sub(r"\bA\.? ?D\.? ?U\b\.?", "ADU", t)
    return re.sub(r"\bG(?:ARGE|ARRAGE|ARAEGE|ARAE|ARGAE|ARGAGE|RAGE|ARAG|AR\b\.?)(?![A-Z])", "GARAGE", t)


def other_work(kind, t):
    """Whether words() of a permit of this kind show work besides the one ADU."""
    t = re.sub(r"\bNO (?:NEW |CHANGE|STRUCT|ADDITION|EXTERIOR|WORK|FOUND|SQ|INCREASE)[^.;,]*", " ", t)
    t = re.sub(r"(?:(?:JUNIOR|\bJR\.?|\(N\)|\bNEW|ATTACHED|DETACHED) )*(?:\bJ-?ADU[A-Z]*|\bADU[A-Z]*|\bA+C+[A-Z]*S+[A-Z]* D[A-Z]*L[A-Z]*(?: UN[A-Z]*)?)(?: ?\(J?ADU\))?", " ADU ", t)
    t = re.sub(r"(?:SINGLE|ONE|\b1).FAM[A-Z]* (?:DW?E[A-Z]*|RES[A-Z]*|HOME|HOUSE)|\bS\.? ?F\.? ?[DR]\b\.?|\b(?:MAIN|EXISTING|\(E\)|FRONT) (?:HOUSE|DWELLING|RESIDENCE|HOME)\b(?: UNIT)?", " SFD ", t)
    t = re.sub(r"(\(E\)|EXISTING) [0-9A-Z]+.STORY SFD", r"\1 SFD", re.sub(r"\s+", " ", t))
    t = re.sub(r"\bSFD (?:WITH|W/) ?(?:AN? )?ATT[A-Z.]* (?:[0-9A-Z]+.CAR )?GARAGE", "SFD", t)
    if re.search(OTHER_WORK[kind], t): return True
    if kind == "detached": return False
    # what is left after each "convert ... to an ADU" converts something else
    return bool(re.search(r"\bCON?VE?N?R?T", re.sub(r"\bCON?VE?N?R?[TS][A-Z]*(?:(?!\bCON?VE?N?R?[TS]).){0,170}?\bADU\b(?: CONV[A-Z]*)?|\bADU CONV[A-Z]*|\bGARAGE CONV[A-Z]*", " ", t)))


def kinds(d):
    """One kind for each permit, or none; and how many rows each step takes away."""
    import pandas as pd
    t = d.work_desc.fillna("").map(words)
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
    good = k.notna() & ~changes & ~dead
    other = pd.Series([bool(g) and other_work(a, b) for g, a, b in zip(good, k, t)], index=d.index)
    steps = {"cityCountAboveZero": int((n > 0).sum()), "ofAKind": int(k.notna().sum()), "changeAnotherPermit": int((k.notna() & changes).sum()), "expiredOrRefunded": int((k.notna() & ~changes & dead).sum()),
             "otherWorkToo": {a: int((other & k.eq(a)).sum()) for a in RULES}}
    return k.mask(changes | dead | other), steps


def row(g):
    q = lambda s: [round(float(x)) for x in s.quantile([.25, .5, .75])]
    a = g[g.sqft > 0]
    size = [len(a), round(float(a.sqft.median())), *q(a.value / a.sqft)] if len(a) >= MIN else [len(a), None, None, None, None]
    return [len(g), *q(g.value), int(g.year.min()), int(g.year.max()), *size]


def load(args):
    import pandas as pd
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
    recent = d[d.kind.eq("junior") & (d.issue_date >= "2024-12-01")].value
    print("junior units alone since 1 December 2024 (ADD_COSTS.jadu keeps the broader figure):", len(recent), "permits, median", recent.median())
    print("thin by kind", {k: int((d[d.kind == k].groupby("zip").size() < MIN).sum()) for k in RULES})


if __name__ == "__main__":
    main()
