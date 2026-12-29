#!/usr/bin/env python3
"""发版前必跑。校验版本号四个数字自洽，不符合规则就拦住。

规则见 版本号规则.md：

    v 1 . 3 . 2 . 25
      │   │   │   └── 内容热更新号（每次热更 +1）
      │   │   └────── App 小版本
      │   └────────── App 次版本
      └────────────── 大版本

用法：python server/check_versions.py
"""
import os
import sys
import json
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def parts(v):
    return [int(x) for x in str(v).split('.')]


def main():
    app_v = io.open(os.path.join(ROOT, 'app', 'version.txt'), encoding='utf-8').read().strip()
    rel = json.load(io.open(os.path.join(HERE, 'data', 'release.json'), encoding='utf-8'))
    latest = rel.get('latest', '')
    bundle = rel.get('bundleVersion', '')

    print('=' * 58)
    print('  版本号自洽检查（四段式）')
    print('=' * 58)
    print('  App 版本 (version.txt)    %s' % app_v)
    print('  线上 App (latest)         %s' % latest)
    print('  内容包   (bundleVersion)  %s' % bundle)
    print()

    a, l, b = parts(app_v), parts(latest), parts(bundle)
    errs = []

    # ① App 版本三段
    if len(a) != 3:
        errs.append('App 版本必须是三段（大.次.小），现在是 %s' % app_v)

    # ② latest 跟 App 版本一致
    if l != a:
        errs.append('latest(%s) 和 version.txt(%s) 不一致 —— 发版时漏改其中一个' % (latest, app_v))

    # ③ 内容包四段，且前三段跟 App 完全一致
    if len(b) != 4:
        errs.append('内容包必须是四段（大.次.小.热更号），现在是 %s' % bundle)
    elif b[:3] != a:
        errs.append('内容包(%s) 前三段 ≠ App(%s) —— 这个包是给别的 App 版本用的' % (bundle, app_v))

    # ④ 热更号 >= 0（冷更后第四段从 0 起：1.3.7.0）
    if len(b) == 4 and b[3] < 0:
        errs.append('热更号必须 ≥ 0，现在是 %d' % b[3])

    if errs:
        print('  ✗ 不符合规则：')
        for e in errs:
            print('    ·', e)
        print()
        print('  规则见 版本号规则.md，改完再发。')
        sys.exit(1)

    print('  ✓ 四个数字自洽')
    print()
    print('    App  %s   （versionCode 应为 %d）' % (app_v, a[0] * 10000 + a[1] * 100 + a[2]))
    print('    内容 %s   （第 %d 次热更）' % (bundle, b[3]))
    print('=' * 58)


if __name__ == '__main__':
    main()
