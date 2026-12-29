# -*- coding: utf-8 -*-
"""债务对象模型回归：借出/借入/收回/还款、改流水同步、超付拦截、结清隐藏/自动删除、备份与数据包、旧数据迁移"""
import asyncio, sys, io, os, json
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from playwright.async_api import async_playwright

URL = os.environ.get('LEDGER_URL', 'http://127.0.0.1:8890/')

async def fresh(p):
    b = await p.chromium.launch(channel='chrome', headless=True)
    ctx = await b.new_context(viewport={'width': 411, 'height': 914}, is_mobile=True, has_touch=True)
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
    pg.on('console', lambda m: errs.append('CONSOLE ' + m.text[:200]) if m.type == 'error' else None)
    pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await pg.goto(URL, wait_until='networkidle')
    await pg.wait_for_timeout(900)
    if await pg.is_visible('#setup'):
        await pg.click('#suSkip'); await pg.wait_for_timeout(250)
    await pg.evaluate("""async () => {
        for (const st of ['records','debts','debtContacts','fund']) await DB.clear(st);
        await DB.kvSet('debtModelV2', 0);
        S.opening={date:'2026-12-01',cash:10000,fund:0};
        await DB.kvSet('opening',S.opening);
        await loadAll(); UI.renderAll();
    }""")
    return b, pg, errs

async def add_contact_debt(pg, name, amt, kind='借出'):
    await pg.click('.nav button[data-v="budget"]'); await pg.wait_for_timeout(250)
    await pg.click('#btnAddDebt'); await pg.wait_for_timeout(250)
    if kind != '借出':
        await pg.click(f'#sheetIn [data-k="{kind}"]'); await pg.wait_for_timeout(100)
    await pg.fill('#dName', name); await pg.fill('#dAmt', str(amt))
    await pg.click('#dSave'); await pg.wait_for_timeout(600)

