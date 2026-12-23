# -*- coding: utf-8 -*-
"""
Excel 读写层。

读取用 openpyxl（快、不锁文件）；
写入用 Excel COM（pywin32），因为工作簿里有 2 张图表，
openpyxl 保存会把图表丢掉。

重算逻辑的核心约束：
  明细表只从 2026-10-26 开始有逐笔记录，8/28–10/25 只有总览的每日汇总。
  因此 rebuild() 必须做到：明细覆盖范围内的日期按明细重算，
  覆盖范围之前的日期沿用总览原值，绝不能把它们清零。
"""
import os
import re
import json
import time as _time
import datetime
import threading
from collections import defaultdict

import openpyxl

CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他']
INCOME = '收入'
ALL_CATS = CATS + [INCOME]
CAT_COL = {c: i + 2 for i, c in enumerate(ALL_CATS)}   # 吃喝=2 ... 收入=8

DATE_FMT = 'yyyy/m/d'

_lock = threading.RLock()


def _safe_fmt(rng, fmt, tries=3):
    """中文版 Excel 对某些英文字面量（如 'General'）会拒绝，失败就算了。"""
    if not fmt:
        return False
    for _ in range(tries):
        try:
            rng.NumberFormat = fmt
            return True
        except Exception:
            _time.sleep(0.25)
    return False


def _cell_fmt(ws, r, c):
    """读取原单元格的格式字符串，用于写回时保持一致。"""
    try:
        f = ws.Cells.Item(r, c).NumberFormat
        return f if isinstance(f, str) and f else None
    except Exception:
        return None


def _delete_rows(ws, start, end, tries=3):
    """真正删掉多余的行，而不是只清内容（否则 UsedRange 不会收缩）。"""
    if end < start:
        return
    for _ in range(tries):
        try:
            ws.Range('%d:%d' % (start, end)).EntireRow.Delete()
            return True
        except Exception:
            _time.sleep(0.25)
    return False


def _locate(detail, row, expect):
    """
    用行号定位记录，并用前端带回来的内容做校验。
    行号是乐观锁：只要内容对不上，就说明数据已经变了，宁可报错也不删错行。
    """
    try:
        idx = int(row) - 2
    except (TypeError, ValueError):
        return None, 'notfound'
    if not (0 <= idx < len(detail)):
        return None, 'notfound'
    if isinstance(expect, dict):
        x = detail[idx]
        if expect.get('date') and str(expect['date'])[:10] != x['date']:
            return None, 'stale'
        if expect.get('text') is not None and str(expect['text']) != x['text']:
            return None, 'stale'
        if expect.get('amount') is not None:
            try:
                if abs(float(expect['amount']) - x['amount']) > 0.005:
                    return None, 'stale'
            except (TypeError, ValueError):
                pass
    return idx, None


def oadate(d):
    if isinstance(d, str):
        d = datetime.date.fromisoformat(d)
    return (d - datetime.date(1899, 12, 30)).days


def to_date(v):
    if isinstance(v, datetime.datetime):
        return v.date()
    if isinstance(v, datetime.date):
        return v
    return None


class ReadOnlyError(RuntimeError):
    pass


