# -*- coding: utf-8 -*-
"""
备份与操作日志。

备份策略（每次成功写入之后执行）：
  backups/{stem}_{YYYYMMDD_HHMMSS}.xlsx
  · 删除日期早于 today-7 天的版本
  · 同一天超过 12 个版本时，只保留最新的 12 个
  · 那 7 天里的"每天最后一份"永不删除（作为日终快照）
"""
import os
import re
import shutil
import datetime

DATE_RE = re.compile(r'_(\d{8})_(\d{6})\.xlsx$')


def _listing(backup_dir):
    out = []
    if not os.path.isdir(backup_dir):
        return out
    for f in os.listdir(backup_dir):
        m = DATE_RE.search(f)
        if not m:
            continue
        d = datetime.datetime.strptime(m.group(1) + m.group(2), '%Y%m%d%H%M%S')
        out.append((d, os.path.join(backup_dir, f), f))
    out.sort()
    return out


def backup(xlsx_path, root_dir, keep_days=7, per_day=12):
    """复制一份当前版本并滚动清理。返回 (备份文件名, 清理掉的个数)。"""
    bdir = os.path.join(root_dir, 'backups')
    os.makedirs(bdir, exist_ok=True)

    stem = os.path.splitext(os.path.basename(xlsx_path))[0]
    now = datetime.datetime.now()
    name = '%s_%s.xlsx' % (stem, now.strftime('%Y%m%d_%H%M%S'))
    dst = os.path.join(bdir, name)
    shutil.copy2(xlsx_path, dst)

    removed = 0
    files = _listing(bdir)
    cutoff = (now - datetime.timedelta(days=keep_days)).date()

    # 找出 7 天内每天最后一份，锁定不删
    by_day = {}
    for d, p, f in files:
        by_day[d.date()] = p
    protect = {p for d, p in by_day.items() if d >= cutoff}

    # 1) 删除超期
    for d, p, f in files:
        if d.date() < cutoff:
            try:
                os.remove(p)
                removed += 1
            except OSError:
                pass

    # 2) 同一天过多时裁剪（保留最新 per_day 个 + 当日最后一份）
    groups = {}
    for d, p, f in _listing(bdir):
        groups.setdefault(d.date(), []).append((d, p))
    for day, items in groups.items():
        items.sort()
        if len(items) <= per_day:
            continue
        keep = set(p for _, p in items[-per_day:]) | protect
        for _, p in items:
            if p in keep:
                continue
            try:
                os.remove(p)
                removed += 1
            except OSError:
                pass

    return name, removed


def log(root_dir, lines, stamp=True):
    """追加写入 logs/YYYY-MM.md"""
    ldir = os.path.join(root_dir, 'logs')
    os.makedirs(ldir, exist_ok=True)
    now = datetime.datetime.now()
    path = os.path.join(ldir, now.strftime('%Y-%m') + '.md')

    if not os.path.exists(path):
        head = '# 记账操作日志 %s\n\n' % now.strftime('%Y-%m')
        head += '> 由记账页面自动写入，每次保存追加一段。\n\n'
    else:
        head = ''

    body = []
    if stamp:
        body.append('\n## %s\n' % now.strftime('%Y-%m-%d %H:%M:%S'))
    body.extend(lines)
    body.append('')

    with open(path, 'a', encoding='utf-8') as f:
        if head:
            f.write(head)
        f.write('\n'.join(body))
