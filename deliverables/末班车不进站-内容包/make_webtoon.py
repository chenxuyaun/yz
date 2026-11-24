from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

W = 1080
PH = 1440
ROOT = Path(r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包")
PANELS = ROOT / "assets" / "panels"
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(sz, bold=False):
    return ImageFont.truetype(B if bold else R, sz)

def fit(path, w, h):
    im = Image.open(path).convert("RGB")
    scale = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    x = (im.width - w) // 2
    y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

def wrap(d, text, font, maxw):
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            lines.append(cur); cur = ""; continue
        t = cur + ch
        if d.textlength(t, font=font) > maxw:
            lines.append(cur); cur = ch
        else:
            cur = t
    if cur: lines.append(cur)
    return lines

panels = [
    ("yuncai-panel1.webp", "P1", "23:47，317 路末班车。", "林晚（心声）：今天这趟，不对。"),
    ("yuncai-panel2.webp", "P2", "司机递来一张湿卡片。", "司机：新来的？\n林晚：我每天都坐。\n司机：今天不一样。"),
    ("yuncai-panel3.webp", "P3", "车上六个人，加司机七个。", "林晚（心声）：卡片上说，不要数。"),
    ("yuncai-panel4.webp", "P4", "每一站都有人下车。", "小满（画外）：姐姐，你别数。\n林晚：为什么？\n小满：你数了，它就知道你看得见。"),
]

# 头部
head_h = 520
img = Image.new("RGB", (W, head_h + PH * len(panels) + 620), "#070d12")
d = ImageDraw.Draw(img, "RGBA")
for y in range(head_h):
    t = y / head_h
    d.line([(0, y), (W, y)], fill=(int(7 + 8 * (1-t)), int(16 + 20 * (1-t)), int(24 + 30 * (1-t)), 255))
d.text((72, 90), "都 市 悬 疑 · 规 则 怪 谈", font=f(28), fill=(180, 205, 202, 230))
d.text((72, 170), "末班车", font=f(112, True), fill=(242, 240, 232, 255))
d.text((72, 300), "不进站", font=f(112, True), fill=(242, 240, 232, 255))
d.rectangle([72, 448, 560, 458], fill=(190, 40, 50, 230))
d.text((610, 180), "第 1 话", font=f(28), fill=(210, 80, 90, 240))
d.text((610, 225), "第七排", font=f(40, True), fill=(225, 230, 224, 240))
d.text((72, 475), "往下滑 · 8 格", font=f(22), fill=(150, 175, 175, 200))

y0 = head_h
for i, (fn, no, cap, dialog) in enumerate(panels):
    y = y0 + i * PH
    im = fit(PANELS / fn, W, PH)
    # 上下渐变
    ov = Image.new("RGBA", (W, PH), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    for yy in range(0, 300):
        od.line([(0, yy), (W, yy)], fill=(0, 0, 0, int(150 * (1 - yy / 300))))
    for yy in range(PH - 330, PH):
        od.line([(0, yy), (W, yy)], fill=(0, 0, 0, int(185 * ((yy - (PH - 330)) / 330))))
    im = Image.alpha_composite(im.convert("RGBA"), ov)
    img.paste(im.convert("RGB"), (0, y))
    d = ImageDraw.Draw(img, "RGBA")
    # 小格号
    d.text((48, y + 40), no, font=f(24, True), fill=(210, 80, 90, 240))
    # 旁白
    ty = y + 84
    for line in wrap(d, cap, f(34, True), W - 96)[:2]:
        d.text((48, ty), line, font=f(34, True), fill=(245, 242, 234, 255), stroke_width=2, stroke_fill=(5, 9, 12, 235))
        ty += 44
    # 对白气泡
    bub_h = 96 + 38 * (len(dialog.split("\n")) - 1)
    by = y + PH - bub_h - 52
    d.rounded_rectangle([46, by, W - 46, y + PH - 52], radius=22, fill=(245, 241, 231, 242), outline=(200, 190, 175, 220), width=2)
    d.polygon([(84, by), (116, by - 18), (114, by + 2)], fill=(245, 241, 231, 242))
    ty = by + 18
    for line in dialog.split("\n"):
        d.text((84, ty), line, font=f(30), fill=(26, 30, 32, 255))
        ty += 40

# 尾页
ey = y0 + PH * len(panels)
d = ImageDraw.Draw(img, "RGBA")
for y in range(ey, img.height):
    t = (y - ey) / (img.height - ey)
    d.line([(0, y), (W, y)], fill=(7, int(13 + 10 * t), int(19 + 14 * t), 255))
d.text((72, ey + 80), "第 1 话 · 完", font=f(42, True), fill=(238, 238, 230, 255))
d.text((72, ey + 150), "下一话：忘川站", font=f(30), fill=(210, 80, 90, 240))
d.text((72, ey + 230), "小说全文 / 漫画原图 / 视频", font=f(22), fill=(150, 175, 175, 210))
d.text((72, ey + 270), "在内容包里", font=f(22), fill=(150, 175, 175, 210))
out = ROOT / "02-漫画-竖屏条漫-第1话.png"
img.save(out)
print(out, img.size)
