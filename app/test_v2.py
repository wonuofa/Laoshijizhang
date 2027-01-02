# -*- coding: utf-8 -*-
"""v2 回归：固定支出自定义 / 自动监听 / 手动扣款 / 自定义分类 / 柱顶标签

只跑这一个文件就能验证 2026-12-02 那一轮四项改动。
"""
import asyncio, sys, io, os
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from playwright.async_api import async_playwright

URL = os.environ.get('LEDGER_URL', 'http://127.0.0.1:8890/')
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '_shots')
os.makedirs(SHOT, exist_ok=True)

VW, VH = 411, 914


def num(s):
    return float(s.replace(',', '').replace('¥', '').replace('−', '-').strip() or 0)


async def main():
    errs = []
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True)
        ctx = await b.new_context(viewport={'width': VW, 'height': VH},
                                  device_scale_factor=3.5, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
        pg.on('console', lambda m: errs.append('CONSOLE ' + m.text[:160]) if m.type == 'error' else None)
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        # 种子数据在 2026-12；把「今天」钉在 2026-12-30，测试的 todayISO() / 本月断言才不随真实日期漂
        await pg.add_init_script("""
          (() => {
            const FIXED = new Date('2026-12-30T12:00:00+08:00').getTime();
            const _Date = Date;
            class FakeDate extends _Date {
              constructor(...args) { if (args.length === 0) super(FIXED); else super(...args); }
              static now() { return FIXED; }
            }
            window.Date = FakeDate;
          })();
        """)

        await pg.goto(URL, wait_until='networkidle')
        await pg.wait_for_timeout(1000)

        # 首次使用会弹初始化设置，跳过（引导本身由 test_setup.py 专门测）
        if await pg.is_visible('#setup'):
            await pg.click('#suSkip')
            await pg.wait_for_timeout(300)

        # ---------- 1. 老结构迁移成可编辑的固定支出 ----------
        counts = await pg.evaluate("""() => ({
            fixed: S.budget.pools.filter(p => p.kind === 'fixed').length,
            legacy: S.budget.pools.filter(p => p.kind === 'base' || p.kind === 'rent').length,
            rev: S.budget.fixedRev,
            names: S.budget.pools.filter(p => p.kind === 'fixed').map(p => p.name + '/' + p.mode)
        })""")
        print('[迁移]', counts)
        assert counts['legacy'] == 0, '老 base/rent 没迁干净'
        assert counts['fixed'] >= 2, '迁移后固定支出条目不足'
        assert counts['rev'] == 1

        # ---------- 2. 预算页能看到两条，且都有自己的「改」 ----------
        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(400)
        n_fx = await pg.eval_on_selector_all('#bgFixed .pitem', 'els => els.length')
        tags = await pg.eval_on_selector_all('#bgFixed .pitem .tag', 'els => els.map(e => e.textContent)')
        print('[预算] 固定支出 %d 条，模式 %s' % (n_fx, tags))
        assert n_fx == counts['fixed']
        assert '自动' in tags and '手动' in tags

        # 自动那条：已花应该 > 0（12 月本来就有吃喝支出）
        auto_spent = await pg.evaluate("""() => {
            const r = fxRows(S.month).find(x => x.mode === 'auto');
            return { spent: r.spent, amount: r.amount, hits: r.hits };
        }""")
        print('[自动] 已花 %.2f / 预算 %.2f，命中 %d 笔' % (auto_spent['spent'], auto_spent['amount'], auto_spent['hits']))
        assert auto_spent['hits'] > 0 and auto_spent['spent'] > 0, '自动固定支出没从账本读到数'

        # ---------- 3. 新增一条自动固定支出，监听的分类要有真实支出 ----------
        # 动态挑本月花钱最多的分类，不然「已花 0 == 账本 0」这种断言等于没测
        hot = await pg.evaluate("""() => {
            const m = {};
            for (const r of liveRecords()) {
                if (r.date.slice(0,7) !== S.month || r.amount >= 0 || r.cat === '收入') continue;
                m[r.cat] = (m[r.cat] || 0) + (-r.amount);
            }
            const k = Object.keys(m).sort((a,b) => m[b] - m[a]);
            return { cat: k[0], sum: Math.round(m[k[0]] * 100) / 100 };
        }""")
        print('[基线] 本月最大支出分类 %s = %.2f' % (hot['cat'], hot['sum']))
        assert hot['sum'] > 0, '本月没有任何支出，测不了自动监听'

        await pg.click('#btnAddFixed')
        await pg.wait_for_timeout(350)
        await pg.fill('#fxName', '测试通讯')
        await pg.fill('#fxAmt', '300')
        await pg.fill('#fxDay', '10')
        await pg.click('#fxCats .chip[data-cat="%s"]' % hot['cat'])
        await pg.click('#fxSave')
        await pg.wait_for_timeout(500)
        added = await pg.evaluate("""() => {
            const p = S.budget.pools.find(x => x.name === '测试通讯' && !x.archived);
            if (!p) return null;
            const r = fxRows(S.month).find(x => x.id === p.id);
            return { mode: p.mode, listen: p.listen, spent: r.spent, day: p.day };
        }""")
        print('[新增]', added)
        assert added and added['mode'] == 'auto' and added['listen'] == [hot['cat']]
        assert added['day'] == 10
        print('[新增] 已花 %.2f，账本该分类 %.2f' % (added['spent'], hot['sum']))
        assert abs(added['spent'] - hot['sum']) < 0.01, '自动监听没有正确聚合账本'

        # ---------- 4. 手动项：记一次扣款 → 撤销 ----------
        rent_id = await pg.evaluate("() => S.budget.pools.find(p => p.mode === 'manual' && !p.archived).id")
        await pg.click('#bgFixed [data-act="fx-pay"][data-id="%s"]' % rent_id)
        await pg.wait_for_timeout(300)
        await pg.fill('#pyAmt', '900')
        await pg.click('#pySave')
        await pg.wait_for_timeout(450)
        paid = await pg.evaluate("() => fxRows(S.month).find(x => x.id === '%s').spent" % rent_id)
        print('[手动] 记扣款后已扣 %.2f' % paid)
        assert abs(paid - 900) < 0.01, '手动扣款没记上'

        await pg.click('#bgFixed [data-act="fx-undo"][data-id="%s"]' % rent_id)
        await pg.wait_for_timeout(450)
        paid2 = await pg.evaluate("() => fxRows(S.month).find(x => x.id === '%s').spent" % rent_id)
        print('[手动] 撤销后已扣 %.2f' % paid2)
        assert paid2 == 0, '撤销没生效'

        # 删掉测试条目，别把状态留脏
        await pg.evaluate("""async () => {
            const p = S.budget.pools.find(x => x.name === '测试通讯');
            p.archived = true;
            await saveBudget();
        }""")

        # ---------- 5. 自定义分类 ----------
        await pg.click('.nav button[data-v="ledger"]')
        await pg.wait_for_timeout(300)
        await pg.click('#chips .chip.add')
        await pg.wait_for_timeout(350)
        await pg.fill('#catNew', '宠物')
        await pg.click('#catAdd')
        await pg.wait_for_timeout(450)
        cats = await pg.evaluate("() => CATS.slice()")
        print('[分类]', cats)
        assert '宠物' in cats, '自定义分类没加上'
        # 抽屉重开后还在
        assert await pg.is_visible('#catNew'), '加完分类抽屉被关了'
        await pg.click('#catClose')
        await pg.wait_for_timeout(300)

        # 用新分类记一笔
        await pg.fill('#amt', '88')
        await pg.click('#chips .chip[data-cat="宠物"]')
        await pg.fill('#note', '猫粮测试')
        await pg.click('#btnAdd')
        await pg.wait_for_timeout(500)
        rec = await pg.evaluate("""() => {
            const r = liveRecords().filter(x => x.cat === '宠物');
            return r.length ? { cat: r[r.length-1].cat, amount: r[r.length-1].amount } : null;
        }""")
        print('[分类] 记一笔', rec)
        assert rec and rec['cat'] == '宠物' and abs(rec['amount'] + 88) < 0.01

        # 图表分类条能显示自定义分类
        await pg.click('.nav button[data-v="charts"]')
        await pg.wait_for_timeout(600)
        bars = await pg.eval_on_selector_all('#catBars > div', 'els => els.map(e => e.textContent)')
        print('[图表] 分类条 %d 行，含宠物: %s' % (len(bars), any('宠物' in x for x in bars)))
        assert any('宠物' in x for x in bars), '图表分类条里看不到自定义分类'

        # ---------- 6. 柱顶标签：9 月有 5 天连续超 500 ----------
        for _ in range(3):
            await pg.click('#mPrev')
            await pg.wait_for_timeout(350)
        await pg.wait_for_timeout(500)
        box = await pg.evaluate("""() => {
            const c = document.getElementById('cDay');
            const r = c.getBoundingClientRect();
            return { h: Math.round(r.height), backing: c.height };
        }""")
        print('[图表] 9 月 cDay', box)
        assert box['h'] == 168 and box['backing'] == round(168 * 3.5)
        await pg.screenshot(path=os.path.join(SHOT, 'v3_charts_sep.png'), full_page=True)

        # 再切一次月份，尺寸必须一点不变（老 bug：每切一次乘一遍 DPR）
        await pg.click('#mPrev')
        await pg.wait_for_timeout(400)
        await pg.click('#mNext')
        await pg.wait_for_timeout(400)
        box2 = await pg.evaluate("""() => {
            const c = document.getElementById('cDay');
            const r = c.getBoundingClientRect();
            return { h: Math.round(r.height), backing: c.height };
        }""")
        assert box2 == box, '切月份后 cDay 尺寸变了'

        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(450)
        await pg.screenshot(path=os.path.join(SHOT, 'v3_budget.png'), full_page=True)

        # ---------- 7. 收入计划：确认到账 / 撤销 / 自动监听 ----------
        # 上面把月份翻到 9 月了，收入这块用回当月，否则「未到账」的项对不上
        await pg.evaluate("() => { S.month = monthOf(todayISO()); }")
        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(400)

        # 找一条未到账的（本月还没到账的工资），先记下月初的 incoming
        base = await pg.evaluate("""() => {
            const s = budgetState();
            const it = s.income.find(x => !x.arrived);
            return it ? { id: it.id, amount: it.amount, incoming: s.incoming, free: s.free } : null;
        }""")
        print('[收入] 未到账项', base)
        assert base, '没有未到账的收入项，测不了确认到账'

        cash_before = await pg.evaluate("() => cashNow()")
        n_before = await pg.evaluate("() => liveRecords().length")

        await pg.click('#bgIncome [data-act="inc-ok"][data-id="%s"]' % base['id'])
        await pg.wait_for_timeout(600)
        after = await pg.evaluate("""() => {
            const s = budgetState();
            const it = s.income.find(x => x.id === '%s');
            const m = S.budget.months[it.date ? it.date.slice(0,7) : S.month] || {};
            const dn = (m.incomeDone || {})['%s'];
            const rec = dn && dn.recId ? S.records.find(r => r.id === dn.recId) : null;
            return { arrived: it.arrived, src: it.src, got: it.got, incoming: s.incoming,
                     cash: cashNow(), n: liveRecords().length,
                     recId: dn ? dn.recId : '',
                     rec: rec ? { amount: rec.amount, cat: rec.cat, deleted: rec.deleted } : null };
        }""" % (base['id'], base['id']))
        print('[收入] 确认到账后', after)
        assert after['arrived'] and after['src'] == '手动'
        assert abs(after['got'] - base['amount']) < 0.01
        assert abs(after['incoming'] - (base['incoming'] - base['amount'])) < 0.01, '到账后「本月还会到账」没减少'
        # 新增：手动确认要真的写进账本，现金跟着涨
        assert after['recId'], '确认到账没生成账本记录'
        assert after['rec'] and abs(after['rec']['amount'] - base['amount']) < 0.01, '生成的记录金额不对'
        assert after['rec']['cat'] == '收入'
        assert after['n'] == n_before + 1, '账本记录数没 +1'
        assert abs(after['cash'] - (cash_before + base['amount'])) < 0.01, '现金没跟着涨'

        await pg.click('#bgIncome [data-act="inc-undo"][data-id="%s"]' % base['id'])
        await pg.wait_for_timeout(600)
        back2 = await pg.evaluate("""() => {
            const s = budgetState();
            const it = s.income.find(x => x.id === '%s');
            return { arrived: it.arrived, incoming: s.incoming,
                     cash: cashNow(), n: liveRecords().length };
        }""" % base['id'])
        print('[收入] 撤销后', back2)
        assert not back2['arrived']
        assert abs(back2['incoming'] - base['incoming']) < 0.01
        # 撤销要把生成的那笔一起删掉（墓碑），现金回落
        assert back2['n'] == n_before, '撤销后账本记录没清掉'
        assert abs(back2['cash'] - cash_before) < 0.01, '撤销后现金没回落'

        # 自动监听：先在账本里记一笔独一份的收入，再建一条计划去认它
        await pg.click('.nav button[data-v="ledger"]')
        await pg.wait_for_timeout(300)
        await pg.click('#signIn')
        await pg.fill('#amt', '88')
        await pg.click('#chips .chip[data-cat="收入"]')
        await pg.fill('#note', '测试红包')
        await pg.click('#btnAdd')
        await pg.wait_for_timeout(500)

        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(400)
        await pg.click('#btnAddIncome')
        await pg.wait_for_timeout(350)
        await pg.fill('#iName', '测试自动收入')
        await pg.fill('#iAmt', '88')
        await pg.fill('#iMatch', '测试红包')
        await pg.wait_for_timeout(250)
        hint = await pg.inner_text('#iHint')
        print('[收入] 关键词提示:', hint.replace('\n', ' '))
        assert '账本里有' in hint, '关键词提示没识别到账本记录'
        await pg.click('#iSave')
        await pg.wait_for_timeout(450)
        auto2 = await pg.evaluate("""() => {
            const s = budgetState();
            const it = s.income.find(x => x.name === '测试自动收入');
            return it ? { mode: it.mode, arrived: it.arrived, src: it.src, got: it.got } : null;
        }""")
        print('[收入] 自动监听结果', auto2)
        assert auto2 and auto2['mode'] == 'auto' and auto2['arrived'] and auto2['src'] == '账本'
        assert abs(auto2['got'] - 88) < 0.01

        # 一笔收入记录只能兑现一项：把关键词改成跟另一项完全相同，后来的应该抢不到
        clash = await pg.evaluate("""async () => {
            const p = S.budget.income.find(x => x.name === '测试自动收入');
            const other = S.budget.income.find(x => x.name === '生活费1500部分');
            p.match = matchFor(other);
            await saveBudget();
            const s = budgetState();
            const mine = s.income.find(x => x.name === '测试自动收入');
            const total = s.income.filter(x => x.arrived).reduce((a, x) => a + x.got, 0);
            return { mineArrived: mine.arrived, total: Math.round(total * 100) / 100 };
        }""")
        print('[收入] 撞车后', clash)
        assert not clash['mineArrived'], '同一笔收入被两项同时兑现了'
        assert clash['total'] < 2000, '已到账金额被重复计算'

        await pg.evaluate("""async () => {
            S.budget.income = S.budget.income.filter(x => x.name !== '测试自动收入');
            await saveBudget();
        }""")
        await pg.click('.nav button[data-v="ledger"]')
        await pg.wait_for_timeout(300)
        await pg.evaluate("""async () => {
            for (const r of liveRecords().filter(x => x.text === '测试红包')) await deleteRecord(r.id);
        }""")

        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(350)
        await pg.screenshot(path=os.path.join(SHOT, 'v4_income.png'), full_page=True)

        # ---------- 8. 活动钱包：范围预算 / 存钱 / 花一笔 / 归属标签 ----------
        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(400)
        await pg.click('#btnAddEvent')
        await pg.wait_for_timeout(400)
        await pg.fill('#vName', '测试旅行')
        await pg.click('#vMode button[data-mode="range"]')
        await pg.wait_for_timeout(150)
        await pg.fill('#vLo', '800')
        await pg.fill('#vHi', '1200')
        await pg.fill('#vDate', '2027-03-10')
        await pg.click('#vSave')
        await pg.wait_for_timeout(500)

        ev0 = await pg.evaluate("""() => {
            const p = S.budget.pools.find(x => x.name === '测试旅行');
            const r = evRows(S.month).find(x => x.id === p.id);
            return { id: p.id, type: p.type, lo: r.lo, hi: r.hi, exact: r.exact,
                     need: r.need, funded: r.funded, balance: r.balance };
        }""")
        print('[活动] 新建范围', ev0)
        assert ev0['type'] == 'range' and ev0['lo'] == 800 and ev0['hi'] == 1200
        assert not ev0['exact']
        assert abs(ev0['need'] - 800) < 0.01, '「还差」应该按下限算'

        # 存 300（现在统一在「改」弹窗里改已存）
        await pg.click('#bgEvents [data-act="ev-edit"][data-id="%s"]' % ev0['id'])
        await pg.wait_for_timeout(300)
        await pg.fill('#vFunded', '300')
        await pg.click('#vSave')
        await pg.wait_for_timeout(450)
        ev1 = await pg.evaluate("""() => {
            const r = evRows(S.month).find(x => x.id === '%s');
            return { funded: r.funded, need: r.need };
        }""" % ev0['id'])
        print('[活动] 存钱后', ev1)
        assert abs(ev1['funded'] - 300) < 0.01
        assert abs(ev1['need'] - 500) < 0.01

        # 从钱包花 120（分类仍是「玩乐」，不是活动名）
        cat_before = await pg.evaluate("""() => Math.round(-monthAgg(S.month)['玩乐'] * 100) / 100""")
        await pg.click('#bgEvents [data-act="ev-pay"][data-id="%s"]' % ev0['id'])
        await pg.wait_for_timeout(300)
        await pg.fill('#qAmt', '120')
        await pg.select_option('#qCat', '玩乐')
        await pg.fill('#qText', '门票')
        await pg.click('#qSave')
        await pg.wait_for_timeout(500)

        ev2 = await pg.evaluate("""() => {
            const r = evRows(S.month).find(x => x.id === '%s');
            const rec = liveRecords().find(x => x.pool === r.id && x.text === '门票');
            return { spent: r.net, balance: r.balance,
                     rec: rec ? { amount: rec.amount, cat: rec.cat, pool: rec.pool } : null };
        }""" % ev0['id'])
        print('[活动] 花一笔后', ev2)
        assert ev2['rec'] and abs(ev2['rec']['amount'] + 120) < 0.01, '钱包支出没进账本'
        assert ev2['rec']['cat'] == '玩乐', '钱包支出不该改分类'
        assert abs(ev2['spent'] - 120) < 0.01
        assert abs(ev2['balance'] - 180) < 0.01

        # 分类统计照旧（活动标签不污染吃喝玩乐）
        cat_after = await pg.evaluate("""() => Math.round(-monthAgg(S.month)['玩乐'] * 100) / 100""")
        print('[活动] 玩乐 前 %.2f 后 %.2f' % (cat_before, cat_after))
        assert abs(cat_after - (cat_before + 120)) < 0.01

        # ⚠️ 存钱不能提高「可分配」。存钱不产生账本记录，那笔钱还在现金里，
        # 只能靠「余额」把它锁住。旧算法只锁「还差」，存满之后余额被当成自由钱。
        # 单条活动的锁定 = 余额 + 还差 = max(下限, 已存) − 已花（两种写法等价，不重复）
        s0 = await pg.evaluate("""() => {
            const b = budgetState();
            const r = evRows(S.month).find(x => x.id === '%s');
            return { free: b.free, lockAll: b.evLockAll, lockM: b.evLockMonth,
                     lo: r.lo, funded: r.funded, balance: r.balance, need: r.need, net: r.net };
        }""" % ev0['id'])
        print('[锁定] 存 300 时', s0)
        assert abs(s0['balance'] - 180) < 0.01
        assert abs(s0['need'] - 500) < 0.01
        assert abs((s0['balance'] + s0['need']) - 680) < 0.01, '余额+还差 应等于 下限−已花'

        # 预算页「另有未来的活动还要占 X」：只算还没锁住的「还差」，
        # 不能把已存余额（已从现金扣过）再加一遍
        plan = await pg.evaluate("""() => {
            const b = budgetState();
            return { txt: document.querySelector('#bgAllPlan').innerText,
                     need: money(Math.round((b.evNeed - b.evNeedMonth) * 100) / 100),
                     old: money(Math.round((b.lockedAll - b.locked) * 100) / 100) };
        }""")
        print('[未来活动]', plan)
        assert plan['txt'].find(plan['need']) >= 0, '未来活动占款没按还差算：' + plan['txt']
        assert plan['need'] != plan['old'] or plan['txt'].find(plan['old']) < 0

        await pg.click('#bgEvents [data-act="ev-edit"][data-id="%s"]' % ev0['id'])
        await pg.wait_for_timeout(300)
        await pg.fill('#vFunded', '1200')      # 直接改成 1200，越过下限
        await pg.click('#vSave')
        await pg.wait_for_timeout(450)
        s1 = await pg.evaluate("""() => {
            const b = budgetState();
            const r = evRows(S.month).find(x => x.id === '%s');
            return { free: b.free, lockAll: b.evLockAll, lockM: b.evLockMonth,
                     funded: r.funded, need: r.need, balance: r.balance };
        }""" % ev0['id'])
        print('[锁定] 存满 1200 时', s1)
        assert abs(s1['funded'] - 1200) < 0.01
        assert s1['need'] == 0
        assert abs(s1['balance'] - 1080) < 0.01
        # 多存 900 → 钱包余额多 900、还差少 500，锁定净增 400
        assert abs((s1['lockAll'] - s0['lockAll']) - 400) < 0.01, '锁定增量不对'
        # 这个活动是 2027-03 的，不压「本月锁定」——
        # 但它已经存进去的钱，不该还算成「能自由花」（口径见 store.js 的 available）
        assert abs(s1['lockM'] - s0['lockM']) < 0.01, '长线活动不该压本月锁定'
        assert abs((s0['free'] - s1['free']) - (s1['balance'] - s0['balance'])) < 0.01, \
            '活动钱包余额涨多少，能自由花就该少多少'

        # 把它挪到本月：存满的钱必须立刻变成「本月锁定」。
        # 旧算法锁的是「还差」（此时为 0），所以这里会是 0，free 纹丝不动 —— 那就是 bug。
        await pg.evaluate("""async () => {
            const p = S.budget.pools.find(x => x.name === '测试旅行');
            p.date = '2026-12-20';
            await saveBudget();
            UI.renderBudget();
        }""")
        await pg.wait_for_timeout(350)
        s2 = await pg.evaluate("""() => {
            const b = budgetState();
            return { free: b.free, lockAll: b.evLockAll, lockM: b.evLockMonth };
        }""")
        print('[锁定] 改到本月后', s2)
        assert abs((s2['lockM'] - s1['lockM']) - 1080) < 0.01, \
            '活动改到本月后，钱包余额没有进「本月锁定」'
        assert s1['free'] - s2['free'] >= 1079.99, \
            '存满的钱没有从「可分配」里扣掉，等于白存'

        # 卡片本身：主数字是「还剩」，两条进度条，显示存放位置
        card = await pg.inner_text('#bgEvents .pitem:last-child')
        nbar = await pg.eval_on_selector_all('#bgEvents .pitem:last-child .bar-row', 'els => els.length')
        print('[活动] 卡片:', card.replace('\n', ' | ')[:110])
        assert '还剩' in card, '主数字应该是「还剩」'
        assert '已存' in card
        assert nbar == 2, '应该有两条进度条（已存 / 还剩），实际 %d' % nbar
        assert '微信零钱' in card, '卡片没显示存放位置'

        # 已存超过目标：百分比不能封顶在 100%（已存 1500 / 目标 1200 = 125%）
        await pg.click('#bgEvents [data-act="ev-edit"][data-id="%s"]' % ev0['id'])
        await pg.wait_for_timeout(300)
        await pg.fill('#vFunded', '1500')
        await pg.click('#vSave')
        await pg.wait_for_timeout(450)
        over = await pg.evaluate("""() => {
            const r = evRows(S.month).find(x => x.id === '%s');
            const el = [...document.querySelectorAll('#bgEvents .pitem')].find(x => x.textContent.includes('测试旅行'));
            return { pct: r.pct, txt: el ? el.innerText : '', w: el ? el.querySelector('.bar-row .bar>i').style.width : '' };
        }""" % ev0['id'])
        print('[活动] 超存', over['pct'])
        assert over['pct'] > 124.9, '已存百分比仍被封顶'
        assert '125%' in over['txt'], '卡片没显示真实的 125%'
        assert over['w'] == '100%', '进度条宽度没封顶（应满格 100%）'
        # 改回 1200，别影响后面的锁定断言
        await pg.click('#bgEvents [data-act="ev-edit"][data-id="%s"]' % ev0['id'])
        await pg.wait_for_timeout(300)
        await pg.fill('#vFunded', '1200')
        await pg.click('#vSave')
        await pg.wait_for_timeout(450)

        # 花超（已存 − 已花 + 已回 < 0）：不能再写「还剩 −X / 够了」，要显示「超 X」；
        # 而且花超后这个活动的本月锁定要归 0，不能变负数去抬高「能自由花」
        lock_before = await pg.evaluate("() => budgetState().evLockMonth")
        big_id = await pg.evaluate("""async () => {
            const r = await addRecord({ date: todayISO(), text: '测试大额支出', amount: -1400, cat: '玩乐', pool: '%s' });
            UI.renderBudget();
            return r.id;
        }""" % ev0['id'])
        await pg.wait_for_timeout(300)
        over2 = await pg.evaluate("""() => {
            const r = evRows(S.month).find(x => x.id === '%s');
            const el = [...document.querySelectorAll('#bgEvents .pitem')].find(x => x.textContent.includes('测试旅行'));
            return { balance: r.balance, txt: el ? el.innerText : '', lockM: budgetState().evLockMonth };
        }""" % ev0['id'])
        print('[活动] 花超', over2['balance'], '锁定', lock_before, '→', over2['lockM'])
        assert over2['balance'] < 0
        assert '超 ' in over2['txt'] and '够了' not in over2['txt'], '花超了卡片还写「够了」：' + over2['txt']
        assert '已花超过已存' in over2['txt'], '花超了没标出来'
        assert abs((lock_before - over2['lockM']) - 1080) < 0.01, '花超后锁定没有归 0，反而把多花的钱加回可分配了'
        await pg.evaluate("""async (id) => {
            await deleteRecord(id);
            await loadAll();
            UI.renderBudget();
        }""", big_id)
        await pg.wait_for_timeout(300)

        # 记账页：归属 chip 出现
        await pg.click('.nav button[data-v="ledger"]')
        await pg.wait_for_timeout(400)
        rowtxt = await pg.inner_text('#dayList')
        assert '测试旅行' in rowtxt, '账本行没显示归属活动'
        pool_row_visible = await pg.is_visible('#poolRow')
        print('[活动] 记账页归属行可见:', pool_row_visible)
        assert pool_row_visible

        # 归档后，归属 chip 里不再出现
        await pg.evaluate("""async () => {
            const p = S.budget.pools.find(x => x.name === '测试旅行');
            p.archived = true;
            await saveBudget();
            UI.renderChips();
        }""")
        await pg.wait_for_timeout(300)
        chips = await pg.eval_on_selector_all('#poolChips .chip', 'els => els.map(e => e.textContent)')
        print('[活动] 归档后归属 chips', chips)
        assert '测试旅行' not in chips

        # 清理
        await pg.evaluate("""async () => {
            for (const r of liveRecords().filter(x => x.text === '门票')) await deleteRecord(r.id);
            const p = S.budget.pools.find(x => x.name === '测试旅行');
            if (p) S.budget.pools = S.budget.pools.filter(x => x.id !== p.id);
            await saveBudget();
        }""")

        # ---------- 11. 债务：影响现金，不影响收支 ----------
        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(400)
        d0 = await pg.evaluate("() => ({ cash: cashNow(), net: netNow(), exp: monthExpense(S.month), owe: oweLeft(), owed: owedLeft() })")
        print('[债务] 起点', d0)
        assert d0['owe'] == 0 and d0['owed'] == 0

        # 记账页也该有入口：没债务时直接开新建
        await pg.click('.nav button[data-v="ledger"]'); await pg.wait_for_timeout(300)
        assert await pg.is_visible('#btnDebtQuick'), '记账页没有借钱入口'
        await pg.click('#btnDebtQuick'); await pg.wait_for_timeout(400)
        assert await pg.is_visible('#dName'), '空库时点入口应直接开新建'
        await pg.click('#dCancel'); await pg.wait_for_timeout(250)
        await pg.click('.nav button[data-v="budget"]'); await pg.wait_for_timeout(300)

        # 借入 3000（默认方向借出，点成借入）
        await pg.click('#btnAddDebt'); await pg.wait_for_timeout(400)
        await pg.click('#sheetIn [data-k="借入"]'); await pg.wait_for_timeout(120)
        await pg.fill('#dName', '测试借款')
        await pg.fill('#dAmt', '3000')
        await pg.fill('#dDue', '2027-06-30')
        await pg.click('#dSave'); await pg.wait_for_timeout(700)
        d1 = await pg.evaluate("() => ({ cash: cashNow(), net: netNow(), exp: monthExpense(S.month), owe: oweLeft(), n: contactRows({includeSettled:false}).length })")
        print('[债务] 借入 3000', d1)
        assert abs(d1['cash'] - (d0['cash'] + 3000)) < 0.01, '借入后现金没涨'
        assert abs(d1['net'] - d0['net']) < 0.01, '借入不该改变净资产'
        assert abs(d1['owe'] - 3000) < 0.01
        assert abs(d1['exp'] - d0['exp']) < 0.01, '负债被算进支出了'
        assert d1['n'] == 1

        # 还一笔 1000
        card = pg.locator('#bgDebts .debt-card', has_text='测试借款')
        await card.locator('[data-act="debt-repay"]').click(); await pg.wait_for_timeout(400)
        await pg.fill('#rAmt', '1000')
        await pg.click('#rSave'); await pg.wait_for_timeout(700)
        d2 = await pg.evaluate("() => ({ cash: cashNow(), net: netNow(), owe: oweLeft() })")
        print('[债务] 还 1000', d2)
        assert abs(d2['cash'] - (d1['cash'] - 1000)) < 0.01
        assert abs(d2['owe'] - 2000) < 0.01
        assert abs(d2['net'] - d0['net']) < 0.01, '还款不该改变净资产'

        # 借出 500
        await pg.click('#btnAddDebt'); await pg.wait_for_timeout(400)
        await pg.fill('#dName', '测试出借')
        await pg.fill('#dAmt', '500')
        await pg.click('#dSave'); await pg.wait_for_timeout(700)
        d3 = await pg.evaluate("() => ({ cash: cashNow(), net: netNow(), owed: owedLeft(), rows: contactRows({includeSettled:false}).length })")
        print('[债务] 借出 500', d3)
        assert abs(d3['cash'] - (d2['cash'] - 500)) < 0.01
        assert abs(d3['owed'] - 500) < 0.01
        assert abs(d3['net'] - d0['net']) < 0.01, '借出不该改变净资产'
        assert d3['rows'] == 2

        # 记账页：借出那一行不计支出，日抬头也不能把它算成「支出」
        await pg.click('.nav button[data-v="ledger"]'); await pg.wait_for_timeout(300)
        head = await pg.evaluate("""() => {
            const d = [...document.querySelectorAll('#dayList .day')].find(x => x.textContent.includes('测试出借'));
            return d ? d.querySelector('.day-h .sum').textContent : 'NOTFOUND';
        }""")
        print('[债务] 借出日抬头', head)
        assert '500' not in head, '借出被算成当天支出了'

        # 有债务后，记账页入口按对象列出，并带自动删除开关
        await pg.click('#btnDebtQuick'); await pg.wait_for_timeout(400)
        txt = await pg.inner_text('#sheetIn')
        print('[债务] 快捷入口', txt.replace('\n', ' | ')[:80])
        assert '新的借款' in txt and '测试出借' in txt and '结清后自动删除' in txt
        await pg.click('#dqClose'); await pg.wait_for_timeout(250)
        await pg.click('.nav button[data-v="budget"]'); await pg.wait_for_timeout(300)

        # 预算页顺序：债务要在固定支出上面
        order = await pg.evaluate("() => [...document.querySelectorAll('#view-budget .sec-t')].map(e => e.textContent.trim().split(' ')[0])")
        print('[债务] 预算页顺序', order)
        assert order.index('债务') < order.index('固定支出'), '债务该在固定支出上面'

        # 负债不能出现在分类统计里
        cats = await pg.evaluate("() => { const a = monthAgg(S.month); return Object.keys(a).filter(k => a[k] !== 0); }")
        print('[债务] 本月分类', cats)
        assert '负债' not in cats, '负债跑进分类统计了'

        # 清掉测试债务（对象 + 流水）
        await pg.evaluate("""async () => {
            for (const r of liveAll()) {
                if (r.cat === '负债' && r.text.includes('测试')) await deleteRecord(r.id);
            }
            for (const c of (S.debtContacts || [])) {
                if (c.name.startsWith('测试')) await DB.put('debtContacts', { ...c, deleted: true, updated_at: Date.now() });
            }
            await loadAll();
        }""")
        await pg.wait_for_timeout(400)

        # 清理自定义分类和测试账
        await pg.evaluate("""async () => {
            for (const r of liveRecords().filter(x => x.cat === '宠物')) await deleteRecord(r.id);
            await delCat('宠物');
        }""")

        # ---------- 9. 图表页：五张新图 + 可折叠 ----------
        await pg.click('.nav button[data-v="charts"]')
        await pg.wait_for_timeout(500)
        n_card = await pg.eval_on_selector_all('#view-charts .card.fold', 'e => e.length')
        n_closed = await pg.eval_on_selector_all('#view-charts .card.fold.closed', 'e => e.length')
        print('[图表] 卡片 %d 张，默认折叠 %d 张' % (n_card, n_closed))
        assert n_card == 33, '应该有 33 张图表卡片'
        assert n_closed == 29, '只剩「常用」那四张该默认展开'
        open4 = await pg.evaluate("() => [...document.querySelectorAll('.chart-group[data-group=top4] .card.fold')].map(c => c.dataset.fold + (c.classList.contains('closed') ? ':folded' : ':open'))")
        print('[图表] 常用组', open4)
        assert open4 == ['cash:open', 'mv:open', 'day:open', 'ev:open'], '常用组顺序或默认展开状态不对'

        # 「月度收支」现在默认就在「常用」组里展开，只有在收起状态才点一下
        await pg.evaluate("""() => {
            const c = document.querySelector('#view-charts .card.fold[data-fold="mv"]');
            if (c && c.classList.contains('closed')) c.querySelector('.card-h').click();
        }""")
        await pg.wait_for_timeout(450)
        mv = await pg.evaluate("""() => {
            const cv = document.getElementById('cMv');
            const r = cv.getBoundingClientRect();
            return { w: r.width, h: r.height, backing: cv.width,
                     note: document.getElementById('chMvNote').textContent };
        }""")
        print('[图表] 月度收支', mv)
        assert mv['w'] > 200 and mv['h'] > 100, '展开后画布尺寸不对'
        assert mv['backing'] > 0
        assert '净' in mv['note']

        # 累计图只画净值一条，累计收支的绝对值放在脚注
        await pg.click('#view-charts .card.fold[data-fold="cum"] .card-h')
        await pg.wait_for_timeout(450)
        cums = await pg.inner_text('#cumSub')
        print('[图表] 累计脚注', cums)
        assert '累计收入' in cums and '累计支出' in cums

        # 折叠状态要写进 kv
        await pg.evaluate("""async () => {
            const c = document.querySelector('#view-charts .card.fold[data-fold="mv"]');
            if (!c.classList.contains('closed')) c.querySelector('.card-h').click();
        }""")
        await pg.wait_for_timeout(450)
        saved = await pg.evaluate("async () => await DB.kvGet('folds')")
        print('[图表] 存下的折叠状态', saved)
        assert saved and saved.get('mv') is False, '折叠状态没存下来'

        # 分类趋势图例
        await pg.click('#view-charts .card.fold[data-fold="stack"] .card-h')
        await pg.wait_for_timeout(450)
        leg = (await pg.inner_text('#stkLegend')).strip()
        print('[图表] 分类图例', leg)
        assert leg, '分类趋势图例为空'

        # 后加的五张：展开后要有画布尺寸、摘要不为空
        for k in ['hist', 'year', 'week', 'kline', 'top']:
            await pg.click(f'#view-charts .card.fold[data-fold="{k}"] .card-h')
            await pg.wait_for_timeout(320)
        five = await pg.evaluate("""() => ({
            hist: document.getElementById('chHistNote').textContent,
            histSub: document.getElementById('histSub').textContent,
            year: document.getElementById('chYearNote').textContent,
            week: document.getElementById('chWeekNote').textContent,
            kline: document.getElementById('chKlNote').textContent,
            topRows: document.querySelectorAll('#topList > div').length,
            sizes: ['cHist','cYear','cWeek','cKl'].map(id => {
                const c = document.getElementById(id);
                return c.width > 0 && c.height > 0;
            })
        })""")
        print('[图表] 后五张', five)
        assert all(five['sizes']), '有画布没尺寸'
        assert '笔' in five['hist']
        assert '天' in five['year']
        assert '周' in five['week']
        assert '涨' in five['kline']
        assert five['topRows'] >= 1, '本月最大五笔没有内容'

        # 第三波五张
        for k in ['cmp', 'note', 'dv', 'days', 'streak']:
            await pg.click(f'#view-charts .card.fold[data-fold="{k}"] .card-h')
            await pg.wait_for_timeout(320)
        more = await pg.evaluate("""() => ({
            cmp: document.getElementById('chCmpNote').textContent,
            note: document.getElementById('chNoteNote').textContent,
            dv: document.getElementById('chDvNote').textContent,
            days: document.getElementById('chDaysNote').textContent,
            streak: document.getElementById('chStreakNote').textContent,
            noteRows: document.querySelectorAll('#noteRank > div').length,
            dayRows: document.querySelectorAll('#topDays > div').length,
            cmpSize: (() => { const c = document.getElementById('cCmp'); return c.width > 0 && c.height > 0; })(),
            dvSize: (() => { const c = document.getElementById('cDv'); return c.width > 0 && c.height > 0; })()
        })""")
        print('[图表] 第三波', more)
        assert more['cmpSize'] and more['dvSize'], '对比图/堆叠图画布没尺寸'
        assert '同期' in more['cmp']
        assert '名' in more['note']
        assert '%' in more['dv']
        assert more['noteRows'] >= 1 and more['dayRows'] >= 1
        assert '天' in more['streak']

        # 高铁换算
        await pg.click('#view-charts .card.fold[data-fold="hsr"] .card-h')
        await pg.wait_for_timeout(350)
        hsr = await pg.evaluate("""() => ({
            note: document.getElementById('chHsrNote').textContent,
            rows: document.querySelectorAll('#hsrBox > div').length,
            txt: document.getElementById('hsrBox').innerText.slice(0, 40)
        })""")
        print('[图表] 高铁', hsr)
        assert '公里' in hsr['note']
        assert hsr['rows'] >= 3, '高铁城市太少'

        # 第四波：K 线 + 六张
        for k in ['kline', 'runway', 'income', 'matrix', 'scatter', 'ma', 'vol']:
            await pg.click(f'#view-charts .card.fold[data-fold="{k}"] .card-h')
            await pg.wait_for_timeout(320)
        last = await pg.evaluate("""() => ({
            kl: document.getElementById('chKlNote').textContent,
            run: document.getElementById('chRunNote').textContent,
            inc: document.getElementById('chIncNote').textContent,
            mx: document.getElementById('chMxNote').textContent,
            dot: document.getElementById('chScNote').textContent,
            ma: document.getElementById('chMaNote').textContent,
            vol: document.getElementById('chVolNote').textContent,
            sizes: ['cKl','cMx','cDot','cMa'].map(id => { const c = document.getElementById(id); return c.width > 0 && c.height > 0; })
        })""")
        print('[图表] 第四波', last)
        assert all(last['sizes']), '有画布没尺寸'
        assert '涨' in last['kl']
        assert '天' in last['run']
        assert '共' in last['inc']
        assert '类' in last['mx']
        assert '笔' in last['dot']
        assert '/天' in last['ma']
        assert '类' in last['vol']

        # 财务状态：四格 + 三条线
        fin = await pg.evaluate("""() => ({
            box: document.getElementById('finBox').innerText.replace(/\\n/g, ' '),
            note: document.getElementById('chCashNote').textContent,
            size: (() => { const c = document.getElementById('cCash'); return c.width > 0 && c.height > 0; })()
        })""")
        print('[图表] 财务状态', fin)
        assert fin['size']
        assert '净资产' in fin['box'] and '现金' in fin['box'] and '欠款' in fin['box']

        # 第五波八张 + 分组 + 排序
        for k in ['median', 'big', 'reserve', 'lag', 'half', 'evday', 'count', 'wmonth']:
            await pg.click(f'#view-charts .card.fold[data-fold="{k}"] .card-h')
            await pg.wait_for_timeout(280)
        wave5 = await pg.evaluate("""() => ({
            md: document.getElementById('chMdNote').textContent,
            bg: document.getElementById('chBgNote').textContent,
            rs: document.getElementById('chRsNote').textContent,
            lg: document.getElementById('chLgNote').textContent,
            hf: document.getElementById('chHfNote').textContent,
            ct: document.getElementById('chCtNote').textContent,
            wm: document.getElementById('chWmNote').textContent,
            g: [...document.querySelectorAll('.chart-group')].map(x => x.dataset.group + ':' + x.querySelectorAll('.card.fold').length)
        })""")
        print('[图表] 第五波', wave5)
        assert wave5['g'] == ['top4:4', 'now:10', 'struct:12', 'long:7'], '分组数量不对'
        order4 = await pg.evaluate("() => [...document.querySelectorAll('.chart-group[data-group=top4] .card.fold')].map(c => c.dataset.fold)")
        assert order4 == ['cash', 'mv', 'day', 'ev'], '常用组顺序不对'
        assert '中位' in wave5['md']
        assert '%' in wave5['bg']
        assert '个月' in wave5['rs']
        assert '天' in wave5['lg']
        assert '号' in wave5['hf']
        assert '次' in wave5['ct']

        # 排序：进入编辑模式 → 上移 → 隐藏 → 存 kv
        await pg.click('#btnArrange'); await pg.wait_for_timeout(400)
        assert await pg.evaluate("() => document.getElementById('view-charts').classList.contains('arranging')")
        nbtn = await pg.eval_on_selector_all('#view-charts .arrange-btns', 'e => e.length')
        print('[排序] 按钮组', nbtn)
        assert nbtn == 33, '编辑模式下每张卡都该有按钮'
        before = await pg.evaluate("() => [...document.querySelectorAll('.chart-group[data-group=now] > .chart-group-b > .card.fold')].slice(0,3).map(c=>c.dataset.fold)")
        await pg.click(f'.chart-group[data-group="now"] .card.fold[data-fold="{before[2]}"] [data-mv="-1"]')
        await pg.wait_for_timeout(350)
        after = await pg.evaluate("() => [...document.querySelectorAll('.chart-group[data-group=now] > .chart-group-b > .card.fold')].slice(0,3).map(c=>c.dataset.fold)")
        print('[排序]', before, '→', after)
        assert after[1] == before[2], '上移没生效'
        lay = await pg.evaluate("async () => await DB.kvGet('chartLayout')")
        assert lay and lay.get('order') and lay['order'].get('now'), '排序没存进 kv'
        await pg.click('#btnArrange'); await pg.wait_for_timeout(300)
        assert not await pg.evaluate("() => document.getElementById('view-charts').classList.contains('arranging')")

        # ---------- 10. 预算用词：通俗 / 专业 两套 ----------
        await pg.click('.nav button[data-v="budget"]')
        await pg.wait_for_timeout(450)
        plain = await pg.evaluate("""() => ({
            terms: S.terms,
            labels: [...document.querySelectorAll('#bgNums .bg-num .lb')].map(e => e.textContent),
            vals: [...document.querySelectorAll('#bgNums .bg-num .v')].map(e => e.textContent),
            eq: document.getElementById('bgEq').textContent
        })""")
        print('[用词] 通俗', plain)
        assert plain['terms'] == 'plain'
        assert '手上有' in plain['labels'] and '能自由花' in plain['labels']
        assert '可分配' not in plain['labels']

        # 切到专业：只换词，数字必须一模一样
        await pg.evaluate("""async () => {
            S.terms = 'pro'; await DB.kvSet('terms', 'pro'); UI.renderBudget();
        }""")
        await pg.wait_for_timeout(450)
        pro = await pg.evaluate("""() => ({
            labels: [...document.querySelectorAll('#bgNums .bg-num .lb')].map(e => e.textContent),
            vals: [...document.querySelectorAll('#bgNums .bg-num .v')].map(e => e.textContent),
            eq: document.getElementById('bgEq').textContent
        })""")
        print('[用词] 专业', pro)
        assert '可用' in pro['labels'] and '可分配' in pro['labels']
        # 切词不能动数：除了第一格（专业模式显示「可用」= 现金 + 未到账），其余三格必须一致
        assert pro['vals'][1:] == plain['vals'][1:], '切换用词改动了数字'
        assert float(pro['vals'][0].replace(',', '')) > float(plain['vals'][0].replace(',', '')), \
            '专业模式第一格应该是「可用」（现金 + 未到账），比现金大'

        # 切回去，别影响后面的用例
        await pg.evaluate("""async () => {
            S.terms = 'plain'; await DB.kvSet('terms', 'plain'); UI.renderBudget();
        }""")
        await pg.wait_for_timeout(300)

        await b.close()

    if errs:
        print('\n'.join(errs))
        raise SystemExit('有 JS 报错')
    print('\n✅ v2 全部通过，无 JS 错误')


asyncio.run(main())
