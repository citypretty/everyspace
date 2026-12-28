#!/usr/bin/env python3
"""Office rents behind BENCHMARKS.office in core/data/space-prices.js: the GSA lease inventory (monthly XLSX linked from https://www.gsa.gov/real-estate/leasing,
U.S. government work). Usage: build-office-rents.py <file.xlsx>. Prints the count and quartiles of yearly rent per rentable sq ft in Los Angeles County."""
import re, statistics, sys, zipfile
import xml.etree.ElementTree as E
N = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
z = zipfile.ZipFile(sys.argv[1])
shared = [''.join(t.text or '' for t in s.iter(N + 't')) for s in E.fromstring(z.read('xl/sharedStrings.xml'))]
rows = []
for r in E.fromstring(z.read('xl/worksheets/sheet1.xml')).iter(N + 'row'):
    row = {}
    for c in r.iter(N + 'c'):
        v = c.find(N + 'v')
        if v is not None: row[re.match('[A-Z]+', c.get('r'))[0]] = shared[int(v.text)] if c.get('t') == 's' else v.text
    rows.append(row)
col = {name: k for k, name in rows[0].items()}
get = lambda r, name: r.get(col[name])
num = lambda r, name: float(get(r, name) or 0)
rents = [num(r, 'Current Annual Rent') / num(r, 'Lease Agreement RSF') for r in rows[1:]
         if get(r, 'State') == 'CA' and 'LOS ANGELES' in (get(r, 'County') or '').upper() and num(r, 'Percent Office') >= .9 and num(r, 'Lease Agreement RSF') and num(r, 'Current Annual Rent')]
print(len(rents), 'leases, dollars per sq ft a year, quartiles', [round(x, 2) for x in statistics.quantiles(rents, n=4)])
