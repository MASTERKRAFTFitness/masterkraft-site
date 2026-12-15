import { feedResponse } from "@/lib/feed-response";

export const runtime = "nodejs";

// Merchant Center fetches a feed on a schedule — daily is the usual setting —
// and an hour of cache means a price or stock change reaches Google within the
// hour without every fetch walking the whole ERP catalogue.
export const revalidate = 3600;

/** The Google Merchant Center product feed, at /merchant-feed.xml. */
export async function GET() {
  return feedResponse("google");
}
