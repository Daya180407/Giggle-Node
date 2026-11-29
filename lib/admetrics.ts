import "server-only";
import {
  applyAdEvent,
  counterKey,
  dayKey,
  emptyLedger,
  ledgerCounter,
  pruneLedger,
  type AdCounter,
  type AdLedger,
} from "./adaccounting";

/**
 * Ad measurement store.
 *
 * Impressions and clicks are written per campaign and per day; the totals are the
 * sum of those rows. The production store is **Cloudflare D1** (binding `DB`, the
 * database the Sites project provisions), and the tables are created on first use
 * so a fresh deployment records without a migration step.
 *
 * A Node process (`next start`, local dev) has no Worker bindings, so this module
 * falls back to a JSON mirror in `data/ad-metrics.json` with the same logical
 * shape and the same accounting functions. That fallback is durable across
 * restarts, which keeps local numbers honest instead of resetting on every boot.
 *
 * The totals drive ad selection and pacing: `lib/adfill.ts` reads them before it
 * picks an ad, so a restart never re-serves budget that was already delivered.
 */

export type { AdCounter };
export { EMPTY_COUNTER, counterKey, dayKey } from "./adaccounting";

type D1Result = { results?: Record<string, unknown>[]; meta?: { changes?: number } };
type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<D1Result>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
};
type D1Like = { prepare(sql: string): D1Statement };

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

let cachedDb: D1Like | null | undefined;
let schemaReady: Promise<void> | null = null;

/** The D1 binding, when this code runs inside the Cloudflare Worker. */
async function cloudflareDb(): Promise<D1Like | null> {
  if (cachedDb !== undefined) return cachedDb;
  try {
    const mod = (await import("@opennextjs/cloudflare")) as unknown as {
      getCloudflareContext?: (options?: { async?: boolean }) =>
        | Promise<{ env?: Record<string, unknown> }>
        | { env?: Record<string, unknown> };
    };
    if (!mod.getCloudflareContext) {
      cachedDb = null;
      return null;
    }
    const context = await mod.getCloudflareContext({ async: true });
    const binding = context?.env?.DB as D1Like | undefined;
    cachedDb = binding && typeof binding.prepare === "function" ? binding : null;
  } catch {
    cachedDb = null;
  }
  return cachedDb;
}

async function ensureSchema(db: D1Like): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const sql of SCHEMA) await db.prepare(sql).run();
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

