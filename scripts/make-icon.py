# 生成桌面图标：陶土橙圆角方块 + 白色 V（与 Web 图标风格一致）
from PIL import Image, ImageDraw, ImageFont

SIZE = 512
img = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=112, fill=(194, 87, 31, 255))
d.rounded_rectangle([10, 10, SIZE - 11, SIZE - 11], radius=104, outline=(250, 248, 243, 40), width=4)

font_paths = [r'C:/Windows/Fonts/georgiab.ttf', r'C:/Windows/Fonts/timesbd.ttf', r'C:/Windows/Fonts/arialbd.ttf']
font = None
for p in font_paths:
    try:
        font = ImageFont.truetype(p, 300)
        break
    except OSError:
        continue
if font is None:
    font = ImageFont.load_default()

text = 'V'
bbox = d.textbbox((0, 0), text, font=font)
w = bbox[2] - bbox[0]
h = bbox[3] - bbox[1]
d.text(((SIZE - w) / 2 - bbox[0], (SIZE - h) / 2 - bbox[1] - 6), text, font=font, fill=(250, 248, 243, 255))
img.save('build/icon.png')
print('icon written', img.size)
