import { deviceMatches } from "./ads";
import { getCategories } from "./categories";
import { DEFAULT_INR_PER_USD, formatConvertedMoney } from "./currency";
import { getSiteSettings } from "./settings";
import type { Ai, DB, SponsorPlacement, SponsorSlotKey } from "./types";

/**
 * Sponsored slots.
 *
 * `position` is the rank after which the paid card is inserted inside a list.
 * `top3` is the extra card on a category podium, placed between #1 and #2 — it
 * carries no rank badge at all. The list slots keep the sponsored listing's real
 * rank: a tool ranked 120th shown after the 5th row still reads "#120".
 *
 * List slots repeat every fifth row (#5, #10, #15 … #50). Because each inserted
 * card adds a row, a fully booked list shows ads after the 5th, 11th, 17th …
 * rendered element — one ad for every five tools.
 */
export type SponsorSlot = {
  key: SponsorSlotKey;
  label: string;
  short: string;
  position: number;
  blurb: string;
  defaultPrice: number;
};

export const SPONSOR_SLOTS: SponsorSlot[] = [
  {
    key: "trending",
    label: "Trending this week — after #1",
    short: "Trending card",
    position: 1,
    blurb:
      "The paid card inside the homepage Trending AI tools grid, right after the first tool. The tool keeps its real rank.",
    defaultPrice: 12000,
  },
  {
    key: "top3",
    label: "Category top 3 — after #1",
    short: "Top 3 podium",
    position: 1,
    blurb: "The extra card inside a category's top-three podium, right after the champion. Highest visibility on the homepage.",
    defaultPrice: 15000,
  },
  {
    key: "list5",
    label: "List — after 5th",
    short: "After #5",
    position: 5,
    blurb: "Inside the full AI ranking or app list, right after the fifth row. The sponsored row keeps its real rank.",
    defaultPrice: 9000,
  },
  {
    key: "list10",
    label: "List — after 10th",
    short: "After #10",
    position: 10,
    blurb: "After the tenth row — still on the first screen of the leaderboard.",
    defaultPrice: 6500,
  },
  {
    key: "list15",
    label: "List — after 15th",
    short: "After #15",
    position: 15,
    blurb: "After the fifteenth row, for a lower-cost entry into a popular list.",
    defaultPrice: 4500,
  },
  {
    key: "list20",
    label: "List — after 20th",
    short: "After #20",
    position: 20,
    blurb: "The next five-row position. With every list slot booked the ads repeat after each fifth row.",
    defaultPrice: 3800,
  },
  {
    key: "list25",
    label: "List — after 25th",
    short: "After #25",
    position: 25,
    blurb: "Five-row interval: still on the first screen of a long leaderboard.",
    defaultPrice: 3400,
  },
  {
    key: "list30",
    label: "List — after 30th",
    short: "After #30",
    position: 30,
    blurb: "Five-row interval, mid-list. The sponsored row keeps its real rank.",
    defaultPrice: 3000,
  },
  {
    key: "list35",
    label: "List — after 35th",
    short: "After #35",
    position: 35,
    blurb: "Five-row interval, below the fold of most screens.",
    defaultPrice: 2700,
  },
  {
    key: "list40",
    label: "List — after 40th",
    short: "After #40",
    position: 40,
    blurb: "Five-row interval for a lower-cost entry further down the list.",
    defaultPrice: 2400,
  },
  {
    key: "list45",
    label: "List — after 45th",
    short: "After #45",
    position: 45,
    blurb: "The last five-row interval before the #50 budget placement.",
    defaultPrice: 2200,
  },
  {
    key: "list50",
    label: "List — after 50th",
    short: "After #50",
    position: 50,
    blurb: "The budget placement at the back of a long list, still labelled as sponsored.",
    defaultPrice: 2000,
  },
];

export const SPONSOR_SLOT_KEYS: SponsorSlotKey[] = SPONSOR_SLOTS.map((slot) => slot.key);

export function slotMeta(key: string): SponsorSlot | null {
  return SPONSOR_SLOTS.find((slot) => slot.key === key) ?? null;
}

