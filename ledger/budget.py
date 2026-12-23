# -*- coding: utf-8 -*-
"""预算信封（小钱包）。

只存 budget.json，不碰 Excel —— 预算是计划，账本是已发生。
可用上限 = 账本现金 + 本月还没到账的钱，每次请求现算。

三个概念要分清：
  1. 固定支出（吃饭 / 房租）不手动存钱，直接跟账本走：
     预算 - 本月已花 = 还剩多少。它们天然排在最前面。
  2. 活动钱包才需要手动"存"：funded 是已经预留的金额。
  3. 未分配 = 可用 - 固定支出还需 - 活动已预留。
     这个数的含义是"还能往钱包里放多少钱"。
"""
import os
import json
import time
import threading
import datetime

LOCK = threading.RLock()

STORES = ['微信零钱', '支付宝', '银行卡', '现金', '其他']

BASE_CATS = (0, 2, 4)      # 吃喝 / 交通 / 创作 —— 这三类算"基础生活"
REF_DAYS = 60


def path(here):
    return os.path.join(here, 'budget.json')


# ------------------------------------------------------------------ 参考预算
def reference(overview, days=REF_DAYS):
    """从总览反推"一个人正常活着"一个月要多少，不含房租和玩乐。"""
    rows = list(overview or [])[-days:]
    if not rows:
        return {'days': 0, 'daily': 0.0, 'month': 2700, 'cats': {},
                'other': 0.0, 'play': 0.0, 'rent': 0.0, 'from': '', 'to': ''}
    sums = [0.0] * 6
    for o in rows:
        for i in range(6):
            try:
                sums[i] += -float(o['vals'][i] or 0)
            except Exception:
                pass
    n = float(len(rows))
    daily = sum(sums[i] for i in BASE_CATS) / n
    return {
        'days': len(rows),
        'daily': round(daily, 2),
        'month': int(round(daily * 30 / 10.0) * 10),
        'cats': {'吃喝': round(sums[0] / n, 1),
                 '交通': round(sums[2] / n, 1),
                 '创作': round(sums[4] / n, 1)},
        'other': round(sums[5] / n, 1),
        'play': round(sums[1] / n, 1),
        'rent': round(sums[3] / n, 1),
        'from': rows[0]['date'],
        'to': rows[-1]['date'],
    }


# ------------------------------------------------------------------ 存储
def _num(v, d=0.0):
    try:
        return round(float(v), 2)
    except Exception:
        return d


def _pool(kind, name, amount, priority, store, day=1):
    return {'id': '', 'kind': kind, 'name': name, 'amount': float(amount),
            'funded': 0.0, 'store': store, 'priority': priority,
            'day': day, 'date': '', 'approx': False, 'note': '',
            'archived': False, 'created': int(time.time())}


def _next_id(d):
    d['seq'] = int(d.get('seq') or 0) + 1
    return 'p%03d' % d['seq']


def _normalise(d, ref):
    if not isinstance(d, dict):
        d = {}
    d.setdefault('pools', [])
    d.setdefault('seq', 0)
    d.setdefault('iseq', 0)
    d.setdefault('income', [
        {'name': '生活费', 'amount': 2100, 'day': 1, 'date': ''},
        {'name': '工作', 'amount': 3000, 'day': 20, 'date': ''},
    ])
    d.setdefault('months', {})

    # 收入项补 id / date，兼容老数据
    for it in d['income']:
        it.setdefault('date', '')
        it.setdefault('day', 1)
        it['amount'] = _num(it.get('amount'))
        it['day'] = max(0, min(28, int(it.get('day') or 0)))
        if not it.get('id'):
            d['iseq'] = int(d.get('iseq') or 0) + 1
            it['id'] = 'i%03d' % d['iseq']

    if not d['pools']:
        b = _pool('base', '吃饭和生活', (ref or {}).get('month') or 2700, 0, '微信零钱', 1)
        r = _pool('rent', '房租', 900, 1, '银行卡', 20)
        b['id'] = _next_id(d)
        r['id'] = _next_id(d)
        d['pools'] = [b, r]

    for p in d['pools']:
        p.setdefault('funded', 0.0)
        p.setdefault('store', '微信零钱')
        p.setdefault('priority', 9)
        p.setdefault('day', 1)
        p.setdefault('date', '')
        p.setdefault('approx', False)
        p.setdefault('note', '')
        p.setdefault('archived', False)
        p.setdefault('created', 0)
        p['amount'] = _num(p.get('amount'))
        p['funded'] = min(_num(p.get('funded')), p['amount']) if p['kind'] == 'event' \
            else _num(p.get('funded'))
        if p.get('store') not in STORES:
            p['store'] = '其他'
        if p.get('kind') not in ('base', 'rent', 'event'):
            p['kind'] = 'event'
        if not p.get('id'):
            p['id'] = _next_id(d)
    return d


