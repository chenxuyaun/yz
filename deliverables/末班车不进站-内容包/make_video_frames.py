from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random, os

W, H = 1080, 1920
base_dir = r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包\assets"
random.seed(317)

F = {
    "bold": r"C:\Windows\Fonts\msyhbd.ttc",
    "reg": r"C:\Windows\Fonts\msyh.ttc",
}
def font(kind, size):
    return ImageFont.truetype(F[kind], size)

def bg(route=True):
    img = Image.new("RGB", (W, H), "#071018")
    px = img.load()
    for y in range(H):
        t = y / H
        r = int(6 + 8 * (1 - t)); g = int(16 + 24 * (1 - t)); b = int(26 + 34 * (1 - t))
        for x in range(W):
            k = 1 + 0.14 * max(0, (x - 540) / 540)
            px[x, y] = (min(255, int(r * k)), min(255, int(g * k)), min(255, int(b * k)))
    d = ImageDraw.Draw(img, "RGBA")
    for cx, cy, rad, alpha in [(850, 380, 260, 18), (180, 1550, 320, 12)]:
        for rr in range(rad, 0, -10):
            a = int(alpha * (1 - rr / rad))
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(120, 190, 190, a))
    for _ in range(1000):
        x = random.randint(-30, W + 30); y = random.randint(-30, H); ln = random.randint(16, 68)
        d.line([(x, y), (x - ln * 0.22, y + ln)], fill=(190, 225, 230, random.randint(8, 34)), width=1)
    if route:
        d.text((500, 980), "317", font=font("bold", 420), fill=(140, 200, 205, 12))
    return img

def top(d):
    d.text((72, 92), "都 市 悬 疑 · 规 则 怪 谈", font=font("reg", 30), fill=(170, 205, 205, 220))
    d.line([(72, 142), (400, 142)], fill=(180, 60, 70, 200), width=3)

def bottom(d, text="《末班车不进站》"):
    d.text((72, 1790), text, font=font("reg", 26), fill=(150, 175, 178, 200))
    d.line([(72, 1760), (1008, 1760)], fill=(150, 180, 180, 45), width=1)

def center(d, lines, sizes, colors, gap=26, start_y=None):
    # 以最大行宽居中
    widths = []
    for line, size in zip(lines, sizes):
        b = d.textbbox((0, 0), line, font=font("bold", size))
        widths.append(b[2] - b[0])
    total_h = sum(sizes) + gap * (len(lines) - 1)
    y = start_y if start_y is not None else (H - total_h) // 2 - 40
    for line, size, color in zip(lines, sizes, colors):
        b = d.textbbox((0, 0), line, font=font("bold", size))
        w = b[2] - b[0]
        d.text(((W - w) // 2, y), line, font=font("bold", size), fill=color)
        y += size + gap

def card(d, x, y, w, h):
    d.rounded_rectangle([x, y, x + w, y + h], radius=24, fill=(10, 20, 26, 235), outline=(150, 195, 198, 60), width=2)

# 1 hook
img = bg(); d = ImageDraw.Draw(img, "RGBA"); top(d)
d.text((72, 420), "23:47  望江路", font=font("reg", 34), fill=(200, 95, 100, 245))
center(d, ["末班公交", "多了一个人"], [118, 118], [(238, 240, 234, 255), (238, 240, 234, 255)], 34, 560)
d.rectangle([72, 1480, 560, 1494], fill=(150, 30, 42, 230))
d.text((72, 1524), "她数了数：六个人。加司机，七个。", font=font("reg", 34), fill=(190, 210, 210, 235))
bottom(d)
img.save(os.path.join(base_dir, "frame1.png"))

# 2 rules
img = bg(); d = ImageDraw.Draw(img, "RGBA"); top(d)
card(d, 72, 330, 936, 1080)
d.text((120, 390), "乘 客 须 知", font=font("bold", 52), fill=(232, 236, 230, 255))
d.line([(120, 466), (960, 466)], fill=(170, 60, 70, 170), width=2)
rules = [
    ("一", "不要数车上的人。"),
    ("二", "不要看第七排。"),
    ("三", "报站「忘川」时，不要下车。"),
    ("四", "后视镜里看见自己的脸，闭眼三秒。"),
]
y = 530
for num, text in rules:
    d.ellipse([120, y + 6, 174, y + 60], fill=(130, 24, 36, 235))
    d.text((134, y + 12), num, font=font("bold", 30), fill=(240, 225, 210, 255))
    d.text((200, y), text, font=font("bold", 36), fill=(228, 232, 226, 245))
    y += 190
bottom(d)
img.save(os.path.join(base_dir, "frame2.png"))

# 3 count
img = bg(); d = ImageDraw.Draw(img, "RGBA"); top(d)
center(d, ["每一站", "都有人下车"], [100, 100], [(235, 238, 232, 255), (235, 238, 232, 255)], 26, 430)
center(d, ["可车上", "永远坐着七个人"], [84, 84], [(190, 208, 208, 235), (218, 72, 82, 255)], 22, 940)
# 七个座位点
for i in range(7):
    x = 170 + i * 108
    d.rounded_rectangle([x, 1380, x + 58, 1450], radius=12, fill=(18, 28, 30, 255), outline=(120, 160, 165, 90), width=2)
    d.rectangle([x + 8, 1450, x + 50, 1470], fill=(15, 21, 23, 255))
bottom(d)
img.save(os.path.join(base_dir, "frame3.png"))

# 4 mirror
img = bg(False); d = ImageDraw.Draw(img, "RGBA"); top(d)
# 红伞剪影
d.pieslice([700, 300, 1000, 620], 180, 360, fill=(10, 12, 14, 240), outline=(120, 125, 125, 120), width=3)
d.line([(850, 460), (850, 1200)], fill=(95, 80, 65, 230), width=7)
d.polygon([(720, 700), (980, 700), (1020, 1240), (680, 1240)], fill=(120, 22, 35, 240))
center(d, ["她抬起头", "长着和我", "一模一样的脸"], [76, 84, 100], [(225, 230, 225, 255), (225, 230, 225, 255), (225, 70, 82, 255)], 20, 1320)
bottom(d)
img.save(os.path.join(base_dir, "frame4.png"))

# 5 CTA
img = bg(False); d = ImageDraw.Draw(img, "RGBA"); top(d)
center(d, ["末班车", "不进站"], [150, 150], [(238, 240, 234, 255), (238, 240, 234, 255)], 26, 500)
d.rectangle([300, 1060, 780, 1072], fill=(150, 30, 42, 235))
d.text((300, 1110), "全 文 已 完 结", font=font("reg", 42), fill=(200, 215, 212, 235))
d.text((300, 1200), "都市悬疑短篇 · 8 格漫画脚本 · 封面", font=font("reg", 28), fill=(155, 180, 180, 210))
d.rounded_rectangle([300, 1320, 780, 1424], radius=14, fill=(130, 24, 36, 235))
d.text((350, 1342), "《末班车不进站》", font=font("bold", 36), fill=(242, 225, 210, 255))
d.text((300, 1500), "云章工作室  ·  可授权改编", font=font("reg", 26), fill=(150, 175, 178, 190))
bottom(d)
img.save(os.path.join(base_dir, "frame5.png"))

print("frames done")

