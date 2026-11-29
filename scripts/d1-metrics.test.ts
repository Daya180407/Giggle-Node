import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  adSchemaTables,
  d1Counters,
  d1CountersForMany,
  d1RecordClick,
  d1RecordImpression,
  ensureAdSchema,
  type D1Like,
} from "../lib/admetrics-d1";
import { checkEligibility, overlayDelivered, selectAd, type AdInventory } from "../lib/adserve";

/**
 * The D1 branch, executed against a real SQLite engine.
 *
 * D1 is SQLite: `node:sqlite` runs the same `CREATE TABLE IF NOT EXISTS`,
 * `INSERT OR IGNORE`, `ON CONFLICT ... DO UPDATE` and `SUM()` statements the
 * Worker runs, and returns `changes` the same way, so a dialect or parameter bug
 * fails here instead of only in production. The live Miniflare/workerd proof is
 * `npm run test:d1:live`.
 */

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  all(...params: unknown[]): Record<string, unknown>[];
};
type SqliteDb = { prepare(sql: string): SqliteStatement; close(): void };

const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDb };

/** A D1-shaped binding over SQLite, including the `meta.changes` the store reads. */
function sqliteBinding(db: SqliteDb): D1Like {
  return {
    prepare(sql: string) {
      const values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values.push(...next);
          return statement;
        },
        async run() {
          const info = db.prepare(sql).run(...values);
          return { meta: { changes: Number(info.changes) } };
        },
        async all<T = Record<string, unknown>>() {
          // node:sqlite returns null-prototype rows; D1 returns plain objects.
          return { results: db.prepare(sql).all(...values).map((row) => ({ ...row })) as T[] };
        },
      };
      return statement;
    },
  };
}

function memoryBinding(): D1Like {
  return sqliteBinding(new DatabaseSync(":memory:"));
}

function inventory(patch: Partial<AdInventory> = {}): AdInventory {
  return {
    kind: "chat",
    id: "cad_d1",
    label: "D1 Co",
    weight: 1,
    budget: 1_000,
    delivered: 0,
    startsAt: null,
    until: null,
    createdAt: "2026-11-29T00:00:00.000Z",
    active: true,
    cancelledAt: null,
    listKeys: [],
    headline: "D1 headline",
    body: "D1 body",
    cta: "Visit",
    url: "https://example.com/d1",
    ...patch,
  };
}

const DAY = "2026-11-29";
const AT = "2026-11-29T10:00:00.000Z";

test("the schema creates both tables and re-runs without error", async () => {
  const db = memoryBinding();
  await ensureAdSchema(db);
  await ensureAdSchema(db);
  const tables = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all<{ name: string }>();
  assert.deepEqual((tables.results ?? []).map((row) => row.name), adSchemaTables());
});

test("an impression increments the campaign counter in D1", async () => {
  const db = memoryBinding();
  const first = await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: DAY, at: AT });
  const second = await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: DAY, at: AT });
  assert.equal(first.impressions, 1);
  assert.equal(second.impressions, 2);
  assert.equal((await d1Counters(db, "chat", "cad_d1")).impressions, 2);
});

test("a duplicate dedupe key is rejected by the primary key, not counted twice", async () => {
  const db = memoryBinding();
  const first = await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: DAY, at: AT, dedupeKey: "k1" });
  const duplicate = await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: DAY, at: AT, dedupeKey: "k1" });
  const other = await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: DAY, at: AT, dedupeKey: "k2" });

  assert.equal(first.impressions, 1);
  assert.equal(duplicate.impressions, 1);
  assert.equal(other.impressions, 2);
  const events = await db.prepare("SELECT count(*) AS n FROM ad_events").all<{ n: number }>();
  assert.equal(events.results?.[0].n, 2);
});

test("clicks increment independently of impressions", async () => {
  const db = memoryBinding();
  await d1RecordImpression(db, { kind: "placement", id: "plc_d1", day: DAY, at: AT });
  const afterClick = await d1RecordClick(db, { kind: "placement", id: "plc_d1", day: DAY, at: AT });
  assert.equal(afterClick.impressions, 1);
  assert.equal(afterClick.clicks, 1);
  const rows = await db
    .prepare("SELECT type, count(*) AS n FROM ad_events GROUP BY type ORDER BY type")
    .all<{ type: string; n: number }>();
  assert.deepEqual(rows.results, [
    { type: "click", n: 1 },
    { type: "impression", n: 1 },
  ]);
});