def load(here, ref=None):
    p = path(here)
    with LOCK:
        d = {}
        if os.path.exists(p):
            try:
                with open(p, 'r', encoding='utf-8') as f:
                    d = json.load(f)
            except Exception:
                d = {}
        return _normalise(d, ref)


def save(here, d):
    p = path(here)
    tmp = p + '.tmp'
    with LOCK:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        try:
            if os.path.exists(p):
                os.replace(p, p + '.bak')
        except Exception:
            pass
        os.replace(tmp, p)


# ------------------------------------------------------------------ 本月还会到账
def _income_day(it, ym):
    """这条收入在本月的第几天；不在本月返回 None。"""
    date = (it.get('date') or '')[:10]
    if date:
        if date[:7] != ym:
            return None
        try:
            return int(date[8:10])
        except Exception:
            return None
    day = int(it.get('day') or 0)
    return day or None


def income_list(d, today):
    """本月所有收入项（含已经到账的），带上"是否已到账"。"""
    ym = today.strftime('%Y-%m')
    out = []
    for it in d.get('income') or []:
        day = _income_day(it, ym)
        if day is None:
            continue
        approx = (it.get('date') or '')[:7] == ym
        out.append({
            'id': it.get('id'), 'name': it.get('name') or '收入',
            'amount': _num(it.get('amount')), 'day': day,
            'date': (it.get('date') or '')[:10] if approx else '',
            'once': bool(approx),
            'done': day <= today.day,
        })
    out.sort(key=lambda x: (x['day'], x['name']))
    return out


def incoming(d, today):
    """按收入日历算本月还没到账的钱；手填过就用手的。"""
    ym = today.strftime('%Y-%m')
    m = (d.get('months') or {}).get(ym) or {}
    auto_items = []
    auto = 0.0
    for it in income_list(d, today):
        if it['done']:
            continue
        auto += it['amount']
        auto_items.append({'name': it['name'], 'day': it['day'],
                           'amount': it['amount'], 'once': it['once'],
                           'date': it['date'], 'id': it['id']})
    manual = m.get('incoming')
    if manual is None:
        return {'value': round(auto, 2), 'auto': round(auto, 2), 'manual': None,
                'items': auto_items, 'all': income_list(d, today)}
    return {'value': round(float(manual), 2), 'auto': round(auto, 2),
            'manual': round(float(manual), 2), 'items': auto_items,
            'all': income_list(d, today)}


# ------------------------------------------------------------------ 汇总
def state(d, cash, spent_base, paid_rent, play_by_date, today):
    inc = incoming(d, today)
    avail = round(float(cash) + inc['value'], 2)

    # 房租只认手动标记的扣款。房租水电那一栏经常混进维修、水电、物业，
    # 全算进来会让房租看起来"已经扣过了"，所以这里不碰账本分类。
    ym = today.strftime('%Y-%m')
    rent_m = (d.get('months') or {}).get(ym) or {}
    rent_items = rent_m.get('rent') or []
    rent_paid = round(sum(_num(x.get('amount')) for x in rent_items), 2)

    pools = [p for p in d['pools'] if not p.get('archived')]
    fixed = sorted([p for p in pools if p['kind'] in ('base', 'rent')],
                   key=lambda p: (p['priority'], p['created']))
    events = sorted([p for p in pools if p['kind'] == 'event'],
                    key=lambda p: (p['priority'], p['date'] or '9999', p['created']))

    out_fixed, out_events = [], []
    fixed_need = 0.0
    for p in fixed:
        spent = spent_base if p['kind'] == 'base' else rent_paid
        remain = max(0.0, p['amount'] - spent)
        fixed_need += remain
        item = dict(p, spent=round(spent, 2), remain=round(remain, 2),
                    progress=(spent / p['amount'] * 100) if p['amount'] else 0,
                    over=spent > p['amount'] and p['amount'] > 0)
        if p['kind'] == 'rent':
            item['paid_items'] = rent_items
            item['paid'] = rent_paid
        out_fixed.append(item)

    funded_events = sum(p['funded'] for p in events)
    left = round(avail - fixed_need - funded_events, 2)

    # 按优先级把剩下的钱依次塞进活动钱包
    budget_left = max(0.0, left)
    for p in events:
        need = max(0.0, p['amount'] - p['funded'])
        give = round(min(need, budget_left), 2)
        budget_left -= give
        spent = 0.0
        if p['date'] and p['date'] <= today.isoformat():
            spent = float(play_by_date.get(p['date'], 0) or 0)
        item = dict(p, spent=round(spent, 2),
                    remain=round(max(0.0, p['amount'] - p['funded']), 2),
                    progress=(p['funded'] / p['amount'] * 100) if p['amount'] else 0,
                    suggest=give,
                    over=p['funded'] > p['amount'] and p['amount'] > 0,
                    days_left=None)
        if p['date']:
            try:
                dd = (datetime.date.fromisoformat(p['date']) - today).days
                item['days_left'] = dd
            except Exception:
                pass
        out_events.append(item)

    return {
        'pools': out_fixed + out_events,
        'summary': {
            'cash': round(float(cash), 2),
            'incoming': inc,
            'avail': avail,
            'fixed_need': round(fixed_need, 2),
            'events_funded': round(funded_events, 2),
            'left': left,
            'committed': round(fixed_need + funded_events, 2),
            'rent_paid': rent_paid,
        },
        'stores': STORES,
    }


