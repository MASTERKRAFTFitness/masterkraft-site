import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/marketing/PageHero";
import ProductCard from "@/components/shop/ProductCard";
import PageSchema from "@/components/seo/PageSchema";
import { getUnleashedMap, withErpImages } from "@/lib/unleashed";
import { erpUnitBySlug, unitCard } from "@/lib/erp-catalogue";
import { getGallery } from "@/lib/product-gallery";

// THE INSTAGRAM BIO LINK. Instagram does not make links in a caption clickable,
// so the showroom posts say "links in bio" and the bio points here. Keep the
// list in step with what is actually on the showroom floor and in the latest
// post: a card for something no longer there sends people to the wrong thing.
//
// Slugs, not codes, because a slug is what the product page answers to. A slug
// the ERP no longer knows is skipped rather than rendered as a broken card.
const NEW_IN_SHOWROOM = [
  "standing-hip-thrust-selectorised",
  "hip-abductor-and-adductor",
  "v-squat",
  "performance-reformer",
  "studio-reformer",
];

export const revalidate = 600;

export const metadata: Metadata = {
  title: "New in the Showroom | Strength and Reformer Pilates",
  description:
    "The latest commercial strength machines and reformers on the MasterKraft showroom floor. See them online, then come and try them in person.",
  alternates: { canonical: "/showroom" },
};

export default async function ShowroomPage() {
  const [map, gallery] = await Promise.all([
    getUnleashedMap().catch(() => ({})),
    getGallery(),
  ]);

  const cards = NEW_IN_SHOWROOM.flatMap((slug) => {
    const unit = erpUnitBySlug(map, slug);
    if (!unit) return [];
    const card = unitCard(unit);
    return [{ ...card, product: withErpImages(card.product, map, gallery) }];
  });

  return (
    <>
      <PageSchema path="/showroom" name="New in the Showroom" description={metadata.description} />
      <PageHero
        eyebrow="New in the showroom"
        title="Strength + Reformer Pilates"
        subtitle="The latest commercial machines on our showroom floor. Have a look here, then come in and try them before you fit out your gym or studio."
        image="/showroom/new-in-showroom.jpg"
        imageAlt="The MasterKraft showroom: a timber Studio Reformer and an aluminium Performance Reformer in front of a strength mural, with selectorised machines alongside."
        imagePosition="center 60%"
        breadcrumbs={[{ name: "Showroom", href: "/showroom" }]}
      />

      <section className="container-mk py-14 md:py-20">
        <div className="mb-8 flex flex-wrap items-baseline justify-between gap-4">
          <h2 className="font-display text-2xl uppercase text-[var(--color-ink)] md:text-3xl">
            Just landed
          </h2>
          <p className="font-mono text-[0.72rem] uppercase tracking-[0.2em] text-[var(--color-ash)]">
            {cards.length} machines
          </p>
        </div>

        {cards.length > 0 ? (
          <div className="grid grid-cols-2 gap-x-5 gap-y-10 md:grid-cols-3 lg:grid-cols-5">
            {cards.map(({ product, enriched }) => (
              <ProductCard key={product.slug} product={product} enriched={enriched} />
            ))}
          </div>
        ) : (
          // The ERP is unreachable. Better a route to the catalogue than an empty grid.
          <p className="text-[var(--color-ash)]">
            The product list is taking a moment to load.{" "}
            <Link href="/all-equipment" className="underline">
              Browse all equipment
            </Link>{" "}
            instead.
          </p>
        )}
      </section>

      <section className="border-t border-[var(--color-line)] bg-[var(--color-smoke)]">
        <div className="container-mk flex flex-col items-start gap-6 py-14 md:flex-row md:items-center md:justify-between md:py-16">
          <div>
            <h2 className="font-display text-2xl uppercase text-[var(--color-ink)]">
              Come and try them
            </h2>
            <p className="mt-2 max-w-[52ch] text-[var(--color-ash)]">
              Fitting out a gym or studio? Book a time to visit the showroom and a member of
              the team will walk you through the range.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/contact" className="btn btn-accent">
              Book a showroom visit
            </Link>
            <Link href="/all-equipment" className="btn btn-out text-[var(--color-ink)]">
              Browse all equipment
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
