# -*- coding: utf-8 -*-
"""生成 Android 启动器图标与启动图，视觉与桌面端图标一致（陶土橙圆角方块 + 白色 V）。

输出：
  android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png        （方形，透明圆角）
  android/app/src/main/res/mipmap-{...}/ic_launcher_round.png                            （圆形）
  android/app/src/main/res/mipmap-{...}/ic_launcher_foreground.png                       （自适应前景：白色 V，108dp 画布）
  android/app/src/main/res/values/ic_launcher_background.xml                             （自适应背景色 #C2571F）
  android/app/src/main/res/drawable*/splash.png                                          （米色底 + V 标识 + 标题）
  artifacts/tmp/apk-icon-preview.png                                                     （预览图）

用法：python scripts/make-android-icons.py
"""
import json
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
CREAM = (250, 248, 243, 255)      # #FAF8F3
INK = (59, 48, 42, 255)           # #3b302a
CLAY = (194, 87, 31, 255)         # #C2571F
RING = (250, 248, 243, 40)
FONT_BOLD = 'C:/Windows/Fonts/georgiab.ttf'
FONT_ZH = 'C:/Windows/Fonts/msyhbd.ttc'

DENSITIES = {'mdpi': 1.0, 'hdpi': 1.5, 'xhdpi': 2.0, 'xxhdpi': 3.0, 'xxxhdpi': 4.0}
LEGACY = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
SPLASH = {  # (portrait w,h)
    'mdpi': (320, 480), 'hdpi': (480, 800), 'xhdpi': (720, 1280),
    'xxhdpi': (960, 1600), 'xxxhdpi': (1280, 1920),
}
REPORT = {'icons': [], 'splashes': []}


def font(size):
    try:
        return ImageFont.truetype(FONT_BOLD, size)
    except OSError:
        return ImageFont.load_default()


