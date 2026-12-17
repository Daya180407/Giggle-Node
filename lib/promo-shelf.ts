import type { PromoBooking } from "./types";

/** The homepage paid picks shelf has 3 rows, and each row rotates up to 3 bookings. */
export const PROMO_ROWS = 3;
export const PROMO_SLOTS_PER_ROW = 3;
export const DEFAULT_PROMO_SPOT_PRICE = 5000;

const DAY_MS = 86_400_000;

function slotNumber(value: unknown): 1 | 2 | 3 {
  const number = Math.round(Number(value));
  return number === 2 ? 2 : number === 3 ? 3 : 1;
}

/** Accept only a real calendar date in YYYY-MM-DD form; anything else becomes null. */
export function cleanPromoDate(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`).getTime();
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === text ? text : null;
}

/** Today in YYYY-MM-DD (same date format as the booking form). */
export function promoToday(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Date `days` from today in YYYY-MM-DD, used as the default booking end date. */
export function promoDateAfter(days: number, now = Date.now()): string {
  return new Date(now + days * DAY_MS).toISOString().slice(0, 10);
}

/** Normalises stored booking rows so older or partial documents never crash a page. */
export function normalizePromoBookings(raw: unknown): PromoBooking[] {
  if (!Array.isArray(raw)) return [];
  const rows: PromoBooking[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as Partial<PromoBooking>;
    const aiId = String(row.aiId ?? "").trim();
    if (!aiId) return;
    const id = String(row.id ?? `prb_${index + 1}`).trim() || `prb_${index + 1}`;
    if (seen.has(id)) return;
    seen.add(id);
    const startsAt = cleanPromoDate(row.startsAt);
    const endsAt = cleanPromoDate(row.endsAt);
    const amount = Number(row.amount);
    rows.push({
      id,
      aiId,
      row: slotNumber(row.row),
      slot: slotNumber(row.slot),
      startsAt,
      endsAt: startsAt && endsAt && endsAt < startsAt ? startsAt : endsAt,
      amount: Number.isFinite(amount) && amount >= 0 ? Math.round(amount) : 0,
      paid: Boolean(row.paid),
      active: row.active !== false,
      createdAt:
        typeof row.createdAt === "string" && Number.isFinite(new Date(row.createdAt).getTime())
          ? row.createdAt
          : new Date(0).toISOString(),
      ...(typeof row.updatedAt === "string" ? { updatedAt: row.updatedAt } : {}),
    });
  });
  return rows;
}

/**
 * Old documents stored up to three picks in `promoAiIds` as three cards in one
 * grid. Each old card becomes slot 1 of row 1, 2 and 3, so the old cards keep
 * showing and the new rows can rotate in two more bookings later.
 */
export function legacyPromoBookings(promoAiIds: unknown, createdAt = new Date().toISOString()): PromoBooking[] {
  if (!Array.isArray(promoAiIds)) return [];
  const ids = promoAiIds
    .map((id) => String(id ?? "").trim())
    .filter((id, index, list) => Boolean(id) && list.indexOf(id) === index)
    .slice(0, PROMO_ROWS);
  return ids.map((aiId, index) => ({
    id: `prb_legacy_${index + 1}`,
    aiId,
    row: (index + 1) as 1 | 2 | 3,
    slot: 1,
    startsAt: null,
    endsAt: null,
    amount: 0,
    paid: false,
    active: true,
    createdAt,
  }));
}

function startOfDay(date: string | null): number {
  if (!date) return Number.NEGATIVE_INFINITY;
  const value = new Date(`${date}T00:00:00`).getTime();
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

function endOfDay(date: string | null): number {
  if (!date) return Number.POSITIVE_INFINITY;
  const value = new Date(`${date}T23:59:59.999`).getTime();
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

/** A booking shows only when it is active and today is inside its start/end dates. */
export function isPromoBookingLive(booking: Pick<PromoBooking, "active" | "startsAt" | "endsAt">, now = Date.now()): boolean {
  if (!booking.active) return false;
  if (now < startOfDay(booking.startsAt)) return false;
  if (now > endOfDay(booking.endsAt)) return false;
  return true;
}

export type PromoBookingStatus = "Paused" | "Scheduled" | "Expired" | "Live";

export function promoBookingStatus(
  booking: Pick<PromoBooking, "active" | "startsAt" | "endsAt">,
  now = Date.now(),
): PromoBookingStatus {
  if (!booking.active) return "Paused";
  if (now < startOfDay(booking.startsAt)) return "Scheduled";
  if (now > endOfDay(booking.endsAt)) return "Expired";
  return "Live";
}

/**
 * True when two active bookings fight for the same row and slot on overlapping
 * days. An empty start/end date is open-ended, so it overlaps everything else.
 */
export function promoBookingConflict(
  a: Pick<PromoBooking, "id" | "row" | "slot" | "active" | "startsAt" | "endsAt">,
  b: Pick<PromoBooking, "id" | "row" | "slot" | "active" | "startsAt" | "endsAt">,
): boolean {
  if (a.id === b.id) return false;
  if (!a.active || !b.active) return false;
  if (a.row !== b.row || a.slot !== b.slot) return false;
  return startOfDay(a.startsAt) <= endOfDay(b.endsAt) && startOfDay(b.startsAt) <= endOfDay(a.endsAt);
}

/**
 * Live bookings grouped into the 3 homepage rows. Each row holds at most 3
 * bookings (slot order, then creation order), and empty rows are left out.
 */
export function promoRowGroups(
  bookings: PromoBooking[],
  now = Date.now(),
): { row: 1 | 2 | 3; bookings: PromoBooking[] }[] {
  const rows: { row: 1 | 2 | 3; bookings: PromoBooking[] }[] = [];
  for (let row = 1; row <= PROMO_ROWS; row += 1) {
    const list = bookings
      .filter((booking) => booking.row === row && isPromoBookingLive(booking, now))
      .sort((a, b) => a.slot - b.slot || a.createdAt.localeCompare(b.createdAt))
      .slice(0, PROMO_SLOTS_PER_ROW);
    if (list.length) rows.push({ row: row as 1 | 2 | 3, bookings: list });
  }
  return rows;
}