/**
 * Slots that make sense for one list. The trending card only exists in the
 * homepage trending grid, and app lists have neither a podium nor trending.
 */
export function sponsorSlotsFor(targetType: "ai" | "app", listKey: string): SponsorSlot[] {
  if (targetType === "app") return SPONSOR_SLOTS.filter((slot) => slot.key !== "top3" && slot.key !== "trending");
  if (listKey === "trending") return SPONSOR_SLOTS.filter((slot) => slot.key === "trending");
  return SPONSOR_SLOTS.filter((slot) => slot.key !== "trending");
}

export function defaultSponsorPrices(): Record<SponsorSlotKey, number> {
  return SPONSOR_SLOTS.reduce(
    (prices, slot) => ({ ...prices, [slot.key]: slot.defaultPrice }),
    {} as Record<SponsorSlotKey, number>,
  );
}

/** Admin prices merged over the defaults, so a new slot never renders as free. */
export function sponsorPrices(db: DB): Record<SponsorSlotKey, number> {
  const saved = db.sponsorPrices ?? {};
  const prices = defaultSponsorPrices();
  for (const key of SPONSOR_SLOT_KEYS) {
    const value = saved[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) prices[key] = Math.round(value);
  }
  return prices;
}

/**
 * Price of the top-3 podium in one category. Categories can be priced
 * separately (a popular niche costs more); anything not set falls back to the
 * shared top-3 slot price, so no category ever renders without a price.
 */
export function sponsorCategoryPrice(db: DB, categorySlug: string): number {
  const saved = db.sponsorCategoryPrices?.[categorySlug];
  if (typeof saved === "number" && Number.isFinite(saved) && saved >= 0) return Math.round(saved);
  return sponsorPrices(db).top3;
}

/** Price for a slot in a list: the category price for a category podium, else the slot price. */
export function sponsorQuote(db: DB, slot: SponsorSlotKey, listKey: string): number {
  if (slot === "top3" && listKey !== "all" && listKey !== "trending") {
    return sponsorCategoryPrice(db, listKey);
  }
  return sponsorPrices(db)[slot] ?? 0;
}

/** True when a booking's last day (YYYY-MM-DD, inclusive) is in the past. */
export function sponsorEnded(until?: string | null, now = Date.now()): boolean {
  if (!until) return false;
  const end = new Date(`${until}T23:59:59`).getTime();
  return Number.isFinite(end) ? end < now : false;
}

const DAY_MS = 86_400_000;

