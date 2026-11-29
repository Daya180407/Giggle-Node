import { NextResponse } from "next/server";
import { chatAdEnded, chatAdScheduled } from "@/lib/ads";
import { counters, recordImpression } from "@/lib/admetrics";
import { isPlacementLive } from "@/lib/sponsors";
import { mutateDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Impression beacon for paid chat cards and list placements.
 *
 * The impression is recorded in the ad store (D1 in production, the durable file
 * mirror on Node) **before** the document counter is mirrored, so the number that
 * decides budgets and pacing always survives a restart. The document counter is
 * only a copy for the admin tables and advertiser reports.
 *
 * A repeated `dedupeKey` (same visitor, same surface, same hour) returns the
 * stored total without incrementing it.
 */
export async function POST(request: Request) {
  let body: { kind?: string; id?: string; surface?: string; dedupeKey?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new NextResponse(null, { status: 204 });
  }

  const kind = body.kind === "chat" || body.kind === "placement" ? body.kind : "";
  const id = String(body.id ?? "").slice(0, 120);
  if (!kind || !id) return new NextResponse(null, { status: 204 });

  const dedupeKey = body.dedupeKey ? String(body.dedupeKey).slice(0, 160) : undefined;
  const before = await counters(kind, id);
  const after = await recordImpression({ kind, id, dedupeKey });
  const counted = after.impressions > before.impressions;

  if (counted) {
    mutateDb((db) => {
      if (kind === "chat") {
        const ad = (db.chatAds ?? []).find((row) => row.id === id);
        if (!ad || ad.cancelledAt || !ad.active) return;
        if (chatAdScheduled(ad) || chatAdEnded(ad.until)) return;
        // Mirror only: the D1 total above is the number budgets are measured on.
        ad.viewsServed = Math.min(ad.viewsPurchased, Math.max(ad.viewsServed, after.impressions));
        return;
      }
      const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
      if (!placement || !isPlacementLive(placement)) return;
      placement.views = Math.max(placement.views ?? 0, after.impressions);
    });
  }

  return NextResponse.json({
    ok: true,
    counted,
    impressions: after.impressions,
    clicks: after.clicks,
  });
}
