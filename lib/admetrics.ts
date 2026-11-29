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
import {
  d1Counters,
  d1CountersForMany,
  d1RecordClick,
  d1RecordImpression,
  type D1Like,
} from "./admetrics-d1";

/**
 * Ad measurement store.
 *
 * Impressions and clicks are written per campaign and per day; the totals are the
 * sum of those rows. The production store is **Cloudflare D1** (binding `DB`, the
 * database the Sites project provisions). The SQL lives in `lib/admetrics-d1.ts`
 * so the same statements can be run by a local D1 or by a SQLite engine in tests.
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
export type { D1Like } from "./admetrics-d1";
export { EMPTY_COUNTER, counterKey, dayKey } from "./adaccounting";

let cachedDb: D1Like | null | undefined;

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
    const result = applyAdEvent(ledger, { ...input, eventId: `aev_${Date.now().toString(36)}` });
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
  return d1RecordImpression(db, {
    kind: input.kind,
    id: input.id,
    day: dayKey(at),
    at: at.toISOString(),
    dedupeKey: input.dedupeKey,
  });
}

export async function recordClick(input: AdMetricEvent): Promise<AdCounter> {
  const at = input.at ?? new Date();
  const db = await cloudflareDb();
  if (!db) {
    return fileRecord({ kind: input.kind, id: input.id, type: "click", day: dayKey(at) });
  }
  return d1RecordClick(db, { kind: input.kind, id: input.id, day: dayKey(at), at: at.toISOString() });
}

export async function counters(kind: string, id: string): Promise<AdCounter> {
  const db = await cloudflareDb();
  if (!db) {
    return withFileLock(async () => ledgerCounter(await readFileLedger(), kind, id));
  }
  return d1Counters(db, kind, id);
}

/** Batch read used by the fill chain before it picks an ad. */
export async function countersForMany(keys: { kind: string; id: string }[]): Promise<Map<string, AdCounter>> {
  if (keys.length === 0) return new Map();
  const db = await cloudflareDb();
  if (!db) {
    return withFileLock(async () => {
      const ledger = await readFileLedger();
      const map = new Map<string, AdCounter>();
      for (const key of keys) map.set(counterKey(key.kind, key.id), ledgerCounter(ledger, key.kind, key.id));
      return map;
    });
  }
  return d1CountersForMany(db, keys);
}

/** Which store is live, surfaced in the smoke test. */
export async function adMetricsBackend(): Promise<"d1" | "file"> {
  return (await cloudflareDb()) ? "d1" : "file";
}
