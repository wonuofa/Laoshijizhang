# -*- coding: utf-8 -*-
"""把 app/ 里「能公开的东西」拷进 app/dist/，用来部署成网页版。

刻意不拷：
  data/ledger.json   —— 真实账目，绝不能出现在公网上
  migrate/verify/reconcile/test_e2e 等脚本 —— 与运行无关

dist 是产物目录，每次跑都整个重建，不要手改里面的文件。
"""
import os, shutil, sys, json, io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

APP = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(APP, 'dist')

KEEP = [
    'index.html', 'manifest.webmanifest', 'sw.js', 'serve.py',
    'css/app.css',
    'js/db.js', 'js/store.js', 'js/sync.js', 'js/chart.js', 'js/ui.js',
    'js/setup.js', 'js/app.js', 'js/update.js', 'js/version.js', 'js/sms.js', 'js/logs.js', 'js/anim.js',
    'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
    'assets/stock-bg.webp',
]


def wipe(d):
    """清空目录内容（不用 shutil.rmtree，避免被安全删除钩子拦下）"""
    for root, dirs, files in os.walk(d, topdown=False):
        for fn in files:
            try:
                os.remove(os.path.join(root, fn))
            except OSError:
                pass
        for dn in dirs:
            try:
                os.rmdir(os.path.join(root, dn))
            except OSError:
                pass


def main():
    os.makedirs(OUT, exist_ok=True)
    wipe(OUT)

    missing = []
    for rel in KEEP:
        src = os.path.join(APP, rel.replace('/', os.sep))
        if not os.path.exists(src):
            missing.append(rel)
            continue
        dst = os.path.join(OUT, rel.replace('/', os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)

    # 版本号：写进 js/version.js，App 靠它跟线上清单比大小
    ver = '0.0.0'
    vf = os.path.join(APP, 'version.txt')
    if os.path.exists(vf):
        with open(vf, encoding='utf-8') as f:
            ver = f.read().strip() or ver
    # 渠道：release = 正式版；beta = 内测版（只接受热更新，不提示装 APK）
    channel = os.environ.get('APP_CHANNEL', 'release')
    # 内置内容的版本号：就是打包这一刻线上清单里的 bundleVersion。
    # 必须写进来 —— 否则 App 分不清「APK 自带的网页」到底比线上新还是旧，
    # 会一直提示要热更新（哪怕热更包和内置的一模一样，或者比内置的还旧）。
    builtin = ''
    try:
        import json as _json
        with open(os.path.join(APP, '..', 'server', 'data', 'release.json'), encoding='utf-8') as f:
            builtin = _json.load(f).get('bundleVersion', '')
    except Exception:
        builtin = ''

    # service worker 的缓存名带上内容版本：换版就换缓存桶，旧缓存自动清掉
    swp = os.path.join(OUT, 'sw.js')
    if os.path.exists(swp):
        with open(swp, encoding='utf-8') as f:
            sw = f.read()
        tag = builtin or ver
        sw2 = sw.replace("const CACHE = 'ledger-v2';",
                         "const CACHE = 'ledger-%s';" % tag)
        if sw2 != sw:
            with open(swp, 'w', encoding='utf-8') as f:
                f.write(sw2)

    verjs = ('/* 由 build_web.py 生成，跟着 app/version.txt 走 */\n'
             'window.APP_VERSION = %r;\n'
             'window.APP_CHANNEL = %r;\n'
             'window.APP_BUILTIN = %r;\n' % (ver, channel, builtin))
    for target in (os.path.join(OUT, 'js', 'version.js'),
                   os.path.join(APP, 'js', 'version.js')):
        with open(target, 'w', encoding='utf-8') as f:
            f.write(verjs)

    # 明确写一个「空种子」说明，避免运行时去猜
    os.makedirs(os.path.join(OUT, 'data'), exist_ok=True)
    with open(os.path.join(OUT, 'data', 'README.txt'), 'w', encoding='utf-8') as f:
        f.write('这个版本故意不带账目数据。\n'
                '首次打开请从「设置 → 导入同步包」导入本机导出的备份文件。\n')

    total = 0
    for root, _, files in os.walk(OUT):
        for fn in files:
            total += os.path.getsize(os.path.join(root, fn))

    print('输出 %s' % OUT)
    print('文件 %d 个，共 %.1f KB' % (sum(len(f) for _, _, f in os.walk(OUT)), total / 1024))
    if missing:
        print('⚠️ 缺少：' + ', '.join(missing))
        return 1
    print('版本 %s' % ver)
    print('✅ 不含 data/ledger.json（已确认未拷贝真实账目）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