function newEventId(): string {
  return `aev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function countersFromDb(db: D1Like, kind: string, id: string): Promise<AdCounter> {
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

/* ------------------------------ Node mirror ------------------------------ */

const FILE_PATH = () => `${process.cwd()}/data/ad-metrics.json`;

let fileChain: Promise<unknown> = Promise.resolve();

/** Serialise every file mutation so two beacons cannot lose an increment. */
function withFileLock<T>(task: () => Promise<T>): Promise<T> {
  const run = fileChain.then(task, task);
  fileChain = run.catch(() => undefined);
  return run;
}

async function readFileLedger(): Promise<AdLedger> {
  try {
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(FILE_PATH(), "utf8");
    const parsed = JSON.parse(raw) as Partial<AdLedger>;
    return {
      totals: parsed.totals && typeof parsed.totals === "object" ? parsed.totals : {},
      daily: parsed.daily && typeof parsed.daily === "object" ? parsed.daily : {},
      events: parsed.events && typeof parsed.events === "object" ? parsed.events : {},
    };
  } catch {
    return emptyLedger();
  }
}

async function writeFileLedger(ledger: AdLedger): Promise<void> {
  const { mkdir, writeFile, rename } = await import("node:fs/promises");
  await mkdir(`${process.cwd()}/data`, { recursive: true });
  const target = FILE_PATH();
  const temporary = `${target}.tmp`;
  await writeFile(temporary, JSON.stringify(ledger), "utf8");
  await rename(temporary, target);
}

async function fileRecord(input: {
  kind: string;
  id: string;
  type: "impression" | "click";
  day: string;
  dedupeKey?: string;
}): Promise<AdCounter> {
  return withFileLock(async () => {
    const ledger = await readFileLedger();
    const result = applyAdEvent(ledger, { ...input, eventId: newEventId() });
    if (result.counted) await writeFileLedger(pruneLedger(result.ledger));
    return { ...result.counter };
  });
}

/* --------------------------------- API ---------------------------------- */

export type AdMetricEvent = {
  kind: string;
  id: string;
  /** a stable key per impression window; repeating it does not count twice */
  dedupeKey?: string;
  at?: Date;
};

export async function recordImpression(input: AdMetricEvent): Promise<AdCounter> {
  const at = input.at ?? new Date();
  const db = await cloudflareDb();
  if (!db) {
    return fileRecord({ kind: input.kind, id: input.id, type: "impression", day: dayKey(at), dedupeKey: input.dedupeKey });
  }
  await ensureSchema(db);
  if (input.dedupeKey) {
    const inserted = await db
      .prepare(
        "INSERT OR IGNORE INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'impression', ?)",
      )
      .bind(input.dedupeKey, input.kind, input.id, dayKey(at), at.toISOString())
      .run();
    // A duplicate key means this visitor was already counted in this window.
    if ((inserted.meta?.changes ?? 0) === 0) return countersFromDb(db, input.kind, input.id);
  } else {
    await db
      .prepare("INSERT INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'impression', ?)")
      .bind(newEventId(), input.kind, input.id, dayKey(at), at.toISOString())
      .run();
  }
  await db
    .prepare(
      `INSERT INTO ad_daily (kind, campaign_id, day, impressions, clicks) VALUES (?, ?, ?, 1, 0)
         ON CONFLICT(kind, campaign_id, day) DO UPDATE SET impressions = impressions + 1`,
    )
    .bind(input.kind, input.id, dayKey(at))
    .run();
  return countersFromDb(db, input.kind, input.id);
}

export async function recordClick(input: AdMetricEvent): Promise<AdCounter> {
  const at = input.at ?? new Date();
  const db = await cloudflareDb();
  if (!db) {
    return fileRecord({ kind: input.kind, id: input.id, type: "click", day: dayKey(at) });
  }
  await ensureSchema(db);
  await db
    .prepare("INSERT INTO ad_events (id, kind, campaign_id, day, type, created_at) VALUES (?, ?, ?, ?, 'click', ?)")
    .bind(newEventId(), input.kind, input.id, dayKey(at), at.toISOString())
    .run();
  await db
    .prepare(
      `INSERT INTO ad_daily (kind, campaign_id, day, impressions, clicks) VALUES (?, ?, ?, 0, 1)
         ON CONFLICT(kind, campaign_id, day) DO UPDATE SET clicks = clicks + 1`,
    )
    .bind(input.kind, input.id, dayKey(at))
    .run();
  return countersFromDb(db, input.kind, input.id);
}

export async function counters(kind: string, id: string): Promise<AdCounter> {
  const db = await cloudflareDb();
  if (!db) {
    return withFileLock(async () => ledgerCounter(await readFileLedger(), kind, id));
  }
  await ensureSchema(db);
  return countersFromDb(db, kind, id);
}

/** Batch read used by the fill chain before it picks an ad. */
export async function countersForMany(keys: { kind: string; id: string }[]): Promise<Map<string, AdCounter>> {
  const map = new Map<string, AdCounter>();
  if (keys.length === 0) return map;
  const db = await cloudflareDb();
  if (!db) {
    return withFileLock(async () => {
      const ledger = await readFileLedger();
      for (const key of keys) map.set(counterKey(key.kind, key.id), ledgerCounter(ledger, key.kind, key.id));
      return map;
    });
  }
  await ensureSchema(db);
  for (const key of keys) {
    // D1 is one SQLite instance; sequential reads keep the query count low and the
    // pool only holds the campaigns competing for a single surface.
    map.set(counterKey(key.kind, key.id), await countersFromDb(db, key.kind, key.id));
  }
  return map;
}

/** Which store is live, surfaced in the smoke test. */
export async function adMetricsBackend(): Promise<"d1" | "file"> {
  return (await cloudflareDb()) ? "d1" : "file";
}
