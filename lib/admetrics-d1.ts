import type { AdCounter } from "./adaccounting";

/**
 * The D1 half of the ad measurement store.
 *
 * Everything here takes the binding as a parameter, so the exact SQL that runs in
 * production can also be executed by a local D1 (Miniflare/workerd) or by a plain
 * SQLite engine in tests. `lib/admetrics.ts` only decides *which* binding to use.
 *
 * Tables:
 * - `ad_daily` holds one row per campaign and day, and is the only thing the
 *   counters are summed from. Summing rows (instead of incrementing one total)
 *   means two Workers writing at once cannot lose an update.
 * - `ad_events` holds one row per impression window / click. Its primary key is
 *   the dedupe key, so `INSERT OR IGNORE` is what rejects a repeated beacon.
 */

export type D1Result = { results?: Record<string, unknown>[]; meta?: { changes?: number } };
export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<D1Result>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
};
export type D1Like = { prepare(sql: string): D1Statement };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ad_daily (
     kind TEXT NOT NULL,
     campaign_id TEXT NOT NULL,
     day TEXT NOT NULL,
     impressions INTEGER NOT NULL DEFAULT 0,
     clicks INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (kind, campaign_id, day)
   )`,
  `CREATE TABLE IF NOT EXISTS ad_events (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     campaign_id TEXT NOT NULL,
     day TEXT NOT NULL,
     type TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
];

const schemaRuns = new WeakMap<D1Like, Promise<void>>();

/** Idempotent: `CREATE TABLE IF NOT EXISTS` on every binding, once per process. */
export function ensureAdSchema(db: D1Like): Promise<void> {
  const existing = schemaRuns.get(db);
  if (existing) return existing;
  const run = (async () => {
    for (const sql of SCHEMA) await db.prepare(sql).run();
  })().catch((error) => {
    // A failed create must be retried on the next request, not cached forever.
    schemaRuns.delete(db);
    throw error;
  });
  schemaRuns.set(db, run);
  return run;
}

export function adSchemaTables(): string[] {
  return ["ad_daily", "ad_events"];
}

export function newAdEventId(): string {
  return `aev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function d1Counters(db: D1Like, kind: string, id: string): Promise<AdCounter> {
  await ensureAdSchema(db);
  const result = await db
    .prepare(
      `SELECT COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(clicks), 0) AS clicks
         FROM ad_daily WHERE kind = ? AND campaign_id = ?`,
    )
    .bind(kind, id)
    .all<{ impressions?: number | string; clicks?: number | string }>();
  const row = result.results?.[0];
  return {
    impressions: Math.max(0, Math.round(Number(row?.impressions ?? 0))),
    clicks: Math.max(0, Math.round(Number(row?.clicks ?? 0))),
  };
}

export async function d1RecordImpression(
  db: D1Like,
  input: { kind: string; id: string; day: string; at: string; dedupeKey?: string },
): Promise<AdCounter> {
  await ensureAdSchema(db);

  if (input.dedupeKey) {
    const inserted = await db
      .prepare(
        "INSERT OR IGNORE INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'impression', ?)",
      )
      .bind(input.dedupeKey, input.kind, input.id, input.day, input.at)
      .run();
    // `changes` is 0 when the key already existed: this visitor was counted in
    // this window, so the impression is not added again.
    if ((inserted.meta?.changes ?? 0) === 0) return d1Counters(db, input.kind, input.id);
  } else {
    await db
      .prepare(
        "INSERT INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'impression', ?)",
      )
      .bind(newAdEventId(), input.kind, input.id, input.day, input.at)
      .run();
  }

  await db
    .prepare(
      `INSERT INTO ad_daily (kind, campaign_id, day, impressions, clicks) VALUES (?, ?, ?, 1, 0)
         ON CONFLICT(kind, campaign_id, day) DO UPDATE SET impressions = impressions + 1`,
    )
    .bind(input.kind, input.id, input.day)
    .run();
  return d1Counters(db, input.kind, input.id);
}

export async function d1RecordClick(
  db: D1Like,
  input: { kind: string; id: string; day: string; at: string },
): Promise<AdCounter> {
  await ensureAdSchema(db);
  await db
    .prepare("INSERT INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'click', ?)")
    .bind(newAdEventId(), input.kind, input.id, input.day, input.at)
    .run();
  await db
    .prepare(
      `INSERT INTO ad_daily (kind, campaign_id, day, impressions, clicks) VALUES (?, ?, ?, 0, 1)
         ON CONFLICT(kind, campaign_id, day) DO UPDATE SET clicks = clicks + 1`,
    )
    .bind(input.kind, input.id, input.day)
    .run();
  return d1Counters(db, input.kind, input.id);
}

/**
 * Batch read used by the fill chain. The keys competing for one surface are a
 * handful of rows, so one grouped query would be nicer; sequential reads keep the
 * statement count predictable across D1's per-request limits.
 */
export async function d1CountersForMany(db: D1Like, keys: { kind: string; id: string }[]): Promise<Map<string, AdCounter>> {
  const map = new Map<string, AdCounter>();
  for (const key of keys) map.set(`${key.kind}:${key.id}`, await d1Counters(db, key.kind, key.id));
  return map;
}
