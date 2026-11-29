// Snapshot Unleashed sell prices for the one-pagers.
//
//   set -a; . ../../.env.local; set +a; node prices.mjs
//
// Writes prices.json: every live product's code, description, default sell
// price and T6 price, both EX GST as Unleashed stores them. build.py reads it.
// T6-STANDARD is independent gym pricing (the Indie Iron member price, see
// src/lib/indie-iron.ts). Re-run before rebuilding after a price change.
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

const sign = (q) => createHmac("sha256", process.env.UNLEASHED_API_KEY).update(q).digest("base64");
const out = {};
for (let page = 1; ; page++) {
  const q = "pageSize=1000";
  const r = await fetch(`https://api.unleashedsoftware.com/Products/${page}?${q}`, {
    headers: {
      "api-auth-id": process.env.UNLEASHED_API_ID,
      "api-auth-signature": sign(q),
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  });
  if (!r.ok) throw new Error(`Unleashed ${r.status}`);
  const j = await r.json();
  for (const p of j.Items) {
    if (p.Obsolete) continue;
    out[p.ProductCode] = {
      desc: p.ProductDescription,
      website: Number(p.DefaultSellPrice) || 0,
      t6: Number(p.SellPriceTier6?.Value) || 0,
    };
  }
  if (page >= j.Pagination.NumberOfPages) break;
}
writeFileSync(new URL("prices.json", import.meta.url), JSON.stringify({ read: new Date().toISOString(), products: out }, null, 0));
console.log(`prices.json: ${Object.keys(out).length} products`);
