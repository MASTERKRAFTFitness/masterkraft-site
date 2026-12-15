"""Physio brochure with independent clinic pricing, for Tina.

    python3 build.py

Michael, 2026-12-14: "grab the physio brochure and add pricing for tina".

The source is the August A5 brochure (src/, copied from Dropbox > MARKETING >
FREELANCER - MICHAEL WINES > Brochures). Its HTML did not survive, so this
script edits the PDF in place with PyMuPDF:

  * adds an inc-GST price on each product's code line (pages 6-9)
  * fixes two codes that have moved in Unleashed since August:
      MSLBSE05 is now the Rear Kick  -> MSLBSE11 Leg Extension & Leg Curl
      MSCMSE06 (Dual-Arm) has no price -> MSCMS02 Functional Trainer
  * drops "and pricing" from "Full range and pricing available on request"
  * swaps Steve's contact block for Tina's, web masterkraft.com
  * adds a pricing note on the last page

PRICES come from prices.json, the Unleashed snapshot that
../gym-one-pagers/prices.mjs takes (copy its output here to refresh). Tier is
T6-STANDARD, the independent pricing used on Tina's gym one-pagers, 10% under
the website price. The build stops if a code has no T6 price.

Fonts: Inter (the brochure's own face, OFL) in fonts/.
"""
import json
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import fitz

HERE = Path(__file__).resolve().parent
SRC = HERE / "src" / "MasterKraft_Physio_Brochure_A5.pdf"
OUT = HERE / "MasterKraft-Physio-Brochure-Pricing.pdf"
PRICES = json.loads((HERE / "prices.json").read_text())
P = PRICES["products"]
GST = 1.1
RED = (0xEF / 255, 0x53 / 255, 0x50 / 255)
INK = (0x11 / 255, 0x11 / 255, 0x14 / 255)
BODY = (0x33 / 255, 0x34 / 255, 0x3A / 255)
GREY = (0x8A / 255, 0x8A / 255, 0x8F / 255)
FONTS = {k: str(HERE / "fonts" / f"Inter-{k}.ttf") for k in ("Regular", "Medium", "Bold")}


def money(ex):
    v = float(Decimal(str(ex * GST)).quantize(Decimal("0.0001")).quantize(Decimal("0.01"), ROUND_HALF_UP))
    return f"${v:,.0f}" if abs(v - round(v)) < 0.005 else f"${v:,.2f}"


def t6(code):
    if P.get(code, {}).get("t6", 0) <= 0:
        raise SystemExit(f"no T6 price for {code}")
    return P[code]["t6"]


def font(page, k):
    name = f"inter{k.lower()}"
    page.insert_font(fontname=name, fontfile=FONTS[k])
    return name, fitz.Font(fontfile=FONTS[k])


def text(page, x, y, s, k="Regular", size=9, color=BODY, align="left", spacing=0):
    """Draw s with its baseline at y. align right puts its end at x."""
    name, f = font(page, k)
    if spacing:  # letter-spaced code labels, as the brochure sets them
        w = sum(f.text_length(c, size) + spacing for c in s) - spacing
        if align == "right":
            x -= w
        for c in s:
            page.insert_text((x, y), c, fontname=name, fontsize=size, color=color)
            x += f.text_length(c, size) + spacing
        return
    if align == "right":
        x -= f.text_length(s, size)
    page.insert_text((x, y), s, fontname=name, fontsize=size, color=color)


def wipe(page, *rects):
    for r in rects:
        page.add_redact_annot(fitz.Rect(r), fill=(1, 1, 1))
    page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE, graphics=fitz.PDF_REDACT_LINE_ART_NONE)


def roller_photo():
    """The site photo, cropped to the roller, its grey backdrop lifted to white."""
    import io
    from PIL import Image
    im = Image.open(HERE.parents[1] / "public" / "product-images" / "MBCTACC01-1.jpg").convert("RGB")
    im = im.crop((110, 300, 900, 790))
    bg = im.getpixel((5, 5))
    im = Image.merge("RGB", [ch.point(lambda v, b=b: min(255, round(v * 255 / b))) for ch, b in zip(im.split(), bg)])
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=92)
    return fitz.Pixmap(buf.getvalue())


def price(page, x_right, y, label):
    text(page, x_right, y, label, "Bold", 8.6, INK, align="right")


