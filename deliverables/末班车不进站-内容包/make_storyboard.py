from PIL import Image, ImageDraw, ImageFont
import os

W, H = 1200, 1600
root = r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包\assets"
B = r"C:\Windows\Fonts\msyhbd.ttc"
R = r"C:\Windows\Fonts\msyh.ttc"

def f(size, bold=False):
    return ImageFont.truetype(B if bold else R, size)

pages = [
    [
        ("P1-1", "远景 / 俯拍", "暴雨夜，空街。317 路末班车停在站牌下，车门开着，车内没开灯。林晚用西装外套挡雨，手机亮着 17 个未接来电。", "字幕：末班车 23:47\n林晚（心声）：今天这趟，好像哪里不对。"),
        ("P1-2", "中近景", "司机从驾驶座旁递出一张湿软卡片，只露出半张脸。林晚伸手去接。卡片上四行手写规则。", "司机：新来的？\n林晚：我每天都坐。\n司机：今天不一样。"),
        ("P1-3", "全景 / 车内", "车厢里坐着六个乘客。最后排红裙女人抱黑伞，长发遮脸。林晚站在过道，目光扫过所有人。", "字幕：六个人。加司机，七个。\n林晚（心声）：卡片上说，不要数。"),
        ("P1-4", "特写", "第一站，老太太下车。车门关上，林晚回头：最后排红裙女人身边多了一个穿校服、滴水的女孩。", "小满（画外）：姐姐，你别数。\n林晚：为什么？\n小满：你数了，它就知道你看得见。"),
    ],
    [
        ("P2-5", "中景 / 侧面", "公交车驶过沿河路，路灯一盏盏后退。林晚看手机：23:47，信号一格。小满从前面回头。", "字幕：这条路只有十二盏灯。她数到了第二十盏。\n小满：我坐了七天。"),
        ("P2-6", "特写 / 心理恐怖", "后视镜里，司机看着她；司机肩膀上搭着一只苍白的手，手腕系红绳。林晚的手腕空空。", "字幕：红绳，是她本命年母亲求的。早上还在。\n林晚（心声）：不要看第七排。"),
        ("P2-7", "大远景 / 站台", "车停在“忘川”站，站牌白底黑字，雨水往下流。车门打开，冷风灌入。红裙女人撑开黑伞站起，脸和林晚一模一样，眼角一颗痣。", "红裙女人：林晚。\n小满：别下去！下去就回不来了！\n字幕：她没说过自己叫什么。"),
        ("P2-8", "近景 / 双人", "林晚蹲下抱住小满，小满身体冰凉，蓝色书包带子垂在地上。车门外的站灯一盏盏熄灭；司机回头，眼角有笑纹。", "林晚：对不起。\n小满：我不怪你。我在这里等了好久，就是想告诉你，别上那辆车。\n林晚：哪辆？\n小满：你心里的那辆。"),
    ],
]

for pi, panels in enumerate(pages):
    img = Image.new("RGB", (W, H), "#e9e5dc")
    d = ImageDraw.Draw(img, "RGBA")
    # 纸张纹理
    for _ in range(2600):
        x, y = __import__("random").randint(0, W-1), __import__("random").randint(0, H-1)
        d.point((x, y), fill=(0, 0, 0, 8))
    # 页眉
    d.text((64, 48), "末班车不进站", font=f(38, True), fill=(24, 28, 30, 255))
    d.text((64, 100), "8 格漫画 · 分镜稿（LAYOUT / 非成稿）", font=f(20), fill=(90, 92, 90, 255))
    d.text((W-170, 60), f"第 {pi+1} / 2 页", font=f(22), fill=(120, 50, 55, 255))
    d.line([(64, 140), (W-64, 140)], fill=(30, 34, 36, 80), width=2)

    x0, y0 = 64, 178
    pw, ph = 520, 620
    gap = 32
    for i, (no, shot, desc, dialog) in enumerate(panels):
        col = i % 2
        row = i // 2
        x = x0 + col * (pw + gap)
        y = y0 + row * (ph + gap)
        # 面板
        d.rectangle([x, y, x + pw, y + ph], fill=(25, 32, 36, 255), outline=(22, 24, 26, 255), width=3)
        # 顶部信息条
        d.rectangle([x, y, x + pw, y + 34], fill=(14, 18, 21, 255))
        d.text((x + 12, y + 6), no, font=f(16, True), fill=(220, 225, 220, 255))
        d.text((x + 86, y + 8), shot, font=f(15), fill=(160, 185, 185, 230))
        # 画面占位斜线 + 描述
        d.line([(x + 18, y + 54), (x + pw - 18, y + ph - 170)], fill=(90, 120, 125, 40), width=1)
        d.line([(x + pw - 18, y + 54), (x + 18, y + ph - 170)], fill=(90, 120, 125, 40), width=1)
        # 自动换行
        def wrap(text, font, maxw):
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
        ty = y + 58
        for line in wrap(desc, f(17), pw - 36)[:6]:
            d.text((x + 18, ty), line, font=f(17), fill=(205, 210, 205, 235))
            ty += 28
        # 对白气泡
        by = y + ph - 156
        d.rounded_rectangle([x + 18, by, x + pw - 18, y + ph - 18], radius=10, fill=(238, 235, 226, 245), outline=(160, 160, 150, 180), width=1)
        ty = by + 10
        for line in wrap(dialog, f(15), pw - 54)[:5]:
            d.text((x + 32, ty), line, font=f(15), fill=(30, 34, 36, 255))
            ty += 23
    # 页脚
    d.text((64, H-54), "云章工作室 · 分镜稿 · 画师可按此出图", font=f(18), fill=(100, 104, 100, 180))
    out = os.path.join(root, f"storyboard-page{pi+1}.png")
    img.save(out)
    print(out)
