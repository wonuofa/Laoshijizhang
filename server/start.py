#!/usr/bin/env python3
"""
一键起服务：本地静态服务 + 公网隧道。Win / Mac 通用。

    python server/start.py

会打印一个 https://xxx.serveousercontent.com 的地址，
手机和 App 都用这个地址访问。按 Ctrl+C 全部停掉。
"""
import os
import re
import sys
import time
import subprocess
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = os.environ.get('PORT', '8899')
ROOT = os.path.join(HERE, 'data')


def run(cmd, **kw):
    creation = 0x08000000 if os.name == 'nt' else 0   # Windows 下不弹新窗口
    return subprocess.Popen(cmd, creationflags=creation, **kw)


def main():
    if not os.path.isdir(ROOT):
        sys.exit('找不到 %s' % ROOT)

    print('① 启动本地服务 %s ...' % PORT)
    srv = run([sys.executable, os.path.join(HERE, 'serve.py')],
              env={**os.environ, 'PORT': PORT})
    time.sleep(1.5)

    print('② 建立公网隧道（serveo）...')
    ssh = run(['ssh', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
               '-o', 'ServerAliveInterval=30',
               '-R', '80:localhost:%s' % PORT, 'serveo.net'],
              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)

    url = None
    start = time.time()
    while time.time() - start < 30:
        line = ssh.stdout.readline()
        if not line:
            continue
        m = re.search(r'https://[\w.-]+serveousercontent\.com', line)
        if m:
            url = m.group(0)
            break

    if url:
        print()
        print('   ' + '=' * 58)
        print('   公网地址：' + url)
        print('   版本清单：' + url + '/release.json')
        print('   安装包：  ' + url + '/app-latest.apk')
        print('   ' + '=' * 58)
        print()
        print('   隧道会持续输出日志，Ctrl+C 全部停止。')
    else:
        print('   隧道没起来。检查网络，或换 start_ngrok 之类的方式。')

    # 把隧道的后续输出直接转发出来
    def pump():
        for line in ssh.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
    threading.Thread(target=pump, daemon=True).start()

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print('\n正在停止 ...')
        for p in (ssh, srv):
            try:
                p.terminate()
            except Exception:
                pass


if __name__ == '__main__':
    main()
