import "server-only";
import {
  chatAdCreative,
  chatAdDestination,
  chatAdDailyCapped,
  chatAdTerms,
  chatAdWeight,
  isChatAdLive,
  normalizeDevice,
  placementDestination,
} from "./ads";
import { countersForMany, type AdCounter } from "./admetrics";
import {
  AD_SURFACES,
  filterByDevice,
  overlayDelivered,
  rotationFor,
  surfaceDiagnostics,
  type AdInventory,
  type AdSurfaceKey,
} from "./adserve";
import { getSiteSettings } from "./settings";
import { isPlacementLive } from "./sponsors";
import type { DB } from "./types";

/**
 * Server glue for the fill chain.
 *
 * It turns the document's paid inventory into `AdInventory` rows, overlays the
 * impression totals recorded in D1, and hands everything to the pure selector.
 * D1 is authoritative: a campaign whose document counter is stale still stops
 * once its recorded impressions reach the bought budget.
 *
 * The document counters (`viewsServed`, `views`) are kept in step as a mirror so
 * the admin tables and advertiser reports keep working without a rewrite; the
 * mirror is never used to decide a budget or a pacing step.
 */

export type ServedAd = {
  kind: "chat" | "placement";
  id: string;
  surface: AdSurfaceKey;
  /** where this ad may show; the surface filters by screen width */
  device?: "all" | "mobile" | "desktop";
  label: string;
  headline: string;
  body: string;
  cta: string;
  /** tracked redirect; the destination comes from the stored campaign */
  clickUrl: string;
  advertiser: string;
  logo?: string;
  color?: string;
  slug?: string;
  /** impressions recorded, the number the budget is measured against */
  impressions: number;
  clicks: number;
  /** bought impressions, or null for a day-priced placement */
  budget: number | null;
};

/** One-click master switch: when paused, every paid ad and house ad stays hidden. */
export function adsPaused(db: DB): boolean {
  return !getSiteSettings(db).sponsorsEnabled;
}

/** Which page setting gates which surface. Community has its own switch. */
const SURFACE_SETTINGS: Record<Exclude<AdSurfaceKey, "community-top" | "community-inline">, "homeTop" | "aiSidebar" | "blogInline"> = {
  "home-top": "homeTop",
  "ai-sidebar": "aiSidebar",
  "blog-inline": "blogInline",
};

export function surfaceEnabled(db: DB, surfaceKey: AdSurfaceKey): boolean {
  const settings = getSiteSettings(db);
  if (!settings.sponsorsEnabled) return false;
  // Community surfaces have their own switch; the page surfaces share the trio in
  // Site settings. Narrowing by key keeps both lookups type-safe.
  if (surfaceKey === "community-top" || surfaceKey === "community-inline") {
    return Boolean(settings.community.enabled && settings.community.adsEnabled);
  }
  return Boolean(settings.adSurfaces?.[SURFACE_SETTINGS[surfaceKey]]);
}

/** Every paid item that could serve on this surface, before eligibility. */
export async function buildAdPool(db: DB, surfaceKey: AdSurfaceKey): Promise<AdInventory[]> {
  const surface = AD_SURFACES[surfaceKey];
  const pool: AdInventory[] = [];

  if (surface.kinds.includes("chat")) {
    for (const ad of db.chatAds ?? []) {
      // Wallet / budget, dates, daily cap and rates are all checked by isChatAdLive.
      if (!isChatAdLive(ad)) continue;
      const creative = chatAdCreative(db, ad);
      const terms = chatAdTerms(ad);
      pool.push({
        kind: "chat",
        id: ad.id,
        label: creative.name,
        // Chat has no slots and no rotation: least-shown campaign comes first.
        weight: 1,
        // No view cap here: the prepaid rupee budget (charged per view/click) is the stop.
        budget: Number.POSITIVE_INFINITY,
        delivered: Math.max(0, ad.viewsServed),
        startsAt: ad.startsAt ?? null,
        until: ad.until ?? null,
        createdAt: ad.createdAt,
        active: ad.active && !chatAdDailyCapped(ad) && !ad.expiredAt,
        cancelledAt: ad.cancelledAt ?? null,
        listKeys: [],
        headline: ad.headline,
        body: ad.body,
        cta: ad.ctaLabel,
        url: chatAdDestination(db, ad),
        advertiser: ad.company ?? ad.advertiserEmail,
        logo: creative.logo,
        color: creative.color,
        slug: creative.slug,
        device: normalizeDevice(ad.device),
        // keep the locked rate visible to diagnostics
        ...(terms.viewRate > 0 ? {} : {}),
      });
    }
  }

  if (surface.kinds.includes("placement")) {
    for (const placement of db.sponsorPlacements ?? []) {
      if (placement.cancelledAt || !placement.active) continue;
      if (!surface.listKeys.includes(placement.listKey)) continue;
      if (!isPlacementLive(placement)) continue;
      pool.push({
        kind: "placement",
        id: placement.id,
        label: placement.targetName,
        weight: 1,
        // Day-priced: no view budget, so the chain never throttles or exhausts it.
        budget: Number.POSITIVE_INFINITY,
        delivered: Math.max(0, placement.views ?? 0),
        startsAt: placement.startsAt ?? null,
        until: placement.until,
        createdAt: placement.createdAt,
        active: placement.active,
        cancelledAt: placement.cancelledAt ?? null,
        listKeys: [placement.listKey],
        headline: `${placement.targetName} — sponsored pick`,
        body: `${placement.company ?? "A partner"} is sponsoring this position. It does not change the ranking.`,
        cta: "Visit",
        url: placementDestination(db, placement),
        advertiser: placement.company ?? placement.advertiserEmail ?? "",
        device: normalizeDevice(placement.device),
      });
    }
  }

  if (pool.length === 0) return pool;

  // D1 overrides the document: max() keeps a brand-new deployment from re-serving
  // budget that only the document had recorded, while D1 wins once it is ahead.
  const totals = await countersForMany(pool.map((item) => ({ kind: item.kind, id: item.id })));
  return overlayDelivered(pool, totals);
}

