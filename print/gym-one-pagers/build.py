"""Build the range one-pagers for independent gym follow-up emails.

    set -a; . ../../.env.local; set +a; node prices.mjs   # refresh prices.json
    python3 build.py

Written 2026-11-27 for Tina: a short teaser of the range and its pricing to
attach to follow-up emails, not a catalogue. One A4 page each:

  MasterKraft-Strength-Machines.pdf
  MasterKraft-Functional-Trainers.pdf
  MasterKraft-Free-Weights.pdf
  MasterKraft-Class-Studio.pdf
  preview.png       all four side by side

PRICES are independent gym pricing: the Unleashed T6-STANDARD tier (the Indie
Iron member price, see src/lib/indie-iron.ts), inc GST, with the website price
(default sell price) shown beside it. They come from prices.json, a snapshot
that prices.mjs takes; nothing is typed in here. The build stops if any code on
a page has no T6 price, which is why some products are not on these pages
(Rubber Hex Dumbbells, the rack and plate sets, Functional Trainer Pro and the
All-In-One Trainer had no T6 on 2026-11-27).

Each item names its Unleashed codes: one code, or (code prefix, description
prefix) for a product sold in sizes, priced as a from-to range.

Needs Google Chrome, PyMuPDF and the network (fonts come from Google Fonts).
"""
import html
import json
from decimal import ROUND_HALF_UP, Decimal
import subprocess
from pathlib import Path

import fitz

HERE = Path(__file__).resolve().parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PHONE = "+61 3 9044 9575"
GST = 1.1

