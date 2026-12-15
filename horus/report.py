"""PDF planning report (reportlab + matplotlib), English or German."""
from __future__ import annotations
import base64, io, json, time
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image as RLImage,
                                PageBreak, KeepTogether)
from . import projects
from .config import load_settings
from .jobs import Job

TXT = json.loads((Path(__file__).parent / "i18n" / "report.json").read_text(encoding="utf-8"))
ACCENT = colors.HexColor("#c8902a")
DARK = colors.HexColor("#1d2530")


def _num(v, dec=0, lang="de"):
    if v is None:
        return "-"
    s = f"{v:,.{dec}f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".") if lang == "de" else s


def _img(data_url: str | None, width: float, max_h: float | None = None):
    if not data_url:
        return None
    raw = base64.b64decode(data_url.split(",", 1)[-1])
    from PIL import Image
    im = Image.open(io.BytesIO(raw))
    w, h = im.size
    height = width * h / w
    if max_h and height > max_h:
        width, height = max_h * w / h, max_h
    return RLImage(io.BytesIO(raw), width=width, height=height)


def _chart_monthly(vals, labels, ylabel, lang="de") -> io.BytesIO:
    fig, ax = plt.subplots(figsize=(7.2, 2.6), dpi=160)
    ax.bar(labels, vals, color="#d9a03a", edgecolor="#8a5f16", linewidth=0.5)
    ax.set_ylabel(ylabel)
    ax.spines[["top", "right"]].set_visible(False)
    ax.grid(axis="y", alpha=0.3)
    for i, v in enumerate(vals):
        ax.text(i, v, f"{v:,.0f}".replace(",", "." if lang == "de" else ","), ha="center", va="bottom", fontsize=6)
    fig.tight_layout()
    b = io.BytesIO()
    fig.savefig(b, format="png")
    plt.close(fig)
    b.seek(0)
    return b


