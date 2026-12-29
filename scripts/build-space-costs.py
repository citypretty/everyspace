#!/usr/bin/env python3
"""Declared values on City of Los Angeles building permits (data.lacity.org pi9x-tg5x, CC BY 4.0) behind ADD_COSTS in core/data/space-prices.js.
Prints counts and quartiles; copy them by hand. One request at a time, over a second apart (the site asks for a one-second crawl delay)."""
import json,subprocess,time,re,statistics as st
def q(w,sel="permit_nbr,permit_type,square_footage,valuation,work_desc,adu_changed,junior_adu,issue_date",lim=20000):
    out=subprocess.run(["curl","-s","-m","90","-G","https://data.lacity.org/resource/pi9x-tg5x.json","--data-urlencode","$select="+sel,"--data-urlencode","$where="+w,"--data-urlencode",f"$limit={lim}"],capture_output=True,text=True).stdout;time.sleep(1.2)
    d=json.loads(out)
    if isinstance(d,dict): print(d);return []
    return d
base="issue_date>='2024-12-01' AND permit_sub_type='1 or 2 Family Dwelling' AND "
f=lambda r,k: float(r.get(k) or 0)
def rep(name,rows,persf=True,lo=0,hi=1e9):
    v=sorted(f(r,'valuation') for r in rows if f(r,'valuation')>500 and lo<=f(r,'square_footage')<=hi)
    if len(v)<8: print(name,len(v),'few');return
    p=st.quantiles(v,n=4); s=''
    if persf:
        x=sorted(f(r,'valuation')/f(r,'square_footage') for r in rows if f(r,'valuation')>500 and lo<=f(r,'square_footage')<=hi and f(r,'square_footage')>0)
        s=' $/sf p25/50/75 '+str([round(a) for a in st.quantiles(x,n=4)])+f" n={len(x)} medsf "+str(st.median(sorted(f(r,'square_footage') for r in rows if lo<=f(r,'square_footage')<=hi)))
    print(name,'n',len(v),'val p25/50/75',p,s)
supp=lambda r: re.search(r'SUPPLEMENT|REBUILD|REVIS|CORRECT|SINGLE.FAMILY DWELLING W|NEW .*SFD|2-UNIT|DUPLEX',(r.get('work_desc') or '').upper())
new=[r for r in q(base+"permit_type='Bldg-New' AND adu_changed='1'") if not supp(r)]
rep('detached ADU new',new,True,300,1200)
alt=[r for r in q(base+"permit_type='Bldg-Alter/Repair' AND adu_changed='1'") if not supp(r)]
rep('garage->ADU',[r for r in alt if 'GARAGE' in r['work_desc'].upper() and re.search('CONVER',r['work_desc'].upper()) and 'STORAGE' not in r['work_desc'].upper() and not re.search(r'GARAGE TO REMAIN',r['work_desc'].upper())],False)
# the broad figure: the City's junior count (junior_adu>'0') also takes in new houses, additions and garages. scripts/build-adu-declared-costs.py prints the median of junior units alone.
j=[r for r in q(base+"junior_adu>'0'") if not supp(r)]
rep('JADU',j,False); 
add=[r for r in q(base+"permit_type='Bldg-Addition' AND upper(work_desc) like '%BEDROOM%'") if not supp(r) and not f(r,'adu_changed') and 'ADU' not in r['work_desc'].upper() and '2ND' not in r['work_desc'].upper() and 'SECOND' not in r['work_desc'].upper()]
rep('bedroom addition',add,True,100,500)
for r in add[:6]: print('  ',r['square_footage'],r['valuation'],r['work_desc'][:110])
rep('fence',q(base+"upper(work_desc) like '%FENCE%' AND permit_type in('Nonbldg-New','Bldg-New','Nonbldg-Addition')"),False)
other=re.compile(r'SUPPLEMENT|ADU|SFD|DWELLING|GARAGE|CARPORT|LAUNDRY|MECHANICAL|RETAINING|REVIS|DUPLEX|CONCRETE BLOCK|WILDFIRE|\bOF 6')
rep('shed',[r for r in q(base+"permit_type='Bldg-New' AND (upper(work_desc) like '%SHED%' OR upper(work_desc) like '%STORAGE BUILDING%' OR upper(work_desc) like '%STORAGE STRUCTURE%')") if not other.search(r['work_desc'].upper())],True,80,400)
