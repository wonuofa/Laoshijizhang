#!/usr/bin/env python3
"""数一下有多少台设备在用。

原理：App 每天最多请求一次 `stat.gif?d=<8位随机编号>`，
COS 会 404，但这次访问会写进**访问日志**。这个脚本把日志拉下来，
数日志里出现了几个不同的 d。

前提：在 COS 控制台给存储桶开了「日志管理」，目标桶填同一个桶就行。

    python server/stat.py                 # 拉最近 30 天
    python server/stat.py --days 7
    python server/stat.py --dir D:/coslogs  # 解析已经下载到本地的日志

密钥读 server/cos.env（跟 upload.py 共用）。
"""
import os
import re
import sys
import gzip
import json
import io
import argparse
from collections import defaultdict, Counter
from datetime import datetime, timedelta

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
BUCKET = os.environ.get('COS_BUCKET', 'YOUR_BUCKET')
REGION = os.environ.get('COS_REGION', 'ap-beijing')

# 日志里那一行长这样（字段顺序在不同版本可能变，所以只认这两个特征）
RE_ID = re.compile(r'stat\.gif[^\s"]*[?&]d=([0-9a-f]{6,12})')
RE_VER = re.compile(r'[?&]v=([0-9][0-9.\-A-Za-z]*)')
# 内容版本：热更到第几版。App 版本（v）是 APK 的，热更不改它，所以必须单独带一个 c=
RE_CONTENT = re.compile(r'[?&]c=([0-9][0-9.\-A-Za-z]*)')
# UA 里的「Android 14; 23000XXXXX Build/...」
RE_UA = re.compile(r'Android\s+([\d.]+);\s*([^;)]+?)(?:\s+Build/|\s*\))')
RE_IP = re.compile(r'\s(\d+\.\d+\.\d+\.\d+)\s')

# 开发机 / 自动化测试的流量：无头浏览器、桌面系统。
# 这些请求会真的发出去并进日志，但不算「有人在用」——
# 测「真机行为」时必须绕过 navigator.webdriver 检查，副作用就是这个。
RE_TEST_UA = re.compile(r'HeadlessChrome|HeadlessEdg|Electron/', re.I)
RE_DESKTOP = re.compile(r'\((Windows NT|Macintosh|X11; Linux x86_64)')
MOBILE_UA = re.compile(r'(Android|iPhone|iPad|HarmonyOS)')


def is_test_line(line):
    """这条请求是不是开发机/自动化测试发出来的"""
    if RE_TEST_UA.search(line):
        return True
    return bool(RE_DESKTOP.search(line)) and not MOBILE_UA.search(line)


def load_env():
    envfile = os.path.join(HERE, 'cos.env')
    if os.path.exists(envfile):
        for line in open(envfile, encoding='utf-8'):
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            os.environ.setdefault(k.strip(), v.strip())


def client():
    load_env()
    try:
        from qcloud_cos import CosConfig, CosS3Client
    except ImportError:
        sys.exit('先装 SDK：python -m pip install cos-python-sdk-v5')
    sid = os.environ.get('COS_SECRET_ID')
    skey = os.environ.get('COS_SECRET_KEY')
    if not sid or not skey:
        sys.exit('缺 COS_SECRET_ID / COS_SECRET_KEY（写在 server/cos.env）')
    return CosS3Client(CosConfig(Region=REGION, SecretId=sid, SecretKey=skey, Scheme='https'))


def is_log_key(key):
    """COS 投递的访问日志**没有扩展名**（形如
    cos-access-log/2026/12/04/202612041825_<uuid>_000），
    所以不能只认 .log / .gz。"""
    if key.endswith(('.log', '.gz')):
        return True
    if 'access-log' in key:
        return True
    return re.search(r'\d{12}_[0-9a-fA-F\-]{16,}_\d{3}$', key) is not None


def fetch_logs(days):
    """把桶里所有日志文件拉下来。

    ⚠️ COS 日志的实际路径各家各版本不同（有 logs/<桶>/<年>/<月>/<日>/，
    也有直接 <年>/<月>/<日>/），所以这里**不猜路径**，整桶扫一遍，
    只认后缀 .log / .gz / .log.gz。
    """
    c = client()
    out = []
    keys = []
    marker = ''
    while True:
        try:
            r = c.list_objects(Bucket=BUCKET, Marker=marker, MaxKeys=1000)
        except Exception as e:
            print('  列桶失败：%s' % str(e)[:100])
            break
        for obj in (r.get('Contents') or []):
            key = obj['Key']
            if is_log_key(key):
                keys.append(key)
        if r.get('IsTruncated') == 'true':
            marker = r.get('NextMarker') or ''
            if not marker:
                break
        else:
            break

    print('  桶里找到 %d 个日志文件' % len(keys))
    for key in keys[-400:]:            # 最多读 400 个，够用了
        try:
            body = c.get_object(Bucket=BUCKET, Key=key)['Body'].get_raw_stream().read()
            if body[:2] == b'\x1f\x8b':            # gzip 魔数，比后缀可靠
                try:
                    body = gzip.decompress(body)
                except Exception:
                    continue
            out.append(body.decode('utf-8', 'ignore'))
        except Exception:
            pass
    return out


