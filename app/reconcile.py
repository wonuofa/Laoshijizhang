# -*- coding: utf-8 -*-
"""阶段0 第1步：对账。
把 Excel「明细」逐笔按天聚合，跟「总览」的 B..H 逐日比对，找出不一致。
输出到 stdout，不写任何文件。
"""
import openpyxl, json, sys, io, os
from collections import defaultdict

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(BASE, 'ledger', 'config.json'), encoding='utf-8'))
wb = openpyxl.load_workbook(CFG['xlsx'], data_only=True)

CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他', '收入']
COLS = {'吃喝': 1, '玩乐': 2, '交通': 3, '房租水电': 4, '创作': 5, '其他': 6, '收入': 7}

det = [r for r in wb['明细'].iter_rows(min_row=2, values_only=True) if r[0] is not None]
ov = [r for r in wb['总览'].iter_rows(min_row=2, values_only=True) if r[0] is not None]
det = [(r[0].date(), str(r[1] or ''), float(r[2] or 0), str(r[3] or '').strip()) for r in det]

# 明细异常分类
bad_cat = [d for d in det if d[3] not in CATS]
print('明细里不在七分类内的行:', len(bad_cat))
for b in bad_cat[:10]:
    print('   ', b)

# 明细按天按类聚合
agg = defaultdict(lambda: defaultdict(float))
for d, txt, amt, cat in det:
    agg[d][cat] += amt

# 总览按天
ovmap = {}
for r in ov:
    ovmap[r[0].date()] = r

first_det = det[0][0]
print(f'\n明细从 {first_det} 开始，之后逐日对账（容差 0.01）：')
print(f'{"日期":<12}{"分类":<8}{"明细":>10}{"总览":>10}{"差":>9}')
mismatch = 0
for d in sorted(agg):
    r = ovmap.get(d)
    if r is None:
        print(f'{d}  !! 总览里没有这一天')
        mismatch += 1
        continue
    for cat in CATS:
        mine = agg[d].get(cat, 0.0)
        theirs = float(r[COLS[cat]] or 0)
        if abs(mine - theirs) > 0.005:
            print(f'{str(d):<12}{cat:<8}{mine:>10.2f}{theirs:>10.2f}{mine-theirs:>+9.2f}')
            mismatch += 1
print(f'\n不一致条目：{mismatch}')

# 明细覆盖之前的日子：哪些天总览有非零值
print('\n明细覆盖之前（有日汇总但无逐笔）的天数：')
before = [r for r in ov if r[0].date() < first_det]
print(f'  {len(before)} 天：{before[0][0].date()} → {before[-1][0].date()}')
zero_days = [r for r in before if all(abs(float(x or 0)) < 0.005 for x in r[1:8])]
print(f'  其中七分类全为 0 的天数：{len(zero_days)}')

# 有明细的日期集合 vs 总览日期集合
ov_dates = {r[0].date() for r in ov}
det_dates = {d for d in agg}
print(f'\n总览有、明细没有的日期（明细覆盖期内）：{sorted(ov_dates - det_dates)}' )
print(f'明细有、总览没有的日期：{sorted(det_dates - ov_dates)}')

# 现金链校验
print('\n现金链校验（总览 I 列）：')
for i in range(1, len(ov)):
    prev, cur = ov[i-1], ov[i]
    delta_sum = sum(float(cur[k] or 0) for k in range(1, 8))
    d_act = float(cur[8]) - float(prev[8])
    if abs(delta_sum - d_act) > 0.005:
        print(f'  {cur[0].date()}  分类和={delta_sum:+.2f}  现金变化={d_act:+.2f}  差={delta_sum-d_act:+.2f}')