async def main():
    async with async_playwright() as p:
        b, pg, errs = await fresh(p)
        # 1) 同名归入一个对象：李 两笔借出 500+300；萧 借入 100
        await add_contact_debt(pg, '李', 500)
        await add_contact_debt(pg, '李', 300)
        await add_contact_debt(pg, '萧', 100, '借入')
        st = await pg.evaluate("() => ({cash:cashNow(), owed:owedLeft(), owe:oweLeft(), contacts:contactRows({includeSettled:true}).map(c=>[c.name,c.owed,c.owe,c.recs.length])})")
        print('[对象]', st)
        assert abs(st['cash'] - 9300) < 0.01
        assert abs(st['owed'] - 800) < 0.01 and abs(st['owe'] - 100) < 0.01
        assert len(st['contacts']) == 2 and any(c[0]=='李' and c[3]==2 for c in st['contacts']), '同名借出应归入同一个李对象'
        assert await pg.locator('#bgDebts .debt-card').count() == 2

        # 2) 明细折叠 + 改一笔流水：借出 500 -> 300，现金/余额同步
        card = pg.locator('#bgDebts .debt-card', has_text='李')
        await card.locator('[data-act="debt-list"]').click(); await pg.wait_for_timeout(250)
        await card.locator('[data-act="debtop-edit"]').last.click(); await pg.wait_for_timeout(250)
        await pg.fill('#dAmt', '300'); await pg.click('#dSave'); await pg.wait_for_timeout(600)
        st2 = await pg.evaluate("() => ({cash:cashNow(), owed:owedLeft(), recs:S.records.filter(r=>r.cat==='负债').map(r=>[r.text,r.amount,r.deleted])})")
        print('[改金额]', st2)
        assert abs(st2['cash'] - 9500) < 0.01, '改借出金额后现金没跟着变'
        assert abs(st2['owed'] - 600) < 0.01

        # 3) 超付拦截：最多收回 600
        await pg.locator('#bgDebts .debt-card', has_text='李').locator('[data-act="debt-repay"]').click(); await pg.wait_for_timeout(250)
        await pg.fill('#rAmt', '999'); await pg.click('#rSave'); await pg.wait_for_timeout(300)
        still = await pg.evaluate("() => owedLeft()")
        assert abs(still - 600) < 0.01, '超付居然生效了'
        assert await pg.is_visible('#sheet'), '超付时弹窗应保持打开'
        await pg.fill('#rAmt', '600'); await pg.click('#rSave'); await pg.wait_for_timeout(600)
        st3 = await pg.evaluate("() => ({cash:cashNow(), owed:owedLeft(), owe:oweLeft(), list:contactRows({includeSettled:false}).map(c=>c.name)})")
        print('[结清]', st3)
        assert abs(st3['cash'] - 10100) < 0.01 and abs(st3['owed']) < 0.01
        assert '李' not in st3['list'], '结清后默认应从列表隐藏'

        # 4) 关闭自动隐藏，已结清对象仍可见
        await pg.click('.nav button[data-v="settings"]'); await pg.wait_for_timeout(250)
        await pg.click('#setDebtArchive'); await pg.wait_for_timeout(300)
        await pg.click('.nav button[data-v="budget"]'); await pg.wait_for_timeout(250)
        assert await pg.locator('#bgDebts .debt-card', has_text='李').count() == 1, '关闭隐藏后已结清对象应显示'
        txt = await pg.locator('#bgDebts .debt-card', has_text='李').inner_text()
        assert '已结清' in txt

        # 5) 自动删除条目：开启设置后，结清会删掉流水
        await pg.click('.nav button[data-v="settings"]'); await pg.wait_for_timeout(200)
        await pg.click('#setDebtAutoDel'); await pg.wait_for_timeout(250)
        await pg.click('.nav button[data-v="budget"]'); await pg.wait_for_timeout(250)
        await add_contact_debt(pg, '王', 100)
        await pg.locator('#bgDebts .debt-card', has_text='王').locator('[data-act="debt-repay"]').click(); await pg.wait_for_timeout(250)
        await pg.fill('#rAmt', '100'); await pg.click('#rSave'); await pg.wait_for_timeout(600)
        after_del = await pg.evaluate("() => ({n:S.records.filter(r=>r.cat==='负债'&&r.text.includes('王')&&!r.deleted).length, c:S.debtContacts.filter(x=>x.name==='王'&&!x.deleted).length})")
        print('[自动删除]', after_del)
        assert after_del['n'] == 0 and after_del['c'] == 0, '结清后自动删除没生效'

        # 6) 备份 packUp 带 debtContacts 和流水债务字段
        doc = await pg.evaluate("async () => { const d = await packUp(); return {contacts:d.debtContacts.length, debtRecs:d.records.filter(r=>r.cat==='负债').map(r=>[r.debtDir,r.debtKind,r.debtContactId,r.deleted])}; }")
        print('[备份]', doc)
        assert doc['contacts'] >= 2 and doc['debtRecs'], '备份缺债务对象或债务字段'

        # 7) 旧 debts 数据迁移：重建旧账本 → 对象模型
        mig = await pg.evaluate("""async () => {
            await DB.clear('records'); await DB.clear('debts'); await DB.clear('debtContacts');
            await DB.kvSet('debtModelV2', 0);
            await DB.put('debts', { id:'d1', dir:'owed', name:'老李', amount:1000, paid:400, startDate:'2026-11-01', dueDate:'', deleted:false });
            await DB.put('debts', { id:'d2', dir:'owe', name:'老萧', amount:50, paid:50, startDate:'2026-11-05', dueDate:'', deleted:false });
            await DB.put('records', { id:'r1', date:'2026-11-01', text:'借出 · 老李', amount:-1000, cat:'负债', debtDir:'owed', deleted:false, created_at:'2026-11-01T10:00:00+08:00', updated_at:'2026-11-01T10:00:00+08:00' });
            await DB.put('records', { id:'r2', date:'2026-11-10', text:'收回 · 老李', amount:400, cat:'负债', debtDir:'owed', deleted:false, created_at:'2026-11-10T10:00:00+08:00', updated_at:'2026-11-10T10:00:00+08:00' });
            await DB.put('records', { id:'r3', date:'2026-11-05', text:'借入 · 老萧', amount:50, cat:'负债', debtDir:'owe', deleted:false, created_at:'2026-11-05T10:00:00+08:00', updated_at:'2026-11-05T10:00:00+08:00' });
            await DB.put('records', { id:'r4', date:'2026-11-06', text:'还款 · 老萧', amount:-50, cat:'负债', debtDir:'owe', deleted:false, created_at:'2026-11-06T10:00:00+08:00', updated_at:'2026-11-06T10:00:00+08:00' });
            await loadAll();
            return { rows: contactRows({includeSettled:true}).map(c=>[c.name,c.owed,c.owe,c.recs.length]), links: S.records.filter(r=>r.cat==='负债').map(r=>[r.text,r.debtKind,!!r.debtContactId]) };
        }""")
        print('[迁移]', mig)
        assert any(r[0]=='老李' and abs(r[1]-600)<0.01 for r in mig['rows'])
        assert any(r[0]=='老萧' and abs(r[2])<0.01 for r in mig['rows'])
        assert all(x[2] for x in mig['links'])

        print('errs', errs[:5])
        assert not errs, '有 JS 报错：' + str(errs[:3])
        await b.close()
        print('✅ test_debt 全部通过')

asyncio.run(main())
