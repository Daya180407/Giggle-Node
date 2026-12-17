/**
 * Ad fill chain — the only path that decides which ad is served.
 *
 * Everything here is a pure function: no database, no network, no React. The
 * same rules therefore run inside the serving API route, inside the server
 * components, and inside the tests. Inventory arrives as plain numbers (budget
 * and delivered impressions) so the selector never touches the JSON document or
 * a promise, which is what makes pacing testable.
 *
 * Chain: request → surface → eligible inventory (status, dates, budget, pacing)
 *        → weighted rotation → served ad → impression recorded by the caller.
 * When nothing is eligible the surface collapses or shows its house ad; there is
 * no third-party network ad fallback in this app.
 */

export type AdKind = "chat" | "placement";

export type AdSurfaceKey =
  | "home-top"
  | "ai-sidebar"
  | "blog-inline"
  | "community-top"
  | "community-inline";

export type AdSurface = {
  key: AdSurfaceKey;
  label: string;
  /** inventory kinds this surface may ever show */
  kinds: AdKind[];
  /** list placements are only eligible for a surface whose lists they were booked on */
  listKeys: string[];
  /** community surfaces follow the community ad switch instead of the page switch */
  community: boolean;
};

export const AD_SURFACES: Record<AdSurfaceKey, AdSurface> = {
  "home-top": {
    key: "home-top",
    label: "Homepage top banner",
    kinds: ["placement", "chat"],
    listKeys: ["trending", "all"],
    community: false,
  },
  "ai-sidebar": {
    key: "ai-sidebar",
    label: "AI page sidebar",
    kinds: ["placement"],
    listKeys: ["all"],
    community: false,
  },
  "blog-inline": {
    key: "blog-inline",
    label: "Blog in-article",
    kinds: ["placement", "chat"],
    listKeys: ["all"],
    community: false,
  },
  "community-top": {
    key: "community-top",
    label: "Community composer banner",
    kinds: ["chat"],
    listKeys: [],
    community: true,
  },
  "community-inline": {
    key: "community-inline",
    label: "Community in-chat card",
    kinds: ["chat"],
    listKeys: [],
    community: true,
  },
};

export function isAdSurfaceKey(value: string): value is AdSurfaceKey {
  return Object.prototype.hasOwnProperty.call(AD_SURFACES, value);
}

const DAY_MS = 86_400_000;

/** A campaign without a day cap is paced across the standard 30-day booking. */
export const DEFAULT_PACE_DAYS = 30;

/**
 * How far ahead of the ideal linear delivery a campaign may run before delivery
 * is throttled. Without this, a burst of traffic on day one could serve the whole
 * budget and the campaign would vanish for the rest of its schedule.
 */
export const PACING_HEADROOM = 0.15;

/** One campaign or placement, reduced to the numbers the selector needs. */
export type AdInventory = {
  kind: AdKind;
  id: string;
  label: string;
  /** rotation share, 1–10 */
  weight: number;
  /** bought impressions; Infinity for day-priced placements */
  budget: number;
  /** impressions already recorded (D1 total, mirrored against the document) */
  delivered: number;
  startsAt?: string | null;
  until?: string | null;
  /** first day the booking existed, used to pace a campaign with no end date */
  createdAt: string;
  active: boolean;
  cancelledAt?: string | null;
  /** hotel-style eligibility list for placements */
  listKeys: string[];
  headline: string;
  body: string;
  cta: string;
  url: string;
  advertiser?: string;
  logo?: string;
  color?: string;
  slug?: string;
  /** mobile / desktop / both; the surface shows the ad only on a matching screen */
  device?: "all" | "mobile" | "desktop";
};

/** Keeps only the ads that match the screen the visitor is on. */
export function filterByDevice(
  pool: AdInventory[],
  screen: "mobile" | "desktop" | null | undefined,
): AdInventory[] {
  if (!screen) return pool;
  return pool.filter((item) => {
    const wanted = item.device ?? "all";
    return wanted === "all" || wanted === screen;
  });
}

export type AdEligibilityReason =
  | "eligible"
  | "cancelled"
  | "paused"
  | "scheduled"
  | "expired"
  | "budget"
  | "pacing";

export type AdEligibility = {
  ok: boolean;
  reason: AdEligibilityReason;
  /** impressions this campaign is allowed to have served by `now` */
  allowance: number;
};

