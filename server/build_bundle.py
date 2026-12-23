#!/usr/bin/env python3
"""把 app/dist 打成热更新包（zip），根目录就是 index.html。

    python server/build_bundle.py

产物：server/data/bundle.zip
"""
import os
import sys
import zipfile
import io
import hashlib
import json
import re

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(os.path.dirname(HERE), 'app', 'dist')
OUT = os.path.join(HERE, 'data', 'bundle.zip')


def main():
    if not os.path.isdir(SRC):
        sys.exit('找不到 %s，先跑 python app/build_web.py' % SRC)
    if not os.path.exists(os.path.join(SRC, 'index.html')):
        sys.exit('dist 里没有 index.html，不对')

    # ⚠️ 顺序必须是 bump → build_web → build_bundle。
    # 如果 bump 之后忘了 build_web，dist 的 APP_BUILTIN 还是旧号，
    # 打出来的热更包会「版本号是新的、内置版本标记是旧的」，很难查。这里直接拦住。
    rel_p = os.path.join(HERE, 'data', 'release.json')
    if os.path.exists(rel_p):
        want = json.load(open(rel_p, encoding='utf-8')).get('bundleVersion', '')
        vp = os.path.join(SRC, 'js', 'version.js')
        have = ''
        if os.path.exists(vp):
            m = re.search(r"APP_BUILTIN = '([^']*)'", open(vp, encoding='utf-8').read())
            if m:
                have = m.group(1)
        if want and have and have != want:
            sys.exit('dist 的内容版本是 %s，但清单是 %s —— 先跑 python app/build_web.py 再 build_bundle' % (have, want))

    n = 0
    with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for root, _, files in os.walk(SRC):
            for f in files:
                p = os.path.join(root, f)
                arc = os.path.relpath(p, SRC)
                z.write(p, arc)
                n += 1
    size = os.path.getsize(OUT)
    h = hashlib.sha256(open(OUT, 'rb').read()).hexdigest()
    print('打包 %d 个文件 → %s（%.1f KB）' % (n, OUT, size / 1024))
    print('sha256 = %s' % h)

    # 顺手写进一个清单片段，发版时贴进 release.json
    manifest = os.path.join(HERE, 'data', 'bundle.info.json')
    with open(manifest, 'w', encoding='utf-8') as f:
        json.dump({'size': size, 'sha256': h}, f, ensure_ascii=False, indent=2)
    print('已写 %s' % manifest)


if __name__ == '__main__':
    main()