def read_dir(path):
    out = []
    for root, _, files in os.walk(path):
        for f in files:
            p = os.path.join(root, f)
            try:
                raw = open(p, 'rb').read()
                if f.endswith('.gz'):
                    raw = gzip.decompress(raw)
                out.append(raw.decode('utf-8', 'ignore'))
            except Exception:
                pass
    return out


def bj_day(ts_utc):
    """UTC 时间串 → 北京时间的那一天（YYYY-MM-DD）"""
    try:
        t = datetime.strptime(ts_utc, '%Y-%m-%dT%H:%M:%S')
        return (t + timedelta(hours=8)).strftime('%Y-%m-%d')
    except ValueError:
        return ts_utc[:10]


def bj_ts(ts_utc):
    """UTC 时间串 → 北京时间的可读串"""
    try:
        t = datetime.strptime(ts_utc, '%Y-%m-%dT%H:%M:%S')
        return (t + timedelta(hours=8)).strftime('%Y-%m-%d %H:%M')
    except ValueError:
        return ts_utc


def bad_devs(texts):
    """找出自动化测试刷出来的编号。

    真人每天最多报一次（App 里的 lastPing 拦着），就算重装、热更、
    一天里反复打开，两次上报之间也至少隔几分钟。

    自动化测试不一样：一次脚本连着跑几个用例，几秒内就报好几次。
    所以判断依据是**间隔**，不是次数 —— 按次数会误伤当天重装的人。
    """
    times = defaultdict(list)
    for t in texts:
        for line in t.split('\n'):
            if 'stat.gif' not in line or is_test_line(line) or 'test=1' in line:
                continue
            m = RE_ID.search(line)
            if not m:
                continue
            parts = line.split(' ')
            if len(parts) <= 3:
                continue
            dm = re.match(r'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})', parts[3])
            if not dm:
                continue
            try:
                times[m.group(1)].append(datetime.strptime(dm.group(1), '%Y-%m-%dT%H:%M:%S'))
            except ValueError:
                pass
    # 判据：至少两对间隔在 30 秒内的上报。
    # 只要一对就判会误伤 —— 装新版本那天，App 可能因为重载连着报两次，
    # 那是真机，不是测试。自动化测试是一串连着跑，会有好几对。
    bad = set()
    for dev, ts in times.items():
        ts.sort()
        close = sum(1 for i in range(1, len(ts))
                    if (ts[i] - ts[i - 1]).total_seconds() < 30)
        if close >= 2:
            bad.add(dev)
    return bad


