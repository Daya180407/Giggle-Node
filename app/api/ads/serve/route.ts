import { NextResponse } from "next/server";
import { adMetricsBackend } from "@/lib/admetrics";
import { serveAds } from "@/lib/adfill";
import { isAdSurfaceKey } from "@/lib/adserve";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * The fill chain, exposed for a surface.
 *
 * It returns the ordered rotation of ads that would be rendered right now, or an
 * empty list when the surface should collapse / show the house ad. Nothing is
 * recorded here: the impression is sent by the beacon once an ad is actually
 * visible, which keeps the numbers honest.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const surface = params.get("surface") ?? "home-top";
  if (!isAdSurfaceKey(surface)) {
    return NextResponse.json({ ok: false, error: "Unknown ad surface." }, { status: 400 });
  }
  const rawDevice = params.get("device");
  const device = rawDevice === "mobile" || rawDevice === "desktop" ? rawDevice : null;
  const db = readDb();
  const ads = await serveAds(db, surface, { device, limit: 12 });

  return NextResponse.json({
    ok: true,
    surface,
    source: ads.length ? "paid" : "none",
    backend: await adMetricsBackend(),
    ad: ads[0] ?? null,
    ads,
  });
}
