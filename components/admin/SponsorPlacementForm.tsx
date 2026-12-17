"use client";

import { useState } from "react";
import { addSponsorPlacementAction } from "@/app/actions";
import { formatConvertedMoney } from "@/lib/currency";
import { appListLabel, money, SPONSOR_SLOTS, sponsorSlotsFor } from "@/lib/sponsors";
import type { SponsorSlotKey } from "@/lib/types";

/**
 * Admin form for a paid placement. The target select carries both kinds, and
 * the list options switch with it so an AI can never be booked into the app
 * list (or the other way round).
 */
export default function SponsorPlacementForm({
  ais,
  apps,
  categories,
  prices,
  currency,
  rate,
}: {
  ais: { id: string; name: string; categoryName: string }[];
  apps: { slug: string; name: string; kind: "mobile" | "desktop" }[];
  categories: { slug: string; name: string }[];
  prices: Record<SponsorSlotKey, number>;
  currency: string;
  /** rupees per US dollar, for the converted public price */
  rate: number;
}) {
  const safeRate = Math.max(1, rate);
  const toUsd = (value: number) => Math.round((value / safeRate) * 100) / 100;
  const [targetType, setTargetType] = useState<"ai" | "app">("ai");
  const [listKey, setListKey] = useState("all");
  const [target, setTarget] = useState(ais[0] ? `ai:${ais[0].id}` : "");
  const [slot, setSlot] = useState<SponsorSlotKey>("list5");
  const [amount, setAmount] = useState(toUsd(prices.list5 ?? 0));
  const [device, setDevice] = useState<"all" | "mobile" | "desktop">("all");

  const appKind = listKey === "desktop" ? "desktop" : "mobile";
  const targets =
    targetType === "ai"
      ? ais.map((ai) => ({ value: `ai:${ai.id}`, label: `${ai.name} · ${ai.categoryName}` }))
      : apps.filter((app) => app.kind === appKind).map((app) => ({ value: `app:${app.slug}`, label: app.name }));
  // The trending card only exists in the trending grid; app lists use the list slots.
  const slotChoices = sponsorSlotsFor(targetType, listKey);
  const selectedSlot = slotChoices.find((row) => row.key === slot) ?? slotChoices[0];
  const listLabel =
    targetType === "ai"
      ? listKey === "trending"
        ? "Trending AI tools this week"
        : listKey === "all"
          ? "All AI leaderboard"
          : `${categories.find((row) => row.slug === listKey)?.name ?? listKey} AI ranking`
      : appListLabel(listKey);

  function switchType(next: "ai" | "app") {
    setTargetType(next);
    if (next === "ai") {
      setListKey("all");
      setTarget(ais[0] ? `ai:${ais[0].id}` : "");
    } else {
      setListKey("mobile");
      if (slot === "top3" || slot === "trending") setSlot("list5");
      const first = apps.find((app) => app.kind === "mobile");
      setTarget(first ? `app:${first.slug}` : "");
    }
  }

  function switchList(next: string) {
    setListKey(next);
    if (next === "trending") {
      setSlot("trending");
      setAmount(toUsd(prices.trending ?? 0));
    } else if (slot === "trending") {
      setSlot("list5");
      setAmount(toUsd(prices.list5 ?? 0));
    }
    if (targetType === "app") {
      const first = apps.find((app) => app.kind === (next === "desktop" ? "desktop" : "mobile"));
      setTarget(first ? `app:${first.slug}` : "");
    }
  }

  function pickSlot(next: SponsorSlotKey) {
    setSlot(next);
    setAmount(toUsd(prices[next] ?? 0));
  }

  return (
    <form action={addSponsorPlacementAction} className="space-y-3">
      <input type="hidden" name="currency" value="USD" />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="sponsorTargetType">
            What is being promoted?
          </label>
          <select
            id="sponsorTargetType"
            value={targetType}
            onChange={(event) => switchType(event.target.value === "app" ? "app" : "ai")}
            className="field"
          >
            <option value="ai">AI tool</option>
            <option value="app">App / software</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="sponsorListKey">
            Show in this list
          </label>
          <select
            id="sponsorListKey"
            name="listKey"
            value={listKey}
            onChange={(event) => switchList(event.target.value)}
            className="field"
          >
            {targetType === "ai" ? (
              <>
                <option value="all">All AI leaderboard</option>
                <option value="trending">Trending this week (homepage)</option>
                {categories.map((category) => (
                  <option key={category.slug} value={category.slug}>
                    {category.name} AI ranking
                  </option>
                ))}
              </>
            ) : (
              <>
                <option value="mobile">Mobile apps list</option>
                <option value="desktop">PC software list</option>
              </>
            )}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="sponsorTarget">
            Listing
          </label>
          <select
            id="sponsorTarget"
            name="target"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            className="field"
          >
            {targets.map((row) => (
              <option key={row.value} value={row.value}>
                {row.label}
              </option>
            ))}
          </select>
          {targets.length === 0 ? (
            <p className="mt-1 text-[11px] text-rose-600">
              No {targetType === "app" ? "apps" : "AI tools"} in this type. Add the listing first, or pick another list.
            </p>
          ) : null}
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="sponsorSlot">
            Position
          </label>
          <select
            id="sponsorSlot"
            name="slot"
            value={slot}
            onChange={(event) => pickSlot(event.target.value as SponsorSlotKey)}
            className="field"
          >
            {slotChoices.map((row) => (
              <option key={row.key} value={row.key}>
                {row.label} · {money(prices[row.key] ?? 0, currency, rate)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">{selectedSlot.blurb}</p>
        </div>
        <div>
          <label className="label" htmlFor="sponsorAmount">
            Amount charged (USD)
          </label>
          <input
            id="sponsorAmount"
            name="amount"
            type="number"
            min={0}
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(Number(event.target.value) || 0)}
            className="field"
          />
          <button
            type="button"
            onClick={() => setAmount(toUsd(prices[slot] ?? 0))}
            className="mt-1 text-[11px] font-semibold text-brand"
          >
            Use slot price ({money(prices[slot] ?? 0, currency, rate)})
          </button>
          <p className="mt-1 text-[10.5px] text-muted">
            Charged in USD · shows as {formatConvertedMoney(Math.round(amount * safeRate), "USD", rate)} on the public
            site
          </p>
        </div>
        <div>
          <label className="label" htmlFor="sponsorStart">
            Start date
          </label>
          <input
            id="sponsorStart"
            name="startsAt"
            type="date"
            defaultValue={new Date().toISOString().slice(0, 10)}
            className="field"
          />
          <p className="mt-1 text-[11px] text-muted">A future date schedules the card; today starts it now.</p>
        </div>
        <div>
          <label className="label" htmlFor="sponsorDays">
            Days booked
          </label>
          <input
            id="sponsorDays"
            name="days"
            type="number"
            min={1}
            defaultValue={30}
            className="field"
          />
          <p className="mt-1 text-[11px] text-muted">The placement hides itself automatically after these days.</p>
        </div>
        <div>
          <label className="label" htmlFor="sponsorDevice">
            Show on which screen?
          </label>
          <select
            id="sponsorDevice"
            name="device"
            value={device}
            onChange={(event) => setDevice(event.target.value === "mobile" ? "mobile" : event.target.value === "desktop" ? "desktop" : "all")}
            className="field"
          >
            <option value="all">Dono (Mobile + Desktop)</option>
            <option value="mobile">Mobile only</option>
            <option value="desktop">Desktop only</option>
          </select>
          <p className="mt-1 text-[10.5px] text-muted">Up to 3 bookings share one slot and rotate every few seconds.</p>
        </div>
        <div>
          <label className="label" htmlFor="sponsorPriceLock">
            Pricing lock
          </label>
          <p className="rounded-xl border border-line bg-slate-50/70 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
            This amount is saved with the booking. A later price change never touches existing bookings.
          </p>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="sponsorNote">
            Internal note
          </label>
          <input
            id="sponsorNote"
            name="note"
            maxLength={200}
            className="field"
            placeholder="Payment reference, invoice number, sales contact…"
          />
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11.5px] leading-relaxed text-amber-900">
        Will show <strong>after #{selectedSlot.position === 1 ? "1 (top-3 card)" : selectedSlot.position}</strong> in{" "}
        <strong>{listLabel}</strong>. The listing keeps its real rank and carries a Sponsored tag.
      </div>

      <button className="btn btn-primary !py-2 text-xs" disabled={!targets.length}>
        Add sponsored placement
      </button>
    </form>
  );
}
