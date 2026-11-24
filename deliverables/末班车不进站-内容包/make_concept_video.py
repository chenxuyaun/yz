from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
import random

W, H = 1080, 1920
root = Path(r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包")
assets = root / "assets"
panels = assets / "panels"
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(sz, bold=False):
    return ImageFont.truetype(B if bold else R, sz)

def fit(path, w=W, h=H):
    im = Image.open(path).convert("RGB")
    im = im.crop((0, 0, im.width, int(im.height * 0.92)))
    scale = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    x = (im.width - w) // 2
    y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

def base(path):
    im = fit(path).convert("RGBA")
    dark = Image.new("RGBA", (W, H), (4, 10, 14, 105))
    im = Image.alpha_composite(im, dark)
    d = ImageDraw.Draw(im, "RGBA")
    # 上/下渐变
    for y in range(H):
        a = 0
        if y < 420:
            a = int(150 * (1 - y / 420))
        elif y > 1300:
            a = int(190 * ((y - 1300) / 620))
        if a:
            d.line([(0, y), (W, y)], fill=(4, 9, 13, a))
    # 雨
    random.seed(317 + len(path.name))
    for _ in range(500):
        x = random.randint(-20, W); y = random.randint(-20, H); ln = random.randint(14, 58)
        d.line([(x, y), (x - ln * 0.22, y + ln)], fill=(200, 230, 235, random.randint(6, 22)), width=1)
    d.text((62, 84), "都 市 悬 疑 · 规 则 怪 谈", font=f(27), fill=(190, 210, 208, 235))
    d.line([(62, 132), (380, 132)], fill=(190, 55, 65, 220), width=3)
    return im, d

def save(name, im):
    im.convert("RGB").save(assets / name, quality=94)

# 1 hook
im, d = base(panels / "yuncai-panel1.webp")
d.text((62, 400), "23:47  望江路", font=f(30), fill=(210, 80, 90, 245))
d.text((62, 500), "末班公交", font=f(108, True), fill=(242, 240, 232, 255))
d.text((62, 630), "多了一个人", font=f(108, True), fill=(242, 240, 232, 255))
d.rectangle([62, 800, 540, 812], fill=(170, 35, 45, 235))
d.text((62, 850), "她数了数：六个人。加司机，七个。", font=f(30), fill=(210, 220, 215, 235))
save("vframe1.jpg", im)

# 2 rules
im, d = base(panels / "yuncai-panel2.webp")
d.rounded_rectangle([62, 420, 1018, 1380], radius=24, fill=(8, 16, 21, 225), outline=(170, 200, 198, 70), width=2)
d.text((100, 470), "乘 客 须 知", font=f(54, True), fill=(240, 236, 226, 255))
d.line([(100, 550), (980, 550)], fill=(180, 55, 65, 200), width=2)
rules = ["一、不要数车上的人。", "二、不要看第七排。", "三、报站「忘川」时，不要下车。",
         "四、后视镜里看见自己的脸，闭眼三秒。"]
y = 610
for r in rules:
    d.text((110, y), r, font=f(36, True), fill=(225, 230, 222, 245))
    y += 180
save("vframe2.jpg", im)

# 3 count
im, d = base(panels / "yuncai-panel3.webp")
d.text((62, 520), "每一站", font=f(104, True), fill=(242, 240, 232, 255))
d.text((62, 650), "都有人下车", font=f(104, True), fill=(242, 240, 232, 255))
d.text((62, 930), "可车上", font=f(92, True), fill=(200, 215, 210, 240))
d.text((62, 1050), "永远坐着七个人", font=f(92, True), fill=(222, 72, 84, 255))
save("vframe3.jpg", im)

# 4 face
im, d = base(panels / "yuncai-panel5.webp")
d.text((62, 1160), "她抬起头", font=f(80, True), fill=(235, 238, 232, 255))
d.text((62, 1270), "长着和我", font=f(88, True), fill=(235, 238, 232, 255))
d.text((62, 1390), "一模一样的脸", font=f(96, True), fill=(225, 70, 82, 255))
save("vframe4.jpg", im)

# 5 CTA
im, d = base(panels / "yuncai-panel8.webp")
d.text((62, 430), "末班车", font=f(128, True), fill=(242, 240, 232, 255))
d.text((62, 590), "不进站", font=f(128, True), fill=(242, 240, 232, 255))
d.rectangle([62, 790, 620, 802], fill=(180, 40, 50, 235))
d.text((62, 840), "全 文 已 完 结", font=f(38), fill=(210, 220, 215, 240))
d.text((62, 930), "都市悬疑短篇 · 角色概念图 · 封面 · 视频", font=f(26), fill=(175, 195, 192, 220))
d.rounded_rectangle([62, 1050, 700, 1150], radius=12, fill=(130, 22, 35, 235))
d.text((100, 1072), "《末班车不进站》", font=f(34, True), fill=(245, 228, 212, 255))
save("vframe5.jpg", im)
print("frames done")

