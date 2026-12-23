# -*- coding: utf-8 -*-
"""
记账服务（本地 Flask）

启动：python server.py   或双击 启动记账.bat
"""
import os
import re
import sys
import json
import time
import socket
import secrets
import datetime
import threading
import subprocess
from functools import wraps

from flask import Flask, request, jsonify, session, send_from_directory

import stats as stats_mod
import backup as backup_mod
import budget as budget_mod
from store import Store, ReadOnlyError, ALL_CATS, _locate

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CFG_PATH = os.path.join(HERE, 'config.json')
DATA_DIR = os.path.join(HERE, '.data')

app = Flask(__name__, static_folder=os.path.join(HERE, 'static'), static_url_path='/s')
app.config['JSON_AS_ASCII'] = False
app.config['SEND_FILE_MAX_AGE_DEFAULT'] = 0

CFG = {}
STORE = None
SAVE_LOCK = threading.Lock()
_LAST_STATE = {'t': 0, 'v': None}


# ------------------------------------------------------------------ 配置
def resolve_xlsx(configured):
    if configured and os.path.exists(configured):
        return configured
    cands = []
    for f in os.listdir(ROOT):
        if f.lower().endswith('.xlsx') and not f.startswith('~$') and '备份' not in f:
            cands.append(os.path.join(ROOT, f))
    if not cands:
        raise SystemExit('在 %s 下没有找到账本 xlsx' % ROOT)
    cands.sort(key=os.path.getmtime, reverse=True)
    return cands[0]


