import {
  adSchemaTables,
  d1Counters,
  d1RecordClick,
  d1RecordImpression,
  ensureAdSchema,
  type D1Like,
} from "../../lib/admetrics-d1";
import { overlayDelivered, selectAd, surfaceDiagnostics, type AdInventory } from "../../lib/adserve";

/**
 * Local D1 harness: the production measurement functions, running inside workerd
 * with a genuine `DB` binding. It exists so the D1 branch can be executed and
 * inspected locally; the app itself never loads this file.
 *
 * Routes (all JSON):
 * - `GET  /health`   creates the schema (twice, to prove idempotency) and lists tables
 * - `POST /record`   impression or click through `d1RecordImpression` / `d1RecordClick`
 * - `GET  /counters` reads one campaign's totals back from D1
 * - `POST /select`   overlays D1 totals on a pool and runs the real selector
 */

type Env = { DB: D1Like };

type RecordBody = {
  type?: "impression" | "click";
  kind: string;
  id: string;
  day?: string;
  at?: string;
  dedupeKey?: string;
  /** repeat the write N times (each with its own key) to fill a pacing bucket */
  count?: number;
};

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      await ensureAdSchema(env.DB);
      await ensureAdSchema(env.DB);
      const tables = await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      ).all<{ name: string }>();
      return json({
        ok: true,
        backend: "d1",
        tables: (tables.results ?? []).map((row) => row.name),
        expected: adSchemaTables(),
      });
    }

    if (url.pathname === "/record" && request.method === "POST") {
      const body = (await request.json()) as RecordBody;
      if (!body.kind || !body.id) return json({ ok: false, error: "kind and id are required" }, 400);
      const day = body.day ?? new Date().toISOString().slice(0, 10);
      const at = body.at ?? new Date().toISOString();
      const count = Math.max(1, Math.min(1000, Math.trunc(Number(body.count) || 1)));
      let counter = { impressions: 0, clicks: 0 };
      for (let index = 0; index < count; index += 1) {
        const dedupeKey = count > 1 ? `${body.dedupeKey ?? "bulk"}_${index}` : body.dedupeKey;
        counter =
          body.type === "click"
            ? await d1RecordClick(env.DB, { kind: body.kind, id: body.id, day, at })
            : await d1RecordImpression(env.DB, { kind: body.kind, id: body.id, day, at, dedupeKey });
      }
      return json(counter);
    }

    if (url.pathname === "/counters") {
      const kind = url.searchParams.get("kind") ?? "";
      const id = url.searchParams.get("id") ?? "";
      if (!kind || !id) return json({ ok: false, error: "kind and id are required" }, 400);
      return json(await d1Counters(env.DB, kind, id));
    }

    if (url.pathname === "/select" && request.method === "POST") {
      const body = (await request.json()) as { inventory: AdInventory[]; now?: string; slotIndex?: number };
      const totals = new Map<string, { impressions: number }>();
      for (const item of body.inventory ?? []) {
        totals.set(`${item.kind}:${item.id}`, await d1Counters(env.DB, item.kind, item.id));
      }
      const pool = overlayDelivered(body.inventory ?? [], totals);
      const now = body.now ? new Date(body.now) : new Date();
      return json({
        ad: selectAd(pool, now, body.slotIndex ?? 0),
        diagnostics: surfaceDiagnostics(pool, now),
        delivered: Array.from(totals.entries()),
      });
    }

    return json({ ok: false, error: "not found" }, 404);
  },
};

export default worker;
