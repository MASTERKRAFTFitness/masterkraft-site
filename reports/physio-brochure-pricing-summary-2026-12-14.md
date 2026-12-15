# Physio brochure pricing for Tina: session summary (14 Dec 2026)

The physio brochure now carries independent clinic pricing and Tina's contact details. It is in Teams and Tina has it.

## Source

- **The final version is the August A5 brochure:** Dropbox > MANAGEMENT > MASTERKRAFT > MARKETING > FREELANCER - MICHAEL WINES > Brochures > `MasterKraft_Physio_Brochure_A5.pdf`. It has 11 pages.
- **Its HTML source no longer exists.** The new version therefore edits the PDF itself, using PyMuPDF and the Inter font.

## What changed in the brochure

- **Prices:** each product now shows a price on its code line, on pages 6–9. The prices are the T6 (independent) tier, the same one used on Tina's gym one-pagers. That is 10% under the website price, including GST. They come from a fresh Unleashed snapshot taken on 13 Dec. The amounts are kept out of this report because the repo is public; they are in the PDF and in the local `prices.json`.

  | Product | Code |
  |---|---|
  | Functional Trainer | MSCMS02 |
  | Leg Press / Hack Squat | MSLBSE10 |
  | Leg Extension / Leg Curl | MSLBSE11 |
  | Studio Reformer | MCRFWO01 |
  | Power Bands (pack of 4) | MBRPPO01 |
  | Rubber hex dumbbells, 1–45 kg | NBMDBRH01–45 |
  | Portable dumbbell rack | MEFRDB06 |

- **Two product codes were out of date:**
  - MSLBSE05 is now the Rear Kick, so the leg extension and curl uses MSLBSE11.
  - MSCMSE06 (the Dual-Arm trainer) has no price, so the brochure now shows MSCMS02, the Functional Trainer. This swap has not been confirmed.
- **Contact:** Steve's details on the back page are replaced with Tina's:
  - Tina Phan, Sales & Account Development Executive
  - tina@masterkraft.com
  - her mobile and the office number (as on the Y supplier pack)
  - masterkraft.com
- **Accessories page:** "Full range and pricing available on request" now reads "Full range available on request".
- **Back page note:** new fine print says prices are in AUD including GST as at December 2026, 10% below masterkraft.com, with delivery and installation quoted separately.
- **Footer:** it was left as it was, "Concept sample … not a quotation".

## Where it went

- **Teams:** the file `MasterKraft-Physio-Brochure-Pricing.pdf` is in MasterKraft > Marketing > Brochures. The uploaded file is the same size as the local one.
- **Tina:** she got a Teams chat message with the PDF attached. The message text was approved before it was sent.

## Code

- **Folder:** `print/physio-brochure/`. Run `python3 build.py` to rebuild.
- **Commit:** `4bd57b2`, on branch `showroom-page`. It holds `build.py`, the Inter fonts and a `.gitignore`.
- **Kept off git because the repo is public:** the price list (`prices.json`), the source PDF, which has Steve's mobile number, and the built PDF and preview.
- **Push:** `showroom-page` is pushed to GitHub. Besides this work, it also carries `bae356a`, the /showroom page.
- **Still open:** there is no pull request yet, so none of this is on main.
- **To refresh prices:** run `../gym-one-pagers/prices.mjs`, copy its `prices.json` into this folder, then rebuild.

## Open points

- Confirm that MSCMS02 is the right functional trainer to show.
- Decide whether T6 is the right tier for clinics, and whether to show the website price beside each price.
- Decide whether to open a pull request for `showroom-page`.
