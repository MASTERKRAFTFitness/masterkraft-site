import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { recordNotFound } from "@/lib/not-found-log";
import { siteCategoryFor } from "@/lib/categories";
import { categoryTerms } from "@/lib/catalogue";
import ProductGallery from "@/components/shop/ProductGallery";
import {
  getProductBySlug,
  getProductsByCategory,
  parseProductDetail,
  filterBrandSku,
  getBundleFromPrice,
  formatPrice,
  plainText,
  type WcProduct,
} from "@/lib/woocommerce";
import { getUnleashedMap, enrich, enrichCard, lookupBySku, withErpImages, type EnrichedProduct } from "@/lib/unleashed";
import { getGallery } from "@/lib/product-gallery";
import AddToCartButton from "@/components/shop/AddToCartButton";
import CustomTurfCalculator from "@/components/shop/CustomTurfCalculator";
import { CUSTOM_TURF_CODE } from "@/lib/custom-turf";
import { installShowcaseFor } from "@/lib/installed-at";
import InstalledAt from "@/components/shop/InstalledAt";
import VariantSelector, { type Variant } from "@/components/shop/VariantSelector";
import { VariantSelectionProvider } from "@/components/shop/VariantSelection";
import SizeTable from "@/components/shop/SizeTable";
import { getRange, sizesFromCodes } from "@/lib/ranges";
import { brandDisplayName, erpUnitBySlug, erpUnitsInGroup, ownUnitForClearance, unitAsProduct, unitCard, unitDescription, withUnitFinish } from "@/lib/erp-catalogue";
import { authoredOverviewHtml, getProductContent, resolveCopy, resolveDocuments, resolveSpecs } from "@/lib/product-content";
import { renderedLength, withoutBrandIfLong, TITLE_ADD_FLOOR, TITLE_ADD_MAX } from "@/lib/page-title";
import { padDescription } from "@/lib/meta-description";

// The cart key for a size with no WooCommerce variation id. Shared with the
// Merchant Center checkout link so both build the same line; see lib/checkout-link.
import { hashCode } from "@/lib/checkout-link";
import ViewItemTracker from "@/components/shop/ViewItemTracker";
import ProductCard from "@/components/shop/ProductCard";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL, absoluteUrl, priceValidUntil, productUrl } from "@/lib/site";
import { offerAvailability, productGroupSchema } from "@/lib/product-schema";
import { merchantReturnPolicy } from "@/lib/return-policy";
import { stockLabel } from "@/lib/stock-label";
import { FINANCE_DEPOSIT_SHARE, financeSplit } from "@/lib/grenke-finance";
import { freightAllowanceFor } from "@/lib/web-promotions";

// ISR: cache the rendered product page and refresh in the background every 10 min.
export const revalidate = 600;

/**
 * The `<title>` for a product, which is its NAME AND THEN SOME.
 *
 * The name alone is enough for a rack or an erg. It is not enough for the
 * apparel and accessories, whose names are one or two words — "Socks",
 * "Train Cap", "Abdominal Mat" — and which went to Google as nineteen to
 * twenty-seven characters including the brand. Ten of them were flagged in the
 * Opinly site audit on 2026-09-16.
 *
 * So a short name borrows its category's `productSuffix` (lib/categories.ts),
 * and a name that already fills the line is left exactly as it was. The
 * qualifier is dropped rather than truncated when it would push the rendered
 * title past what a search result shows, because a title cut off mid-phrase is
 * worse than a short one.
 *
 * AND AT THE OTHER END, the brand comes off. Fourteen names are long enough
 * that " | MASTERKRAFT" runs past what a search result shows — and the brand is
 * last, so it is the first thing truncated. Opinly flagged five of them as
 * `title_too_long` on 2026-09-16; the crawl only samples 100 pages, so there
 * were fourteen. withoutBrandIfLong drops it rather than spending visible
 * characters on something nobody sees.
 *
 * og:title deliberately does NOT get any of this. A shared link renders under a
 * photograph of the thing, where "Socks" is the right label and the category is
 * noise.
 */