# ------------------------------------------------------------------ 操作
def apply_op(d, body, today):
    """返回 (提示文案)。所有修改都在传进来的 d 上做。"""
    act = (body.get('action') or '').strip()
    pid = body.get('id')

    def find():
        for p in d['pools']:
            if p['id'] == pid:
                return p
        return None

    if act == 'add':
        kind = body.get('kind') or 'event'
        if kind not in ('event', 'rent', 'base'):
            kind = 'event'
        name = (body.get('name') or '').strip()[:20] or '未命名'
        amount = max(0.0, _num(body.get('amount')))
        if kind == 'event':
            pri = max(0, int(body.get('priority') or 0))
            if not pri:
                pri = max([p['priority'] for p in d['pools'] if p['kind'] == 'event'] or [9]) + 1
            p = _pool('event', name, amount, pri, body.get('store') or '微信零钱')
            p['date'] = (body.get('date') or '')[:10]
            p['approx'] = bool(body.get('approx'))
        else:
            pri = 0 if kind == 'base' else 1
            p = _pool(kind, name, amount, pri,
                      body.get('store') or ('银行卡' if kind == 'rent' else '微信零钱'),
                      int(body.get('day') or (20 if kind == 'rent' else 1)))
        p['note'] = (body.get('note') or '').strip()[:40]
        p['id'] = _next_id(d)
        d['pools'].append(p)
        return '已加入「%s」' % name

    p = find()
    if act in ('edit', 'fund', 'del', 'clear', 'archive', 'restore') and not p:
        return None

    if act == 'edit':
        for k in ('name',):
            if body.get(k) is not None:
                p[k] = str(body[k]).strip()[:20] or p[k]
        if body.get('amount') is not None:
            p['amount'] = max(0.0, _num(body.get('amount')))
            if p['kind'] == 'event':
                p['funded'] = min(p['funded'], p['amount'])
        if body.get('store') and body['store'] in STORES:
            p['store'] = body['store']
        if body.get('note') is not None:
            p['note'] = str(body.get('note')).strip()[:40]
        if body.get('date') is not None and p['kind'] == 'event':
            p['date'] = str(body.get('date'))[:10]
        if body.get('approx') is not None:
            p['approx'] = bool(body.get('approx'))
        if body.get('day') is not None:
            p['day'] = max(1, min(28, int(body.get('day') or 1)))
        if body.get('priority') is not None:
            p['priority'] = max(0, int(body.get('priority')))
        return '已保存'

    if act == 'fund':
        delta = _num(body.get('delta'))
        if body.get('set') is not None:
            p['funded'] = max(0.0, _num(body.get('set')))
        else:
            p['funded'] = max(0.0, p['funded'] + delta)
        p['funded'] = min(p['funded'], p['amount']) if body.get('cap', True) else p['funded']
        return '已存入 %.0f' % p['funded']

    if act == 'clear':
        p['funded'] = 0.0
        return '已清空'

    if act == 'del':
        d['pools'] = [x for x in d['pools'] if x['id'] != pid]
        return '已删除'

    if act == 'archive':
        p['archived'] = True
        return '已归档'
    if act == 'restore':
        p['archived'] = False
        return '已恢复'

    if act == 'rent-pay':
        ym = today.strftime('%Y-%m')
        m = d['months'].setdefault(ym, {})
        rec = m.setdefault('rent', [])
        amt = _num(body.get('amount'))
        if amt <= 0 and pid and p:
            amt = _num(p.get('amount'))
        if amt <= 0:
            return '金额没填'
        rec.append({'date': (body.get('date') or today.isoformat())[:10],
                    'amount': round(amt, 2)})
        return '已记房租 %.0f' % amt

    if act == 'rent-undo':
        ym = today.strftime('%Y-%m')
        rec = (d['months'].get(ym) or {}).get('rent') or []
        if rec:
            rec.pop()
            return '已撤销最近一笔房租'
        return '本月还没记过房租'

    if act == 'income-add':
        name = (body.get('name') or '').strip()[:16] or '收入'
        amt = max(0.0, _num(body.get('amount')))
        if amt <= 0:
            return '金额没填'
        date = (body.get('date') or '')[:10]
        d['iseq'] = int(d.get('iseq') or 0) + 1
        d['income'].append({
            'id': 'i%03d' % d['iseq'], 'name': name, 'amount': amt,
            'day': 0 if date else max(1, min(28, int(body.get('day') or 1))),
            'date': date,
        })
        return '已加入「%s」' % name

    if act == 'income-edit':
        for it in d['income']:
            if it.get('id') != pid:
                continue
            if body.get('name') is not None:
                it['name'] = str(body['name']).strip()[:16] or it['name']
            if body.get('amount') is not None:
                it['amount'] = max(0.0, _num(body['amount']))
            if body.get('date') is not None:
                date = str(body['date'])[:10]
                it['date'] = date
                if date:
                    it['day'] = 0
            if body.get('day') is not None and not it.get('date'):
                it['day'] = max(1, min(28, int(body['day']) or 1))
            return '已保存'
        return None

    if act == 'income-del':
        before = len(d['income'])
        d['income'] = [x for x in d['income'] if x.get('id') != pid]
        return '已删除' if len(d['income']) < before else None

    if act == 'income':
        ym = today.strftime('%Y-%m')
        m = d['months'].setdefault(ym, {})
        if body.get('value') in (None, ''):
            m.pop('incoming', None)
            return '已恢复自动'
        m['incoming'] = max(0.0, _num(body.get('value')))
        return '本月还会到账改为 %.0f' % m['incoming']

    if act == 'auto':
        return 'ok'

    return None