PAGES = [
    {
        "file": "MasterKraft-Strength-Machines",
        "eyebrow": "Strength range",
        "title": "Strength<br><em>machines.</em>",
        "lede": "Selectorised and plate-loaded machines built for a commercial floor. Pick the pieces your members queue for, or let us plan the zone.",
        "hero": "strength.jpg",
        "url": "masterkraft.com/equipment/strength",
        "items": [
            ("MSCSSE04.jpg", "Iso-Lateral Chest Press", "Selectorised", "MSCSSE04"),
            ("MSCSSE06.jpg", "Pec Fly & Rear Delt", "Selectorised", "MSCSSE06"),
            ("MSBMSE06.jpg", "Lat Pulldown & Seated Row", "Selectorised · dual function", "MSBMSE06"),
            ("MSLBSE11.jpg", "Leg Extension & Leg Curl", "Selectorised · dual function", "MSLBSE11"),
            ("MSLBSE04.jpg", "Hip Abductor & Adductor", "Selectorised · dual function", "MSLBSE04"),
            ("MSLBPL20.jpg", "Linear Leg Press 45°", "Plate-loaded", "MSLBPL20"),
            ("MSLBPL32.jpg", "Hack Squat", "Plate-loaded", "MSLBPL32"),
            ("MSLBPL23.jpg", "Pendulum Squat", "Plate-loaded", "MSLBPL23"),
            ("MSLBPL22.jpg", "Hip Thrust", "Plate-loaded", "MSLBPL22"),
        ],
        "also": "Also in the range: 50+ machines, half racks from {MRSPFW09} and weight benches from {MSWBFW01}.",
    },
    {
        "file": "MasterKraft-Functional-Trainers",
        "eyebrow": "Functional range",
        "title": "Functional<br><em>trainers.</em>",
        "lede": "Cable machines, multi-stations and functional rigs: the most versatile footprint on a gym floor, from a single trainer to a full rig wall.",
        "hero": "rigs-racks.jpg",
        "url": "masterkraft.com/equipment/strength/cable-machines",
        "items": [
            ("MSCMS02.jpg", "Functional Trainer", "Dual cable stack", "MSCMS02"),
            ("MSCMSE01.jpg", "Dual Adjustable Pulley", "Dual weight stacks", "MSCMSE01"),
            ("MRSPFW13.png", "Olympic Half Rack with Dual Pulley", "Rack and cables in one", "MRSPFW13"),
            ("MSCMSE02.jpg", "4 Stack Multi-station", "Four members, one footprint", "MSCMSE02"),
            ("MSCMSE03.jpg", "8 Stack Multi-station", "Eight members, one footprint", "MSCMSE03"),
            ("MSFTSFS01.png", "Functional Training System 1.0", "Single-bay rig", "MSFTSFS01"),
            ("MSFTSFS02.png", "Functional Training System 2.0", "Functional rig", "MSFTSFS02"),
            ("MSFTSFS03.png", "Functional Training System 3.0", "Functional rig", "MSFTSFS03"),
            ("MSFTSFS05.png", "Functional Training System 5.0", "Large functional rig", "MSFTSFS05"),
        ],
        "also": "Functional Training Systems come in five sizes, 1.0 to 5.0, so the rig grows with your floor.",
    },
    {
        "file": "MasterKraft-Free-Weights",
        "eyebrow": "Free weights",
        "title": "Free<br><em>weights.</em>",
        "lede": "Dumbbells, kettlebells, barbells and plates in full commercial weight runs, sold individually or as ready-made sets.",
        "hero": "mixed-implements.jpg",
        "url": "masterkraft.com/equipment",
        "items": [
            ("MMDBPRH01.jpg", "Premium Rubber Hex Dumbbells", "1kg – 45kg · each", ("MMDBPRH", "Premium Rubber Hex Dumbbell -")),
            ("MMDBUR20.jpg", "PU Dumbbells", "1kg – 60kg · pair", ("MMDBUR", "PU Dumbbells (Pair)")),
            ("MMPACE101.jpg", "Chrome Dumbbell Set", "1kg – 10kg pairs", "MMPACE101"),
            ("MMKBPGC01.jpg", "Competition Kettlebells", "6kg – 40kg · each", ("MMKBPGC", "Competition Kettlebell -")),
            ("MMKBUR01.jpg", "Urethane Competition Kettlebells", "8kg – 40kg · each", ("MMKBUR", "Urethane Competition Kettlebell -")),
            ("MWBBOL02.jpg", "Olympic Barbells", "Chrome and stainless · 5 options", ("MWBBO", "Olympic Barbell -")),
            ("MWBBFUR11.jpg", "Urethane Fixed Barbells", "5kg – 50kg", ("MWBBFUR", "Urethane Fixed Barbells -")),
            ("MWWPCNB01.jpg", "Competition Bumper Plates", "5kg – 25kg", ("MWWPCNB", "Competition Bumper Plates -")),
            ("MWWPOU08.jpg", "Olympic Urethane Plates", "1.25kg – 25kg · 4 grip", ("MWWPOU", "Olympic Urethane Weight Plates (4 Grip)")),
        ],
        "also": "Want a full dumbbell run? Rubber hex dumbbells, 14 pairs with a vertical rack, are {MMPADB01}.",
    },
    {
        "file": "MasterKraft-Class-Studio",
        "eyebrow": "Class studio range",
        "title": "Class<br><em>studios.</em>",
        "lede": "The kit that runs a full class timetable, morning and night: sleds, balls, ropes and bags built to take a beating every session.",
        "hero": "class-hero.jpg",
        "url": "masterkraft.com/equipment/mixed-implements",
        "items": [
            ("MMSLSD01.jpg", "Push & Pull Sled", "Push and pull handles", "MMSLSD01"),
            ("NBFATSY01.jpg", "Artificial Turf Sled Track", "Black · 2m x 10m", "NBFATSY01"),
            ("MRSPATT06.jpg", "Rig Wall Ball Target", "Mounts to your rig", "MRSPATT06"),
            ("MMWAARM01.jpg", "Wall Ball (Armatex)", "4kg – 10kg", ("MMWAARM", "Wall Ball (Armatex) - ")),
            ("MMWAARM07.jpg", "Wall Ball", "8lb – 20lb", ("MMWAARM", "Wall Ball - ")),
            ("MMDEHG01.jpg", "High Grip Dead Ball", "6kg – 75kg", ("MMDEHG", "High Grip Dead Ball -")),
            ("MMBRNC01.jpg", "Battle Rope", "12m conditioning rope", "MMBRNC01"),
            ("MMPWPBG06.jpg", "Power Bag", "5kg – 30kg", ("MMPWPBG", "Power Bag -")),
            ("MBPBSB02.jpg", "Foam Plyometric Box", "6\", 12\" and 24\"", ("MBPBSB", "Foam Plyometric Box -")),
        ],
        "also": "Also for class floors: power bag sets from {MMPA4BG01} and medicine ball sets from {MMPA5BL02}. Ask us for a set price on a full class kit.",
    },
]

