import { feedResponse } from "@/lib/feed-response";

export const runtime = "nodejs";

// Commerce Manager fetches this hourly (data source "masterkraft.com website
// feed" in the Masterkraft - Catalog catalogue).
export const revalidate = 3600;

/**
 * The Meta (Instagram/Facebook shop) product feed, at /meta-feed.xml. The
 * same items as /merchant-feed.xml; made-to-order codes say
 * "available for order" instead of Google's "backorder", which Meta rejects.
 */
export async function GET() {
  return feedResponse("meta");
}
