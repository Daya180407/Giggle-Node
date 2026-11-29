import test from "node:test";
import assert from "node:assert/strict";
import {
  AD_SURFACES,
  checkEligibility,
  isAdSurfaceKey,
  overlayDelivered,
  pacingAllowance,
  rotationFor,
  selectAd,
  surfaceDiagnostics,
  type AdInventory,
} from "../lib/adserve";
import { applyAdEvent, emptyLedger, ledgerCounter, pruneLedger } from "../lib/adaccounting";

const NOW = new Date("2026-11-25T12:00:00Z");

function inventory(patch: Partial<AdInventory> = {}): AdInventory {
  return {
    kind: "chat",
    id: "cad_1",
    label: "Acme",
    weight: 1,
    budget: 10_000,
    delivered: 0,
    startsAt: "2026-11-19",
    until: "2026-11-29",
    createdAt: "2026-11-19T00:00:00.000Z",
    active: true,
    cancelledAt: null,
    listKeys: [],
    headline: "Try Acme",
    body: "A sponsored pick.",
    cta: "Visit",
    url: "https://example.com",
    ...patch,
  };
}

/* ------------------------------- surfaces -------------------------------- */

test("surfaces declare which inventory they may serve", () => {
  assert.deepEqual(AD_SURFACES["ai-sidebar"].kinds, ["placement"]);
  assert.deepEqual(AD_SURFACES["home-top"].kinds, ["placement", "chat"]);
  assert.equal(isAdSurfaceKey("community-inline"), true);
  assert.equal(isAdSurfaceKey("nope"), false);
});

/* ------------------------------ eligibility ------------------------------ */

test("a live campaign inside its dates and budget is eligible", () => {
  const result = checkEligibility(inventory({ delivered: 100 }), NOW);
  assert.equal(result.ok, true);
  assert.equal(result.reason, "eligible");
});

test("status gates run before budget and pacing", () => {
  assert.equal(checkEligibility(inventory({ active: false }), NOW).reason, "paused");
  // A cancelled campaign is refused even if it is still marked active.
  assert.equal(checkEligibility(inventory({ cancelledAt: "2026-11-24T00:00:00.000Z" }), NOW).reason, "cancelled");
});

test("date gates refuse a campaign before its start and after its end", () => {
  assert.equal(checkEligibility(inventory({ startsAt: "2026-11-27" }), NOW).reason, "scheduled");
  assert.equal(checkEligibility(inventory({ until: "2026-11-24" }), NOW).reason, "expired");
});

test("an exhausted budget is refused even when the campaign is live", () => {
  assert.equal(checkEligibility(inventory({ delivered: 10_000 }), NOW).reason, "budget");
  assert.equal(checkEligibility(inventory({ delivered: 12_000 }), NOW).reason, "budget");
});

test("day-priced placements have no view budget and are never throttled", () => {
  const placement = inventory({ kind: "placement", budget: Number.POSITIVE_INFINITY, delivered: 900_000 });
  const result = checkEligibility(placement, NOW);
  assert.equal(result.ok, true);
  assert.equal(result.allowance, Number.POSITIVE_INFINITY);
});

/* -------------------------------- pacing --------------------------------- */

test("pacing allowance follows the schedule with a small head start", () => {
  const campaign = inventory();
  const allowance = pacingAllowance(campaign, NOW);
  // Six and a half of eleven days elapsed, plus the 15% head start.
  assert.ok(allowance > 5_000, `allowance should be past half the budget, got ${allowance}`);
  assert.ok(allowance < 10_000, `allowance should still leave room, got ${allowance}`);
});

test("a campaign that runs ahead of schedule is throttled, not served faster", () => {
  const allowance = pacingAllowance(inventory(), NOW);
  const ahead = inventory({ delivered: allowance + 1 });
  assert.equal(checkEligibility(ahead, NOW).reason, "pacing");

  const onPace = inventory({ delivered: allowance - 1 });
  assert.equal(checkEligibility(onPace, NOW).ok, true);
});

test("a brand-new campaign can serve a little, then waits for the schedule", () => {
  const fresh = inventory({ startsAt: null, until: null, createdAt: NOW.toISOString(), delivered: 0 });
  const allowance = pacingAllowance(fresh, NOW);
  // The 15% head start of 10,000 plus the half day already elapsed.
  assert.ok(allowance >= 1_500 && allowance <= 1_700, `unexpected day-zero allowance ${allowance}`);
  assert.equal(checkEligibility(inventory({ ...fresh, delivered: 1_000 }), NOW).ok, true);
  assert.equal(checkEligibility(inventory({ ...fresh, delivered: allowance + 1 }), NOW).reason, "pacing");
});

/* ------------------------------- selection ------------------------------- */

test("rotation puts the least-delivered campaign first", () => {
  const heavy = inventory({ id: "cad_heavy", delivered: 5_000 });
  const light = inventory({ id: "cad_light", delivered: 1_000 });
  const rotation = rotationFor([heavy, light], NOW, 2);
  assert.equal(rotation[0].id, "cad_light");
  assert.equal(rotation[1].id, "cad_heavy");
});

test("weight repeats a campaign inside the rotation", () => {
  const priority = inventory({ id: "cad_priority", weight: 3 });
  const normal = inventory({ id: "cad_normal", weight: 1, createdAt: "2026-11-18T00:00:00.000Z" });
  const rotation = rotationFor([normal, priority], NOW, 4);
  const priorityTurns = rotation.filter((item) => item.id === "cad_priority").length;
  assert.equal(priorityTurns, 3);
  assert.equal(rotation.filter((item) => item.id === "cad_normal").length, 1);
});