def load_cfg():
    global CFG
    cfg = {}
    if os.path.exists(CFG_PATH):
        try:
            with open(CFG_PATH, 'r', encoding='utf-8') as f:
                cfg = json.load(f)
        except Exception:
            cfg = {}
    dirty = False
    if 'pin' not in cfg:
        cfg['pin'] = '%04d' % secrets.randbelow(10000)
        dirty = True
    if 'secret' not in cfg:
        cfg['secret'] = secrets.token_hex(32)
        dirty = True
    cfg.setdefault('port', 8848)
    cfg.setdefault('xlsx', os.path.join(ROOT, '这次一定要好好记账.xlsx'))
    cfg['xlsx'] = resolve_xlsx(cfg.get('xlsx'))
    if dirty:
        with open(CFG_PATH, 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    CFG = cfg
    app.secret_key = cfg['secret']


# ------------------------------------------------------------------ 鉴权
FAIL = {'n': 0, 'until': 0.0}


LOCAL_ADDRS = {'127.0.0.1', '::1', '::ffff:127.0.0.1'}
LOCAL_HOSTS = {'127.0.0.1', 'localhost', '::1'}


def is_local():
    """本机直连免口令。经隧道/反向代理转发的请求一律不算本机。

    判据三条同时成立才算本机：
      1. 没有 X-Forwarded-For / CF-Connecting-IP（cloudflare 隧道会带）
      2. Host 是 127.0.0.1 / localhost / ::1（隧道域名不算）
      3. 来源 IP 是回环地址
    """
    if request.headers.get('X-Forwarded-For') or request.headers.get('CF-Connecting-IP'):
        return False
    host = (request.host or '').rsplit(':', 1)[0].strip('[]').lower()
    if host not in LOCAL_HOSTS:
        return False
    return (request.remote_addr or '') in LOCAL_ADDRS


def skip_pin():
    return bool(CFG.get('local_no_pin', True)) and is_local()


def need_auth(fn):
    @wraps(fn)
    def wrap(*a, **kw):
        if skip_pin() or session.get('ok'):
            return fn(*a, **kw)
        return jsonify({'error': 'auth'}), 401
    return wrap


@app.post('/api/login')
def api_login():
    now = time.time()
    if now < FAIL['until']:
        return jsonify({'error': 'locked', 'wait': int(FAIL['until'] - now)}), 429
    pin = str((request.get_json(silent=True) or {}).get('pin', '')).strip()
    if pin and pin == CFG['pin']:
        session.permanent = True
        session['ok'] = True
        FAIL['n'] = 0
        return jsonify({'ok': True})
    FAIL['n'] += 1
    if FAIL['n'] >= 5:
        FAIL['until'] = now + 60
        FAIL['n'] = 0
        return jsonify({'error': 'locked', 'wait': 60}), 429
    return jsonify({'error': 'bad', 'left': 5 - FAIL['n']}), 401


@app.post('/api/logout')
def api_logout():
    session.clear()
    return jsonify({'ok': True})


# ------------------------------------------------------------------ 状态
def build_state(force=False):
    now = time.time()
    if not force and _LAST_STATE['v'] and now - _LAST_STATE['t'] < 1.2:
        return _LAST_STATE['v']
    data = STORE.read()
    st = stats_mod.build(data)
    st['detail'] = sorted(data['detail'], key=lambda x: (x['date'], x['row']))
    st['cats_all'] = ALL_CATS
    st['xlsx'] = os.path.basename(CFG['xlsx'])
    extra = STORE.load_fund_extra()
    st['fund_date'] = max(extra) if extra else None
    st['fund_src'] = 'manual' if extra else ('sheet' if st.get('fund') else None)
    st['lan'] = ['http://%s:%d' % (ip, CFG['port']) for ip in local_ips()]
    _LAST_STATE['v'] = st
    _LAST_STATE['t'] = now
    return st


@app.get('/api/state')
@need_auth
def api_state():
    try:
        return jsonify(build_state(force=request.args.get('f') == '1'))
    except Exception as e:
        return jsonify({'error': 'read_fail', 'message': str(e)}), 500


# ------------------------------------------------------------------ 保存
def _apply_ops(detail, ops):
    """在内存里应用增删改，返回 (新列表, 变更摘要)"""
    log = []
    detail = [dict(x) for x in detail]
    stale = []

    for o in sorted([x for x in ops if x.get('type') == 'del'], key=lambda x: -int(x.get('row', 0))):
        idx, why = _locate(detail, o.get('row'), o.get('expect'))
        if idx is None:
            stale.append(('删除', o.get('row'), why))
            continue
        x = detail.pop(idx)
        log.append('删除  %s  %s  %.2f  %s' % (x['date'], x['text'], x['amount'], x['cat']))

    for o in [x for x in ops if x.get('type') == 'edit']:
        idx, why = _locate(detail, o.get('row'), o.get('expect'))
        if idx is None:
            stale.append(('修改', o.get('row'), why))
            continue
        x = detail[idx]
        before = '%s %s %.2f %s' % (x['date'], x['text'], x['amount'], x['cat'])
        x['date'] = _clean_date(o.get('date'), x['date'])
        x['text'] = str(o.get('text', x['text']))[:60]
        x['amount'] = _clean_amount(o.get('amount'), x['amount'])
        cat = o.get('cat') or x['cat']
        x['cat'] = cat if cat in ALL_CATS else x['cat']
        log.append('修改  %s\n   →  %s %s %.2f %s' %
                   (before, x['date'], x['text'], x['amount'], x['cat']))

    for o in [x for x in ops if x.get('type') == 'add']:
        amt = _clean_amount(o.get('amount'), None)
        if amt is None or amt == 0:
            continue
        cat = o.get('cat') or '其他'
        if cat not in ALL_CATS:
            cat = '其他'
        x = {'date': _clean_date(o.get('date'), datetime.date.today().isoformat()),
             'text': str(o.get('text') or '')[:60],
             'amount': amt,
             'cat': cat}
        detail.append(x)
        log.append('新增  %s  %s  %.2f  %s' % (x['date'], x['text'], x['amount'], x['cat']))

    detail.sort(key=lambda x: x['date'])
    for i, x in enumerate(detail):
        x['row'] = i + 2
    return detail, log, stale


def _clean_date(v, default):
    if not v:
        return default
    try:
        return datetime.date.fromisoformat(str(v)[:10]).isoformat()
    except Exception:
        return default


def _clean_amount(v, default):
    try:
        a = round(float(str(v).replace(',', '').strip()), 2)
        return a
    except Exception:
        return default


@app.post('/api/save')
@need_auth
def api_save():
    payload = request.get_json(silent=True) or {}
    ops = payload.get('ops') or []
    if not ops:
        return jsonify({'ok': True, 'noop': True})

    with SAVE_LOCK:
        try:
            data = STORE.read()
            old_dlast = len(data['detail']) + 1     # 明细最后一个行号
            old_olast = len(data['overview']) + 1   # 总览最后一个行号
            cash_before = data['overview'][-1]['cash'] if data['overview'] else None

            detail, log_lines, stale = _apply_ops(data['detail'], ops)
            if stale:
                return jsonify({
                    'error': 'stale',
                    'message': '有 %d 笔记录在此期间被改动过，为免删错已中止写入，请刷新后重试。' % len(stale)
                }), 409
            rows = STORE.rebuild(detail, data['overview'])

            if not rows:
                return jsonify({'error': 'empty', 'message': '重建后总览为空，已中止写入'}), 400

            # 写前备份（作为回滚点）
            bname, removed = backup_mod.backup(CFG['xlsx'], HERE, keep_days=7)

            STORE.write(detail, rows, data['base_cash'], old_dlast, old_olast)

            # 写后回读校验
            after = STORE.read()
            cash_after = after['overview'][-1]['cash'] if after['overview'] else None
            summary = '明细 %d 笔 / 总览 %d 行；现金 %s → %s' % (
                len(after['detail']), len(after['overview']),
                _fmt(cash_before), _fmt(cash_after))

            rec = list(log_lines)
            rec.append('备份  %s（清理 %d 个旧版本）' % (bname, removed))
            rec.append('结果  %s' % summary)
            backup_mod.log(HERE, rec)

            _LAST_STATE['v'] = None
            st = build_state(force=True)
            st['save_log'] = log_lines
            st['save_summary'] = summary
            return jsonify({'ok': True, 'state': st})
        except ReadOnlyError as e:
            return jsonify({'error': 'readonly', 'message': str(e)}), 409
        except Exception as e:
            import traceback
            traceback.print_exc()
            return jsonify({'error': 'save_fail', 'message': str(e)}), 500


def _fmt(v):
    return '—' if v is None else '%.2f' % v


@app.post('/api/fund')
@need_auth
def api_fund():
    body = request.get_json(silent=True) or {}
    d = _clean_date(body.get('date'), datetime.date.today().isoformat())
    try:
        v = round(float(body.get('value')), 2)
    except Exception:
        return jsonify({'error': 'bad_value', 'message': '填个数字'}), 400
    if v != v or v < 0 or v == float('inf'):
        return jsonify({'error': 'bad_value', 'message': '不能是负数'}), 400

    # 只写 fund_extra.json：毫秒级返回，不启动 Excel，也就不会遇到只读冲突。
    # 下次记账时会随 rebuild 一起写进总览 K 列。
    with SAVE_LOCK:
        try:
            extra = STORE.load_fund_extra()
            extra[d] = v
            STORE.save_fund_extra(extra)
            backup_mod.log(HERE, ['基金市值  %s = %.2f（只写缓存，随下次记账落表）' % (d, v)])
            _LAST_STATE['v'] = None
            st = build_state(force=True)
            return jsonify({'ok': True, 'state': st})
        except Exception as e:
            import traceback
            traceback.print_exc()
            return jsonify({'error': 'save_fail', 'message': str(e)}), 500


# ------------------------------------------------------------------ 预算
def _budget_env():
    """算预算要用到的账本侧数字：现金、本月已花、每天玩乐。"""
    data = STORE.read()
    today = datetime.date.today()
    ym = today.strftime('%Y-%m')
    spent = [0.0] * 6
    play = {}
    for o in data['overview']:
        if o['date'][:7] == ym:
            for i in range(6):
                spent[i] += -float(o['vals'][i] or 0)
        play[o['date']] = round(-float(o['vals'][1] or 0), 2)
    cash = data['overview'][-1]['cash'] if data['overview'] else 0.0
    ref = budget_mod.reference(data['overview'])
    b = budget_mod.load(HERE, ref)
    spent_base = round(sum(spent[i] for i in budget_mod.BASE_CATS), 2)
    paid_rent = round(spent[3], 2)
    return b, ref, float(cash), spent_base, paid_rent, play, today


def build_budget():
    b, ref, cash, spent_base, paid_rent, play, today = _budget_env()
    st = budget_mod.state(b, cash, spent_base, paid_rent, play, today)
    st['ref'] = ref
    st['today'] = today.isoformat()
    st['month'] = today.strftime('%Y-%m')
    st['archived'] = [{'id': p['id'], 'name': p['name'], 'amount': p['amount'],
                       'kind': p['kind']} for p in b['pools'] if p.get('archived')]
    return st


@app.get('/api/budget')
@need_auth
def api_budget():
    try:
        return jsonify(build_budget())
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'error': 'read_fail', 'message': str(e)}), 500


