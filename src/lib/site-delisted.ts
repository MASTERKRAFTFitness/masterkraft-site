import type { UnleashedMap } from "@/lib/unleashed";

/**
 * Codes the WEBSITE must not sell, though Unleashed still holds them sellable.
 *
 * Unleashed is shared with the portals and catalogues, so a size that should
 * vanish from masterkraft.com alone cannot be switched off there. Marking it
 * unsellable in the site's copy of the map does the same job everywhere the site
 * already respects `sellable`: range size pickers (getRange), ERP-built units
 * (erpUnits), clearance, and order lines.
 *
 * Add a code with the date and who asked. Remove it to bring the size back.
 */
export const SITE_DELISTED: Record<string, string> = {
  // Olympic Urethane Weight Plates (3 Grip) - 1.5kg. Michael, 14 Dec 2026:
  // "we also need to have 1.5kg plates removed from the site". The range's
  // only odd size (every other plate range starts at 1.25kg); 0 in stock.
  MWWPOU01: "1.5kg urethane plate: removed from the site 2026-12-14 (Michael)",
};

/** The map with every SITE_DELISTED code marked unsellable. Never mutates its input. */
export function withSiteDelisted(map: UnleashedMap): UnleashedMap {
  let out: UnleashedMap | null = null;
  for (const code of Object.keys(SITE_DELISTED)) {
    const entry = map[code];
    if (!entry || entry.sellable === false) continue;
    out ??= { ...map };
    out[code] = { ...entry, sellable: false };
  }
  return out ?? map;
}