def build(job: Job, pid: str, body: dict) -> dict:
    lang = body.get("lang", "de") if body.get("lang") in TXT else "de"
    T = TXT[lang]
    p = projects.load(pid)
    d = projects.project_dir(pid)
    settings = load_settings()
    company = settings.get("company") or {}
    out_dir = d / "exports"
    out_dir.mkdir(exist_ok=True)
    fname = f"Report_{''.join(c if c.isalnum() else '_' for c in p['name'])}_{lang}_{time.strftime('%Y%m%d_%H%M')}.pdf"
    path = out_dir / fname
    ss = getSampleStyleSheet()
    H1 = ParagraphStyle("h1", parent=ss["Heading1"], textColor=DARK, fontSize=18, spaceAfter=6)
    H2 = ParagraphStyle("h2", parent=ss["Heading2"], textColor=DARK, fontSize=13, spaceBefore=8, spaceAfter=4)
    N = ParagraphStyle("n", parent=ss["Normal"], fontSize=9, leading=12)
    S = ParagraphStyle("s", parent=N, fontSize=7.5, textColor=colors.HexColor("#555555"), leading=10)
    W = A4[0] - 30 * mm
    summ = body.get("summary") or {}
    story = []
    job.update(progress=10, stage="layout")
    # ---- cover / overview
    story.append(Paragraph(T["title"], H1))
    meta = [[T["project"], p.get("name", "")], [T["customer"], p.get("customer") or "-"],
            [T["address"], p.get("address") or "-"], [T["date"], time.strftime("%d.%m.%Y" if lang == "de" else "%Y-%m-%d")]]
    if p.get("frame"):
        meta.append([T["coordinates"], f"{p['frame']['lat']:.5f}, {p['frame']['lon']:.5f}"])
    if company.get("name") or settings.get("report", {}).get("author"):
        meta.append([T["author"], ", ".join(x for x in (settings.get("report", {}).get("author"), company.get("name")) if x)])
    t = Table(meta, colWidths=[40 * mm, W - 40 * mm])
    t.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 9), ("TEXTCOLOR", (0, 0), (0, -1), colors.grey),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    story += [t, Spacer(1, 4 * mm)]
    kpis = [(T["kwp"], _num(summ.get("kwp"), 2, lang) + " kWp"), (T["modules"], _num(summ.get("modules"), 0, lang)),
            (T["annual_yield"], _num(summ.get("annual_kwh"), 0, lang) + " kWh"),
            (T["specific_yield"], _num(summ.get("specific"), 0, lang) + " kWh/kWp"),
            (T["pr"], _num((summ.get("pr") or 0) * 100, 1, lang) + " %"),
            (T["shading_loss"], _num(summ.get("shading_pct"), 1, lang) + " %"),
            (T["area"], _num(summ.get("area_m2"), 0, lang) + " m²"),
            (T["co2"], _num((summ.get("annual_kwh") or 0) * 0.38 / 1000, 1, lang) + " t/a")]
    cells = []
    for i in range(0, len(kpis), 4):
        row = [Paragraph(f"<font size=7 color='#666666'>{k}</font><br/><font size=12><b>{v}</b></font>", N)
               for k, v in kpis[i:i + 4]]
        cells.append(row + [""] * (4 - len(row)))
    kt = Table(cells, colWidths=[W / 4] * 4)
    kt.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#dddddd")),
                            ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#eeeeee")),
                            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#faf6ee")),
                            ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    story += [Paragraph(T["summary"], H2), kt]
    imgs = body.get("images") or {}
    im = _img(imgs.get("plan2d"), W, 115 * mm)
    if im:
        story += [Paragraph(T["site_plan"], H2), im]
    story.append(PageBreak())
    im = _img(imgs.get("view3d"), W, 105 * mm)
    if im:
        story += [Paragraph(T["view3d"], H2), im]
    # ---- arrays
    forms = body.get("formations") or []
    if forms:
        rows = [[T["f_name"], T["f_surface"], T["f_mount"], T["f_module"], T["f_count"], T["f_kwp"], T["f_tilt"],
                 T["f_az"], T["f_yield"], T["f_shade"]]]
        for f in forms:
            rows.append([f.get("name", ""), f.get("surface", ""), Paragraph(f.get("mount", ""), S),
                         Paragraph(f.get("module", ""), S), str(f.get("count", "")), _num(f.get("kwp"), 2, lang),
                         _num(f.get("tilt"), 0, lang) + "°", _num(f.get("azimuth"), 0, lang) + "°",
                         _num(f.get("specific"), 0, lang), _num(f.get("shading_pct"), 1, lang) + " %"])
        ft = Table(rows, colWidths=[16 * mm, 20 * mm, 30 * mm, 34 * mm, 11 * mm, 13 * mm, 13 * mm, 14 * mm, 14 * mm, 15 * mm],
                   repeatRows=1)
        ft.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 7.5), ("BACKGROUND", (0, 0), (-1, 0), DARK),
                                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f4f4f4")])]))
        story += [Paragraph(T["formations"], H2), ft]
    job.update(progress=40, stage="charts")
    monthly = body.get("monthly")
    if monthly and len(monthly) == 12:
        story += [KeepTogether([Paragraph(T["monthly"], H2),
                                RLImage(_chart_monthly(monthly, T["months"], T["month_kwh"], lang), width=W, height=W * 2.6 / 7.2)])]
    losses = body.get("losses") or []
    if losses:
        rows = [[l.get("label", l.get("key", "")), (_num(l.get("kwh"), 0, lang) + " kWh") if l.get("kwh") is not None else "",
                 (_num(l.get("pct"), 1, lang) + " %") if l.get("pct") is not None else ""] for l in losses]
        lt = Table(rows, colWidths=[W * 0.55, W * 0.25, W * 0.2])
        lt.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8.5), ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
                                ("LINEBELOW", (0, 0), (-1, -1), 0.3, colors.HexColor("#e0e0e0"))]))
        story += [KeepTogether([Paragraph(T["losses"], H2), lt])]
    im = _img(imgs.get("heatmap"), W, 95 * mm)
    if im:
        story += [KeepTogether([Paragraph(T["heatmap"], H2), im])]
    bom = body.get("bom") or []
    if bom:
        rows = [[T["item"], T["qty"]]] + [[Paragraph(b["item"], N), _num(b.get("qty"), 0, lang)] for b in bom]
        bt = Table(rows, colWidths=[W * 0.8, W * 0.2], repeatRows=1)
        bt.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8.5), ("BACKGROUND", (0, 0), (-1, 0), DARK),
                                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("ALIGN", (1, 0), (1, -1), "RIGHT")]))
        story += [KeepTogether([Paragraph(T["bom"], H2), bt])]
    w = body.get("weather") or {}
    ass = body.get("assumptions") or []
    rows = [[T["weather_src"], w.get("label", "-")], [T["ghi"], _num(w.get("ghi_kwh"), 0, lang) + " kWh/m²"],
            [T["temp"], _num(w.get("temp_mean"), 1, lang) + " °C"]]
    if summ.get("images"):
        rows.append([T["model"], f"{T['model_src']}, {summ['images']} {T['images']}"])
    rows += [[a.get("label", ""), a.get("value", "")] for a in ass]
    at = Table(rows, colWidths=[W * 0.45, W * 0.55])
    at.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8.5), ("TEXTCOLOR", (0, 0), (0, -1), colors.HexColor("#555555")),
                            ("LINEBELOW", (0, 0), (-1, -1), 0.3, colors.HexColor("#e8e8e8"))]))
    story += [KeepTogether([Paragraph(T["assumptions"], H2), at])]
    if body.get("notes"):
        story += [Paragraph(T["notes"], H2), Paragraph(str(body["notes"]).replace("\n", "<br/>"), N)]
    story += [Spacer(1, 6 * mm), Paragraph(T["disclaimer"], S)]
    logo = None
    if company.get("logo") and Path(company["logo"]).exists():
        logo = company["logo"]

    def deco(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(ACCENT)
        canvas.setLineWidth(2)
        canvas.line(15 * mm, A4[1] - 12 * mm, A4[0] - 15 * mm, A4[1] - 12 * mm)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.grey)
        canvas.drawString(15 * mm, 9 * mm, f"HORUS · {p['name']}" + (f" · {company['name']}" if company.get("name") else ""))
        canvas.drawRightString(A4[0] - 15 * mm, 9 * mm, f"{T['page']} {doc.page}")
        if logo:
            try:
                canvas.drawImage(logo, A4[0] - 45 * mm, A4[1] - 11 * mm, width=30 * mm, height=9 * mm,
                                 preserveAspectRatio=True, mask="auto")
            except Exception:
                pass
        canvas.restoreState()
    job.update(progress=70, stage="pdf")
    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=16 * mm,
                            bottomMargin=15 * mm, title=T["title"], author=company.get("name") or "HORUS")
    doc.build(story, onFirstPage=deco, onLaterPages=deco)
    return {"file": path.name}
