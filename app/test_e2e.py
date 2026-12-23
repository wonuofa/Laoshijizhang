# -*- coding: utf-8 -*-
"""端到端冒烟测试（Playwright + 本机 Chrome）。小米 14 Pro 视口 411×914。

覆盖：加载基线 / 记一笔 / 改一笔（含负号）/ 删一笔 / 刷新持久 / 三视图无报错。
"""
import asyncio, sys, io, os
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from playwright.async_api import async_playwright

URL = os.environ.get('LEDGER_URL', 'http://127.0.0.1:8890/')
SHOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '_shots')
os.makedirs(SHOT, exist_ok=True)

VW, VH = 411, 914   # 小米14 Pro CSS 视口
NOTE = '测试午饭'


def num(s):
    return s.replace(',', '').replace('¥', '').strip()


async def main():
    errs, logs = [], []
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True)
        ctx = await b.new_context(viewport={'width': VW, 'height': VH},
                                  device_scale_factor=3.5, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
        pg.on('console', lambda m: (errs if m.type == 'error' else logs).append(m.text[:200]))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))   # 删前确认框一律同意

        async def cash():
            return num(await pg.inner_text('#vCash'))

        await pg.goto(URL, wait_until='networkidle')
        await pg.wait_for_timeout(1200)

        # 首次使用会弹初始化设置，这里直接跳过（引导本身由 test_setup.py 专门测）
        if await pg.is_visible('#setup'):
            await pg.click('#suSkip')
            await pg.wait_for_timeout(300)

        c0 = await cash()
        total = num(await pg.inner_text('#vTotal'))
        mon = await pg.inner_text('#mLabel')
        rows = await pg.locator('.row').count()
        print(f'[加载] 月份={mon} 现金={c0} 总资产={total} 本月行数={rows}')
        assert c0 == '2501.07', f'现金不对：{c0}'
        assert total == '4183.92', f'总资产不对：{total}'

        await pg.screenshot(path=os.path.join(SHOT, 'v2_ledger.png'))

        # ---- 记一笔 12.5 ----
        await pg.fill('#amt', '12.5')
        await pg.fill('#note', NOTE)
        await pg.click('#btnAdd')
        await pg.wait_for_timeout(600)
        c1 = await cash()
        print(f'[记一笔] {c0} → {c1}')
        assert c1 == '2488.57', f'记一笔后现金不对：{c1}（应为 2501.07-12.5）'

        # 拿到这条记录的 id，后面按 id 定位，不依赖排序
        rid = await pg.evaluate(
            """(n) => {
                 // ⚠️ 不能用 toISOString()：本地零点前后会退回前一天，
                 // 凌晨跑测试就会找不到今天刚记的那笔。
                 const d = new Date();
                 const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
                             String(d.getDate()).padStart(2, '0');
                 const r = S.records.find(x => x.text === n && !x.deleted && x.date === iso);
                 return r ? r.id : null;
               }""", NOTE)
        assert rid, '新建的记录没进 S.records'
        print(f'[定位] 记录 id={rid}')

        # ---- 改一笔：改成 -20（验证负号不被吞）----
        await pg.click(f'.row[data-id="{rid}"]')
        await pg.wait_for_timeout(400)
        await pg.fill('#eAmt', '-20')
        await pg.click('#eSave')
        await pg.wait_for_timeout(600)
        c2 = await cash()
        print(f'[改一笔] 12.5 → -20：现金 {c1} → {c2}')
        assert c2 == '2481.07', f'改后现金不对：{c2}（应为 2501.07-20）'

        amt = await pg.evaluate("(id) => S.records.find(x=>x.id===id).amount", rid)
        assert amt == -20, f'金额存错了：{amt}'

        # ---- 删一笔 ----
        await pg.click(f'.row[data-id="{rid}"]')
        await pg.wait_for_timeout(350)
        await pg.click('#eDel')
        await pg.wait_for_timeout(800)
        c3 = await cash()
        print(f'[删一笔] 现金 {c2} → {c3}')
        assert c3 == '2501.07', f'删后现金不对：{c3}（应回到 2501.07）'

        deld = await pg.evaluate("(id) => { const r = S.records.find(x=>x.id===id); return r ? r.deleted : null; }", rid)
        assert deld is True, f'删除应该是墓碑标记，实际 deleted={deld}'

        # ---- 刷新后是否还在（IndexedDB 持久 + 墓碑生效）----
        await pg.reload(wait_until='networkidle')
        await pg.wait_for_timeout(1200)
        c4 = await cash()
        print(f'[刷新] 现金 {c4}')
        assert c4 == '2501.07', f'刷新后数据不对：{c4}'
        ghost = await pg.locator(f'.row[data-id="{rid}"]').count()
        assert ghost == 0, '删掉的记录刷新后还显示'

        # ---- 同步包导出 / 导入预览（只读，不写入）----
        info = await pg.evaluate("""async () => {
            const doc = await packUp();
            const p = previewImport(doc);
            return {n: doc.records.length, add: p.add, same: p.same, total: p.total};
        }""")
        print(f"[同步] 包内 {info['n']} 条，回灌预览 total={info['total']} same={info['same']}")
        assert info['n'] > 0 and info['total'] == info['n'], '同步包内容不对'
        assert info['add'] == 0, f"自己导自己不该新增，实际 add={info['add']}"

        # ---- 各视图 ----
        for v, name in [('charts', 'v2_charts'), ('budget', 'v2_budget'), ('settings', 'v2_settings')]:
            await pg.click(f'.nav button[data-v="{v}"]')
            await pg.wait_for_timeout(800)
            await pg.screenshot(path=os.path.join(SHOT, name + '.png'), full_page=(v == 'budget'))
            print(f'[视图] {v} ok')

        # ---- 图表重绘不能把自己撑高（切换月份会重绘）----
        await pg.click('.nav button[data-v="charts"]')
        await pg.wait_for_timeout(700)

        async def snap():
            return await pg.evaluate("""() => {
                const o = {};
                for (const id of ['cCash', 'cDay']) {
                    const c = document.getElementById(id);
                    const box = c.getBoundingClientRect();
                    o[id] = {
                        cssH: c.style.height,
                        boxH: Math.round(box.height),
                        boxW: Math.round(box.width),
                        backingH: c.height,
                        dpr: +(c.height / box.height).toFixed(2)
                    };
                }
                return o;
            }""")

        first = await snap()
        # 期望高度从 canvas 自己缓存的那份 dataset.h 取，而不是写死 150——
        # 每日支出图为了给柱顶金额留标签带，高度是 168，以后还会变。
        want = await pg.evaluate("""() => ({
            cCash: Number(document.getElementById('cCash').dataset.h),
            cDay: Number(document.getElementById('cDay').dataset.h)
        })""")
        print(f"[图表] 首次 {first['cCash']} / {first['cDay']}")
        for k in ('cCash', 'cDay'):
            assert first[k]['boxH'] == want[k], f"{k} 高度应为 {want[k]}，实际 {first[k]['boxH']}"
            assert abs(first[k]['dpr'] - 3.5) < 0.1, f"{k} 超采样比异常 {first[k]['dpr']}"

        for i in range(3):
            await pg.click('#mPrev')
            await pg.wait_for_timeout(450)
        back = await snap()
        print(f"[图表] 连点 3 次上月后 {back['cCash']}")
        assert back == first, '切换月份后图表尺寸变了（重绘把 canvas 撑高了）'

        await pg.click('.nav button[data-v="charts"]')
        await pg.wait_for_timeout(400)
        await pg.click('#mNext'); await pg.wait_for_timeout(300)
        await pg.click('#mNext'); await pg.wait_for_timeout(300)
        again = await snap()
        assert again == first, '回到原月份后图表尺寸又变了'
        print('[图表] 尺寸稳定 ok')

        await b.close()

    if errs:
        print('\n!! 错误：')
        for e in errs[:10]:
            print('  ', e)
        sys.exit(1)
    print('\n✅ 全部通过，无 JS 错误')


asyncio.run(main())
