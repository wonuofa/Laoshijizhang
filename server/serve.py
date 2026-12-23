#!/usr/bin/env python3
"""
极简文件服务：给 App 提供更新清单 / 热更包 / 安装包。
只需要 Python 3，Win / Mac 都能跑。

    python server/serve.py            # 默认 8899 端口，目录 = server/data

关键：所有响应都带 CORS。App 的 WebView 从 capacitor://localhost 发起请求，
不加 CORS 会被浏览器直接拒掉。
"""
import http.server
import socketserver
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, 'data')
PORT = int(os.environ.get('PORT', '8899'))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        self.send_header('Cache-Control', 'no-cache' if self.path.endswith('.json') else 'max-age=60')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == '__main__':
    os.makedirs(ROOT, exist_ok=True)
    with Server(('0.0.0.0', PORT), Handler) as httpd:
        print(f'服务目录 {ROOT}')
        print(f'本机访问 http://127.0.0.1:{PORT}/release.json')
        httpd.serve_forever()