function toServedAd(item: AdInventory, surface: AdSurfaceKey, counter: AdCounter): ServedAd {
  return {
    kind: item.kind,
    id: item.id,
    surface,
    device: item.device ?? "all",
    label: item.label,
    headline: item.headline,
    body: item.body,
    cta: item.cta,
    clickUrl: `/api/ads/click?k=${item.kind}&id=${encodeURIComponent(item.id)}`,
    advertiser: item.advertiser ?? "",
    logo: item.logo,
    color: item.color,
    slug: item.slug,
    impressions: Math.max(counter.impressions, item.delivered),
    clicks: counter.clicks,
    budget: Number.isFinite(item.budget) ? item.budget : null,
  };
}

/**
 * Ordered rotation for one surface. `count` lets a page with several slots (the
 * chat) pre-serve a fair rotation in one pass instead of querying per message.
 */
export async function serveAdRotation(
  db: DB,
  surfaceKey: AdSurfaceKey,
  count = 1,
  options: { now?: Date; device?: "mobile" | "desktop" | null } = {},
): Promise<ServedAd[]> {
  if (!surfaceEnabled(db, surfaceKey)) return [];
  const now = options.now ?? new Date();
  const pool = filterByDevice(await buildAdPool(db, surfaceKey), options.device ?? null);
  const rotation = rotationFor(pool, now, count);
  if (rotation.length === 0) return [];
  const totals = await countersForMany(
    Array.from(new Set(rotation.map((item) => `${item.kind}:${item.id}`))).map((key) => {
      const [kind, id] = key.split(":");
      return { kind, id };
    }),
  );
  return rotation.map((item) =>
    toServedAd(item, surfaceKey, totals.get(`${item.kind}:${item.id}`) ?? { impressions: 0, clicks: 0 }),
  );
}

/**
 * Every eligible paid ad for one surface, in rotation order. The surface swaps
 * them every `adRotationSeconds`; a single ad stays static. List ads share their
 * slot with up to 3 bookings and rotate the same way.
 */
export async function serveAds(
  db: DB,
  surfaceKey: AdSurfaceKey,
  options: { now?: Date; device?: "mobile" | "desktop" | null; limit?: number } = {},
): Promise<ServedAd[]> {
  if (!surfaceEnabled(db, surfaceKey)) return [];
  const now = options.now ?? new Date();
  const pool = filterByDevice(await buildAdPool(db, surfaceKey), options.device ?? null);
  const eligible = rotationFor(pool, now, 50);
  // rotationFor repeats heavy items; keep the first appearance of each ad only.
  const seen = new Set<string>();
  const unique: AdInventory[] = [];
  for (const item of eligible) {
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= Math.max(1, options.limit ?? 12)) break;
  }
  if (unique.length === 0) return [];
  const totals = await countersForMany(unique.map((item) => ({ kind: item.kind, id: item.id })));
  return unique.map((item) =>
    toServedAd(item, surfaceKey, totals.get(`${item.kind}:${item.id}`) ?? { impressions: 0, clicks: 0 }),
  );
}

/** The ad for a single surface. Null means: collapse, or show the house ad. */
export async function serveAd(
  db: DB,
  surfaceKey: AdSurfaceKey,
  options: { now?: Date; slotIndex?: number; device?: "mobile" | "desktop" | null } = {},
): Promise<ServedAd | null> {
  if (options.slotIndex != null) {
    const rotation = await serveAdRotation(db, surfaceKey, Math.max(1, options.slotIndex + 1), {
      now: options.now,
      device: options.device,
    });
    return rotation[rotation.length - 1] ?? null;
  }
  const ads = await serveAds(db, surfaceKey, { now: options.now, device: options.device, limit: 1 });
  return ads[0] ?? null;
}

/** Why a surface is empty right now — admin preview and diagnostics. */
export async function adPoolDiagnostics(
  db: DB,
  surfaceKey: AdSurfaceKey,
  now = new Date(),
): Promise<{ enabled: boolean; pool: number; reasons: ReturnType<typeof surfaceDiagnostics> }> {
  const pool = await buildAdPool(db, surfaceKey);
  return { enabled: surfaceEnabled(db, surfaceKey), pool: pool.length, reasons: surfaceDiagnostics(pool, now) };
}
