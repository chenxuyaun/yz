from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

W, H = 1200, 1600
root = Path(r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包")
panels = root / "assets" / "panels"
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(sz, bold=False):
    return ImageFont.truetype(B if bold else R, sz)

def wrap(d, text, font, maxw):
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            lines.append(cur); cur = ""; continue
        test = cur + ch
        if d.textlength(test, font=font) > maxw:
            lines.append(cur); cur = ch
        else:
            cur = test
    if cur: lines.append(cur)
    return lines

def fit(path, w, h):
    im = Image.open(path).convert("RGB")
    scale = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    x = (im.width - w) // 2
    y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

pages = [
    [
        ("yuncai-panel1.webp", "P1-1", "暴雨夜，317 路末班车停在站牌下。", "林晚（心声）：今天这趟，好像哪里不对。"),
        ("yuncai-panel2.webp", "P1-2", "司机递出一张湿软的乘客须知。", "司机：新来的？\n林晚：我每天都坐。\n司机：今天不一样。"),
        ("yuncai-panel3.webp", "P1-3", "车厢里坐着六个人。最后排的红裙女人抱着黑伞。", "字幕：六个人。加司机，七个。\n林晚（心声）：卡片上说，不要数。"),
        ("yuncai-panel4.webp", "P1-4", "车门开合之间，后排多了一个湿透的人。", "小满（画外）：姐姐，你别数。\n林晚：为什么？\n小满：你数了，它就知道你看得见。"),
    ],
    [
        ("yuncai-panel5.webp", "P2-5", "公交车驶过沿河路。窗外路灯一盏盏后退。", "字幕：这条路只有十二盏灯。她数到了第二十盏。\n小满：我坐了七天。"),
        ("yuncai-panel6.webp", "P2-6", "后视镜里，司机肩膀上搭着一只苍白的手，手腕系着红绳。", "字幕：红绳，是她本命年母亲求的。早上还在。\n林晚（心声）：不要看第七排。"),
        ("yuncai-panel7.webp", "P2-7", "车停在「忘川」站。红裙女人撑开黑伞，站在车门口。", "红裙女人：林晚。\n小满：别下去！下去就回不来了！"),
        ("yuncai-panel8.webp", "P2-8", "林晚蹲下抱住小满。车门外的站灯一盏盏熄灭。", "林晚：对不起。\n小满：我不怪你。我在这里等了好久，就是想告诉你，别上那辆车。"),
    ],
]

for pi, page in enumerate(pages):
    img = Image.new("RGB", (W, H), "#0a1117")
    d = ImageDraw.Draw(img, "RGBA")
    for cx, cy, rad, alpha in [(900, 300, 300, 26), (180, 1300, 320, 14)]:
        for rr in range(rad, 0, -12):
            a = int(alpha * (1 - rr / rad))
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(120, 190, 190, a))
    d.text((64, 46), "末班车不进站", font=f(42, True), fill=(238, 240, 234, 255))
    d.text((64, 102), "AI 漫画 · 8 格（第 %d / 2 页）" % (pi + 1), font=f(20), fill=(160, 185, 185, 220))
    d.text((W - 160, 58), f"{pi + 1} / 2", font=f(24), fill=(210, 70, 80, 255))
    d.line([(64, 146), (W - 64, 146)], fill=(180, 70, 78, 120), width=2)
    x0, y0, pw, ph, gap = 64, 178, 520, 600, 32
    for i, (fn, no, cap, dialog) in enumerate(page):
        col, row = i % 2, i // 2
        x = x0 + col * (pw + gap)
        y = y0 + row * (ph + gap)
        im = fit(panels / fn, pw, ph)
        ov = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        od = ImageDraw.Draw(ov)
        for yy in range(ph - 250, ph):
            t = (yy - (ph - 250)) / 250
            od.line([(0, yy), (pw, yy)], fill=(0, 0, 0, int(190 * t)))
        im = Image.alpha_composite(im.convert("RGBA"), ov)
        img.paste(im, (x, y))
        d.rectangle([x, y, x + pw, y + ph], outline=(220, 220, 210, 190), width=2)
        d.rectangle([x, y, x + 92, y + 34], fill=(130, 24, 36, 235))
        d.text((x + 12, y + 6), no, font=f(16, True), fill=(240, 228, 214, 255))
        ty = y + 44
        d.rounded_rectangle([x + 8, y + 38, x + pw - 8, y + 116], radius=6, fill=(4, 9, 12, 150))
        for line in wrap(d, cap, f(17), pw - 28)[:3]:
            d.text((x + 14, ty), line, font=f(17), fill=(232, 236, 230, 245), stroke_width=2, stroke_fill=(5, 10, 12, 235))
            ty += 25
        by = y + ph - 160
        d.rounded_rectangle([x + 14, by, x + pw - 14, y + ph - 14], radius=10, fill=(240, 236, 226, 245), outline=(180, 170, 160, 200), width=1)
        d.polygon([(x + 34, by), (x + 58, by - 10), (x + 56, by + 2)], fill=(240, 236, 226, 245))
        ty = by + 10
        for line in wrap(d, dialog, f(16), pw - 52)[:5]:
            d.text((x + 28, ty), line, font=f(16), fill=(28, 32, 34, 255))
            ty += 24
    d.text((64, H - 54), "云章 Muse 出图 · AI 漫画稿（对白/排版可再改）", font=f(18), fill=(130, 150, 150, 190))
    out = root / f"02-漫画-云章出图-第{pi + 1}页.png"
    img.save(out)
    print(out)