def draw_icon(size, shape='square'):
    """在 size×size 的透明画布上画桌面端同款图标（圆角方块 / 圆形 + 白色 V）。"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if shape == 'round':
        d.ellipse([0, 0, size - 1, size - 1], fill=CLAY)
    else:
        radius = max(2, round(size * 112 / 512))
        d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=CLAY)
        inset = max(1, round(size * 10 / 512))
        d.rounded_rectangle(
            [inset, inset, size - 1 - inset, size - 1 - inset],
            radius=max(1, radius - inset),
            outline=RING,
            width=max(1, round(size * 4 / 512)),
        )
    f = font(max(8, round(size * 300 / 512)))
    bbox = d.textbbox((0, 0), 'V', font=f)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text(((size - w) / 2 - bbox[0], (size - h) / 2 - bbox[1] - round(size * 6 / 512)),
           'V', font=f, fill=CREAM)
    return img


def v_ratio():
    """Georgia Bold 的 V 高 / 字号，用于按目标高度反推字号。"""
    probe = ImageDraw.Draw(Image.new('RGBA', (10, 10)))
    f = font(1000)
    b = probe.textbbox((0, 0), 'V', font=f)
    return (b[3] - b[1]) / 1000.0


def adaptive_foreground(canvas, target_v_dp=29.5):
    """自适应图标前景：108dp 画布，白色 V 居中，V 高度按 72dp 安全区比例（≈桌面图标的 41% 视觉占比）。"""
    img = Image.new('RGBA', (canvas, canvas), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    density = canvas / 108.0
    want_h = target_v_dp * density
    size = max(8, round(want_h / v_ratio()))
    f = font(size)
    bbox = d.textbbox((0, 0), 'V', font=f)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text(((canvas - w) / 2 - bbox[0], (canvas - h) / 2 - bbox[1]), 'V', font=f, fill=CREAM)
    return img


def splash_image(w, h):
    """米色底 + 居中 V 标识 + 应用名，替代 Capacitor 默认白色启动图。"""
    img = Image.new('RGB', (w, h), CREAM[:3])
    logo = draw_icon(max(64, round(min(w, h) * 0.20)), 'square')
    lx = (w - logo.width) // 2
    ly = int(h * 0.40) - logo.height // 2
    img.paste(logo, (lx, ly), logo)
    title = 'V书桌 VDesk'
    d = ImageDraw.Draw(img)
    try:
        f = ImageFont.truetype(FONT_ZH, max(12, round(min(w, h) * 0.045)))
    except OSError:
        f = font(max(12, round(min(w, h) * 0.045)))
    bbox = d.textbbox((0, 0), title, font=f)
    tw = bbox[2] - bbox[0]
    d.text(((w - tw) / 2 - bbox[0], ly + logo.height + int(min(w, h) * 0.035)), title, font=f, fill=INK[:3])
    return img


def save(img, rel):
    path = os.path.join(RES, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)
    REPORT['icons'].append({'file': rel, 'size': img.size, 'mode': img.mode, 'bytes': os.path.getsize(path)})
    return path


# 高分辨率母版，保证小尺寸下采样质量
BASE = 1024
square_master = draw_icon(BASE, 'square')
round_master = draw_icon(BASE, 'round')
ratio = v_ratio()
print('V height/font ratio =', round(ratio, 4))

for name, scale in DENSITIES.items():
    px = LEGACY[name]
    save(square_master.resize((px, px), Image.LANCZOS), f'mipmap-{name}/ic_launcher.png')
    save(round_master.resize((px, px), Image.LANCZOS), f'mipmap-{name}/ic_launcher_round.png')
    canvas = round(108 * scale)
    save(adaptive_foreground(canvas), f'mipmap-{name}/ic_launcher_foreground.png')

# 自适应图标背景色：与桌面图标一致的陶土橙（此前是 Capacitor 默认 #FFFFFF）
bg_xml = os.path.join(RES, 'values', 'ic_launcher_background.xml')
with open(bg_xml, 'w', encoding='utf-8', newline='\n') as f:
    f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#C2571F</color>\n</resources>\n')
REPORT['adaptiveBackground'] = '#C2571F'

# 启动图：竖屏 / 横屏 / 默认三套
for name, (pw, ph) in SPLASH.items():
    for kind, (w, h) in (('port', (pw, ph)), ('land', (ph, pw))):
        rel = f'drawable-{kind}-{name}/splash.png'
        path = os.path.join(RES, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        splash_image(w, h).save(path)
        REPORT['splashes'].append({'file': rel, 'size': [w, h], 'bytes': os.path.getsize(path)})
default_splash = os.path.join(RES, 'drawable', 'splash.png')
splash_image(480, 320).save(default_splash)
REPORT['splashes'].append({'file': 'drawable/splash.png', 'size': [480, 320], 'bytes': os.path.getsize(default_splash)})

# 预览图：方形 / 圆形 / 自适应（圆形遮罩）
cell = 260
preview = Image.new('RGB', (cell * 3 + 40 * 4, cell + 80), CREAM[:3])
icons = [
    ('方形（旧版）', square_master.resize((cell, cell), Image.LANCZOS)),
    ('圆形', round_master.resize((cell, cell), Image.LANCZOS)),
]
for i, (label, icon) in enumerate(icons):
    preview.paste(icon, (40 + i * (cell + 40), 40), icon)
# 自适应：陶土橙满版 + 白色 V
adaptive = Image.new('RGBA', (cell, cell), CLAY)
fg = adaptive_foreground(cell)
adaptive.alpha_composite(fg)
mask = Image.new('L', (cell, cell), 0)
ImageDraw.Draw(mask).ellipse([0, 0, cell - 1, cell - 1], fill=255)
round_adaptive = Image.new('RGBA', (cell, cell), (0, 0, 0, 0))
round_adaptive.paste(adaptive, (0, 0), mask)
preview.paste(round_adaptive, (40 + 2 * (cell + 40), 40), round_adaptive)
d = ImageDraw.Draw(preview)
try:
    lf = ImageFont.truetype(FONT_ZH, 22)
except OSError:
    lf = font(22)
for i, label in enumerate(['方形（旧版）', '圆形', '自适应（圆形遮罩）']):
    b = d.textbbox((0, 0), label, font=lf)
    d.text((40 + i * (cell + 40) + (cell - (b[2] - b[0])) / 2, cell + 30), label, font=lf, fill=INK[:3])
os.makedirs(os.path.join(ROOT, 'artifacts', 'tmp'), exist_ok=True)
preview.save(os.path.join(ROOT, 'artifacts', 'tmp', 'apk-icon-preview.png'))

report_path = os.path.join(ROOT, 'artifacts', 'tmp', 'android-icons.json')
with open(report_path, 'w', encoding='utf-8', newline='\n') as f:
    json.dump(REPORT, f, ensure_ascii=False, indent=2)
print('icons:', len(REPORT['icons']), 'splashes:', len(REPORT['splashes']))
print('preview:', os.path.join('artifacts', 'tmp', 'apk-icon-preview.png'))