CSS = """
@page { size: 210mm 297mm; margin: 0; }
:root { --ink:#111113; --accent:#ef5350; --smoke:#e6e6e6; --ash:#6b6b70; --line:#e5e5e7; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: "Inter", sans-serif; font-size: 9pt; line-height: 1.45; color: var(--ink);
       -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { position: relative; width: 210mm; height: 297mm; overflow: hidden; display: flex; flex-direction: column; }
h1, .name { font-family: "Oswald", sans-serif; font-weight: 600; text-transform: uppercase; line-height: 1.02; }
.mono { font-family: "JetBrains Mono", monospace; font-weight: 500; text-transform: uppercase; letter-spacing: .18em; }

.hero { position: relative; flex: none; height: 72mm; color: #fff; background: var(--ink); padding: 12mm 16mm 0; }
.hero .ph { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: .38; }
.hero::after { content: ""; position: absolute; inset: 0; background: linear-gradient(100deg, rgba(17,17,19,.96) 30%, rgba(17,17,19,.35)); }
.hero > * { position: relative; z-index: 1; }
.top { display: flex; justify-content: space-between; align-items: center; }
.top img { height: 4.2mm; }
.top .mono { font-size: 6.5pt; color: rgba(255,255,255,.6); }
.eyebrow { margin-top: 8mm; font-size: 7pt; color: var(--accent); }
h1 { font-size: 32pt; margin-top: 3mm; }
h1 em { font-style: normal; color: var(--accent); }
.lede { margin-top: 4mm; max-width: 125mm; font-size: 9.5pt; color: rgba(255,255,255,.75); }

.grid { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, minmax(0, 1fr));
        gap: 3.5mm; padding: 6mm 16mm 4mm; }
.tile { min-height: 0; display: flex; flex-direction: column; border: .25mm solid var(--line); border-radius: 1.5mm; overflow: hidden; }
.tile .img { position: relative; flex: 1; min-height: 0; background: var(--smoke); }
.tile .img img { position: absolute; inset: 1mm; width: calc(100% - 2mm); height: calc(100% - 2mm); object-fit: contain; }
.tile .txt { padding: 2.2mm 3mm 2.6mm; }
.name { font-size: 10.5pt; }
.meta { font-size: 7.2pt; color: var(--ash); margin-top: .8mm; }
.price { font-family: "Oswald", sans-serif; font-weight: 500; font-size: 12pt; color: var(--accent); margin-top: 1.4mm; }
.was { display: block; font-family: "Inter", sans-serif; font-weight: 400; font-size: 6.8pt; color: var(--ash); margin-top: .2mm; }

.also { flex: none; padding: 0 16mm 4mm; font-size: 8.4pt; color: var(--ash); }
.also b { color: var(--ink); font-weight: 600; }

.cta { flex: none; background: var(--ink); color: #fff; padding: 7mm 16mm 7mm; display: flex; justify-content: space-between; align-items: flex-end; gap: 10mm; }
.cta h2 { font-family: "Oswald", sans-serif; font-weight: 600; text-transform: uppercase; font-size: 19pt; line-height: 1.05; }
.cta h2 em { font-style: normal; color: var(--accent); }
.cta p { margin-top: 2mm; font-size: 8.4pt; color: rgba(255,255,255,.7); max-width: 100mm; }
.contact { text-align: right; font-size: 9.5pt; line-height: 1.6; white-space: nowrap; }
.contact b { display: block; font-family: "JetBrains Mono", monospace; font-weight: 500; font-size: 6.3pt; letter-spacing: .18em;
             text-transform: uppercase; color: var(--accent); margin-top: 1.5mm; }
.fine { flex: none; background: var(--ink); color: rgba(255,255,255,.45); font-size: 6.4pt; padding: 0 16mm 6mm; }
"""


def esc(s):
    return html.escape(s, quote=False)


PRICES = json.loads((HERE / "prices.json").read_text())["products"]


def codes_for(spec):
    if isinstance(spec, str):
        return [spec]
    prefix, desc = spec
    found = [c for c, p in PRICES.items() if c.startswith(prefix) and p["desc"].startswith(desc) and p["website"] > 0]
    if not found:
        raise SystemExit(f"no products for {spec}")
    return found


