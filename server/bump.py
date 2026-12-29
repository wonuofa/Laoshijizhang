#!/usr/bin/env python3
"""内容热更新号 +1，写回 release.json。

每次热更都用它，别手改 —— 手改迟早漏。

    python server/bump.py             # 1.3.2.25 → 1.3.2.26
    python server/bump.py --reset     # 冷更后归 0：1.3.2.25 → 1.3.3.0
    python server/bump.py --show      # 只看不改
"""
import os
import sys
import json
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REL = os.path.join(HERE, 'data', 'release.json')


def main():
    d = json.load(io.open(REL, encoding='utf-8'))
    app_v = io.open(os.path.join(ROOT, 'app', 'version.txt'), encoding='utf-8').read().strip()
    cur = d.get('bundleVersion', '')
    b = [int(x) for x in cur.split('.')]
    a = [int(x) for x in app_v.split('.')]

    if len(a) != 3 or len(b) != 4:
        print('✗ 版本号格式不对：App 要三段、内容要四段')
        print('  App=%s 内容=%s' % (app_v, cur))
        sys.exit(1)

    # 前三段必须已经跟 App 对齐（冷更后要先改 version.txt 再 --reset）
    if b[:3] != a and '--reset' not in sys.argv:
        print('✗ 内容包前三段 %s ≠ App %s' % ('.'.join(map(str, b[:3])), app_v))
        print('  如果是刚做完冷更新，用 --reset')
        sys.exit(1)

    if '--reset' in sys.argv:
        nxt = '%d.%d.%d.0' % (a[0], a[1], a[2])
    else:
        nxt = '%d.%d.%d.%d' % (b[0], b[1], b[2], b[3] + 1)

    if '--show' in sys.argv:
        print('当前内容: %s' % cur)
        print('下一版  : %s' % nxt)
        return

    d['bundleVersion'] = nxt
    io.open(REL, 'w', encoding='utf-8').write(json.dumps(d, ensure_ascii=False, indent=2))
    print('内容版本 %s → %s' % (cur, nxt))
    print('App %s。接下来：build_web.py → build_bundle.py → 上传 → 手机点更新' % app_v)


if __name__ == '__main__':
    main()
