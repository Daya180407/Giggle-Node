import { NextResponse } from "next/server";
import { adMetricsBackend } from "@/lib/admetrics";
import { serveAd } from "@/lib/adfill";
import { isAdSurfaceKey } from "@/lib/adserve";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * The fill chain, exposed for a surface.
 *
 * It returns the ad that would be rendered right now, or `source: "none"` when
 * the surface should collapse. Nothing is recorded here: the impression is sent
 * by the beacon once the ad is actually visible, which keeps the numbers honest.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const surface = params.get("surface") ?? "home-top";
  if (!isAdSurfaceKey(surface)) {
    return NextResponse.json({ ok: false, error: "Unknown ad surface." }, { status: 400 });
  }
  const slotIndex = Math.max(0, Math.min(50, Math.trunc(Number(params.get("slot") ?? 0) || 0)));
  const db = readDb();
  const ad = await serveAd(db, surface, { slotIndex });

  return NextResponse.json({
    ok: true,
    surface,
    source: ad ? "paid" : "none",
    backend: await adMetricsBackend(),
    ad,
  });
}
