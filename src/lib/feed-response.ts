import { headers } from "next/headers";
import { getUnleashedMap } from "@/lib/unleashed";
import { buildFeed, feedToXml, type FeedChannel } from "@/lib/merchant-feed";
import { isIndexableHost } from "@/lib/site";
import { getProductContent } from "@/lib/product-content";
import { loadPromotionLabels } from "@/lib/merchant-promotion";

/**
 * The product feed as an HTTP response, shared by /merchant-feed.xml (Google)
 * and /meta-feed.xml (Meta Commerce Manager, which drives the Instagram and
 * Facebook shop). Same items; only the availability vocabulary differs.
 *
 * STAGING MUST NOT SERVE IT. A feed fetched from a preview host advertises
 * preview URLs. The host check is shared with robots so the two cannot
 * disagree about which deployment is the real one.
 */
export async function feedResponse(channel: FeedChannel): Promise<Response> {
  if (!isIndexableHost((await headers()).get("host"))) {
    return new Response("Not found", { status: 404 });
  }

  const map = await getUnleashedMap().catch(() => null);
  // A FEED THAT CANNOT READ THE ERP MUST NOT BE AN EMPTY FEED. Zero items reads
  // as "everything was withdrawn"; a 503 is a fetch failure and the previous
  // feed stays live, which is the truthful answer when Unleashed is down.
  if (!map) {
    return new Response("Catalogue unavailable", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }

  // The same map the product page reads, so an editor's override reaches the
  // feed and the advertised description matches the landing page.
  const content = await getProductContent();
  const { items } = buildFeed(map, { content, promotion: loadPromotionLabels() });
  if (!items.length) {
    return new Response("Catalogue empty", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }

  return new Response(feedToXml(items, new Date(), channel), {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