def money(ex):
    # Half up, to the cent: 10.125 is $10.13, as an invoice would show it.
    v = float(Decimal(str(ex * GST)).quantize(Decimal("0.0001")).quantize(Decimal("0.01"), ROUND_HALF_UP))
    return f"${v:,.0f}" if abs(v - round(v)) < 0.005 else f"${v:,.2f}"


def span(values):
    lo, hi = min(values), max(values)
    return money(lo) if round(lo, 2) == round(hi, 2) else f"{money(lo)} – {money(hi)}"


def prices(spec):
    """(independent, website) display strings. Stops the build on a missing T6."""
    cs = codes_for(spec)
    missing = [c for c in cs if PRICES[c]["t6"] <= 0]
    if missing:
        raise SystemExit(f"no T6 price for {', '.join(missing)}")
    return span([PRICES[c]["t6"] for c in cs]), span([PRICES[c]["website"] for c in cs])


def also_line(text):
    import re
    return re.sub(r"\{(\w+)\}", lambda m: prices(m.group(1))[0], text)


def page_html(p):
    tiles = []
    for img, name, meta, spec in p["items"]:
        ours, web = prices(spec)
        tiles.append(
            f'<div class="tile"><div class="img"><img src="img/{img}" alt=""></div>'
            f'<div class="txt"><div class="name">{esc(name)}</div><div class="meta">{esc(meta)}</div>'
            f'<div class="price">{esc(ours)}<span class="was">Website {esc(web)}</span></div></div></div>'
        )
    tiles = "\n".join(tiles)
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>MasterKraft {esc(p['eyebrow'])}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@500&family=Oswald:wght@500;600&display=swap" rel="stylesheet">
<style>{CSS}</style></head>
<body><section class="page">
  <header class="hero">
    <img class="ph" src="img/{p['hero']}" alt="">
    <div class="top"><img src="img/mk-wordmark-white.svg" alt="MasterKraft"><span class="mono">Independent gym pricing</span></div>
    <div class="eyebrow mono">{esc(p['eyebrow'])}</div>
    <h1>{p['title']}</h1>
    <p class="lede">{esc(p['lede'])}</p>
  </header>
  <div class="grid">{tiles}</div>
  <p class="also">{esc(also_line(p['also']))}</p>
  <footer class="cta">
    <div>
      <h2>Let's plan<br>your <em>floor.</em></h2>
      <p>Tell us what you're adding and we'll put together a quote with delivery to your door, or a full fitout plan.</p>
    </div>
    <div class="contact"><b>Call</b>{PHONE}<b>Browse the range</b>{esc(p['url'])}</div>
  </footer>
  <div class="fine">Independent gym prices in AUD, including GST, as at November 2026, with masterkraft.com prices shown for comparison. Delivery is quoted separately. Prices and availability can change.</div>
</section></body></html>"""


def main():
    pdfs = []
    for p in PAGES:
        src = HERE / f"{p['file']}.html"
        src.write_text(page_html(p))
        out = HERE / f"{p['file']}.pdf"
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--allow-file-access-from-files",
                        "--virtual-time-budget=10000", "--no-pdf-header-footer",
                        f"--print-to-pdf={out}", src.as_uri()], check=True, stderr=subprocess.DEVNULL)
        n = fitz.open(out).page_count
        print(f"{out.name}: {n} page{'s' if n != 1 else ''}")
        pdfs.append(out)

    scale, gap = 0.6, 14
    first = fitz.open(pdfs[0])[0].rect
    w, h = first.width * scale, first.height * scale
    sheet = fitz.open()
    pg = sheet.new_page(width=len(pdfs) * w + (len(pdfs) + 1) * gap, height=h + 2 * gap)
    pg.draw_rect(pg.rect, color=None, fill=(.85, .85, .86))
    for i, f in enumerate(pdfs):
        x = gap + i * (w + gap)
        pg.show_pdf_page(fitz.Rect(x, gap, x + w, gap + h), fitz.open(f), 0)
    pg.get_pixmap(dpi=130).save(HERE / "preview.png")


if __name__ == "__main__":
    main()
