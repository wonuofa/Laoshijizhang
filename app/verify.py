# -*- coding: utf-8 -*-
"""阶段0 校验：只用 app/data/ledger.json 重算，跟 Excel 原始值逐项比对。
任何一项不通过就退出码 1。
"""
import openpyxl, json, sys, io, os
from collections import defaultdict
from datetime import date as _date

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(BASE, 'ledger', 'config.json'), encoding='utf-8'))
DOC = json.load(open(os.path.join(BASE, 'app', 'data', 'ledger.json'), encoding='utf-8'))
wb = openpyxl.load_workbook(CFG['xlsx'], data_only=True)
CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他', '收入']
COLS = {c: i+1 for i, c in enumerate(CATS)}

ov = [r for r in wb['总览'].iter_rows(min_row=2, values_only=True) if r[0] is not None]

fails = []

def chk(name, got, want, tol=0.005):
    ok = abs(got - want) <= tol
    if not ok:
        fails.append(f'{name}: 重算 {got:.2f} vs Excel {want:.2f} (差 {got-want:+.2f})')
    return ok

# ---------- 1. 逐日现金 ----------
by_day = defaultdict(float)
for r in DOC['records']:
    if not r['deleted']:
        by_day[r['date']] += r['amount']

# 按「总览」的连续日期推现金，没有记录的日期顺延前一天
cash = DOC['opening']['cash']
cash_series = {}
for r in ov:
    ds = r[0].date().isoformat()
    cash += by_day.get(ds, 0.0)
    cash_series[ds] = round(cash, 2)

for r in ov:
    ds = r[0].date().isoformat()
    chk(f'现金 {ds}', cash_series[ds], round(float(r[8]), 2))

# ---------- 2. 总资产 ----------
fund = {f['date']: f['price'] for f in DOC['fund']}
for r in ov:
    ds = r[0].date().isoformat()
    c = cash_series.get(ds)
    fv = fund.get(ds)
    if c is None or fv is None:
        fails.append(f'总资产 {ds}: 缺现金或基金')
        continue
    chk(f'总资产 {ds}', c + fv, round(float(r[9]), 2))

# ---------- 3. 逐日分类 ----------
cat_day = defaultdict(lambda: defaultdict(float))
for r in DOC['records']:
    if not r['deleted']:
        cat_day[r['date']][r['cat']] += r['amount']

for r in ov:
    ds = r[0].date().isoformat()
    for cat in CATS:
        got = round(cat_day[ds].get(cat, 0.0), 2)
        want = round(float(r[COLS[cat]] or 0), 2)
        if abs(got - want) > 0.005:
            fails.append(f'分类 {ds} {cat}: 重算 {got:.2f} vs Excel {want:.2f}')

# ---------- 4. 累计收入 / 支出（按分类口径，不按正负号）----------
# 说明：支出类目里可能有正数（退款/AA 收回），收入类目里可能有负数（退回），
# 所以必须按「分类」归集，才和 Excel 的 L / M 两列口径一致。
inc = sum(r['amount'] for r in DOC['records'] if not r['deleted'] and r['cat'] == '收入')
exp = -sum(r['amount'] for r in DOC['records']
           if not r['deleted'] and r['cat'] in ('吃喝', '玩乐', '交通', '房租水电', '创作', '其他'))
last = ov[-1]
chk('累计收入', round(inc, 2), round(float(last[11]), 2))
chk('累计支出', round(exp, 2), round(float(last[12]), 2))

# ---------- 5. 月度分类小计 ----------
mon = defaultdict(lambda: defaultdict(float))
for r in DOC['records']:
    if not r['deleted']:
        mon[r['date'][:7]][r['cat']] += r['amount']
for m in sorted(mon):
    for cat in CATS:
        got = round(mon[m].get(cat, 0.0), 2)
        want = round(sum(float(r[COLS[cat]] or 0) for r in ov if r[0].date().isoformat()[:7] == m), 2)
        if abs(got - want) > 0.005:
            fails.append(f'月度 {m} {cat}: 重算 {got:.2f} vs Excel {want:.2f}')

# ---------- 报告 ----------
print(f'记录 {len(DOC["records"])} 条 / 基金 {len(DOC["fund"])} 天 / 校验点 {len(ov)} 天')
print(f'期末  现金 {cash_series[ov[-1][0].date().isoformat()]:.2f}   总资产 {cash_series[ov[-1][0].date().isoformat()] + fund[ov[-1][0].date().isoformat()]:.2f}')
print(f'累计  收入 {inc:.2f}  支出 {exp:.2f}')
if fails:
    print(f'\n❌ 失败 {len(fails)} 项：')
    for f in fails[:30]:
        print('  ', f)
    sys.exit(1)
print('\n✅ 全部通过：现金 / 总资产 / 逐日分类 / 累计 / 月度，与 Excel 完全一致')