class Store:
    def __init__(self, xlsx_path, data_dir):
        self.xlsx = xlsx_path
        self.data_dir = data_dir
        os.makedirs(data_dir, exist_ok=True)
        self.fund_extra_path = os.path.join(data_dir, 'fund_extra.json')

    # ---------------------------------------------------------------- 读
    def read(self):
        """读明细 + 总览 + 现金基准。返回 dict。"""
        with _lock:
            wb = openpyxl.load_workbook(self.xlsx, data_only=True)
            mx = wb['明细']
            z = wb['总览']

            detail = []
            for r in range(2, mx.max_row + 1):
                d = to_date(mx.cell(r, 1).value)
                if d is None:
                    continue
                amt = mx.cell(r, 3).value
                try:
                    amt = float(amt or 0)
                except (TypeError, ValueError):
                    amt = 0.0
                cat = str(mx.cell(r, 4).value or '其他').strip()
                if cat not in ALL_CATS:
                    cat = '其他'
                detail.append({
                    'row': r,
                    'date': d.isoformat(),
                    'text': str(mx.cell(r, 2).value or ''),
                    'amount': round(amt, 2),
                    'cat': cat,
                })

            overview = []
            for r in range(2, z.max_row + 1):
                d = to_date(z.cell(r, 1).value)
                if d is None:
                    continue
                vals = []
                for c in range(2, 9):
                    v = z.cell(r, c).value
                    try:
                        vals.append(round(float(v or 0), 2))
                    except (TypeError, ValueError):
                        vals.append(0.0)
                fund = z.cell(r, 11).value
                try:
                    fund = None if fund in (None, '') else round(float(fund), 2)
                except (TypeError, ValueError):
                    fund = None

                def _num(c):
                    v = z.cell(r, c).value
                    try:
                        return round(float(v or 0), 2)
                    except (TypeError, ValueError):
                        return 0.0

                overview.append({'row': r, 'date': d.isoformat(), 'vals': vals,
                                 'fund': fund,
                                 'cash': _num(9), 'total': _num(10),
                                 'cum_in': _num(12), 'cum_exp': _num(13)})

            base_cash = self._parse_base(z, overview)
            wb.close()

            # 手动填的基金市值优先于 K 列。/api/fund 只写 fund_extra.json，
            # 不启动 Excel，所以必须在这里把值合进来，页面才能立刻看到。
            extra = self.load_fund_extra()
            if overview and extra:
                for o in overview:
                    if o['date'] in extra:
                        o['fund'] = extra[o['date']]
                newest = max(extra)
                if newest >= overview[-1]['date']:
                    overview[-1]['fund'] = extra[newest]
                for o in overview:
                    if o['fund'] is not None:
                        o['total'] = round((o['cash'] or 0) + o['fund'], 2)

            return {'detail': detail, 'overview': overview, 'base_cash': base_cash}

    @staticmethod
    def _parse_base(z, overview):
        """I2 里硬编码的起始现金基准，形如 =SUM(B2:H2)+1414.04"""
        f = z.cell(2, 9).value
        if isinstance(f, str):
            m = re.search(r'\+\s*([\d.]+)\s*$', f)
            if m:
                return float(m.group(1))
        # 兜底：用 I2 的实际值反推
        i2 = z.cell(2, 9).value
        if isinstance(i2, (int, float)) and overview:
            s = sum(overview[0]['vals'])
            return round(float(i2) - s, 2)
        return 0.0

    # ------------------------------------------------------- 基金市值补充
    def load_fund_extra(self):
        try:
            with open(self.fund_extra_path, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            return {}

    def save_fund_extra(self, d):
        tmp = self.fund_extra_path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.fund_extra_path)

    # ---------------------------------------------------------------- 重建
    def rebuild(self, detail, overview_old):
        """
        生成总览的行序列：[[date, [b..h], fund], ...]
        - 明细覆盖范围内（date >= 明细最早日期）：用明细聚合值
        - 覆盖范围之前：沿用 overview_old 的原值
        """
        detail_start = min((x['date'] for x in detail), default=None)

        agg = defaultdict(lambda: [0.0] * 7)
        for x in detail:
            agg[x['date']][ALL_CATS.index(x['cat'])] += x['amount']

        preserved = {}
        for o in overview_old:
            if detail_start is None or o['date'] < detail_start:
                preserved[o['date']] = list(o['vals'])

        dates = sorted(set(preserved) | set(agg))
        if not dates:
            return []

        fund_map = {}
        for o in overview_old:
            if o.get('fund') is not None:
                fund_map[o['date']] = o['fund']
        fund_map.update({k: v for k, v in self.load_fund_extra().items()
                         if isinstance(v, (int, float))})

        rows = []
        last = None
        for dt in dates:
            vals = preserved[dt] if dt in preserved else [round(v, 2) for v in agg[dt]]
            if dt in fund_map:
                last = fund_map[dt]
            rows.append([dt, vals, last])

        first_known = None
        for dt in sorted(fund_map):
            first_known = fund_map[dt]
            break
        if first_known is not None:
            for r in rows:
                if r[2] is None:
                    r[2] = first_known

        # 有市值但没有对应明细行的日期（比如今天只更新了基金没记账）：
        # 落到最近一行上，这样总资产会立刻反映出来。
        extra = {k: v for k, v in self.load_fund_extra().items()
                 if isinstance(v, (int, float))}
        if extra:
            newest = max(extra)
            if newest > rows[-1][0]:
                rows[-1][2] = extra[newest]
        return rows

    # ---------------------------------------------------------------- 写
    def write(self, detail, rows, base_cash, old_detail_last, old_overview_last):
        """用 Excel COM 写回。返回实际写入行数。"""
        with _lock:
            import pythoncom
            import win32com.client as wc

            if os.path.exists(os.path.join(os.path.dirname(self.xlsx),
                                           '~$' + os.path.basename(self.xlsx))):
                raise ReadOnlyError('Excel 似乎正打开着这个文件（存在 ~$ 锁文件），请先关闭 Excel 再保存。')

            pythoncom.CoInitialize()
            app = None
            try:
                app = wc.DispatchEx('Excel.Application')
                app.Visible = False
                app.DisplayAlerts = False
                wb = app.Workbooks.Open(self.xlsx)
                try:
                    if wb.ReadOnly:
                        raise ReadOnlyError('文件处于只读状态（可能正在被 Excel 打开），请关闭后重试。')
                    self._write_detail(wb.Worksheets('明细'), detail, old_detail_last)
                    self._write_overview(wb.Worksheets('总览'), rows, base_cash, old_overview_last)
                    app.CalculateFullRebuild()
                    wb.Save()
                finally:
                    try:
                        wb.Close(SaveChanges=False)
                    except Exception:
                        pass
            finally:
                try:
                    if app is not None:
                        app.Quit()
                except Exception:
                    pass
                try:
                    pythoncom.CoUninitialize()
                except Exception:
                    pass
            return len(rows)

    def _write_detail(self, ws, detail, old_last):
        n = len(detail)
        if n:
            fmt = _cell_fmt(ws, 2, 1) or DATE_FMT
            arr = tuple(
                (oadate(x['date']), x['text'], float(x['amount']), x['cat'])
                for x in detail
            )
            ws.Range('A2:D%d' % (n + 1)).Value = arr
            _safe_fmt(ws.Range('A2:A%d' % (n + 1)), fmt)
        if old_last and old_last > n + 1:
            _delete_rows(ws, n + 2, old_last)

    def _write_overview(self, ws, rows, base_cash, old_last):
        n = len(rows)
        if n:
            last_row = n + 1
            fmt_a = _cell_fmt(ws, 2, 1) or DATE_FMT

            ws.Range('A2:A%d' % last_row).Value = tuple((oadate(r[0]),) for r in rows)
            _safe_fmt(ws.Range('A2:A%d' % last_row), fmt_a)

            ws.Range('B2:H%d' % last_row).Value = tuple(tuple(r[1]) for r in rows)

            ws.Range('K2:K%d' % last_row).Value = tuple(((r[2] or 0.0),) for r in rows)

            # I：现金。第 2 行是硬编码基准，3 行起引用上一行
            i_f = [('=SUM(B2:H2)+%.2f' % base_cash,)]
            i_f += [('=SUM(B%d:H%d)+I%d' % (r, r, r - 1),) for r in range(3, last_row + 1)]
            ws.Range('I2:I%d' % last_row).Formula = tuple(i_f)

            ws.Range('J2:J%d' % last_row).Formula = tuple(
                ('=SUM(I%d,K%d)' % (r, r),) for r in range(2, last_row + 1))

            l_f = [('=H2',)]
            l_f += [('=H%d+L%d' % (r, r - 1),) for r in range(3, last_row + 1)]
            ws.Range('L2:L%d' % last_row).Formula = tuple(l_f)

            m_f = [('=-SUM(B2:G2)',)]
            m_f += [('=-SUM(B%d:G%d)+M%d' % (r, r, r - 1),) for r in range(3, last_row + 1)]
            ws.Range('M2:M%d' % last_row).Formula = tuple(m_f)

        if old_last and old_last > n + 1:
            _delete_rows(ws, n + 2, old_last)

        self._fit_charts(ws, n + 1 if n else 2)

    @staticmethod
    def _fit_charts(ws, last_row):
        """把图表各系列的数据区域结束行对齐到最新行号"""
        try:
            # 只替换 "区间结束行"，形如 $A$2:$A$93 → $A$2:$A$<new>
            pat = re.compile(r'(\$[A-Z]{1,2}\$\d+:\$[A-Z]{1,2}\$)(\d+)')
            for co in ws.ChartObjects():
                ch = co.Chart
                try:
                    series = ch.SeriesCollection()
                except Exception:
                    continue
                for i in range(1, series.Count + 1):
                    s = series.Item(i)
                    try:
                        f = s.Formula
                    except Exception:
                        continue
                    if not isinstance(f, str):
                        continue
                    new = pat.sub(lambda m: m.group(1) + str(last_row), f)
                    if new != f:
                        try:
                            s.Formula = new
                        except Exception:
                            pass
        except Exception:
            pass
