from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random, math, os

W, H = 1200, 1600
out = r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包\assets\cover-末班车不进站.png"
random.seed(317)

img = Image.new("RGB", (W, H), "#0a111a")
px = img.load()
for y in range(H):
    t = y / H
    # 冷青到近黑的竖向渐变
    r = int(8 + 10 * (1 - t))
    g = int(18 + 26 * (1 - t))
    b = int(28 + 36 * (1 - t))
    for x in range(W):
        # 右侧稍亮，像车窗反光
        k = 1 + 0.18 * max(0, (x - 650) / 550)
        px[x, y] = (min(255, int(r * k)), min(255, int(g * k)), min(255, int(b * k)))

d = ImageDraw.Draw(img, "RGBA")

# 远处路灯光晕
for cx, cy, rad, alpha in [(940, 320, 210, 26), (1010, 1270, 260, 18), (250, 1200, 320, 12)]:
    for rr in range(rad, 0, -8):
        a = int(alpha * (1 - rr / rad))
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(120, 190, 190, a))

# 雨丝
for _ in range(900):
    x = random.randint(-40, W + 40)
    y = random.randint(-40, H)
    ln = random.randint(18, 70)
    a = random.randint(10, 40)
    d.line([(x, y), (x - ln * 0.22, y + ln)], fill=(190, 225, 230, a), width=1)

# 巨大的路线号 317，压在背景里
try:
    big = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 560)
except Exception:
    big = ImageFont.load_default()
d.text((690, 780), "317", font=big, fill=(150, 205, 210, 18))

# 车窗框
wx, wy, ww, wh = 742, 250, 360, 820
d.rounded_rectangle([wx - 14, wy - 14, wx + ww + 14, wy + wh + 14], radius=28, fill=(5, 10, 14, 210), outline=(120, 170, 175, 70), width=2)
d.rounded_rectangle([wx, wy, wx + ww, wy + wh], radius=18, fill=(9, 20, 24, 245), outline=(160, 205, 205, 45), width=2)

# 车窗内：座椅剪影 + 红伞
d.rectangle([wx + 30, wy + 560, wx + ww - 30, wy + wh - 30], fill=(5, 8, 10, 255))
# 座椅
for i in range(3):
    sx = wx + 48 + i * 92
    d.rounded_rectangle([sx, wy + 610, sx + 62, wy + 690], radius=12, fill=(20, 28, 30, 255))
    d.rectangle([sx + 8, wy + 690, sx + 54, wy + 720], fill=(15, 21, 23, 255))
# 红裙女人
cx = wx + 205
d.ellipse([cx - 22, wy + 420, cx + 22, wy + 466], fill=(12, 14, 16, 255))  # 头
d.polygon([(cx - 38, wy + 470), (cx + 38, wy + 470), (cx + 62, wy + 690), (cx - 62, wy + 690)], fill=(120, 22, 35, 255))
d.line([(cx - 50, wy + 480), (cx + 58, wy + 690)], fill=(80, 12, 22, 255), width=3)
# 黑伞
d.pieslice([cx - 105, wy + 330, cx + 105, wy + 540], 180, 360, fill=(8, 10, 12, 255), outline=(70, 78, 80, 255), width=3)
d.line([(cx, wy + 435), (cx, wy + 720)], fill=(80, 70, 60, 255), width=5)
# 雨滴在玻璃上
for _ in range(150):
    rx = random.randint(wx + 10, wx + ww - 10)
    ry = random.randint(wy + 10, wy + wh - 10)
    rl = random.randint(6, 30)
    d.line([(rx, ry), (rx - 2, ry + rl)], fill=(190, 225, 230, random.randint(18, 55)), width=1)
# 玻璃反光斜带
d.polygon([(wx, wy + 60), (wx + 100, wy), (wx + 240, wy), (wx, wy + 260)], fill=(180, 225, 225, 10))
d.line([(wx + 20, wy + 20), (wx + ww - 20, wy + wh - 20)], fill=(220, 240, 240, 12), width=1)

# 左上角小标签
try:
    label_f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 26)
    small_f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 24)
    tag_f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 34)
    title_f = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 124)
    ticket_f = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 30)
except Exception:
    label_f = small_f = tag_f = title_f = ticket_f = ImageFont.load_default()

d.text((86, 88), "都 市 悬 疑  ·  规 则 怪 谈", font=label_f, fill=(170, 205, 205, 210))
d.line([(86, 136), (420, 136)], fill=(180, 60, 70, 190), width=3)

# 竖排标题
title = "末班车不进站"
x = 90
y = 255
for ch in title:
    bbox = d.textbbox((0, 0), ch, font=title_f)
    d.text((x + (bbox[2] - bbox[0]) // 2, y), ch, font=title_f, fill=(235, 238, 232, 255), stroke_width=1, stroke_fill=(10, 16, 22, 255))
    y += 132

# 红色印章：317 末班
d.rectangle([92, 1150, 300, 1236], fill=(140, 24, 37, 235))
d.text((114, 1162), "317", font=ticket_f, fill=(240, 225, 210, 255))
d.text((190, 1170), "末班", font=small_f, fill=(240, 225, 210, 230))
d.text((114, 1200), "望江路 → 忘川", font=small_f, fill=(235, 210, 205, 230))

# 副标题
d.text((92, 1260), "别回头，", font=tag_f, fill=(235, 238, 232, 245))
d.text((214, 1260), "第七排有人在数你。", font=tag_f, fill=(218, 72, 82, 255))

# 底部文案
d.text((94, 1328), "每一站都有人下车。", font=small_f, fill=(190, 205, 205, 225))
d.text((94, 1368), "可车上永远坐着七个人。", font=small_f, fill=(190, 205, 205, 225))
d.text((94, 1450), "云章工作室 · 都市悬疑短篇", font=small_f, fill=(150, 170, 172, 190))

# 底部车票撕口
d.line([(92, 1510), (1100, 1510)], fill=(150, 180, 180, 55), width=1)
for i in range(0, 24):
    d.ellipse([92 + i * 44, 1504, 108 + i * 44, 1516], fill=(10, 18, 24, 255))

img = img.filter(ImageFilter.GaussianBlur(0.3))
img.save(out, quality=95)
print(out, os.path.getsize(out))