/** Today as YYYY-MM-DD in the same format the booking fields use. */
export function sponsorToday(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** First day a placement may render; legacy rows start on their creation day. */
export function placementStartDate(placement: Pick<SponsorPlacement, "startsAt" | "createdAt">): string {
  if (placement.startsAt && /^\d{4}-\d{2}-\d{2}$/.test(placement.startsAt)) return placement.startsAt;
  const created = new Date(placement.createdAt);
  return Number.isFinite(created.getTime()) ? created.toISOString().slice(0, 10) : sponsorToday();
}

/** Last day of a booking that starts on `start` and runs for `days` days. */
export function bookingEndDate(start: string, days: number): string {
  const safeStart = /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : sponsorToday();
  const safeDays = Math.max(1, Math.min(3650, Math.round(Number(days) || 30)));
  return new Date(new Date(`${safeStart}T00:00:00`).getTime() + safeDays * DAY_MS).toISOString().slice(0, 10);
}

/** True while a placement is booked to start on a future day. */
export function placementScheduled(placement: Pick<SponsorPlacement, "startsAt">, now = Date.now()): boolean {
  if (!placement.startsAt) return false;
  const start = new Date(`${placement.startsAt}T00:00:00`).getTime();
  return Number.isFinite(start) ? start > now : false;
}

/** A placement is live while it is active, started and not expired. */
export function isPlacementLive(placement: SponsorPlacement, now = Date.now()): boolean {
  if (!placement.active) return false;
  if (placementScheduled(placement, now)) return false;
  return !sponsorEnded(placement.until, now);
}

/** How many bookings may share one slot at the same time (admin setting, 1–3). */
export function slotCapacity(db: DB): number {
  const value = Math.round(Number(getSiteSettings(db).adSeatsPerSlot));
  return Number.isFinite(value) ? Math.min(3, Math.max(1, value)) : 3;
}

/**
 * Bookings that overlap a requested window on the exact same list and slot.
 * A slot can carry up to `slotCapacity` bookings at once; it is full only when
 * that many are live at the same time.
 */
export function slotConflicts(
  db: DB,
  targetType: SponsorPlacement["targetType"],
  listKey: string,
  slot: SponsorSlotKey,
  startDate: string,
  days: number,
  excludeId?: string | null,
): SponsorPlacement[] {
  const start = new Date(`${startDate}T00:00:00`).getTime();
  if (!Number.isFinite(start)) return [];
  const end = start + Math.max(1, Math.round(Number(days) || 30)) * DAY_MS - 1;
  return (db.sponsorPlacements ?? []).filter((placement) => {
    if (!placement.active) return false;
    if (placement.targetType !== targetType || placement.listKey !== listKey || placement.slot !== slot) return false;
    if (excludeId && placement.id === excludeId) return false;
    const pStart = new Date(`${placementStartDate(placement)}T00:00:00`).getTime();
    const pEnd = placement.until ? new Date(`${placement.until}T23:59:59`).getTime() : Infinity;
    return pStart <= end && pEnd >= start;
  });
}

export type SlotAvailability = {
  key: SponsorSlotKey;
  short: string;
  position: number;
  price: number;
  /** true only when every seat is taken */
  booked: boolean;
  /** how many bookings fit in this slot (1–3) */
  seats: number;
  /** how many seats are still free */
  left: number;
  /** last blocked day; null means open-ended when booked */
  bookedUntil: string | null;
  bookedBy: string | null;
};

export type SlotSeatInfo = {
  capacity: number;
  taken: number;
  left: number;
  full: boolean;
};

/** Seat state for one slot window: how many seats exist, are used, and are left. */
export function slotSeatInfo(
  db: DB,
  targetType: SponsorPlacement["targetType"],
  listKey: string,
  slot: SponsorSlotKey,
  startDate: string,
  days: number,
  excludeId?: string | null,
): SlotSeatInfo {
  const capacity = slotCapacity(db);
  const taken = slotConflicts(db, targetType, listKey, slot, startDate, days, excludeId).length;
  const left = Math.max(0, capacity - taken);
  return { capacity, taken, left, full: left <= 0 };
}

/** Availability + price for every slot of one list. */
export function slotAvailability(
  db: DB,
  targetType: SponsorPlacement["targetType"],
  listKey: string,
  startDate = sponsorToday(),
  days = 30,
  excludeId?: string | null,
): SlotAvailability[] {
  const seats = slotCapacity(db);
  return sponsorSlotsFor(targetType, listKey).map((slot) => {
    const conflicts = slotConflicts(db, targetType, listKey, slot.key, startDate, days, excludeId);
    const ends = conflicts.map((row) => row.until).filter((value): value is string => Boolean(value)).sort();
    const openEnded = conflicts.some((row) => !row.until);
    const left = Math.max(0, seats - conflicts.length);
    return {
      key: slot.key,
      short: slot.short,
      position: slot.position,
      price: sponsorQuote(db, slot.key, listKey),
      booked: left <= 0,
      seats,
      left,
      bookedUntil: openEnded ? null : ends.length ? ends[ends.length - 1] : null,
      bookedBy: conflicts[0]?.targetName ?? null,
    };
  });
}

/** First unbooked slot in a list, preferring the one the advertiser picked. */
export function firstFreeSlot(
  db: DB,
  targetType: SponsorPlacement["targetType"],
  listKey: string,
  startDate = sponsorToday(),
  days = 30,
  preferred?: SponsorSlotKey,
  excludeId?: string | null,
): SponsorSlotKey | null {
  const rows = slotAvailability(db, targetType, listKey, startDate, days, excludeId);
  const start = Math.max(0, rows.findIndex((row) => row.key === preferred));
  // Suggest the next position further down the same list, not a premium podium
  // that happens to come earlier in the array.
  const ordered = [...rows.slice(start), ...rows.slice(0, start)];
  return ordered.find((row) => !row.booked)?.key ?? null;
}

/**
 * Flat availability map for the public form. Keys are `listKey:slotKey` so the
 * client can mark every booked position while the advertiser switches lists.
 */
export type SlotAvailabilityMap = Record<
  string,
  { booked: boolean; until: string | null; by: string | null; seats?: number; left?: number }
>;

export function sponsorSlotAvailabilityMap(
  db: DB,
  startDate = sponsorToday(),
  days = 30,
  excludeId?: string | null,
): SlotAvailabilityMap {
  const map: SlotAvailabilityMap = {};
  const lists: { targetType: SponsorPlacement["targetType"]; listKey: string }[] = [
    { targetType: "ai", listKey: "all" },
    { targetType: "ai", listKey: "trending" },
    ...getCategories(db).map((category) => ({ targetType: "ai" as const, listKey: category.slug })),
    { targetType: "app", listKey: "mobile" },
    { targetType: "app", listKey: "desktop" },
  ];
  for (const list of lists) {
    for (const row of slotAvailability(db, list.targetType, list.listKey, startDate, days, excludeId)) {
      map[`${list.listKey}:${row.key}`] = {
        booked: row.booked,
        until: row.bookedUntil,
        by: row.bookedBy,
        seats: row.seats,
        left: row.left,
      };
    }
  }
  return map;
}

/** The advertiser's private manage / analytics page. */
export function sponsorManagePath(token: string): string {
  return `/sponsor/manage/${token}`;
}

/**
 * The per-listing "Sponsored" label. Admin books it for a number of days; once
 * that last day passes the label switches itself off without anyone editing the
 * listing again. Re-booking is just entering a new number of days.
 */
export function isAiSponsored(ai: Pick<Ai, "sponsored" | "sponsorUntil">, now = Date.now()): boolean {
  return Boolean(ai.sponsored) && !sponsorEnded(ai.sponsorUntil, now);
}

export function activeSponsorPlacements(
  db: DB,
  now = Date.now(),
  screen: "mobile" | "desktop" | null = null,
): SponsorPlacement[] {
  return (db.sponsorPlacements ?? []).filter(
    (placement) => isPlacementLive(placement, now) && deviceMatches(placement.device, screen),
  );
}

export function placementsFor(
  db: DB,
  targetType: SponsorPlacement["targetType"],
  listKey: string,
  now = Date.now(),
  screen: "mobile" | "desktop" | null = null,
): SponsorPlacement[] {
  return activeSponsorPlacements(db, now, screen).filter(
    (placement) => placement.targetType === targetType && placement.listKey === listKey,
  );
}

/** The single top-three podium booking for a category, if one is live. */
export function top3PlacementFor(db: DB, categorySlug: string, now = Date.now()): SponsorPlacement | null {
  return (
    placementsFor(db, "ai", categorySlug, now).find((placement) => placement.slot === "top3") ?? null
  );
}

/**
 * Sponsor money is always saved in rupees. A dollar label is a converted
 * estimate at the saved exchange rate, never a 1:1 rename of the rupee number.
 */
export function money(amountInr: number, currency = "INR", rate = DEFAULT_INR_PER_USD): string {
  return formatConvertedMoney(amountInr, currency, rate);
}

export type SponsorTermMonths = 1 | 3 | 6 | 12;

export type SponsorTerm = {
  months: SponsorTermMonths;
  days: number;
  discountPct: number;
  label: string;
};

/** Booking terms for list placements. Longer terms get a bigger discount. */
export const SPONSOR_TERMS: SponsorTerm[] = [
  { months: 1, days: 30, discountPct: 0, label: "1 month" },
  { months: 3, days: 90, discountPct: 2, label: "3 months" },
  { months: 6, days: 180, discountPct: 5, label: "6 months" },
  { months: 12, days: 365, discountPct: 10, label: "12 months" },
];

export function sponsorTerm(months: number | null | undefined): SponsorTerm {
  const value = Number(months);
  return SPONSOR_TERMS.find((row) => row.months === value) ?? SPONSOR_TERMS[0];
}

export type SponsorTermQuote = SponsorTerm & {
  /** monthly price × months, before discount (internal INR) */
  base: number;
  /** discount amount (internal INR) */
  discountAmount: number;
  /** final price for the whole term (internal INR) */
  payable: number;
};

/** Price a placement for a chosen term: monthly quote × months minus term discount. */
export function sponsorTermQuote(monthlyAmountInr: number, months: number | null | undefined): SponsorTermQuote {
  const term = sponsorTerm(months);
  const monthly = Number.isFinite(Number(monthlyAmountInr)) ? Math.max(0, Math.round(Number(monthlyAmountInr))) : 0;
  const base = monthly * term.months;
  const discountAmount = Math.round((base * term.discountPct) / 100);
  return { ...term, base, discountAmount, payable: Math.max(0, base - discountAmount) };
}

export const APP_LIST_KEYS = [
  { key: "mobile", label: "Mobile apps list" },
  { key: "desktop", label: "PC software list" },
];

export function isAppListKey(listKey: string): boolean {
  return APP_LIST_KEYS.some((row) => row.key === listKey);
}

export function appListLabel(listKey: string): string {
  return APP_LIST_KEYS.find((row) => row.key === listKey)?.label ?? "Apps & software";
}

export function aiListLabel(listKey: string, categoryName?: (slug: string) => string): string {
  if (listKey === "trending") return "Trending AI tools this week";
  if (listKey === "all") return "All AI leaderboard";
  return `${categoryName ? categoryName(listKey) : listKey} AI ranking`;
}

/** Placement target label for admin tables and the advertiser's quote. */
export function placementListLabel(
  placement: Pick<SponsorPlacement, "targetType" | "listKey">,
  categoryName?: (slug: string) => string,
): string {
  return placement.targetType === "ai"
    ? aiListLabel(placement.listKey, categoryName)
    : appListLabel(placement.listKey);
}

export type SponsorSlotRevenue = {
  slot: SponsorSlotKey;
  label: string;
  count: number;
  booked: number;
  month: number;
  pending: number;
  pendingCount: number;
};

export type SponsorRevenue = {
  /** month shown in the summary, e.g. "November 2026" */
  monthLabel: string;
  monthTotal: number;
  monthCount: number;
  bookedTotal: number;
  bookedCount: number;
  pendingTotal: number;
  pendingCount: number;
  rows: SponsorSlotRevenue[];
};

/**
 * Manual-payment ledger for the admin summary. Booked amounts come from every
 * placement (paused or expired ones were still paid for), the month column from
 * placements created this calendar month, and pending from open requests where
 * no money has arrived yet.
 */
export function sponsorRevenue(db: DB, now = new Date()): SponsorRevenue {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const placements = db.sponsorPlacements ?? [];
  // Chat bookings are view-budgeted and live on their own dashboard, so the
  // placement revenue table only counts list requests.
  const pending = (db.sponsorRequests ?? []).filter(
    (request) => request.status === "pending" && (request.kind ?? "placement") === "placement",
  );
  const amountOf = (value: unknown) => {
    const amount = Number(value);
    return Number.isFinite(amount) && amount > 0 ? amount : 0;
  };
  const thisMonth = (createdAt: string) => {
    const at = new Date(createdAt).getTime();
    return Number.isFinite(at) && at >= monthStart;
  };

  const rows: SponsorSlotRevenue[] = SPONSOR_SLOTS.map((slot) => {
    const slotPlacements = placements.filter((placement) => placement.slot === slot.key);
    const slotRequests = pending.filter((request) => request.slot === slot.key);
    return {
      slot: slot.key,
      label: slot.short,
      count: slotPlacements.length,
      booked: slotPlacements.reduce((sum, placement) => sum + amountOf(placement.amount), 0),
      month: slotPlacements
        .filter((placement) => thisMonth(placement.createdAt))
        .reduce((sum, placement) => sum + amountOf(placement.amount), 0),
      pending: slotRequests.reduce((sum, request) => sum + amountOf(request.price), 0),
      pendingCount: slotRequests.length,
    };
  });

  const monthPlacements = placements.filter((placement) => thisMonth(placement.createdAt));
  return {
    monthLabel: now.toLocaleDateString("en-IN", { month: "long", year: "numeric" }),
    monthTotal: rows.reduce((sum, row) => sum + row.month, 0),
    monthCount: monthPlacements.length,
    bookedTotal: rows.reduce((sum, row) => sum + row.booked, 0),
    bookedCount: placements.length,
    pendingTotal: rows.reduce((sum, row) => sum + row.pending, 0),
    pendingCount: pending.length,
    rows,
  };
}

export type PlacedItem<T> = {
  item: T;
  /** set when this row is a paid insertion rather than a ranked row */
  sponsor: { id: string; slot: SponsorSlotKey; amount: number; until: string | null } | null;
};

/** One paid slot in a list: a single rendered row that rotates its up-to-3 ads. */
export type PlacedGroup<T> = {
  item: T;
  sponsor: {
    position: number;
    slot: SponsorSlotKey;
    ads: { id: string; item: T; placement: SponsorPlacement }[];
  } | null;
};

/**
 * Like insertSponsors, but bookings that share a slot collapse into ONE row with
 * up to 3 ads inside it. The row keeps a fixed height and rotates its content.
 */
export function insertSponsorGroups<T>(
  items: T[],
  sponsored: { position: number; item: T; placement: SponsorPlacement }[],
): PlacedGroup<T>[] {
  const rows: PlacedGroup<T>[] = [];
  type GroupAd = { id: string; item: T; placement: SponsorPlacement };
  const grouped = new Map<number, { position: number; slot: SponsorSlotKey; ads: GroupAd[] }>();
  for (const row of [...sponsored].sort((a, b) => a.position - b.position)) {
    const existing = grouped.get(row.position);
    if (existing) {
      existing.ads.push({ id: row.placement.id, item: row.item, placement: row.placement });
    } else {
      grouped.set(row.position, {
        position: row.position,
        slot: row.placement.slot,
        ads: [{ id: row.placement.id, item: row.item, placement: row.placement }],
      });
    }
  }
  const pending = [...grouped.values()].sort((a, b) => a.position - b.position);
  items.forEach((item, index) => {
    rows.push({ item, sponsor: null });
    const rank = index + 1;
    while (pending.length && pending[0].position <= rank) {
      const next = pending.shift()!;
      rows.push({ item: next.ads[0].item, sponsor: next });
    }
  });
  for (const next of pending) {
    rows.push({ item: next.ads[0].item, sponsor: next });
  }
  return rows;
}

/**
 * Inserts sponsored rows after the requested card position without touching the
 * ranked order of the real items. Positions past the end of the list append the
 * sponsored row at the bottom. Inserted rows shift the rendered order, which is
 * why ads booked after cards 5, 10, 15 … appear after rendered rows 5, 11, 17 …
 */
export function insertSponsors<T>(
  items: T[],
  sponsored: { position: number; item: T; placement: SponsorPlacement }[],
): PlacedItem<T>[] {
  const rows: PlacedItem<T>[] = [];
  const pending = [...sponsored].sort((a, b) => a.position - b.position);
  items.forEach((item, index) => {
    rows.push({ item, sponsor: null });
    const rank = index + 1;
    while (pending.length && pending[0].position <= rank) {
      const next = pending.shift()!;
      rows.push({
        item: next.item,
        sponsor: { id: next.placement.id, slot: next.placement.slot, amount: next.placement.amount, until: next.placement.until },
      });
    }
  });
  for (const next of pending) {
    rows.push({
      item: next.item,
      sponsor: { id: next.placement.id, slot: next.placement.slot, amount: next.placement.amount, until: next.placement.until },
    });
  }
  return rows;
}