def analyze(texts):
    bad = bad_devs(texts)
    seen = {}          # devId -> 最后出现日期
    by_day = defaultdict(set)
    versions = defaultdict(int)
    total = 0
    for t in texts:
        for line in t.split('\n'):
            if 'stat.gif' not in line:
                continue
            if 'test=1' in line:
                continue                      # 明确带了测试标记的，直接不算
            if is_test_line(line):
                continue                      # 开发机/测试流量，不算设备
            m = RE_ID.search(line)
            if not m:
                continue
            dev = m.group(1)
            if dev in bad:
                continue
            # 真手机的 UA 一定带 Android 版本和机型。
            # 解析不出来的，是浏览器 / 自动化环境 —— 不该算成一个用户。
            if not RE_UA.search(line):
                continue
            total += 1
            # COS 日志行开头是版本号 "1.0"，时间在第 4 个字段（parts[3]）
            parts = line.split(' ')
            day = '?'
            if len(parts) > 3:
                dm = re.match(r'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})', parts[3])
                if dm:
                    # 日志是 UTC。北京时间凌晨 0–8 点记的账会被算到前一天，
                    # 「今天活跃」就会少一台 —— 统一换成 UTC+8 再取日期。
                    day = bj_day(dm.group(1))
            by_day[day].add(dev)
            if dev not in seen or day > seen[dev]:
                seen[dev] = day
            vm = RE_VER.search(line)
            if vm:
                versions[vm.group(1)] += 1
    return seen, by_day, versions, total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=30, help='拉最近多少天的日志')
    ap.add_argument('--dir', help='解析本地的日志目录，不去 COS 拉')
    ap.add_argument('--debug', action='store_true', help='列出日志里的所有请求')
    ap.add_argument('--devices', action='store_true', help='列出每台设备的型号和活跃时间')
    a = ap.parse_args()

    print('=' * 54)
    print('  记账 App · 匿名使用统计')
    print('=' * 54)

    if a.dir:
        print('从本地目录读：%s' % a.dir)
        texts = read_dir(a.dir)
    else:
        print('从 COS 拉最近 %d 天的访问日志…' % a.days)
        texts = fetch_logs(a.days)

    if not texts:
        print('\n没找到日志。两个可能：')
        print('  1. COS 里还没开「日志管理」')
        print('  2. App 还没上报过（装上去打开一次，第二天再来）')
        return

    if a.debug:
        print('\n  日志里的所有请求（按时间）')
        rows = []
        for t in texts:
            for line in t.split('\n'):
                line = line.strip()
                if not line or line[0].isdigit() and line.startswith('1.0 ') is False:
                    continue
                parts = line.split(' ')
                if len(parts) < 12:
                    continue
                # 字段: 0版本 1桶 2地域 3时间 4host 5操作 6ip ... 11方法 "12状态"
                ts = parts[3] if len(parts) > 3 else ''
                op = parts[5] if len(parts) > 5 else ''
                ip = parts[6] if len(parts) > 6 else ''
                meth = parts[11].strip('"') if len(parts) > 11 else ''
                rows.append((ts, meth, op, ip, line[:150]))
        for ts, meth, op, ip, raw in sorted(rows)[-40:]:
            print('    %s  %-6s %-14s %s' % (ts, meth, op, ip))
        print('    共 %d 条' % len(rows))

    if a.devices:
        devs = {}
        skipped_test = set()
        for t in texts:
            for line in t.split('\n'):
                if 'stat.gif' not in line:
                    continue
                m = RE_ID.search(line)
                if not m:
                    continue
                if is_test_line(line):
                    skipped_test.add(m.group(1))
                    continue
                dev = m.group(1)
                rec = devs.setdefault(dev, {'model': '?', 'android': '?', 'ip': '?',
                                            'first': '', 'last': '', 'n': 0, 'ver': '',
                                            'content': '', 'ts': []})
                ua = RE_UA.search(line)
                if ua:
                    rec['android'] = ua.group(1)
                    rec['model'] = ua.group(2).strip()
                ip = RE_IP.search(line)
                if ip:
                    rec['ip'] = ip.group(1)
                parts = line.split(' ')
                ts = parts[3][:19] if len(parts) > 3 else ''
                if ts:
                    if not rec['first']:
                        rec['first'] = ts
                    rec['last'] = ts
                    rec['ts'].append(ts)
                rec['n'] += 1
                vm = RE_VER.search(line)
                if vm:
                    rec['ver'] = vm.group(1)
                cm = RE_CONTENT.search(line)
                if cm:
                    rec['content'] = cm.group(1)

        # 剔掉自动化测试刷出来的编号（判断逻辑跟汇总那边共用一份）
        for _dev in [d for d in devs if d in bad_devs(texts)]:
            skipped_test.add(_dev)
            del devs[_dev]

        print('\n  设备明细')
        print('  ' + '-' * 68)
        for dev, r in sorted(devs.items(), key=lambda x: x[1]['last']):
            print('  编号 %s   %s' % (dev, r['model']))
            print('        Android %s · App %s · 内容 %s · 上报 %d 次'
                  % (r['android'], r['ver'] or '?', r['content'] or '未上报（旧版）', r['n']))
            print('        IP %-16s 首见 %s  最后 %s（北京时间）'
                  % (r['ip'], bj_ts(r['first']), bj_ts(r['last'])))
        print('  ' + '-' * 68)
        if skipped_test:
            print('  （已排除 %d 个测试/开发机编号，HEADLESSchrome 之类的）' % len(skipped_test))

    seen, by_day, versions, total = analyze(texts)
    if not seen:
        print('\n日志里没有 stat.gif 的记录。检查一下日志管理是不是开在这个桶上。')
        return

    today = datetime.now().strftime('%Y-%m-%d')
    d7 = (datetime.now() - timedelta(days=7)).strftime('%Y-%m-%d')
    d30 = (datetime.now() - timedelta(days=30)).strftime('%Y-%m-%d')

    total_dev = len(seen)
    act_today = len(by_day.get(today, ()))
    act7 = len(set().union(*[v for k, v in by_day.items() if k >= d7]) if by_day else set())
    act30 = len(set().union(*[v for k, v in by_day.items() if k >= d30]) if by_day else set())

    models = {r['model'] for r in devs.values() if r['model'] and r['model'] != '?'} if a.devices else set()
    print('\n  设备总数（有史以来）   %d' % total_dev)
    if models and len(models) < total_dev:
        # 同一台手机重装会换编号，机型却不变 —— 顺手报一下，免得把 3 个编号当成 3 个人
        print('  （按机型去重后          %d）' % len(models))
    print('  今天活跃               %d' % act_today)
    print('  近 7 天活跃            %d' % act7)
    print('  近 30 天活跃           %d' % act30)
    print('  累计上报次数           %d' % total)

    if versions:
        print('\n  版本分布')
        for v, n in sorted(versions.items(), key=lambda x: -x[1])[:8]:
            print('    v%-10s %d 次上报' % (v, n))

    days = sorted(by_day.items())[-14:]
    if days:
        print('\n  最近两周')
        mx = max(len(s) for _, s in days) or 1
        for d, s in days:
            bar = '█' * max(1, round(len(s) / mx * 22)) if s else ''
            print('    %s  %3d 台  %s' % (d, len(s), bar))

    print('\n' + '=' * 54)


if __name__ == '__main__':
    main()
