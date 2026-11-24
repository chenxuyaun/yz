from PIL import Image, ImageDraw, ImageFont, ImageFilter
from pathlib import Path
import os

W, H = 1200, 1600
root = Path(r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包")
panel_dir = root / "assets" / "panels"
out_dir = root / "assets"
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(size, bold=False):
    return ImageFont.truetype(B if bold else R, size)

def _wrap(d, text, font, maxw):
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            lines.append(cur); cur = ""; continue
        test = cur + ch
        if d.textlength(test, font=font) > maxw:
            lines.append(cur); cur = ch
        else:
            cur = test
    if cur:
        lines.append(cur)
    return lines

def fit_crop(im, w, h):
    im = im.convert("RGB")
    # 去掉底部 pollinations 水印
    im = im.crop((0, 0, im.width, int(im.height * 0.92)))
    scale = max(w / im.width, h / im.height)
    nw, nh = int(im.width * scale + 0.5), int(im.height * scale + 0.5)
    im = im.resize((nw, nh), Image.LANCZOS)
    left = (nw - w) // 2
    top = (nh - h) // 2
    return im.crop((left, top, left + w, top + h))

pages = [
    [
        ("panel1b.jpg", "P1-1", "暴雨夜，317 路末班车停在站牌下。", "林晚（心声）：今天这趟，好像哪里不对。"),
        ("panel2.jpg", "P1-2", "司机递出一张湿软的乘客须知。", "司机：新来的？\n林晚：我每天都坐。\n司机：今天不一样。"),
        ("panel3b.jpg", "P1-3", "车厢里坐着六个人。最后排的红裙女人抱着黑伞。", "字幕：六个人。加司机，七个。\n林晚（心声）：卡片上说，不要数。"),
        ("panel4.jpg", "P1-4", "第一站，老太太下车。红裙女人身边多了一个滴水的女孩。", "小满（画外）：姐姐，你别数。\n林晚：为什么？\n小满：你数了，它就知道你看得见。"),
    ],
    [
        ("panel5.jpg", "P2-5", "公交车驶过沿河路。窗外路灯一盏盏后退。", "字幕：这条路只有十二盏灯。她数到了第二十盏。\n小满：我坐了七天。"),
        ("panel6.jpg", "P2-6", "后视镜里，司机肩膀上搭着一只苍白的手，手腕系着红绳。", "字幕：红绳，是她本命年母亲求的。早上还在。\n林晚（心声）：不要看第七排。"),
        ("panel7b.jpg", "P2-7", "车停在「忘川」站。红裙女人撑开黑伞，脸和林晚一模一样。", "红裙女人：林晚。\n小满：别下去！下去就回不来了！"),
        ("panel8b.jpg", "P2-8", "林晚蹲下抱住小满。车门外的站灯一盏盏熄灭。", "林晚：对不起。\n小满：我不怪你。我在这里等了好久，就是想告诉你，别上那辆车。"),
    ],
]

for pi, panels in enumerate(pages):
    img = Image.new("RGB", (W, H), "#0a1117")
    d = ImageDraw.Draw(img, "RGBA")
    # 背景微光
    for cx, cy, rad, alpha in [(900, 300, 300, 26), (180, 1300, 320, 14)]:
        for rr in range(rad, 0, -12):
            a = int(alpha * (1 - rr / rad))
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(120, 190, 190, a))
    # 页眉
    d.text((64, 46), "末班车不进站", font=f(42, True), fill=(238, 240, 234, 255))
    d.text((64, 102), "AI 概念漫画 · 8 格（第 %d / 2 页）" % (pi + 1), font=f(20), fill=(160, 185, 185, 220))
    d.text((W - 150, 58), f"{pi + 1} / 2", font=f(24), fill=(210, 70, 80, 255))
    d.line([(64, 146), (W - 64, 146)], fill=(180, 70, 78, 120), width=2)

    x0, y0, pw, ph, gap = 64, 178, 520, 600, 32
    for i, (fn, no, cap, dialog) in enumerate(panels):
        col, row = i % 2, i // 2
        x = x0 + col * (pw + gap)
        y = y0 + row * (ph + gap)
        p = panel_dir / fn
        im = fit_crop(Image.open(p), pw, ph)
        # 底部压暗，放字幕/气泡
        overlay = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        for yy in range(ph - 240, ph):
            t = (yy - (ph - 240)) / 240
            od.line([(0, yy), (pw, yy)], fill=(0, 0, 0, int(180 * t)))
        im = Image.alpha_composite(im.convert("RGBA"), overlay)
        img.paste(im, (x, y))
        d.rectangle([x, y, x + pw, y + ph], outline=(220, 220, 210, 190), width=2)
        # 格号
        d.rectangle([x, y, x + 92, y + 34], fill=(130, 24, 36, 235))
        d.text((x + 12, y + 6), no, font=f(16, True), fill=(240, 228, 214, 255))
        # 画面描述
        ty = y + 44
        for line in _wrap(d, cap, f(17), pw - 28)[:3]:
            d.text((x + 14, ty), line, font=f(17), fill=(225, 230, 225, 235))
            ty += 25
        # 对白气泡
        by = y + ph - 150
        d.rounded_rectangle([x + 14, by, x + pw - 14, y + ph - 14], radius=10, fill=(240, 236, 226, 245), outline=(180, 170, 160, 200), width=1)
        # 小三角
        d.polygon([(x + 34, by), (x + 56, by - 10), (x + 54, by + 2)], fill=(240, 236, 226, 245))
        ty = by + 10
        for line in _wrap(d, dialog, f(16), pw - 52)[:4]:
            d.text((x + 28, ty), line, font=f(16), fill=(28, 32, 34, 255))
            ty += 24
    # 页脚
    d.text((64, H - 54), "云章工作室 · AI 概念图版（非成稿，可请画师精修）", font=f(18), fill=(130, 150, 150, 190))
    out = out_dir / f"concept-comic-page{pi + 1}.png"
    img.save(out)
    print(out)
