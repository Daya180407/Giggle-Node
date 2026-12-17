import { headers } from "next/headers";
import { NextResponse } from "next/server";
import {
  chargeChatAd,
  chatAdDailyCapped,
  chatAdDestination,
  isChatAdLive,
  placementDestination,
} from "@/lib/ads";
import { recordClick } from "@/lib/admetrics";
import { getCurrentUser } from "@/lib/auth";
import { sha256Hex } from "@/lib/crypto";
import { isPlacementLive } from "@/lib/sponsors";
import { getSiteSettings } from "@/lib/settings";
import { requestPublicOrigin } from "@/lib/request-origin";
import { mutateDb } from "@/lib/store";
import type { DB } from "@/lib/types";

export const dynamic = "force-dynamic";

function visitorDevice(userAgent: string): "mobile" | "desktop" {
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) ? "mobile" : "desktop";
}

/** Anonymous visitor key: hashed IP + user-agent, never a raw IP. */
async function visitorKey(userId: string | null): Promise<string> {
  if (userId) return `u:${userId}`;
  const headerList = await headers();
  const ip = (headerList.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
  const ua = headerList.get("user-agent") ?? "";
  return `a:${(await sha256Hex(`${ip}|${ua}`)).slice(0, 16)}`;
}

/** True when the signed-in visitor owns the advertised listing (own click is not charged). */
function ownAdClick(db: DB, ad: { advertiserEmail?: string; requestId?: string }, email: string | null | undefined): boolean {
  if (!email) return false;
  const lower = email.toLowerCase();
  if (ad.advertiserEmail && ad.advertiserEmail.toLowerCase() === lower) return true;
  const request = ad.requestId ? (db.sponsorRequests ?? []).find((row) => row.id === ad.requestId) : undefined;
  return Boolean(request && request.email.toLowerCase() === lower);
}

/**
 * Tracked outbound click. The destination always comes from the stored campaign
 * or placement, never from the query string, so this cannot be used as an open
 * redirect.
 *
 * Click guard (admin switch): one counted click per visitor per ad per day, and
 * a click on your own ad is never counted. A chat click charges the locked
 * per-click rate to the campaign budget and the advertiser wallet.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kind = params.get("k");
  const id = (params.get("id") ?? "").slice(0, 120);
  let destination = "/community";
  let counted = false;

  const [headerList, user] = await Promise.all([headers(), getCurrentUser().catch(() => null)]);
  const device = visitorDevice(headerList.get("user-agent") ?? "");
  const visitor = await visitorKey(user?.id ?? null);
  const day = new Date().toISOString().slice(0, 10);

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const guard = settings.adClickGuard;
    const guardKey = `${kind}:${id}:${visitor}:${day}`;
    const already = guard ? Boolean(db.adClickLog?.[guardKey]) : false;

    if (kind === "chat") {
      const ad = (db.chatAds ?? []).find((row) => row.id === id);
      if (!ad) return;
      destination = chatAdDestination(db, ad);
      if (!isChatAdLive(ad) || chatAdDailyCapped(ad)) return;
      if (ownAdClick(db, ad, user?.email)) return;
      if (already) return;
      const result = chargeChatAd(db, ad, "click", new Date());
      counted = result.charged || (ad.clickRate ?? ad.cpm ?? 0) <= 0;
      if (counted) {
        if (device === "mobile") ad.clicksMobile = (ad.clicksMobile ?? 0) + 1;
        else ad.clicksDesktop = (ad.clicksDesktop ?? 0) + 1;
      }
    } else if (kind === "placement") {
      const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
      if (!placement) return;
      destination = placementDestination(db, placement);
      if (!isPlacementLive(placement)) return;
      if (ownAdClick(db, placement, user?.email)) return;
      if (already) return;
      placement.clicks = (placement.clicks ?? 0) + 1;
      if (device === "mobile") placement.clicksMobile = (placement.clicksMobile ?? 0) + 1;
      else placement.clicksDesktop = (placement.clicksDesktop ?? 0) + 1;
      counted = true;
    }

    if (counted && guard) {
      if (!db.adClickLog) db.adClickLog = {};
      // Keep only the last two days of guard keys so the map cannot grow forever.
      const keepFrom = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      for (const [key, value] of Object.entries(db.adClickLog)) {
        if (value < keepFrom) delete db.adClickLog[key];
      }
      db.adClickLog[guardKey] = day;
    }
  });

  if (counted) {
    // D1 is the click of record; the document counter above stays a display mirror.
    await recordClick({ kind: kind === "chat" ? "chat" : "placement", id }).catch(() => undefined);
  }

  return NextResponse.redirect(new URL(destination, await requestPublicOrigin()));
}