def auto_fill(d, cash, spent_base, paid_rent, play_by_date, today):
    """按优先级把未分配的钱一次填满活动钱包，返回填入总额。"""
    st = state(d, cash, spent_base, paid_rent, play_by_date, today)
    total = 0.0
    for item in st['pools']:
        if item['kind'] != 'event':
            continue
        give = item.get('suggest') or 0
        if give <= 0:
            continue
        for p in d['pools']:
            if p['id'] == item['id']:
                p['funded'] = round(min(p['amount'], p['funded'] + give), 2)
                total += give
    return round(total, 2)


# ------------------------------------------------------------------ 导出
def to_markdown(st):
    """把当前预算状态摊成一份自解释的 Markdown，给 AI 读。

    写清楚每个数字是怎么来的，免得外部只看表就误读：
    比如"可用"含未到账，"房租已花"只认手动扣款。
    """
    s = st.get('summary') or {}
    inc = s.get('incoming') or {}
    ref = st.get('ref') or {}
    pools = st.get('pools') or []
    fixed = [p for p in pools if p.get('kind') in ('base', 'rent')]
    events = [p for p in pools if p.get('kind') == 'event']
    archived = st.get('archived') or []

    def m(x):
        return '{:,.2f}'.format(_num(x))

    def signed_days(p):
        d = p.get('days_left')
        if d is None:
            return '—'
        if d > 0:
            return '%d 天后' % d
        if d == 0:
            return '就是今天'
        return '已过 %d 天' % (-d)

    L = []
    L.append('# 预算快照 · %s' % (st.get('today') or ''))
    L.append('')
    L.append('导出于 %s，账期 %s。金额单位：人民币元。' %
             (datetime.datetime.now().strftime('%Y-%m-%d %H:%M'), st.get('month') or ''))
    L.append('')
    L.append('## 一、总览')
    L.append('')
    L.append('| 项目 | 金额 | 含义 |')
    L.append('|---|---:|---|')
    L.append('| 现金 | %s | 账本最后一天的现金余额 |' % m(s.get('cash')))
    L.append('| 本月还会到账 | %s | 今天之后还没到的收入合计 |' % m(inc.get('value')))
    L.append('| 可用 | %s | 现金 + 还会到账 |' % m(s.get('avail')))
    L.append('| 已锁定 | %s | 固定支出还需 + 活动已预留 |' % m(s.get('committed')))
    L.append('| 可分配 | %s | 可用 − 已锁定 |' % m(s.get('left')))
    L.append('')
    if inc.get('manual') is not None:
        L.append('> 本月"还会到账"是手填值 %s（自动算出来是 %s），手填优先。'
                 % (m(inc.get('manual')), m(inc.get('auto'))))
        L.append('')

    L.append('## 二、固定支出（最优先，不手动存钱，直接跟账本）')
    L.append('')
    L.append('| 项目 | 预算 | 本月已花 | 还剩 | 说明 |')
    L.append('|---|---:|---:|---:|---|')
    for p in fixed:
        if p['kind'] == 'base':
            note = '自动跟账本「吃喝 + 交通 + 创作」，不吃玩乐和其他'
        else:
            note = '每月 %s 号交租；本月%s' % (
                p.get('day') or 20,
                '已手动记扣款 %s' % m(p.get('paid')) if p.get('paid') else '还没扣')
        L.append('| %s | %s | %s | %s | %s |' % (
            p.get('name'), m(p.get('amount')), m(p.get('spent')), m(p.get('remain')), note))
    L.append('')
    if ref.get('days'):
        L.append('吃饭参考值：近 %d 天日均 %s × 30 = **%s**（只算吃喝/交通/创作）。'
                 % (ref.get('days'), m(ref.get('daily')), m(ref.get('month'))))
        L.append('')

    L.append('## 三、活动钱包（按优先级，小的先排）')
    L.append('')
    if events:
        L.append('| 优先级 | 项目 | 预算 | 已预存 | 还差 | 日期 | 倒计时 | 存在哪 | 精度 |')
        L.append('|---:|---|---:|---:|---:|---|---|---|---|')
        for p in events:
            L.append('| %s | %s | %s | %s | %s | %s | %s | %s | %s |' % (
                p.get('priority'), p.get('name'), m(p.get('amount')), m(p.get('funded')),
                m(max(0.0, _num(p.get('amount')) - _num(p.get('funded')))),
                (p.get('date') or '未定'), signed_days(p),
                p.get('store') or '未指定', '大概' if p.get('approx') else '精确'))
        L.append('')
    else:
        L.append('（暂无）')
        L.append('')

    L.append('## 四、收入计划')
    L.append('')
    all_inc = inc.get('all') or []
    if all_inc:
        L.append('| 日期 | 项目 | 金额 | 状态 | 类型 |')
        L.append('|---|---|---:|---|---|')
        for it in all_inc:
            L.append('| %s 号 | %s | %s | %s | %s |' % (
                it.get('day'), it.get('name'), m(it.get('amount')),
                '已到账' if it.get('done') else '未到账',
                '一次性' if it.get('once') else '每月固定'))
        L.append('')
    else:
        L.append('（本月没有登记的固定收入）')
        L.append('')

    if archived:
        L.append('## 五、已完成 / 已归档')
        L.append('')
        for p in archived:
            L.append('- %s（%s）' % (p.get('name'), m(p.get('amount'))))
        L.append('')

    L.append('---')
    L.append('')
    L.append('### 读这份文件时的口径')
    L.append('')
    L.append('1. **可用 = 现金 + 本月还没到账的收入**。月初现金少是正常的，'
             '因为房租和工资都在 20 号前后，只看现金会误判成"严重超支"。')
    L.append('2. **固定支出不需要手动存钱**，它跟账本走：预算 − 本月已花 = 还剩。'
             '"已花"是账本里真实发生的，不是计划。')
    L.append('3. **房租只认手动记的扣款**。账本「房租水电」那一栏经常混进维修、水电、物业费，'
             '所以不能直接拿分类当房租。')
    L.append('4. **活动钱包的"已预存"是心理预留**，钱还在同一个账户里，没有真正划走。'
             '"还差"才是接下来要往里放的钱。')
    L.append('5. **可分配为负**表示按当前计划已经超支，需要砍活动或压缩固定预算。')
    L.append('')
    return '\n'.join(L)
