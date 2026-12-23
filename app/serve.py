# -*- coding: utf-8 -*-
"""极简静态服务器（只用标准库，不需要 Flask）。

用法：
    python serve.py            # 默认 8890
    python serve.py 9000

手机第一次要连电脑打开一次装 PWA；之后 Service Worker 会缓存，断网也能开。
"""
import http.server, socketserver, socket, sys, os, mimetypes, threading, webbrowser
import subprocess, re

PORT = int(os.environ.get('PORT') or (sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8890))
ROOT = os.path.dirname(os.path.abspath(__file__))
# 跑在云托管里（有 PORT 环境变量）时不自动开浏览器
NO_OPEN = '--no-open' in sys.argv or bool(os.environ.get('PORT'))

mimetypes.add_type('application/manifest+json', '.webmanifest')
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('image/png', '.png')


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        # no-cache = 每次都回源校验（配合 Last-Modified 走 304），
        # 既不会拿到旧 JS，也不妨碍 Service Worker 往 Cache API 里存
        self.send_header('Cache-Control', 'no-cache, max-age=0')
        self.send_header('Service-Worker-Allowed', '/')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def local_ips():
    """列出手机可能连得上的局域网地址。无线排前面（手机多半同 WiFi）。"""
    found = []   # [(优先级, ip)]
    try:
        out = subprocess.run(['ipconfig'], capture_output=True, timeout=6).stdout
        text = out.decode('gbk', 'ignore')
        # 按适配器分段，记下每段里的 IPv4
        blocks = re.split(r'\r?\n(?=\S)', text)
        for blk in blocks:
            m = re.search(r'(?:IPv4[^:]*:\s*|IP Address[^:]*:\s*)(\d+\.\d+\.\d+\.\d+)', blk)
            if not m:
                continue
            ip = m.group(1)
            if ip.startswith('127.') or ip.startswith('169.254.'):
                continue
            # 虚拟网卡（VPN / 虚拟机 / 内网穿透）手机连不上，跳过
            if re.search(r'natpierce|vmware|virtualbox|hyper-v|vethernet|tap-|虚拟', blk, re.I):
                continue
            wifi = 0 if re.search(r'WLAN|Wi-?Fi|无线', blk, re.I) else 1
            found.append((wifi, ip))
    except Exception:
        pass

    if not found:
        # 退路：找一个默认出口地址
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(('223.5.5.5', 80))
            found.append((1, s.getsockname()[0]))
            s.close()
        except Exception:
            pass

    seen, uniq = set(), []
    for _, ip in sorted(found):
        if ip not in seen:
            seen.add(ip)
            uniq.append(ip)
    return uniq


if __name__ == '__main__':
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('0.0.0.0', PORT), H) as httpd:
        print('=' * 54)
        print('  记账 · 新版本')
        print('=' * 54)
        print('  电脑   http://127.0.0.1:%d' % PORT)
        ips = local_ips()
        if ips:
            print('  手机   http://%s:%d' % (ips[0], PORT))
            for ip in ips[1:]:
                print('         http://%s:%d' % (ip, PORT))
        print('-' * 54)
        print('  手机第一次打开后：浏览器菜单 → 添加到主屏幕')
        print('  打不开就先看 Windows 防火墙有没有拦 Python')
        print('  关掉这个窗口就停了')
        print('=' * 54)
        sys.stdout.flush()
        if not NO_OPEN:
            threading.Timer(0.8, lambda: webbrowser.open('http://127.0.0.1:%d/' % PORT)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