test("throttled and exhausted campaigns never enter the rotation", () => {
  const allowance = pacingAllowance(inventory(), NOW);
  const pool = [
    inventory({ id: "cad_ok", delivered: 100 }),
    inventory({ id: "cad_pacing", delivered: allowance + 500 }),
    inventory({ id: "cad_done", delivered: 10_000 }),
  ];
  const rotation = rotationFor(pool, NOW, 5);
  assert.deepEqual(
    Array.from(new Set(rotation.map((item) => item.id))),
    ["cad_ok"],
  );
});

test("selectAd rotates deterministically through the cycle", () => {
  const a = inventory({ id: "cad_a" });
  const b = inventory({ id: "cad_b", createdAt: "2026-11-18T00:00:00.000Z" });
  const first = selectAd([a, b], NOW, 0);
  const second = selectAd([a, b], NOW, 1);
  assert.ok(first && second);
  assert.notEqual(first.id, second.id);
  assert.equal(selectAd([], NOW, 0), null);
  assert.equal(selectAd([inventory({ active: false })], NOW, 0), null);
});

test("recorded totals override a stale document counter but never reduce it", () => {
  const stale = inventory({ id: "cad_stale", delivered: 0 });
  const ahead = inventory({ id: "cad_ahead", delivered: 500 });
  const totals = new Map([
    ["chat:cad_stale", { impressions: 250 }],
    ["chat:cad_ahead", { impressions: 100 }],
  ]);
  const pool = overlayDelivered([stale, ahead], totals);
  assert.equal(pool[0].delivered, 250);
  assert.equal(pool[1].delivered, 500);
  // Untouched inventory keeps its own value.
  assert.equal(overlayDelivered([inventory({ id: "cad_other", delivered: 7 })], totals)[0].delivered, 7);
});

test("diagnostics explain why a surface is empty", () => {
  const reasons = surfaceDiagnostics(
    [inventory({ id: "a" }), inventory({ id: "b", active: false }), inventory({ id: "c", delivered: 10_000 })],
    NOW,
  );
  assert.equal(reasons.eligible, 1);
  assert.equal(reasons.paused, 1);
  assert.equal(reasons.budget, 1);
});

/* ------------------------------ accounting ------------------------------- */

test("impressions accumulate per campaign and per day", () => {
  let ledger = emptyLedger();
  const first = applyAdEvent(ledger, { kind: "chat", id: "cad_1", day: "2026-11-25", type: "impression" });
  ledger = first.ledger;
  const second = applyAdEvent(ledger, { kind: "chat", id: "cad_1", day: "2026-11-25", type: "impression" });
  ledger = second.ledger;
  const otherDay = applyAdEvent(ledger, { kind: "chat", id: "cad_1", day: "2026-11-26", type: "impression" });

  assert.equal(first.counter.impressions, 1);
  assert.equal(second.counter.impressions, 2);
  assert.equal(otherDay.counter.impressions, 3);
  assert.equal(otherDay.ledger.daily["chat:cad_1:2026-11-25"].impressions, 2);
  assert.equal(otherDay.ledger.daily["chat:cad_1:2026-11-26"].impressions, 1);
  assert.equal(ledgerCounter(otherDay.ledger, "chat", "cad_1").impressions, 3);
});

test("a repeated dedupe key is not counted twice", () => {
  const first = applyAdEvent(emptyLedger(), {
    kind: "chat",
    id: "cad_1",
    day: "2026-11-25",
    type: "impression",
    dedupeKey: "imp_home-top_chat_cad_1_800000",
  });
  assert.equal(first.counted, true);
  assert.equal(first.counter.impressions, 1);

  const duplicate = applyAdEvent(first.ledger, {
    kind: "chat",
    id: "cad_1",
    day: "2026-11-25",
    type: "impression",
    dedupeKey: "imp_home-top_chat_cad_1_800000",
  });
  assert.equal(duplicate.counted, false);
  assert.equal(duplicate.counter.impressions, 1);
  assert.equal(duplicate.ledger.daily["chat:cad_1:2026-11-25"].impressions, 1);
});

test("a click increments clicks without touching impressions", () => {
  const impression = applyAdEvent(emptyLedger(), { kind: "placement", id: "sp_1", day: "2026-11-25", type: "impression" });
  const click = applyAdEvent(impression.ledger, { kind: "placement", id: "sp_1", day: "2026-11-25", type: "click" });
  assert.equal(click.counter.impressions, 1);
  assert.equal(click.counter.clicks, 1);
  assert.equal(ledgerCounter(click.ledger, "placement", "sp_1").clicks, 1);
});

test("the dedupe map is bounded", () => {
  let ledger = emptyLedger();
  for (let index = 0; index < 12; index += 1) {
    ledger = applyAdEvent(ledger, {
      kind: "chat",
      id: "cad_1",
      day: "2026-11-25",
      type: "impression",
      dedupeKey: `key_${index}`,
    }).ledger;
  }
  const pruned = pruneLedger(ledger, 5);
  assert.equal(Object.keys(pruned.events).length, 5);
  assert.deepEqual(Object.keys(pruned.events), ["key_7", "key_8", "key_9", "key_10", "key_11"]);
  // Pruning never drops the counters.
  assert.equal(ledgerCounter(pruned, "chat", "cad_1").impressions, 12);
});
