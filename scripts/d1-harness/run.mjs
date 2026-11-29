import { spawn, spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import assert from "node:assert/strict";

/**
 * Live D1 proof for the ad measurement branch.
 *
 * It runs `wrangler dev` (workerd + a real D1 binding) against the harness Worker,
 * drives impressions/clicks through the production functions, restarts the server,
 * and reads the rows back with `wrangler d1 execute --local`. Everything persists
 * under `.wrangler/d1-harness`, which is wiped at the start of every run.
 */

const PORT = 8788;
const PERSIST = ".wrangler/d1-harness";
const DB_NAME = "gignode-ad-metrics-local";
const WRANGLER = "node_modules/wrangler/bin/wrangler.js";
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = "2026-11-29";
const AT = "2026-11-29T10:00:00.000Z";
const NOW = "2026-11-29T12:00:00.000Z";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let logs = [];

function startServer() {
  logs = [];
  const child = spawn(
    process.execPath,
    [
      WRANGLER,
      "dev",
      "-c",
      "scripts/d1-harness/wrangler.jsonc",
      "--port",
      String(PORT),
      "--ip",
      "127.0.0.1",
      "--local",
      "--persist-to",
      PERSIST,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
    },
  );
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  return child;
}

async function waitReady(timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return await response.json();
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Error(`harness did not become ready\n${logs.join("").slice(-4000)}`);
}

async function stopServer(child) {
  child.kill("SIGINT");
  await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(12_000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`${BASE}/health`);
      await sleep(250);
    } catch {
      return;
    }
  }
}

async function api(path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} -> ${response.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

function d1(sql) {
  const result = spawnSync(
    process.execPath,
    [
      WRANGLER,
      "d1",
      "execute",
      DB_NAME,
      "-c",
      "scripts/d1-harness/wrangler.jsonc",
      "--local",
      "--persist-to",
      PERSIST,
      "--command",
      sql,
      "--json",
    ],
    { encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
  );
  if (result.status !== 0) throw new Error(`wrangler d1 execute failed: ${result.stderr || result.stdout}`);
  const parsed = JSON.parse(result.stdout);
  const last = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  return last?.results ?? [];
}

function inventory(patch) {
  return {
    kind: "chat",
    id: "cad_paced",
    label: "Paced Co",
    weight: 1,
    budget: 1000,
    delivered: 0,
    startsAt: null,
    until: null,
    createdAt: "2026-11-29T00:00:00.000Z",
    active: true,
    cancelledAt: null,
    listKeys: [],
    headline: "Paced headline",
    body: "Harness copy.",
    cta: "Visit",
    url: "https://example.com/paced",
    ...patch,
  };
}

const POOL = [
  inventory(),
  inventory({ kind: "placement", id: "plc_side", label: "Side Co", budget: 1_000_000_000 }),
];

function log(step, value) {
  console.log(`${step}: ${JSON.stringify(value)}`);
}

async function main() {
  await rm(PERSIST, { recursive: true, force: true });

  /* ---------------------------- first instance ---------------------------- */
  let server = startServer();
  const health = await waitReady();
  log("health (schema created twice)", health);
  assert.equal(health.backend, "d1");
  assert.ok(health.tables.includes("ad_daily"), "ad_daily missing");
  assert.ok(health.tables.includes("ad_events"), "ad_events missing");

  const first = await api("/record", { kind: "chat", id: "cad_paced", day: DAY, at: AT, dedupeKey: "d1_proof_1" });
  log("impression #1", first);
  assert.equal(first.impressions, 1);

  const duplicate = await api("/record", { kind: "chat", id: "cad_paced", day: DAY, at: AT, dedupeKey: "d1_proof_1" });
  log("impression duplicate dedupe key", duplicate);
  assert.equal(duplicate.impressions, 1, "duplicate dedupe key must not count twice");

  const click = await api("/record", { type: "click", kind: "chat", id: "cad_paced", day: DAY, at: AT });
  log("click", click);
  assert.equal(click.impressions, 1);
  assert.equal(click.clicks, 1);

  const placement = await api("/record", { kind: "placement", id: "plc_side", day: DAY, at: AT });
  log("placement impression", placement);
  assert.equal(placement.impressions, 1);

  const selected = await api("/select", { inventory: POOL, now: NOW });
  log("select after first impression (D1 totals overlaid)", {
    picked: selected.ad?.id ?? null,
    delivered: selected.delivered,
    diagnostics: selected.diagnostics,
  });
  assert.ok(selected.ad, "an eligible campaign should still be served");
  assert.equal(selected.diagnostics.pacing, 0);

  const filled = await api("/record", {
    kind: "chat",
    id: "cad_paced",
    day: DAY,
    at: AT,
    dedupeKey: "d1_bulk",
    count: 200,
  });
  log("bulk impressions to exhaust the paced allowance", filled);
  assert.equal(filled.impressions, 201);

  const throttled = await api("/select", { inventory: POOL, now: NOW });
  log("select after pacing is exhausted", {
    picked: throttled.ad?.id ?? null,
    delivered: throttled.delivered,
    diagnostics: throttled.diagnostics,
  });
  assert.equal(throttled.diagnostics.pacing, 1, "paced campaign should be throttled");
  assert.equal(throttled.ad?.id, "plc_side", "selection should fall through to the placement");

  /* --------------------------- fresh instance ----------------------------- */
  await stopServer(server);
  server = startServer();
  const health2 = await waitReady();
  log("health after restart (schema re-run is a no-op)", health2);
  assert.equal(health2.backend, "d1");

  const countersAfterRestart = await api("/counters?kind=chat&id=cad_paced");
  log("counters read back after restart", countersAfterRestart);
  assert.equal(countersAfterRestart.impressions, 201);
  assert.equal(countersAfterRestart.clicks, 1);

  const placementAfterRestart = await api("/counters?kind=placement&id=plc_side");
  log("placement counters after restart", placementAfterRestart);
  assert.equal(placementAfterRestart.impressions, 1);

  const throttledAgain = await api("/select", { inventory: POOL, now: NOW });
  log("select after restart still throttled", {
    picked: throttledAgain.ad?.id ?? null,
    diagnostics: throttledAgain.diagnostics,
  });
  assert.equal(throttledAgain.diagnostics.pacing, 1);
  assert.equal(throttledAgain.ad?.id, "plc_side");

  const rows = d1("SELECT kind, campaign_id, day, impressions, clicks FROM ad_daily ORDER BY kind, campaign_id");
  log("direct D1 rows (wrangler d1 execute)", rows);
  const totals = d1("SELECT kind, campaign_id, SUM(impressions) AS impressions, SUM(clicks) AS clicks FROM ad_daily GROUP BY kind, campaign_id ORDER BY kind, campaign_id");
  log("direct D1 totals", totals);

  await stopServer(server);
  console.log("D1 proof complete: schema idempotent, dedupe rejected, click counted, counters survived restart, pacing used persisted totals.");
}

main().catch((error) => {
  console.error("D1 proof failed:", error?.stack ?? error);
  process.exit(1);
});
