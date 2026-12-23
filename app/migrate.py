# -*- coding: utf-8 -*-
"""阶段0 迁移：Excel → app/data/ledger.json

规则
----
1. 8/28–10/25 无逐笔，把「总览」的日分类值拆成 aggregate 记录（aggregate=true）
2. 10/26 起用「明细」的逐笔原文；已与总览核对，0 处不一致
3. 8/28 相对 8/27 期初有 -0.33 的旧数据舍入差，补一条 _adjust 记录，让链条完全闭合
4. id 用内容哈希，重复跑不会漂移
5. 删除不真删（deleted 字段），改只动 updated_at —— 为以后两端同步留位

产物
----
app/data/ledger.json   单一真相源种子
"""
import openpyxl, json, sys, io, os, hashlib, datetime
from collections import defaultdict

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(BASE, 'ledger', 'config.json'), encoding='utf-8'))
OUT = os.path.join(BASE, 'app', 'data', 'ledger.json')

CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他', '收入']
COLS = {'吃喝': 1, '玩乐': 2, '交通': 3, '房租水电': 4, '创作': 5, '其他': 6, '收入': 7}

OPENING_DATE = '2026-08-27'
OPENING_CASH = 1414.37
OPENING_FUND = 1700.00

wb = openpyxl.load_workbook(CFG['xlsx'], data_only=True)
det = [(r[0].date(), str(r[1] or '').strip(), round(float(r[2] or 0), 2), str(r[3] or '').strip())
       for r in wb['明细'].iter_rows(min_row=2, values_only=True) if r[0] is not None]
ov = [r for r in wb['总览'].iter_rows(min_row=2, values_only=True) if r[0] is not None]

def ts(d, h='12:00:00'):
    return f'{d.isoformat()}T{h}+08:00'

def rid(prefix, parts, seen):
    raw = '|'.join(str(p) for p in parts)
    h = hashlib.sha1(raw.encode('utf-8')).hexdigest()[:10]
    key = prefix + h
    n = seen.get(key, 0)
    seen[key] = n + 1
    return key if n == 0 else f'{key}-{n+1}'

records = []
seen = {}
first_det_date = det[0][0]

# ---------- 1. 无逐笔区间：日汇总 ----------
agg_days = 0
for r in ov:
    d = r[0].date()
    if d >= first_det_date:
        continue
    for cat in CATS:
        v = round(float(r[COLS[cat]] or 0), 2)
        if abs(v) < 0.005:
            continue
        records.append({
            'id': f'a{d.strftime("%Y%m%d")}{CATS.index(cat)+1}',
            'date': d.isoformat(),
            'text': '日汇总',
            'amount': v,
            'cat': cat,
            'aggregate': True,
            'deleted': False,
            'created_at': ts(d),
            'updated_at': ts(d),
        })
        agg_days += 1

# ---------- 2. 逐笔区间 ----------
for d, txt, amt, cat in det:
    records.append({
        'id': rid('r-', [d.isoformat(), txt, amt, cat], seen),
        'date': d.isoformat(),
        'text': txt,
        'amount': amt,
        'cat': cat,
        'aggregate': False,
        'deleted': False,
        'created_at': ts(d),
        'updated_at': ts(d),
    })

records.sort(key=lambda x: (x['date'], 0 if x['aggregate'] else 1, x['id']))

# ---------- 3. 现金链闭合检查 + 补差额 ----------
from datetime import date as _date

def d_(s): return _date.fromisoformat(s)

cash = OPENING_CASH
fund_of = {r[0].date().isoformat(): round(float(r[10] or 0), 2) for r in ov}
by_day = defaultdict(float)
for r in records:
    by_day[r['date']] += r['amount']

drift_total = 0.0
all_days = sorted(set(by_day) | set(fund_of))
for ds in all_days:
    cash += by_day.get(ds, 0.0)
    target = None
    for r in ov:
        if r[0].date().isoformat() == ds:
            target = round(float(r[8]), 2)
            break
    if target is not None and abs(cash - target) > 0.005:
        diff = round(target - cash, 2)
        records.append({
            'id': f'adj-{ds}',
            'date': ds,
            'text': '历史舍入差额（迁移时自动补）',
            'amount': diff,
            'cat': '_adjust',
            'aggregate': False,
            'deleted': False,
            'created_at': ts(d_(ds)),
            'updated_at': ts(d_(ds)),
        })
        drift_total += diff
        cash = target

records.sort(key=lambda x: (x['date'], x['id']))

# ---------- 4. 基金市值序列 ----------
fund = [{'date': k, 'price': v} for k, v in sorted(fund_of.items()) if v > 0]

# ---------- 5. 预算原样带上 ----------
budget = json.load(open(os.path.join(BASE, 'ledger', 'budget.json'), encoding='utf-8'))

doc = {
    'schema': 1,
    'generated_at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
    'source': '这次一定要好好记账.xlsx',
    'opening': {'date': OPENING_DATE, 'cash': OPENING_CASH, 'fund': OPENING_FUND},
    'records': records,
    'fund': fund,
    'budget': budget,
    'meta': {
        'cats': CATS,
        'detail_from': first_det_date.isoformat(),
        'aggregate_until': (first_det_date - datetime.timedelta(days=1)).isoformat(),
        'adjust_total': round(drift_total, 2),
    },
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(doc, f, ensure_ascii=False, indent=1)

# ---------- 报告 ----------
n_all = len(records)
n_agg = sum(1 for r in records if r['aggregate'])
n_adj = sum(1 for r in records if r['cat'] == '_adjust')
print(f'写入 {OUT}')
print(f'  记录总数 {n_all}  = 逐笔 {n_all-n_agg-n_adj} + 日汇总 {n_agg} + 补齐 {n_adj}')
print(f'  基金序列 {len(fund)} 条   {fund[0]["date"]} → {fund[-1]["date"]}')
print(f'  期初 {OPENING_DATE}  现金 {OPENING_CASH}  基金 {OPENING_FUND}')
print(f'  自动补差合计 {drift_total:+.2f}')
for r in records:
    if r['cat'] == '_adjust':
        print(f'    {r["date"]}  {r["amount"]:+.2f}')
print(f'  文件大小 {os.path.getsize(OUT)/1024:.1f} KB')
