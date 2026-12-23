# -*- coding: utf-8 -*-
"""生成 PWA 图标：192 / 512 / maskable 512"""
import os, sys
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'icons')
os.makedirs(OUT, exist_ok=True)

TEAL = (15, 118, 110, 255)
TEAL_D = (11, 94, 88, 255)
WHITE = (255, 255, 255, 255)


def font(size):
    cands = [
        r'C:\Windows\Fonts\msyhbd.ttc',
        r'C:\Windows\Fonts\msyh.ttc',
        r'C:\Windows\Fonts\segoeuib.ttf',
        r'C:\Windows\Fonts\arialbd.ttf',
    ]
    for c in cands:
        if os.path.exists(c):
            try:
                return ImageFont.truetype(c, size)
            except Exception:
                pass
    return ImageFont.load_default()


def draw_icon(size, maskable=False):
    S = size * 4  # 超采样，边缘更干净
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if maskable:
        # maskable 需要留安全区：铺满整块，主体缩到中间 60%
        d.rectangle([0, 0, S, S], fill=TEAL)
        inner = S * 0.62
        off = (S - inner) / 2
        r = inner * 0.22
        d.rounded_rectangle([off, off, off + inner, off + inner], radius=r, fill=WHITE)
        f = font(int(inner * 0.52))
        txt = '¥'
        bb = d.textbbox((0, 0), txt, font=f)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        d.text((off + (inner - tw) / 2 - bb[0], off + (inner - th) / 2 - bb[1]), txt, font=f, fill=TEAL)
    else:
        r = S * 0.235
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=TEAL)
        f = font(int(S * 0.50))
        txt = '¥'
        bb = d.textbbox((0, 0), txt, font=f)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        d.text(((S - tw) / 2 - bb[0], (S - th) / 2 - bb[1]), txt, font=f, fill=WHITE)

    return img.resize((size, size), Image.LANCZOS)


for size, name, mask in [(192, 'icon-192.png', False), (512, 'icon-512.png', False),
                         (512, 'icon-maskable-512.png', True), (180, 'apple-touch-icon.png', False)]:
    p = os.path.join(OUT, name)
    draw_icon(size, mask).save(p, 'PNG')
    print('wrote', p, os.path.getsize(p), 'bytes')
