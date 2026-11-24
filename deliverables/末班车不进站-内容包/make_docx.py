from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
import re, os

src = r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包\01-小说-末班车不进站.md"
out = r"D:\software\code\ideas\yuncai\deliverables\末班车不进站-内容包\01-小说-末班车不进站.docx"
text = open(src, encoding="utf-8").read()
# 去掉 markdown 标题标记与引用块
lines = []
for line in text.splitlines():
    line = line.rstrip()
    if line.startswith("# "):
        lines.append(("title", line[2:].strip()))
    elif line.startswith("## "):
        lines.append(("h2", line[3:].strip()))
    elif line.startswith("> "):
        continue
    elif line.strip() == "":
        lines.append(("blank", ""))
    else:
        lines.append(("p", line.strip()))

doc = Document()
sec = doc.sections[0]
sec.top_margin = Cm(2.4); sec.bottom_margin = Cm(2.4)
sec.left_margin = Cm(2.6); sec.right_margin = Cm(2.6)

style = doc.styles["Normal"]
style.font.name = "宋体"
style.font.size = Pt(12)
style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

def set_run_font(run, name="宋体", size=12, bold=False, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    run.font.size = Pt(size)
    run.bold = bold
    if color:
        run.font.color.rgb = RGBColor(*color)

first_title = True
for kind, val in lines:
    if kind == "title":
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(val)
        set_run_font(r, "微软雅黑", 26, True)
        p.paragraph_format.space_after = Pt(6)
    elif kind == "h2":
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(val)
        set_run_font(r, "微软雅黑", 13, True)
        p.paragraph_format.space_before = Pt(14)
        p.paragraph_format.space_after = Pt(8)
    elif kind == "p":
        p = doc.add_paragraph()
        p.paragraph_format.first_line_indent = Pt(24)
        p.paragraph_format.line_spacing = 1.6
        p.paragraph_format.space_after = Pt(4)
        r = p.add_run(val)
        set_run_font(r, "宋体", 12)
    elif kind == "blank":
        if not doc.paragraphs or doc.paragraphs[-1].text != "":
            doc.add_paragraph()

# 末尾署名
p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
r = p.add_run("—— 云章工作室（署名可改）")
set_run_font(r, "微软雅黑", 10, False, (120, 120, 120))

doc.core_properties.title = "末班车不进站"
doc.core_properties.author = "云章工作室"
doc.core_properties.subject = "都市悬疑短篇"
doc.save(out)
print(out, os.path.getsize(out))