@app.get('/api/budget/export')
@need_auth
def api_budget_export():
    """把预算摊成一份自解释的 Markdown，落在 ledger/预算快照.md，供外部 AI 读。"""
    try:
        st = build_budget()
        md = budget_mod.to_markdown(st)
        out = os.path.join(HERE, '预算快照.md')
        with open(out, 'w', encoding='utf-8') as f:
            f.write(md)
        return jsonify({'ok': True, 'path': out, 'name': os.path.basename(out),
                        'markdown': md, 'json_path': budget_mod.path(HERE),
                        'detail_path': CFG['xlsx']})
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'error': 'export_fail', 'message': str(e)}), 500


@app.post('/api/budget')
@need_auth
def api_budget_op():
    body = request.get_json(silent=True) or {}
    with SAVE_LOCK:
        try:
            b, ref, cash, spent_base, paid_rent, play, today = _budget_env()
            act = (body.get('action') or '').strip()
            if act == 'auto':
                got = budget_mod.auto_fill(b, cash, spent_base, paid_rent, play, today)
                msg = ('按优先级分配了 %.0f 元' % got) if got > 0 else '钱已经分完了，没有可分配的'
                budget_mod.apply_op(b, body, today)
            else:
                msg = budget_mod.apply_op(b, body, today)
                if msg is None:
                    return jsonify({'error': 'notfound', 'message': '这条预算已经不在了，刷新看看'}), 404
            budget_mod.save(HERE, b)
            st = build_budget()
            st['msg'] = msg
            return jsonify({'ok': True, 'budget': st})
        except Exception as e:
            import traceback
            traceback.print_exc()
            return jsonify({'error': 'save_fail', 'message': str(e)}), 500