def main():
    doc = fitz.open(SRC)
    CODE_Y = 102.3  # baseline of the code labels on pages 6-7

    # p6: functional trainer + leg press / hack squat
    p = doc[5]
    wipe(p, (140, 94, 200, 104.5))
    text(p, 140.6, CODE_Y, "MSCMS02", "Bold", 7.4, RED, spacing=2.2)
    price(p, 300, CODE_Y + 0.6, f"{money(t6('MSCMS02'))} inc GST")
    price(p, 552, CODE_Y + 0.6, f"{money(t6('MSLBSE10'))} inc GST")

    # p7: leg extension / leg curl
    p = doc[6]
    wipe(p, (275, 94, 330, 104.5))
    text(p, 276.0, CODE_Y, "MSLBSE11", "Bold", 7.4, RED, spacing=2.2)
    price(p, 552, CODE_Y + 0.6, f"{money(t6('MSLBSE11'))} inc GST")
    # Utility Roller in the empty space under the leg extension copy
    # (Michael, 2026-12-15: "can we also add the Utility Roller").
    img = roller_photo()
    tile = fitz.Rect(276, 288, 386, 372)
    p.draw_rect(tile, color=(.9, .9, .91), fill=None, width=0.6, radius=0.03)
    p.insert_image(tile + (3, 3, -3, -3), pixmap=img, keep_proportion=True)
    x, r = 396, 552
    text(p, x, 296, "MBCTACC01", "Bold", 7.2, RED, spacing=2.1)
    price(p, r, 296.6, f"{money(t6('MBCTACC01'))} inc GST")
    text(p, x, 310, "Utility Roller", "Bold", 11, INK)
    lines = [
        "Rolling hamstring curls, rollouts, pikes",
        "and split squats: bodyweight loading",
        "for the knee and core, progressed with",
        "power bands on its three pegs.",
    ]
    for i, line in enumerate(lines):
        text(p, x, 323 + i * 10.4, line, "Regular", 7.9, BODY)

    # p8: studio reformer
    p = doc[7]
    price(p, 552, 296.6, f"{money(t6('MCRFWO01'))} inc GST")

    # p9: accessories, three columns
    p = doc[8]
    wipe(p, (42, 109.5, 460, 122))
    text(p, 42.5, 118.6, "that completes the clinic floor. Full range available on request.", "Regular", 9.4, BODY)
    y = 268.9
    price(p, 196, y, f"{money(t6('MBRPPO01'))} / pack")
    lo, hi = t6("NBMDBRH01"), t6("NBMDBRH45")
    price(p, 374, y, f"{money(lo)}–{money(hi)} ea")
    price(p, 552, y, money(t6("MEFRDB06")))

    # p11: Tina's contact block and the pricing note
    p = doc[10]
    wipe(p, (87, 198, 330, 210.5), (86, 215, 330, 227), (86, 231.5, 330, 243.5), (86, 248, 330, 260))
    text(p, 88.2, 207.4, "Tina Phan · Sales & Account Development Executive", "Regular", 9, BODY)
    text(p, 88.2, 223.9, "tina@masterkraft.com", "Regular", 9, BODY)
    text(p, 88.2, 240.4, "M +61 422 819 448 · P +61 3 9044 9575", "Regular", 9, BODY)
    text(p, 88.2, 256.9, "masterkraft.com", "Regular", 9, BODY)
    note = [
        "Prices are independent clinic pricing in AUD, including GST, as at December 2026: 10% below",
        "masterkraft.com. Dumbbells are priced each. Delivery and installation are quoted separately.",
        "Prices and availability can change. Ask us to price a full clinic schedule.",
    ]
    for i, line in enumerate(note):
        text(p, 42.5, 352 + i * 10.5, line, "Regular", 7.2, GREY)

    doc.set_metadata({**doc.metadata, "title": "MasterKraft – Physiotherapy & Rehabilitation"})
    doc.save(OUT, garbage=3, deflate=True)

    cols, scale, gap = 4, 0.5, 10
    w, h = doc[0].rect.width * scale, doc[0].rect.height * scale
    rows = -(-doc.page_count // cols)
    sheet = fitz.open()
    pg = sheet.new_page(width=cols * w + (cols + 1) * gap, height=rows * h + (rows + 1) * gap)
    pg.draw_rect(pg.rect, color=None, fill=(.85, .85, .86))
    for i in range(doc.page_count):
        r, c = divmod(i, cols)
        x, y = gap + c * (w + gap), gap + r * (h + gap)
        pg.show_pdf_page(fitz.Rect(x, y, x + w, y + h), doc, i)
    pg.get_pixmap(dpi=110).save(HERE / "preview.png")
    print(f"{OUT.name}: prices as at {PRICES['read'][:10]}")


if __name__ == "__main__":
    main()
