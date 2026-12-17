import { NextResponse } from "next/server";
import { chargeChatAd, chatAdDailyCapped, chatAdLowBalance, chatAdTerms, isChatAdLive } from "@/lib/ads";
import { formatConvertedMoney, inrPerUsd } from "@/lib/currency";
import { counters, recordImpression } from "@/lib/admetrics";
import { isPlacementLive } from "@/lib/sponsors";
import { getSiteSettings } from "@/lib/settings";
import { queueEmail } from "@/lib/notify";
import { mutateDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Impression beacon for paid chat cards and list placements.
 *
 * The impression is recorded in the ad store (D1 in production, the durable file
 * mirror on Node) **before** the document counter is mirrored, so the number that
 * decides budgets survives a restart.
 *
 * A repeated `dedupeKey` (same visitor, same surface, same ad, same page load)
 * returns the stored total without incrementing it. A chat view also charges the
 * locked per-view rate to the campaign budget and the advertiser wallet.
 */
export async function POST(request: Request) {
  let body: { kind?: string; id?: string; surface?: string; dedupeKey?: string; device?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new NextResponse(null, { status: 204 });
  }

  const kind = body.kind === "chat" || body.kind === "placement" ? body.kind : "";
  const id = String(body.id ?? "").slice(0, 120);
  if (!kind || !id) return new NextResponse(null, { status: 204 });
  const screen: "mobile" | "desktop" = body.device === "mobile" ? "mobile" : "desktop";

  const dedupeKey = body.dedupeKey ? String(body.dedupeKey).slice(0, 160) : undefined;
  const before = await counters(kind, id);
  const after = await recordImpression({ kind, id, dedupeKey });
  const counted = after.impressions > before.impressions;

  if (counted) {
    mutateDb((db) => {
      const now = new Date();
      if (kind === "chat") {
        const ad = (db.chatAds ?? []).find((row) => row.id === id);
        if (!ad || !isChatAdLive(ad, now.getTime()) || chatAdDailyCapped(ad, now.getTime())) return;
        // Wallet / budget: the view is charged at the locked view rate.
        chargeChatAd(db, ad, "view", now);
        if (screen === "mobile") ad.viewsMobile = (ad.viewsMobile ?? 0) + 1;
        else ad.viewsDesktop = (ad.viewsDesktop ?? 0) + 1;
        // 20% low-balance alert, sent once per campaign.
        if (!ad.lowBalanceNotifiedAt && chatAdLowBalance(ad) && !ad.expiredAt) {
          ad.lowBalanceNotifiedAt = now.toISOString();
          const terms = chatAdTerms(ad);
          const settings = getSiteSettings(db);
          const rate = inrPerUsd(settings.appearance);
          queueEmail(db, settings.email, {
            to: ad.advertiserEmail,
            kind: "budget-alert",
            subject: `Budget low: ${ad.name} has ${Math.round((terms.remaining / Math.max(1, terms.budget)) * 100)}% left`,
            body:
              `Hi,\n\nYour chat campaign "${ad.name}" is running low on Ad Credits.\n\n` +
              `Budget: ${formatConvertedMoney(terms.budget, "USD", rate)}\n` +
              `Left: ${formatConvertedMoney(terms.remaining, "USD", rate)}\n\n` +
              `Add funds before the budget reaches zero to keep the same locked rates. Once it expires, restarting is a new booking at the new rates.\n\n` +
              `— ${settings.siteName || "GiggleNode"}`,
            force: true,
          });
        }
        return;
      }
      const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
      if (!placement || !isPlacementLive(placement, now.getTime())) return;
      placement.views = Math.max(placement.views ?? 0, after.impressions);
      if (screen === "mobile") placement.viewsMobile = (placement.viewsMobile ?? 0) + 1;
      else placement.viewsDesktop = (placement.viewsDesktop ?? 0) + 1;
    });
  }

  return NextResponse.json({
    ok: true,
    counted,
    impressions: after.impressions,
    clicks: after.clicks,
  });
}