test("counters sum daily rows and stay separate per campaign", async () => {
  const db = memoryBinding();
  await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: "2026-11-28", at: "2026-11-28T09:00:00.000Z" });
  await d1RecordImpression(db, { kind: "chat", id: "cad_d1", day: "2026-11-29", at: AT });
  await d1RecordImpression(db, { kind: "placement", id: "plc_d1", day: DAY, at: AT });

  assert.deepEqual(await d1Counters(db, "chat", "cad_d1"), { impressions: 2, clicks: 0 });
  assert.deepEqual(await d1Counters(db, "placement", "plc_d1"), { impressions: 1, clicks: 0 });

  const many = await d1CountersForMany(db, [
    { kind: "chat", id: "cad_d1" },
    { kind: "placement", id: "plc_d1" },
    { kind: "chat", id: "missing" },
  ]);
  assert.equal(many.get("chat:cad_d1")?.impressions, 2);
  assert.equal(many.get("placement:plc_d1")?.impressions, 1);
  assert.deepEqual(many.get("chat:missing"), { impressions: 0, clicks: 0 });
});

test("counters are read back from a brand-new engine over the same database file", async () => {
  const file = join(tmpdir(), `gn-d1-${process.pid}-${Date.now()}.sqlite`);
  try {
    const first = sqliteBinding(new DatabaseSync(file));
    await d1RecordImpression(first, { kind: "chat", id: "cad_d1", day: DAY, at: AT, dedupeKey: "persist_1" });
    await d1RecordImpression(first, { kind: "chat", id: "cad_d1", day: DAY, at: AT, dedupeKey: "persist_2" });
    await d1RecordClick(first, { kind: "chat", id: "cad_d1", day: DAY, at: AT });

    // A new binding is a new connection: nothing survives here but the file.
    const second = sqliteBinding(new DatabaseSync(file));
    assert.deepEqual(await d1Counters(second, "chat", "cad_d1"), { impressions: 2, clicks: 1 });
    // The dedupe key written by the first connection is still enforced.
    const duplicate = await d1RecordImpression(second, {
      kind: "chat",
      id: "cad_d1",
      day: DAY,
      at: AT,
      dedupeKey: "persist_1",
    });
    assert.equal(duplicate.impressions, 2);
  } finally {
    rmSync(file, { force: true });
  }
});

/**
 * The same sequence the app's view beacon sends: two hits with one dedupe key, a
 * click, then a burst of views. With a single campaign on the surface the paced
 * burst must leave nothing to serve.
 */
test("the view-beacon sequence drops a campaign that exhausted its paced allowance", async () => {
  const db = memoryBinding();
  const now = new Date("2026-11-29T12:00:00.000Z");
  const campaign = inventory({ createdAt: "2026-11-29T00:00:00.000Z", budget: 1_000 });
  const view = (dedupeKey: string) =>
    d1RecordImpression(db, { kind: "chat", id: campaign.id, day: DAY, at: AT, dedupeKey });

  await view("k1");
  const duplicate = await view("k1");
  assert.equal(duplicate.impressions, 1);

  const afterClick = await d1RecordClick(db, { kind: "chat", id: campaign.id, day: DAY, at: AT });
  assert.deepEqual(afterClick, { impressions: 1, clicks: 1 });

  for (let index = 0; index < 200; index += 1) await view(`burst_${index}`);

  const totals = await d1CountersForMany(db, [{ kind: campaign.kind, id: campaign.id }]);
  const pool = overlayDelivered([campaign], totals);
  assert.equal(pool[0].delivered, 201);
  assert.equal(checkEligibility(pool[0], now).reason, "pacing");
  assert.equal(selectAd(pool, now, 0), null, "nothing should be left to serve");
});

test("pacing reads persisted totals and throttles the campaign out of selection", async () => {
  const db = memoryBinding();
  const now = new Date("2026-11-29T12:00:00.000Z");
  const paced = inventory({ createdAt: "2026-11-29T00:00:00.000Z" });

  const before = overlayDelivered([paced], await d1CountersForMany(db, [{ kind: paced.kind, id: paced.id }]));
  assert.equal(checkEligibility(before[0], now).ok, true);

  // 201 impressions recorded in D1 is well past the day-zero allowance (~150).
  await d1RecordImpression(db, { kind: "chat", id: paced.id, day: DAY, at: AT });
  for (let index = 0; index < 200; index += 1) {
    await d1RecordImpression(db, { kind: "chat", id: paced.id, day: DAY, at: AT, dedupeKey: `bulk_${index}` });
  }

  const totals = await d1CountersForMany(db, [{ kind: paced.kind, id: paced.id }]);
  const pool = overlayDelivered([paced, inventory({ kind: "placement", id: "plc_side", budget: 1_000_000_000 })], totals);
  assert.equal(pool[0].delivered, 201);
  assert.equal(checkEligibility(pool[0], now).reason, "pacing");
  assert.equal(selectAd(pool, now, 0)?.id, "plc_side");
});
