/**
 * Impression and click accounting, as pure functions over a plain ledger.
 *
 * The file-backed store in `lib/admetrics.ts` applies exactly these functions, so
 * the rules the tests cover are the rules that run in production when D1 is
 * unavailable (and the D1 SQL mirrors them row for row). No database, no I/O.
 */

export type AdCounter = { impressions: number; clicks: number };

export const EMPTY_COUNTER: AdCounter = { impressions: 0, clicks: 0 };

export type AdEventType = "impression" | "click";

export type AdLedger = {
  /** kind:id -> lifetime totals */
  totals: Record<string, AdCounter>;
  /** kind:id:YYYY-MM-DD -> that day's totals */
  daily: Record<string, AdCounter>;
  /** dedupe key -> event id, so a repeated beacon is not counted twice */
  events: Record<string, string>;
};

export function emptyLedger(): AdLedger {
  return { totals: {}, daily: {}, events: {} };
}

export function counterKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

export function ledgerCounter(ledger: AdLedger, kind: string, id: string): AdCounter {
  return ledger.totals[counterKey(kind, id)] ?? { ...EMPTY_COUNTER };
}

export function dayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function bump(counter: AdCounter, type: AdEventType): AdCounter {
  return type === "impression"
    ? { impressions: counter.impressions + 1, clicks: counter.clicks }
    : { impressions: counter.impressions, clicks: counter.clicks + 1 };
}

/**
 * Applies one event. A `dedupeKey` that was already seen returns `counted: false`
 * and leaves the ledger untouched — that is what stops a refresh, a re-render or a
 * retried beacon from inflating a campaign's delivered views.
 */
export function applyAdEvent(
  ledger: AdLedger,
  input: { kind: string; id: string; day: string; type: AdEventType; dedupeKey?: string; eventId?: string },
): { ledger: AdLedger; counter: AdCounter; counted: boolean } {
  const key = counterKey(input.kind, input.id);
  const current = ledger.totals[key] ?? { ...EMPTY_COUNTER };
  if (input.dedupeKey && ledger.events[input.dedupeKey]) {
    return { ledger, counter: { ...current }, counted: false };
  }

  const dailyKey = `${key}:${input.day}`;
  const events = { ...ledger.events };
  if (input.dedupeKey) events[input.dedupeKey] = input.eventId ?? input.dedupeKey;

  const total = bump(current, input.type);
  const daily = bump(ledger.daily[dailyKey] ?? { ...EMPTY_COUNTER }, input.type);

  return {
    ledger: {
      totals: { ...ledger.totals, [key]: total },
      daily: { ...ledger.daily, [dailyKey]: daily },
      events,
    },
    counter: total,
    counted: true,
  };
}

/** Keeps the dedupe map bounded; the oldest keys are dropped first. */
export function pruneLedger(ledger: AdLedger, maxEvents = 20_000): AdLedger {
  const entries = Object.entries(ledger.events);
  if (entries.length <= maxEvents) return ledger;
  return { ...ledger, events: Object.fromEntries(entries.slice(entries.length - maxEvents)) };
}