function dayStart(value?: string | null): number | null {
  if (!value) return null;
  const parsed = new Date(`${String(value).slice(0, 10)}T00:00:00Z`).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function dayEnd(value?: string | null): number | null {
  if (!value) return null;
  const parsed = new Date(`${String(value).slice(0, 10)}T23:59:59.999Z`).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

/** The window pacing is measured over: booking start to day cap (or +30 days). */
export function pacingWindow(
  inventory: Pick<AdInventory, "startsAt" | "until" | "createdAt">,
): { start: number; end: number; total: number } {
  const created = dayStart(inventory.createdAt) ?? Date.now();
  const start = dayStart(inventory.startsAt) ?? created;
  const untilEnd = dayEnd(inventory.until);
  const end = untilEnd && untilEnd > start ? untilEnd : start + DEFAULT_PACE_DAYS * DAY_MS;
  return { start, end, total: Math.max(DAY_MS, end - start) };
}

/**
 * Impressions the campaign may have delivered by `now` without running ahead of
 * schedule: a straight line from 0 to the full budget plus a small head start.
 * Day-priced placements have no view budget, so they are never throttled.
 */
export function pacingAllowance(inventory: AdInventory, now = new Date()): number {
  if (!Number.isFinite(inventory.budget) || inventory.budget <= 0) return Number.POSITIVE_INFINITY;
  const { start, total } = pacingWindow(inventory);
  const elapsed = Math.min(total, Math.max(0, now.getTime() - start));
  const expected = inventory.budget * (elapsed / total);
  return Math.ceil(expected + inventory.budget * PACING_HEADROOM);
}

/**
 * The single eligibility decision. Order matters: a cancelled campaign must never
 * be served even if it still has budget, and a throttled one is skipped rather
 * than allowed to overspend its schedule.
 */
export function checkEligibility(inventory: AdInventory, now = new Date()): AdEligibility {
  const allowance = pacingAllowance(inventory, now);
  if (inventory.cancelledAt) return { ok: false, reason: "cancelled", allowance };
  if (!inventory.active) return { ok: false, reason: "paused", allowance };
  const start = dayStart(inventory.startsAt);
  if (start != null && start > now.getTime()) return { ok: false, reason: "scheduled", allowance };
  const until = dayEnd(inventory.until);
  if (until != null && until < now.getTime()) return { ok: false, reason: "expired", allowance };
  if (Number.isFinite(inventory.budget) && inventory.delivered >= inventory.budget) {
    return { ok: false, reason: "budget", allowance };
  }
  if (inventory.delivered > allowance) return { ok: false, reason: "pacing", allowance };
  return { ok: true, reason: "eligible", allowance };
}

export function isEligible(inventory: AdInventory, now = new Date()): boolean {
  return checkEligibility(inventory, now).ok;
}

/** Delivered share, 0–1. Used to spread big and small budgets evenly. */
function deliveredShare(inventory: AdInventory): number {
  if (!Number.isFinite(inventory.budget) || inventory.budget <= 0) return 0;
  return Math.min(1, inventory.delivered / inventory.budget);
}

function weightOf(inventory: AdInventory): number {
  const weight = Number(inventory.weight);
  if (!Number.isFinite(weight)) return 1;
  return Math.min(10, Math.max(1, Math.round(weight)));
}

/**
 * Ordered rotation for a surface. Least-delivered inventory comes first, then the
 * weight repeats it inside the cycle, so a priority booking gets more turns
 * without starving anyone else.
 */
export function rotationFor(
  pool: AdInventory[],
  now = new Date(),
  count = 1,
): AdInventory[] {
  if (count <= 0) return [];
  const eligible = pool.filter((item) => isEligible(item, now));
  if (eligible.length === 0) return [];
  const ordered = [...eligible].sort(
    (a, b) =>
      deliveredShare(a) - deliveredShare(b) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
  const cycle: AdInventory[] = [];
  for (const item of ordered) {
    for (let turn = 0; turn < weightOf(item); turn += 1) cycle.push(item);
  }
  const rotation: AdInventory[] = [];
  for (let index = 0; index < count; index += 1) rotation.push(cycle[index % cycle.length]);
  return rotation;
}

/**
 * Overlays the recorded totals onto a pool.
 *
 * The recorded number wins when it is ahead of the document counter, so a restart
 * (or a Worker instance that never saw the document write) cannot re-serve budget
 * that was already delivered. The fill chain calls this with D1 totals before it
 * selects, which is what makes pacing read persisted numbers rather than memory.
 */
export function overlayDelivered(
  pool: AdInventory[],
  totals: Map<string, { impressions: number }>,
): AdInventory[] {
  return pool.map((item) => {
    const counter = totals.get(`${item.kind}:${item.id}`);
    return counter ? { ...item, delivered: Math.max(item.delivered, counter.impressions) } : item;
  });
}

/** One ad for one slot. `slotIndex` rotates through the weighted cycle. */
export function selectAd(pool: AdInventory[], now = new Date(), slotIndex = 0): AdInventory | null {
  const rotation = rotationFor(pool, now, Math.max(1, Math.abs(Math.trunc(slotIndex)) + 1));
  return rotation[rotation.length - 1] ?? null;
}

/** Why a surface is empty, for the admin preview and the tests. */
export function surfaceDiagnostics(
  pool: AdInventory[],
  now = new Date(),
): Record<AdEligibilityReason, number> {
  const counts: Record<AdEligibilityReason, number> = {
    eligible: 0,
    cancelled: 0,
    paused: 0,
    scheduled: 0,
    expired: 0,
    budget: 0,
    pacing: 0,
  };
  for (const item of pool) counts[checkEligibility(item, now).reason] += 1;
  return counts;
}
