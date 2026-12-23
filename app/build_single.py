# -*- coding: utf-8 -*-
"""把 app/dist 打成一个 html —— 发给别人，双击就能用。

为什么要有这个：
  dist 是一堆分散的文件（css/js/图标），发给别人不方便，对方也容易漏文件。
  打包成一个 html 之后，一个文件搞定，本地打开即可，数据存在浏览器里。

和部署上线版的区别：
  上线版能从线上拉更新清单，改了就自动生效。
  单文件版拉不到（file:// 的 origin 是 null，任何跨域请求都被拦），
  所以更新只能「发新文件覆盖旧文件」—— 数据不会丢，因为
  IndexedDB 挂在 file:// 这个 origin 上，跟文件本身无关。
"""
import os, re, base64, io, sys

APP = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(APP, 'dist')
OUT = os.path.join(APP, '..', '记账-单文件版.html')


def read_text(rel):
    with io.open(os.path.join(DIST, rel), encoding='utf-8') as f:
        return f.read()


def data_uri(rel, mime):
    with open(os.path.join(DIST, rel), 'rb') as f:
        return 'data:%s;base64,%s' % (mime, base64.b64encode(f.read()).decode('ascii'))


def main():
    html = read_text('index.html')

    # ① CSS 内联，先把里面的背景图换成 base64
    css = read_text('css/app.css')
    if '../assets/stock-bg.webp' in css:
        css = css.replace('url(../assets/stock-bg.webp)',
                          'url(%s)' % data_uri('assets/stock-bg.webp', 'image/webp'))
    html = html.replace('<link rel="stylesheet" href="css/app.css">',
                        '<style>\n%s\n</style>' % css)

    # ② 图标换成 data URI（file:// 下外链图标会 404，桌面快捷方式就没图）
    icon = data_uri('icons/icon-192.png', 'image/png')
    html = re.sub(r'<link rel="icon"[^>]*>', '<link rel="icon" href="%s">' % icon, html)
    html = re.sub(r'<link rel="apple-touch-icon"[^>]*>',
                  '<link rel="apple-touch-icon" href="%s">' % icon, html)

    # ③ manifest 去掉：单文件没法被"安装"成 PWA，留着只会 404
    html = re.sub(r'<link rel="manifest"[^>]*>\s*', '', html)

    # ④ 所有 script src 内联成行内脚本，顺序保持不变
    def inline_script(m):
        src = m.group(1)
        body = read_text('js/' + src)
        return '<script>\n/* %s */\n%s\n</script>' % (src, body)

    html, n = re.subn(r'<script src="js/([^"]+)"></script>', inline_script, html)
    if n == 0:
        print('⚠ 没找到任何 script 标签，检查 dist 是否生成过')
        return 1

    # ⑤ 在 head 里打一个标记：单文件版拿不到线上更新清单，
    #    update.js 读到它就不去发那个注定被拦的请求。
    html = html.replace('</head>',
                        '<script>window.APP_SINGLE = true;</script>\n</head>', 1)

    # ⑥ 头部加一句说明，打开源码的人知道这是什么
    banner = (
        '<!--\n'
        '  老实记账 · 单文件版\n'
        '  由 app/build_single.py 生成，不要手改这个文件（改源文件重打）。\n'
        '  用法：双击用 Chrome / Edge 打开；数据存在这个浏览器里。\n'
        '  更新：拿到新的 html 覆盖掉这个就好，账不会丢。\n'
        '  备份：设置 → 导出完整备份，发到微信收藏或邮箱存着。\n'
        '-->\n'
    )
    html = html.replace('<!doctype html>', '<!doctype html>\n' + banner, 1)

    with io.open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(html)

    size = os.path.getsize(OUT) / 1024
    print('✅ 生成 %s（%.0f KB，内联 %d 个脚本）' % (os.path.basename(OUT), size, n))
    return 0


if __name__ == '__main__':
    sys.exit(main())
