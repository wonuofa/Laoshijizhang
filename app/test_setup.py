# -*- coding: utf-8 -*-
"""初始化设置（v1.0.5）回归

两段：
  A. 空库（不带种子的 dist）走完整四步：起点 → 每月进账 → 每月固定 → 完成
  B. 已有数据的库：只做信息展示，跳过不能动起点；设置里能重进
"""
import asyncio, os, sys, io, threading, functools, http.server, socketserver
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from playwright.async_api import async_playwright

APP = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(APP, 'dist')
URL_SEED = os.environ.get('LEDGER_URL', 'http://127.0.0.1:8890/')
SHOT = os.path.join(APP, '..', '_shots')
os.makedirs(SHOT, exist_ok=True)

VW, VH = 411, 914


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


class Srv(socketserver.ThreadingTCPServer):
    """必须多线程。单线程 TCPServer 一次只处理一个请求，浏览器并发拉 7 个 js 时
    后面的连接会超时被掐，表现成「Setup is not defined」这种假故障。"""
    allow_reuse_address = True
    daemon_threads = True


def serve_dist():
    """把 dist（不含 data/ledger.json）挂到一个随机端口上，模拟真·空库新装。"""
    handler = functools.partial(Quiet, directory=DIST)
    srv = Srv(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d/' % srv.server_address[1]


def num(s):
    return float(s.replace(',', '').replace('¥', '').replace('−', '-').strip() or 0)


async def ctx_page(p, url):
    errs = []
    b = await p.chromium.launch(channel='chrome', headless=True)
    ctx = await b.new_context(viewport={'width': VW, 'height': VH},
                             device_scale_factor=3.5, is_mobile=True, has_touch=True)
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    # dist 里故意不带 data/ledger.json，404 是正常的，不算错误
    pg.on('console', lambda m: errs.append('CONSOLE ' + m.text[:160])
          if (m.type == 'error' and '404' not in m.text) else None)
    pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await pg.goto(url, wait_until='networkidle')
    await pg.wait_for_timeout(600)
    return b, pg, errs


async def wait_setup(pg, on=True, t=30000):
    """等引导出现 / 消失。
    先等 App 自己打的 __booted 标记，再判断可见性 —— 只用固定 sleep 或元素轮询，
    在冷启动或和别的 Playwright 用例连着跑时会假失败。"""
    try:
        await pg.wait_for_function('() => window.__booted === true', timeout=t)
        await pg.wait_for_selector('#setup', state='visible' if on else 'hidden', timeout=t)
    except Exception as e:
        diag = await pg.evaluate("""async () => ({
            booted: !!window.__booted,
            onboarded: await DB.kvGet('onboarded'),
            recs: (typeof S !== 'undefined' && S.records) ? S.records.length : 'n/a',
            hidden: document.getElementById('setup').hidden,
            txt: document.body.innerText.slice(0, 80),
            err: window.__bootErr || ''
        })""")
        raise AssertionError('引导状态不对（期望%s）：%s' % ('出现' if on else '隐藏', diag)) from e
    await pg.wait_for_timeout(200)


async def part_a(p):
    srv, url = serve_dist()
    print('空库地址', url)
    b, pg, errs = await ctx_page(p, url)
    try:
        # ---- 1. 自动弹出第一步 ----
        await wait_setup(pg, True)
        step = (await pg.inner_text('#suStep')).strip()
        title = (await pg.inner_text('.su-title')).strip()
        print('[A1] 步骤=%s 标题=%s' % (step, title))
        assert step == '1 / 5', step
        assert title == '先定个起点', title

        # ---- 2. 填起点 ----
        await pg.fill('[data-k="cash"]', '1200')
        await pg.fill('[data-k="fund"]', '0')
        await pg.screenshot(path=os.path.join(SHOT, 's1_start.png'))
        await pg.click('#suNext')
        await pg.wait_for_timeout(250)

        # ---- 3. 每月进账：只填第一行生活费，第二行工资留空（应被忽略）----
        title = (await pg.inner_text('.su-title')).strip()
        assert '每个月会进来' in title, title
        await pg.fill('[data-kind="inc"][data-i="0"][data-k="amount"]', '2100')
        await pg.screenshot(path=os.path.join(SHOT, 's2_income.png'))
        await pg.click('#suNext')
        await pg.wait_for_timeout(250)

        # ---- 4. 每月固定：房租 900 ----
        title = (await pg.inner_text('.su-title')).strip()
        assert '固定要掏' in title, title
        await pg.fill('[data-kind="fix"][data-i="0"][data-k="amount"]', '900')
        await pg.screenshot(path=os.path.join(SHOT, 's3_fixed.png'))
        await pg.click('#suNext')
        await pg.wait_for_timeout(250)

        # ---- 5. 怎么记账（使用说明） ----
        title = (await pg.inner_text('.su-title')).strip()
        assert title == '怎么记账', title
        print('[A5] 使用说明页 ok')
        await pg.screenshot(path=os.path.join(SHOT, 's4_howto.png'))
        await pg.click('#suNext')
        await pg.wait_for_timeout(250)

        # ---- 6. 完成页汇总 ----
        title = (await pg.inner_text('.su-title')).strip()
        assert title == '可以开始了', title
        summ = await pg.inner_text('.su-sum')
        print('[A6] 汇总', ' / '.join(summ.split('\n')))
        assert '2,100' in summ, summ
        assert '900' in summ, summ
        await pg.screenshot(path=os.path.join(SHOT, 's4_done.png'))

        await pg.click('#suDone')
        await wait_setup(pg, False, 4000)

        # ---- 6. 落库结果 ----
        got = await pg.evaluate("""() => ({
            opening: S.opening,
            income: S.budget.income.map(i => ({ n: i.name, a: i.amount, d: i.day, m: i.mode, k: i.match })),
            fixed: S.budget.pools.filter(p => p.kind === 'fixed').map(p => ({ n: p.name, a: p.amount, d: p.day, m: p.mode })),
            cash: cashNow(),
            onboarded: true
        })""")
        print('[A6] 起点', got['opening'])
        print('[A6] 收入', got['income'])
        print('[A6] 固定', got['fixed'])
        assert got['opening']['cash'] == 1200, got['opening']
        assert got['opening']['fund'] == 0
        assert len(got['income']) == 1, '留空的「工资」不该被写进去'
        assert got['income'][0]['a'] == 2100 and got['income'][0]['d'] == 1
        assert got['income'][0]['m'] == 'auto' and got['income'][0]['k'] == '生活费'
        assert len(got['fixed']) == 1 and got['fixed'][0]['a'] == 900
        assert got['fixed'][0]['m'] == 'manual'
        assert got['cash'] == 1200, got['cash']

        vcash = num(await pg.inner_text('#vCash'))
        print('[A6] 顶部现金', vcash)
        assert vcash == 1200, vcash

        # ---- 7. 重开不再弹 ----
        await pg.reload(wait_until='networkidle')
        await wait_setup(pg, False, 6000)
        assert num(await pg.inner_text('#vCash')) == 1200, '刷新后起点丢了'

        assert not errs, errs
        print('✅ A 段（空库四步）通过')
    finally:
        await b.close()
        srv.shutdown()


async def part_b(p):
    b, pg, errs = await ctx_page(p, URL_SEED)
    try:
        before = await pg.evaluate("""() => ({
            n: liveRecords().length, opening: S.opening, cash: cashNow()
        })""")
        print('[B1] 已有', before['n'], '条，起点', before['opening'])

        # ---- 1. 有数据时自动弹，但第一步是只读说明 ----
        await wait_setup(pg, True)
        title = (await pg.inner_text('.su-title')).strip()
        note = await pg.inner_text('.su-note')
        print('[B1] 标题=%s' % title)
        assert '已经有账' in title, title
        assert str(before['n']) in note, note
        await pg.screenshot(path=os.path.join(SHOT, 's5_has_data.png'))

        # ---- 2. 跳过：不能动起点 ----
        await pg.click('#suSkip')
        await wait_setup(pg, False, 4000)
        after = await pg.evaluate("""() => ({ n: liveRecords().length, opening: S.opening, cash: cashNow() })""")
        print('[B2] 跳过后', after['n'], '条，起点', after['opening'])
        assert after['n'] == before['n'], '跳过不该动记录'
        assert after['opening'] == before['opening'], '跳过不该动起点'
        assert after['cash'] == before['cash'], '跳过不该改现金'

        # ---- 3. 重开不再弹 ----
        await pg.reload(wait_until='networkidle')
        await wait_setup(pg, False, 6000)

        # ---- 4. 设置 → 起点：能打开、值对 ----
        await pg.click('.nav button[data-v="settings"]')
        await pg.wait_for_timeout(350)
        d = await pg.inner_text('#setOpeningD')
        print('[B4] 设置里起点显示', d)
        assert before['opening']['date'] in d, d
        await pg.click('#setOpening')
        await pg.wait_for_timeout(350)
        oc = await pg.input_value('#oCash')
        print('[B4] 抽屉现金', oc)
        assert abs(num(oc) - before['opening']['cash']) < 0.01, oc
        await pg.click('#oClose')
        await pg.wait_for_timeout(250)

        # ---- 5. 设置 → 初始化设置：能重进 ----
        await pg.click('#setSetup')
        await wait_setup(pg, True, 4000)
        assert '已经有账' in (await pg.inner_text('.su-title')), '重进后第一步不对'
        await pg.click('#suSkip')
        await pg.wait_for_timeout(300)

        assert not errs, errs
        print('✅ B 段（已有数据）通过')
    finally:
        await b.close()


async def main():
    async with async_playwright() as p:
        await part_a(p)
        await part_b(p)
    print('\n✅ 初始化设置全部通过，无 JS 错误')


asyncio.run(main())
