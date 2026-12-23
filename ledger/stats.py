# -*- coding: utf-8 -*-
"""从总览行派生仪表盘需要的全部统计。"""
import datetime
from collections import defaultdict

CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他']
CAT_IDX = {c: i for i, c in enumerate(CATS)}


def _month_of(iso):
    return iso[:7]


def build(data, today=None):
    today = today or datetime.date.today()
    today_iso = today.isoformat()
    detail = data['detail']
    ov = data['overview']

    if not ov:
        return {'empty': True}

    latest = ov[-1]

    # ---------- 指标卡 ----------
    cur_m = today_iso[:7]
    prev_d = (today.replace(day=1) - datetime.timedelta(days=1))
    prev_m = prev_d.isoformat()[:7]

    def month_sum(m):
        out = 0.0
        inc = 0.0
        cats = [0.0] * 6
        for o in ov:
            if _month_of(o['date']) != m:
                continue
            for i in range(6):
                cats[i] += o['vals'][i]
            out += -sum(o['vals'][:6])
            inc += o['vals'][6]
        return {'out': round(out, 2), 'in': round(inc, 2),
                'net': round(inc - out, 2),
                'cats': [round(c, 2) for c in cats]}

    this_m = month_sum(cur_m)
    last_m = month_sum(prev_m)

    # ---------- 今日 ----------
    td_out = td_in = 0.0
    for x in detail:
        if x['date'] == today_iso:
            if x['amount'] < 0:
                td_out += -x['amount']
            else:
                td_in += x['amount']

    # ---------- 近 7 天日均 ----------
    tail = ov[-7:]
    d7 = -sum(sum(o['vals'][:6]) for o in tail) / max(len(tail), 1)

    # ---------- 序列 ----------
    series = {
        'dates': [o['date'] for o in ov],
        'cash': [o['cash'] for o in ov],
        'total': [o['total'] for o in ov],
        'fund': [o['fund'] or 0 for o in ov],
        'cum_in': [o['cum_in'] for o in ov],
        'cum_exp': [o['cum_exp'] for o in ov],
        'daily': [round(-sum(o['vals'][:6]), 2) for o in ov],
    }

    # ---------- 全期分类 ----------
    all_cats = [0.0] * 6
    for o in ov:
        for i in range(6):
            all_cats[i] += o['vals'][i]
    all_cats = [round(v, 2) for v in all_cats]

    last_detail = max((x['date'] for x in detail), default=None)

    return {
        'empty': False,
        'today': today_iso,
        'latest_date': latest['date'],
        'cash': latest['cash'],
        'total': latest['total'],
        'fund': latest['fund'],
        'base_cash': data['base_cash'],
        'today_out': round(td_out, 2),
        'today_in': round(td_in, 2),
        'month': cur_m,
        'this_month': this_m,
        'last_month': last_m,
        'avg7': round(d7, 2),
        'cats': CATS,
        'all_cats': all_cats,
        'series': series,
        'last_detail_date': last_detail,
        'days': len(ov),
    }