function productTitle(
  p: { name: string; categories?: { id?: number; name?: string; slug?: string }[] }
): string | { absolute: string } {
  const name = p.name.trim();
  if (renderedLength(name) >= TITLE_ADD_FLOOR) return withoutBrandIfLong(name);

  const cat = (p.categories ?? []).map((c) => siteCategoryFor(c, categoryTerms())).find(Boolean);
  const suffix = cat?.productSuffix ?? cat?.label;
  if (!suffix) return name;

  const full = `${name} | ${suffix}`;
  return renderedLength(full) <= TITLE_ADD_MAX ? full : name;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  // THE SAME TWO SOURCES, IN THE SAME ORDER, as the page body below - see its
  // comment. Resolving the snapshot alone here gave the 165 ERP-only units the
  // generic "Product | MASTERKRAFT" in search results and no og:title to share,
  // on pages the sitemap advertises. The ERP is only consulted when the snapshot
  // has nothing, so a snapshot-backed page keeps the words it has always had.
  const wooProduct = await getProductBySlug(slug).catch(() => null);
  // THE MAP IS NOW READ EITHER WAY, where it used to be consulted only when the
  // snapshot had nothing. og:image is what a shared link renders as, and reading
  // it off the snapshot pointed every share at the WordPress photograph while
  // the page itself showed the ERP's. It is the same cached map the body awaits
  // on this request, so this costs a cache read, not a second catalogue build.
  const [unleashed, gallery, content] = await Promise.all([
    getUnleashedMap().catch(() => ({})),
    getGallery(),
    getProductContent(),
  ]);
  const unit = wooProduct ? undefined : erpUnitBySlug(unleashed, slug);
  const p = wooProduct
    ? withUnitFinish(withErpImages(wooProduct, unleashed, gallery), unleashed)
    : unit && unitAsProduct(unit, { withCopy: true });
  if (!p) return { title: "Product" };
  // Authored copy wins over the snapshot's. A WooCommerce short_description is
  // not always unique - the Core Trainer (Landmine) pair and the Rope & Band
  // Rack pair each ship ONE description across two products, so two pages tell
  // Google the same thing about different equipment. An entry in
  // product-copy.json separates them without editing the frozen snapshot, which
  // check:snapshot compares against the live store.
  //
  // A human-edited product_content row now outranks both. resolveCopy applies
  // that order and degrades to exactly this line's old behaviour on an empty
  // map, so the metadata and the body cannot disagree about which words won.
  const authored = resolveCopy(slug, content);
  // An ex-display listing that copies one of our own pages names that page. See
  // ownUnitForClearance.
  const canonicalSlug = (wooProduct && ownUnitForClearance(unleashed, wooProduct)?.slug) || slug;
  return {
    title: productTitle(p),
    // The ERP holds no marketing copy, so an ERP-only page describes itself with
    // the sizes and price its card carries rather than going out bare.
    //
    // Fitted to a search snippet (lib/meta-description): 77 authored `short`
    // lines ran to 161-478 characters, and the snapshot fallback was sliced at
    // 155 mid-word. The page body and JSON-LD still carry the full copy.
    //
    // plainText on `short` too: resolveCopy's third level is the database row's
    // WooCommerce short description, which is HTML, and 127 pages were sending
    // "<p>Upgrade your gym&#8217;s…" to Google as their description.
    //
    // padDescription: the ERP fallback ("Buy X at MASTERKRAFT. $64.00 inc.
    // GST.") and a few one-line shorts land under 70 characters, where Google
    // tends to ignore the tag. The tail is true of every product.
    description: padDescription(
      plainText(authored?.short) ||
        plainText(p.short_description) ||
        // A snapshot record can exist with an EMPTY short description (the
        // set-of-N plate and barbell packages, found by the 21 Dec sweep), which
        // used to skip the ERP line below because `unit` is only resolved when
        // the snapshot has nothing - and those pages went out with no
        // description at all. Look the unit up for the description either way.
        (() => {
          const u = unit ?? erpUnitBySlug(unleashed, slug);
          return u ? unitDescription(u) : `${p.name} from MASTERKRAFT, commercial gym equipment.`;
        })(),
      "Wholesale pricing available to qualifying trade customers."
    ),
    alternates: { canonical: `/product/${canonicalSlug}` },
    openGraph: {
      title: p.name,
      images: p.images?.[0]?.src ? [{ url: p.images[0].src }] : undefined,
    },
  };
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  // TWO SOURCES, ONE PAGE. The ERP is the catalogue (lib/erp-catalogue.ts) and
  // supplies what is sold — name, code, price, stock, sizes, photographs. The
  // frozen snapshot supplies the WORDS, which the ERP does not hold at all, and
  // the URL this page has always lived at.
  //
  // A page exists if EITHER has it: 165 units are sold only in the ERP and have
  // never had a WooCommerce record, and they get a page built from ERP data with
  // no marketing copy. Obsolete and other-brand products still come back null
  // from getProductBySlug, so they still 404.
  //
  // NOTE: this segment deliberately has NO loading.tsx. A loading file wraps the
  // segment in Suspense, which flushes the shell - and a 200 - before this line
  // runs, turning every 404 into a SOFT 404 (404 body, 200 status) that Google
  // would happily index. Re-adding a skeleton here brings that back.
  const [unleashed, gallery, content] = await Promise.all([
    getUnleashedMap().catch(() => ({})),
    getGallery(),
    getProductContent(),
  ]);
  const wooProduct = await getProductBySlug(slug).catch(() => null);
  const unit = erpUnitBySlug(unleashed, slug);
  if (!wooProduct && !unit) {
    // A dead /product/ URL is the likeliest kind to be an old link worth
    // redirecting, and the slug is right here — no request header needed.
    // See lib/not-found-log.ts for why the path is passed rather than read.
    after(() => recordNotFound(`/product/${encodeURIComponent(slug)}`));
    notFound();
  }
  // The ERP's photography, in place of the snapshot's WordPress URLs. A no-op
  // for a unit — unitAsProduct is ERP-sourced already — and a no-op for the
  // products the ERP has no photograph of. See withErpImages.
  const base = wooProduct
    ? withUnitFinish(withErpImages(wooProduct, unleashed, gallery), unleashed)
    : withErpImages(unitAsProduct(unit!, { withCopy: true }), unleashed, gallery);

  // The same override as in generateMetadata, field by field: `short` replaces
  // the meta description and the JSON-LD description, `body` replaces the
  // Product Overview. An entry may set only `short` - the Core Trainer pair
  // share a description but have genuinely different bodies, and replacing
  // those would discard good copy to fix a different fault. For an ERP-only
  // unit these are the values unitAsProduct already put there, so this is a
  // no-op on that path.
  //
  // resolveCopy puts a human-edited product_content row ahead of the JSON and
  // the snapshot; the SAME call and the same map as generateMetadata, so the
  // meta description and the rendered overview can never come from different
  // sources.
  const resolved = resolveCopy(slug, content);
  const authoredCopy = resolved.short ? { short: resolved.short } : undefined;
  const authoredHtml = resolved.html;
  const product =
    authoredCopy || authoredHtml
      ? {
          ...base,
          ...(authoredCopy ? { short_description: authoredCopy.short } : {}),
          ...(authoredHtml ? { description: authoredHtml } : {}),
        }
      : base;

  const cat = product.categories?.[0];

  // WHERE THE BREADCRUMB POINTS IS NOT WHERE `cat` SAYS. A product's own
  // category is a WooCommerce child term ("Chest & Shoulder Machines") or a
  // slugified ERP group ("rigs-and-racks"), and most of those are not pages —
  // 27 of them 404'd from this breadcrumb, and from its JSON-LD, until
  // 2026-09-03. See siteCategoryFor. `cat` itself still names the specific
  // term, which is better copy for the eyebrow and is not a link.
  //
  // The first category that resolves wins; if none does the crumb is dropped
  // rather than pointed somewhere wrong.
  const crumb = (product.categories ?? [])
    .map((c) => siteCategoryFor(c, categoryTerms()))
    .find(Boolean);
  const detail = parseProductDetail(product);
  // Written copy (an editor's row or product-copy.json) replaces the snapshot's
  // WooCommerce overview AND its feature list: the authored HTML carries its
  // own Features. See authoredOverviewHtml.
  const authoredOverview = authoredOverviewHtml(slug, content);
  // The spec table, human-edited row first. Same map and same rule as
  // resolveCopy above: a loader-owned row is the snapshot copied and is skipped,
  // so this is a no-op until somebody edits one — at which point their value
  // replaces that row and the rest of the table stands.
  const specs = resolveSpecs(slug, detail.specs, content);
  const documents = resolveDocuments(slug, content);
  // A bundle has no price of its own, so label it the same way its card is
  // labelled. priceValue stays 0 so it keeps routing to the quote flow rather
  // than becoming card-payable at the cost of its cheapest item - see enrichCard.
  const bundleFrom = getBundleFromPrice(product);
  const enriched = bundleFrom !== null
    ? { ...enrich(product, unleashed), priceLabel: `From ${formatPrice(bundleFrom)}`, priceValue: 0 }
    : enrich(product, unleashed);
  const inStock = enriched.inStock;
  const stockQty = lookupBySku(unleashed, product.sku)?.stock;
  const availability = stockLabel(stockQty, lookupBySku(unleashed, product.sku)?.stockChina, inStock);

  // THE SIZES COME FROM UNLEASHED, and from the SAME unit the category card was
  // built from, so a card and the page it opens can never disagree about what is
  // in the range. sizesFromCodes is the one place a size row is made.
  //
  // A RANGE THE ERP CATALOGUE DOES NOT OWN IS STILL A RANGE. Clearance is
  // ex-display third-party stock, served from the snapshot with the brand filter
  // off (lib/categories.ts), so its pages get no ErpUnit — and six of them
  // rendered with no picker at all: the Air Locker kettlebells offered one
  // "From $80.00" button for what the ERP holds as six separately priced sizes,
  // and the hex dumbbells did it for twenty-one.
  //
  // getRange is the fallback because it is what the CARD for these pages has
  // always used (see enrichCard) — which is also why the card said "From $44.00"
  // while the page it opened said "From $80.00", the bundle plugin's figure.
  const range = unit ? null : getRange(product, unleashed);
  const sizes = unit ? sizesFromCodes(unit.codes, unleashed) : (range?.sizes ?? []);

  const variants: Variant[] = ((unit ? unit.isRange : !!range) ? sizes : []).map((s) => ({
    id: s.wooVariationId ?? -hashCode(s.code),
    code: s.code,
    label: s.label,
    priceLabel: s.price > 0 ? formatPrice(s.price) : "Contact for pricing",
    priceValue: s.price,
    inStock: s.stock > 0,
    stockQty: s.stock,
    stockChina: s.stockChina,
    image: s.image ?? product.images?.[0]?.src,
    wooProductId: s.wooProductId,
    wooVariationId: s.wooVariationId,
  }));
  const usesVariants = variants.length > 0;
  const isCustomTurf = product.sku?.trim().toUpperCase() === CUSTOM_TURF_CODE;
  // Club photos of this product in use, when a case study has them (below the gallery, not in it).
  const installShowcase = installShowcaseFor([product.sku, ...(unit?.codes ?? []), ...variants.map((v) => v.code)]);
  const variantPrices = variants.map((v) => v.priceValue).filter((v) => v > 0);

  // Every size's photograph, from Unleashed's own CDN, with the snapshot's
  // images behind them. Deduplicated by URL.
  const galleryImages = [
    ...(usesVariants ? variants : sizes)
      .map((v) => v.image)
      .filter((src): src is string => !!src)
      .map((src) => ({ src, alt: product.name })),
    ...(product.images ?? []),
  ].filter((img, i, all) => all.findIndex((o) => o.src === img.src) === i);

  // Which size each of those photographs is, so the strip can caption them and a
  // click on one can select it. Built from the same `variants` the picker gets,
  // so a caption cannot disagree with the dropdown. Where two sizes share a
  // photograph the strip shows it once and the first size owns the caption,
  // which is why later ones do not overwrite.
  const galleryLabels: Record<string, { label: string; code: string }> = {};
  for (const v of variants) {
    if (v.image && !galleryLabels[v.image]) galleryLabels[v.image] = { label: v.label, code: v.code };
  }

  // THE BRAND IN THE STRUCTURED DATA, which was hardcoded "MasterKraft" for
  // every product on the site - including another manufacturer's ergs and the
  // third-party clearance stock. The ERP is asked instead, so a snapshot-backed
  // page and an ERP-only one answer identically, and brandDisplayName returns
  // undefined for NO BRAND so the schema makes no claim rather than a false one.
  //
  // THREE SOURCES, because a range has no SKU of its own to look up: the
  // catalogue gives it a synthetic "<base>-GROUP" code, which resolves to
  // nothing. `unit` covers the ranges the ERP catalogue owns; the first
  // variant's code covers the ones it does not - clearance ranges get no
  // ErpUnit at all, and MFRFRR-GROUP (Impact Lock Rubber Tiles) lost an
  // accurate MasterKraft the first time this was written without it.
  const schemaBrand = brandDisplayName(
    lookupBySku(unleashed, product.sku)?.brand ??
      unit?.brand ??
      lookupBySku(unleashed, variants[0]?.code)?.brand
  );

  // Business lease finance on a single item of $5,000 inc GST or more (grenke-finance.ts).
  // A website freight discount on this product (lib/web-promotions). "Up to"
  // because freight under the allowance comes off in full, not as a refund.
  const freightOff = freightAllowanceFor(product.sku);
  const financeFrom = !usesVariants && !isCustomTurf && enriched.priceValue > 0 ? financeSplit(enriched.priceValue) : null;
  const validUntil = priceValidUntil();
  // Read by Merchant Center's store quality score, and checked by Google
  // against /returns - see lib/return-policy. No shippingDetails beside it:
  // freight is quoted per address, and a flat rate here would be a claim the
  // checkout contradicts. Shipping is configured in the Merchant Center account.
  const returnPolicy = merchantReturnPolicy();
  const schemaImages = (product.images ?? []).map((i) => absoluteUrl(i.src)).filter(Boolean).slice(0, 5);
  const schemaDescription = plainText(product.short_description) || undefined;

  // A RANGE IS A ProductGroup, one variant per size; see lib/product-schema.ts.
  // Null when no size has a price, which falls through to a Product with no
  // offer, as a range with no prices always has.
  const groupSchema = usesVariants
    ? productGroupSchema({
        slug: product.slug,
        name: unit?.name ?? range?.name ?? product.name,
        description: schemaDescription,
        images: schemaImages,
        brand: schemaBrand,
        variants: variants.map((v) => ({ ...v, image: v.image ? absoluteUrl(v.image) : undefined })),
        priceValidUntil: validUntil,
        returnPolicy,
      })
    : null;

  const offers =
    !usesVariants && enriched.priceValue > 0
      ? {
          offers: {
            "@type": "Offer",
            url: productUrl(product.slug),
            priceCurrency: "AUD",
            price: enriched.priceValue.toFixed(2),
            priceValidUntil: validUntil,
            availability: offerAvailability(inStock),
            itemCondition: "https://schema.org/NewCondition",
            hasMerchantReturnPolicy: returnPolicy,
          },
        }
      : {};

  const productSchema: Record<string, unknown> = groupSchema ?? {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    // Absolute, because the mirror serves these as bare /product-images paths
    // and Google rejects a relative URL in structured data. See absoluteUrl.
    image: schemaImages,
    description: schemaDescription,
    sku: product.sku || undefined,
    // The ERP's own code is the manufacturer part number for the ranges we
    // make; there are no GTINs in Unleashed to offer alongside it.
    mpn: product.sku || undefined,
    ...(schemaBrand ? { brand: { "@type": "Brand", name: schemaBrand } } : {}),
    ...offers,
  };

  // Related products from the same ERP group, which is what the category pages
  // now list by. Falls back to the snapshot's category when the ERP is
  // unreachable, so this block degrades rather than emptying.
  let related: { product: WcProduct; enriched: EnrichedProduct }[] = [];
  if (unit) {
    related = erpUnitsInGroup(unleashed, unit.group)
      .filter((u) => u.slug !== unit.slug)
      .slice(0, 4)
      .map(unitCard);
  } else if (cat) {
    const rel = await getProductsByCategory(cat.id, { perPage: 24 }).catch(() => null);
    const others = filterBrandSku(rel?.data ?? [])
      .filter((p) => p.id !== product.id)
      .slice(0, 4)
      .map((p) => withErpImages(p, unleashed, gallery));
    related = await Promise.all(
      others.map(async (p) => ({ product: p, enriched: await enrichCard(p, unleashed) }))
    );
  }

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Equipment", item: `${SITE_URL}/all-equipment` },
      ...(crumb
        ? [{ "@type": "ListItem", position: 2, name: crumb.label, item: `${SITE_URL}/equipment/${crumb.slug}` }]
        : []),
      { "@type": "ListItem", position: crumb ? 3 : 2, name: product.name, item: `${SITE_URL}/product/${product.slug}` },
    ],
  };

  return (
    <>
      <JsonLd data={productSchema} />
      <JsonLd data={breadcrumbSchema} />
      {/* Breadcrumb / spacer under the fixed header */}
      <div className="bg-carbon text-white pt-28 pb-6">
        <div className="container-mk font-mono text-xs tracking-widest uppercase text-white/60">
          <Link href="/all-equipment" className="hover:text-accent">Equipment</Link>
          {crumb && (
            <>
              {" / "}
              <Link href={`/equipment/${crumb.slug}`} className="hover:text-accent">{crumb.label}</Link>
            </>
          )}
        </div>
      </div>

      {/* The picker and the gallery live in two columns of this grid; the
          provider is what lets choosing 9kg swap the photograph. */}
      <VariantSelectionProvider>
      {/* items-start, so the two columns size to their own content. Without it
          the short column stretches to match the tall one and the overview
          floats in the middle of its own whitespace. */}
      <section className="container-mk py-14 grid lg:grid-cols-2 gap-12 lg:gap-16 items-start">
        <ViewItemTracker
          id={product.id}
          name={product.name}
          price={
            // A range's own priceValue is 0 (it is a bundle); report the cheapest
            // size instead so view_item is not logged at $0 for 32 products.
            usesVariants && variantPrices.length > 0
              ? Math.min(...variantPrices)
              : enriched.priceValue
          }
        />
        <ProductGallery images={galleryImages} name={product.name} labels={galleryLabels} />

        {/* RIGHT: name, price, picker, the size table, then the words. */}
        <div>
          {cat && (
            <p className="font-mono text-xs tracking-widest text-accent-600 uppercase">{cat.name}</p>
          )}
          <h1 className="mt-3 text-3xl lg:text-4xl font-bold">{product.name}</h1>

          {/* A range has no code of its own worth showing — "MMDBRH-GROUP" is a
              WooCommerce container, not something anyone can order. The picker
              shows the selected size's ERP code instead. */}
          {product.sku && !usesVariants && (
            <p className="mt-2 font-mono text-xs uppercase tracking-widest text-ash">
              Code: {product.sku}
            </p>
          )}

          {product.short_description && (
            <div
              className="mt-5 text-ash leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_p]:mb-3"
              dangerouslySetInnerHTML={{ __html: product.short_description }}
            />
          )}

          <div className="mt-7">
            {/* Custom turf is sized and priced by the customer and sold by quote,
                so its buy box is the calculator. See lib/custom-turf. */}
            {isCustomTurf ? (
              <CustomTurfCalculator />
            ) : usesVariants ? (
              <VariantSelector
                productName={unit?.name ?? range?.name ?? product.name}
                productSlug={product.slug}
                variants={variants}
              />
            ) : (
              <>
                <div className="flex items-baseline gap-3 font-mono text-2xl">
                  {enriched.compareAtLabel && (
                    <span className="text-ash line-through text-lg">{enriched.compareAtLabel}</span>
                  )}
                  <span className="text-ink">{enriched.priceLabel}</span>
                </div>
                <p className="mt-2 text-xs font-mono uppercase tracking-widest text-ash">
                  {availability.text}{" "}
                  · Prices inc. GST
                </p>
                {freightOff > 0 && (
                  <p className="mt-3 text-sm font-semibold text-ink">
                    Up to {formatPrice(freightOff).replace(/\.00$/, "")} off freight on this item
                  </p>
                )}
                {/* GRENKE, shown before the cart (Michael, 2026-11-25): on
                    anything of $5,000 inc GST or more, the weekly lease on the 80%
                    left after the checkout deposit. Same maths as checkout. */}
                {financeFrom && (
                  <p className="mt-3 text-sm text-ash">
                    Or from <span className="font-semibold text-ink">{formatPrice(financeFrom.weekly)}/week</span> ex GST with GRENKE
                    lease finance, after a {Math.round(FINANCE_DEPOSIT_SHARE * 100)}% deposit.{" "}
                    <Link href="/finance" className="underline decoration-accent-600 underline-offset-2">
                      How it works
                    </Link>
                  </p>
                )}
                <div className="mt-8">
                  <AddToCartButton
                    product={{
                      id: product.id,
                      productId: product.id,
                      // The ERP code, so the server re-prices this line off the
                      // ERP rather than off a live WooCommerce. The size paths
                      // have always sent it (lib/variant-line); this one did not.
                      sku: product.sku,
                      slug: product.slug,
                      name: product.name,
                      image: product.images?.[0]?.src,
                      price: enriched.priceValue,
                    }}
                  />
                </div>
              </>
            )}
          </div>
          {!isCustomTurf && (
            <p className="mt-4 text-xs text-ash">
              Add items to your cart and request a tailored quote - our team confirms
              pricing, freight and lead times for your order.
            </p>
          )}

          {/* THE SIZE TABLE SITS UNDER THE BUY CONTROLS, in this column, because
              it is a buy control too: every row has its own Add. Under the
              gallery it was 500px from the picker on desktop, so someone
              comparing weights scrolled away from the price they were reading.
              On a phone it still follows the price and the picker, and comes
              before the overview rather than after the specifications. */}
          {usesVariants && (
            <div className="mt-10">
              <SizeTable
                productName={unit?.name ?? range?.name ?? product.name}
                productSlug={product.slug}
                variants={variants}
              />
            </div>
          )}

          {/* The overview reads directly under the price rather than as a
              full-width band below the fold, so the copy that sells the thing
              is beside the control that buys it. */}
          {(authoredOverview || detail.overviewDescription || detail.features.length > 0 || product.description) && (
            <div className="mt-12">
              <h2 className="text-xl font-bold border-b border-line pb-3 mb-6">Product Overview</h2>
              {authoredOverview ? (
                <div
                  className="text-ash leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_p]:mb-4 [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-ink [&_h2]:mt-6 [&_h2]:mb-2 [&_h3]:font-semibold [&_h3]:text-ink [&_strong]:text-ink [&_img]:my-4"
                  dangerouslySetInnerHTML={{ __html: authoredOverview }}
                />
              ) : detail.overviewDescription ? (
                <p className="text-ash leading-relaxed mb-6">{detail.overviewDescription}</p>
              ) : (
                product.description && (
                  <div
                    className="text-ash leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_p]:mb-4 [&_h2]:text-lg [&_h2]:font-bold [&_h2]:text-ink [&_h2]:mt-6 [&_h2]:mb-2 [&_h3]:font-semibold [&_h3]:text-ink [&_strong]:text-ink [&_img]:my-4"
                    dangerouslySetInnerHTML={{ __html: product.description }}
                  />
                )
              )}
              {!authoredOverview && detail.features.length > 0 && (
                <>
                  <h3 className="font-semibold text-ink mt-8 mb-3">Features</h3>
                  <ul className="list-disc pl-5 space-y-2 text-ash leading-relaxed">
                    {detail.features.map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {/* Specs follow the features in the same column. As a full-width band
              below they were centred in their own max-w-3xl, which lined up with
              neither column and read as a stray block. */}
          {specs.length > 0 && (
            <div className="mt-12">
              <h2 className="text-xl font-bold border-b border-line pb-3 mb-6">Specifications</h2>
              <dl className="divide-y divide-line">
                {specs.map((s, i) => (
                  <div key={i} className="grid grid-cols-3 gap-4 py-3">
                    <dt className="font-mono text-xs uppercase tracking-widest text-ash">
                      {s.label}
                    </dt>
                    <dd className="col-span-2 text-ink leading-relaxed">{s.value}</dd>
                  </div>
                ))}
              </dl>
              {detail.packageInclusions && (
                <div className="mt-8">
                  <h3 className="font-semibold text-ink mb-3">Package inclusions</h3>
                  <div
                    className="text-ash leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_p]:mb-3"
                    dangerouslySetInnerHTML={{ __html: detail.packageInclusions }}
                  />
                </div>
              )}
            </div>
          )}

          {documents.length > 0 && (
            <div className="mt-12">
              <h2 className="text-xl font-bold border-b border-line pb-3 mb-2">Downloads</h2>
              <ul className="divide-y divide-line">
                {documents.map((d) => (
                  <li key={d.href}>
                    <a
                      href={d.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex items-center justify-between gap-4 py-4"
                    >
                      <span className="font-semibold text-ink group-hover:text-accent-600 transition-colors">
                        {d.label}
                      </span>
                      <span className="shrink-0 font-mono text-xs uppercase tracking-widest text-ink group-hover:text-accent-600 transition-colors">
                        Download <span aria-hidden>→</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

      </section>
      </VariantSelectionProvider>

      {installShowcase && <InstalledAt showcase={installShowcase} />}

      {related.length > 0 && (
        <section className="bg-smoke">
          <div className="container-mk py-16">
            <h2 className="text-2xl font-bold mb-8">You may also like</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-10">
              {related.map(({ product: rp, enriched: re }) => (
                <ProductCard key={rp.id} product={rp} enriched={re} />
              ))}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
