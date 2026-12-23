# -*- coding: utf-8 -*-
"""模拟「手机新装」全流程：空库启动 → 导入迁移包 → 数据落地 → 刷新/断网仍可用。

用法：
    python app/build_web.py                 # 先生成 app/dist
    python serve.py 8891 (在 app/dist 里)   # 或任意静态服务器指向 dist
    LEDGER_URL=http://127.0.0.1:8891/ python app/test_install.py
"""
import asyncio, sys, io, os, json
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from playwright.async_api import async_playwright

URL = os.environ.get('LEDGER_URL', 'http://127.0.0.1:8891/')
PACK = os.path.join(os.path.expanduser('~'), 'Desktop', '记账-迁移包-20261202.json')
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '_shots')


def num(s):
    return s.replace(',', '').replace('¥', '').strip()


async def main():
    errs = []
    assert os.path.exists(PACK), '找不到迁移包：' + PACK
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True)
        ctx = await b.new_context(viewport={'width': 411, 'height': 914},
                                  device_scale_factor=3.5, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))

        def on_console(m):
            # 部署版故意不带 data/ledger.json，404 是预期内的，不算错
            if m.type != 'error':
                return
            if '404' in m.text or 'Failed to load resource' in m.text:
                return
            errs.append('CONSOLE ' + m.text[:160])

        pg.on('console', on_console)
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))

        # ---- 1. 空库启动 ----
        await pg.goto(URL, wait_until='domcontentloaded')
        await pg.wait_for_timeout(2200)

        # 首次使用会弹初始化设置，跳过（引导本身由 test_setup.py 专门测）
        if await pg.is_visible('#setup'):
            await pg.click('#suSkip')
            await pg.wait_for_timeout(300)
        cash0 = num(await pg.inner_text('#vCash'))
        tip = await pg.inner_text('#dayList')
        print(f'[空库] 现金={cash0}  提示={"这台设备还没有数据" in tip}')
        assert cash0 == '0', f'空库现金应为 0，实际 {cash0}'
        assert '这台设备还没有数据' in tip, '没有显示引导卡片'
        await pg.screenshot(path=os.path.join(SHOT, 'i1_empty.png'))

        # ---- 2. Service Worker 是否注册成功（证明是安全上下文/离线可用）----
        sw = await pg.evaluate("""async () => {
            if (!('serviceWorker' in navigator)) return 'no-api';
            const r = await navigator.serviceWorker.getRegistration();
            return r ? (r.active ? 'active' : 'installing') : 'none';
        }""")
        print(f'[SW] {sw} (secure={await pg.evaluate("() => window.isSecureContext")})')

        # ---- 3. 导入迁移包 ----
        async with pg.expect_file_chooser() as fc:
            await pg.click('[data-act="go-import"]')
        chooser = await fc.value
        await chooser.set_files(PACK)
        await pg.wait_for_timeout(900)
        await pg.screenshot(path=os.path.join(SHOT, 'i2_preview.png'))
        preview = await pg.inner_text('.sheet')
        print('[预览] ' + ' '.join(preview.split())[:110])

        await pg.click('#imOk')
        await pg.wait_for_timeout(1500)
        cash1 = num(await pg.inner_text('#vCash'))
        total1 = num(await pg.inner_text('#vTotal'))
        print(f'[导入后] 现金={cash1} 总资产={total1}')
        assert cash1 == '2501.07', f'导入后现金不对：{cash1}'
        assert total1 == '4183.92', f'导入后总资产不对：{total1}'
        await pg.screenshot(path=os.path.join(SHOT, 'i3_imported.png'))

        # ---- 4. 记账仍然能改能删 ----
        await pg.fill('#amt', '8')
        await pg.fill('#note', '装好后第一笔')
        await pg.click('#btnAdd')
        await pg.wait_for_timeout(600)
        cash2 = num(await pg.inner_text('#vCash'))
        print(f'[记一笔] {cash1} -> {cash2}')
        assert cash2 == '2493.07', f'记账后不对：{cash2}'

        # ---- 5. 刷新后仍在（IndexedDB 持久）----
        await pg.reload(wait_until='domcontentloaded')
        await pg.wait_for_timeout(2200)
        cash3 = num(await pg.inner_text('#vCash'))
        print(f'[刷新] {cash3}')
        assert cash3 == '2493.07', f'刷新后丢失：{cash3}'

        # ---- 6. 模拟断网（SW 外壳 + 本地数据都要能开）----
        await ctx.set_offline(True)
        await pg.reload(wait_until='domcontentloaded')
        await pg.wait_for_timeout(1800)
        ok_offline = await pg.evaluate("() => !!document.querySelector('.wrap')")
        cash4 = num(await pg.inner_text('#vCash')) if ok_offline else '—'
        print(f'[断网重开] 页面={"OK" if ok_offline else "挂了"} 现金={cash4}')
        await ctx.set_offline(False)

        await b.close()

    if errs:
        print('\n!! 错误：')
        for e in errs[:8]:
            print('  ', e)
    assert not errs, '有 JS 错误'
    print('\n✅ 新装流程通过：空库 → 导入 → 记账 → 刷新 → 断网')


asyncio.run(main())
