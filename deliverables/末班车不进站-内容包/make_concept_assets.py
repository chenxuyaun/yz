from PIL import Image, ImageDraw, ImageFont, ImageFilter
from pathlib import Path
import random

root = Path(r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包")
assets = root / "assets"
panels = assets / "panels"
W, H = 1200, 1600
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(sz, bold=False):
    return ImageFont.truetype(B if bold else R, sz)

def cover_crop(path, w, h):
    im = Image.open(path).convert("RGB")
    im = im.crop((0, 0, im.width, int(im.height * 0.92)))
    scale = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    x = (im.width - w) // 2
    y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

# 人物版封面
img = cover_crop(panels / "concept-redwoman.jpg", W, H).convert("RGBA")
dark = Image.new("RGBA", (W, H), (5, 12, 16, 120))
img = Image.alpha_composite(img, dark)
# 顶部/左侧压暗
grad = Image.new("RGBA", (W, H), (0, 0, 0, 0))
gd = ImageDraw.Draw(grad)
for x in range(W):
    t = max(0, (460 - x) / 460)
    gd.line([(x, 0), (x, H)], fill=(5, 10, 14, int(185 * t)))
for y in range(H):
    t = max(0, (y - 1150) / 450)
    gd.line([(0, y), (W, y)], fill=(5, 10, 14, int(150 * t)))
img = Image.alpha_composite(img, grad)
d = ImageDraw.Draw(img, "RGBA")
# 雨
random.seed(317)
for _ in range(700):
    x = random.randint(-20, W); y = random.randint(-20, H); ln = random.randint(14, 60)
    d.line([(x, y), (x - ln * 0.22, y + ln)], fill=(200, 230, 235, random.randint(8, 26)), width=1)
# 文案
d.text((84, 90), "都 市 悬 疑 · 规 则 怪 谈", font=f(26), fill=(190, 210, 208, 235))
d.line([(84, 138), (420, 138)], fill=(190, 55, 65, 220), width=3)
title = "末班车不进站"
y = 250
for ch in title:
    b = d.textbbox((0, 0), ch, font=f(118, True))
    d.text((94 + (b[2]-b[0])//2, y), ch, font=f(118, True), fill=(242, 238, 230, 255), stroke_width=1, stroke_fill=(5, 10, 14, 255))
    y += 128
# 底部
d.text((92, 1210), "别回头，", font=f(36), fill=(238, 240, 234, 245))
d.text((214, 1210), "第七排有人在数你。", font=f(36), fill=(220, 70, 82, 255))
d.text((92, 1280), "每一站都有人下车。可车上永远坐着七个人。", font=f(25), fill=(190, 210, 208, 230))
d.rectangle([92, 1360, 320, 1448], fill=(135, 22, 35, 235))
d.text((112, 1372), "317  末班", font=f(30, True), fill=(245, 228, 212, 255))
d.text((112, 1414), "望江路 → 忘川", font=f(22), fill=(238, 215, 205, 235))
d.text((92, 1500), "云章工作室 · 都市悬疑短篇", font=f(22), fill=(150, 172, 174, 190))
img.convert("RGB").save(assets / "cover-character.jpg", quality=94)

# 概念图板 3x2
items = [
    ("concept-phone.jpg", "林晚", "27 岁 / 广告公司加班"),
    ("concept-card.jpg", "司机", "乘客须知 / 湿卡片"),
    ("concept-redwoman.jpg", "红裙女人", "第七排 / 黑伞"),
    ("concept-boy.jpg", "小满", "十年后的重逢"),
    ("concept-schoolgirl.jpg", "校服女孩", "每一站多出来的人"),
    ("panel1b.jpg", "末班车", "317 路 / 雨夜"),
]
cw, ch = 360, 440
board = Image.new("RGB", (W, H), "#0a1117")
bd = ImageDraw.Draw(board, "RGBA")
bd.text((64, 50), "末班车不进站 · 角色概念图", font=f(42, True), fill=(238, 240, 234, 255))
bd.text((64, 108), "AI CONCEPT ART / 非成稿漫画，可请画师精修", font=f(20), fill=(160, 185, 185, 220))
bd.line([(64, 148), (1136, 148)], fill=(170, 60, 70, 140), width=2)
for i, (fn, name, desc) in enumerate(items):
    col, row = i % 3, i // 3
    x = 64 + col * 364
    y = 190 + row * 650
    im = cover_crop(panels / fn, cw, ch)
    board.paste(im, (x, y))
    bd.rectangle([x, y, x + cw, y + ch], outline=(180, 190, 185, 160), width=2)
    bd.text((x + 12, y + ch + 12), name, font=f(28, True), fill=(240, 238, 230, 255))
    bd.text((x + 12, y + ch + 52), desc, font=f(18), fill=(160, 185, 183, 220))
board.save(assets / "concept-board.jpg", quality=93)
print("done")