# ------------------------------------------------------------------ 备份列表
@app.get('/api/backups')
@need_auth
def api_backups():
    files = backup_mod._listing(os.path.join(HERE, 'backups'))
    files = files[-40:][::-1]
    return jsonify([{'name': f, 'size': os.path.getsize(p) // 1024,
                     'time': d.strftime('%m-%d %H:%M:%S')} for d, p, f in files])


# ------------------------------------------------------------------ 隧道
class Tunnel:
    """cloudflared 快速隧道。

    两个坑都处理了：
    1) 必须持续读 stdout，否则管道写满后 cloudflared 会卡死；
    2) 打印出 URL 不等于可用，要等 "Registered tunnel connection"，
       否则域名在权威 DNS 里还查不到（NXDOMAIN）。
    """

    def __init__(self):
        self.proc = None
        self.url = None
        self.error = None
        self.ready = False
        self.lock = threading.Lock()
        self._lines = []

    def find_bin(self):
        for c in [os.path.join(HERE, 'bin', 'cloudflared.exe'),
                  os.path.join(ROOT, 'cloudflared.exe')]:
            if os.path.exists(c):
                return c
        for d in os.environ.get('PATH', '').split(os.pathsep):
            p = os.path.join(d, 'cloudflared.exe')
            if os.path.exists(p):
                return p
        return None

    def status(self):
        alive = self.proc is not None and self.proc.poll() is None
        if not alive:
            self.ready = False
            self.url = None
        return {'on': alive, 'ready': bool(self.ready), 'url': self.url,
                'error': self.error, 'installed': self.find_bin() is not None,
                'log': self._lines[-8:]}

    def _pump(self, proc):
        """后台持续读输出，防止管道写满阻塞；顺便落一份日志。"""
        try:
            fh = open(os.path.join(HERE, 'tunnel.log'), 'w', encoding='utf-8')
        except Exception:
            fh = None
        try:
            for line in proc.stdout:
                line = line.rstrip('\n')
                self._lines.append(line)
                if len(self._lines) > 400:
                    del self._lines[:200]
                if fh:
                    try:
                        fh.write(line + '\n')
                        fh.flush()
                    except Exception:
                        pass
        except Exception:
            pass
        finally:
            if fh:
                try:
                    fh.close()
                except Exception:
                    pass

    def start(self, port):
        with self.lock:
            if self.proc and self.proc.poll() is None:
                return self.status()
            b = self.find_bin()
            if not b:
                self.error = '未找到 cloudflared.exe'
                return self.status()
            self.error = None
            self.url = None
            self.ready = False
            self._lines = []
            flags = 0
            if os.name == 'nt':
                flags = 0x08000000  # CREATE_NO_WINDOW
            try:
                self.proc = subprocess.Popen(
                    [b, 'tunnel', '--url', 'http://127.0.0.1:%d' % port, '--no-autoupdate'],
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, bufsize=1, encoding='utf-8', errors='ignore',
                    creationflags=flags)
            except Exception as e:
                self.error = str(e)
                return self.status()

            threading.Thread(target=self._pump, args=(self.proc,), daemon=True).start()

            deadline = time.time() + 60
            while time.time() < deadline:
                for line in list(self._lines):
                    if self.url is None:
                        m = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', line)
                        if m:
                            self.url = m.group(0)
                    if 'Registered tunnel connection' in line:
                        self.ready = True
                if self.ready:
                    break
                if self.proc.poll() is not None:
                    break
                time.sleep(0.2)

            if not self.ready:
                tail = ' / '.join(x for x in self._lines[-3:] if x)[:280]
                self.error = '隧道未注册成功' + ('：' + tail if tail else '')
            else:
                self.error = None
            return self.status()

    def stop(self):
        with self.lock:
            if self.proc:
                try:
                    self.proc.terminate()
                    self.proc.wait(timeout=5)
                except Exception:
                    try:
                        self.proc.kill()
                    except Exception:
                        pass
            self.proc = None
            self.url = None
            return self.status()


TUNNEL = Tunnel()


@app.post('/api/tunnel')
@need_auth
def api_tunnel():
    want = bool((request.get_json(silent=True) or {}).get('on'))
    st = TUNNEL.start(CFG['port']) if want else TUNNEL.stop()
    return jsonify(st)


@app.get('/api/tunnel')
@need_auth
def api_tunnel_status():
    return jsonify(TUNNEL.status())


# ------------------------------------------------------------------ 页面
@app.get('/')
def index():
    return send_from_directory(os.path.join(HERE, 'static'), 'index.html')


@app.get('/api/meta')
def api_meta():
    """不鉴权，只给登录页用的极简信息"""
    return jsonify({'name': '记账', 'need_pin': not skip_pin(), 'local': is_local()})


# ------------------------------------------------------------------ 启动
def local_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('8.8.8.8', 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith('127.'):
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips, key=lambda x: (not x.startswith('192.168.'), x))


def main():
    global CFG, STORE
    load_cfg()
    port = int(CFG.get('port', 8848))
    open_browser = True

    for a in sys.argv[1:]:
        if a.startswith('--xlsx='):
            CFG['xlsx'] = a.split('=', 1)[1]
        elif a.startswith('--port='):
            port = int(a.split('=', 1)[1])
        elif a == '--no-browser':
            open_browser = False

    CFG['port'] = port
    STORE = Store(CFG['xlsx'], DATA_DIR)

    print('=' * 58)
    print('  Ledger running')
    print('=' * 58)
    print('  xlsx   %s' % CFG['xlsx'])
    print('  local  http://127.0.0.1:%d   (no PIN)' % port)
    for ip in local_ips():
        print('  phone  http://%s:%d   PIN %s' % (ip, port, CFG['pin']))
    print('-' * 58)
    print('  close this window to stop.')
    print('=' * 58)
    sys.stdout.flush()

    if open_browser:
        import webbrowser
        threading.Timer(1.4, lambda: webbrowser.open('http://127.0.0.1:%d' % port)).start()

    app.run(host='0.0.0.0', port=port, debug=False, threaded=True, use_reloader=False)


if __name__ == '__main__':
    main()
