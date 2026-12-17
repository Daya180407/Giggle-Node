"use client";

import { useState } from "react";
import { updateSponsorBookingAction } from "@/app/actions";
import { money, sponsorSlotsFor, type SlotAvailabilityMap } from "@/lib/sponsors";
import type { SponsorSlotKey } from "@/lib/types";

/**
 * Advertiser self-service editor. The private token in the URL is the identity;
 * the server re-validates the target, slot availability, dates and price, so a
 * wrong tool or position picked during checkout can be corrected here.
 */
export default function SponsorManageForm({
  token,
  kind,
  canEdit,
  ais,
  apps,
  categories,
  prices,
  categoryPrices,
  availability,
  currency,
  rate,
  chatCpm,
  chatClickRate = 0,
  minBudget = 500,
  initial,
}: {
  token: string;
  kind: "placement" | "chat";
  canEdit: boolean;
  ais: { id: string; name: string; categoryName: string }[];
  apps: { slug: string; name: string; kind: "mobile" | "desktop" }[];
  categories: { slug: string; name: string }[];
  prices: Record<SponsorSlotKey, number>;
  categoryPrices: Record<string, number>;
  availability: SlotAvailabilityMap;
  currency: string;
  rate: number;
  chatCpm: number;
  chatClickRate?: number;
  minBudget?: number;
  initial: {
    targetType: "ai" | "app";
    targetId: string;
    listKey: string;
    slot: SponsorSlotKey;
    startsAt: string;
    days: number;
    viewsPurchased: number;
    headline: string;
    body: string;
    ctaLabel: string;
    url: string;
    dayCap: number;
    paid: boolean;
    device?: "all" | "mobile" | "desktop";
    budget?: number;
  };
}) {
  const [targetType, setTargetType] = useState<"ai" | "app">(initial.targetType);
  const [listKey, setListKey] = useState(initial.listKey);
  const [target, setTarget] = useState(`${initial.targetType}:${initial.targetId}`);
  const [slot, setSlot] = useState<SponsorSlotKey>(initial.slot);
  const [startDate, setStartDate] = useState(initial.startsAt);
  const [budget, setBudget] = useState(Math.max(0, initial.budget ?? initial.viewsPurchased));
  const [device, setDevice] = useState<"all" | "mobile" | "desktop">(initial.device ?? "all");
  const [headline, setHeadline] = useState(initial.headline);
  const [body, setBody] = useState(initial.body);
  const [cta, setCta] = useState(initial.ctaLabel);
  const [dayCap, setDayCap] = useState(initial.dayCap);

  const appKind = listKey === "desktop" ? "desktop" : "mobile";
  const targets =
    targetType === "ai"
      ? ais.map((ai) => ({ value: `ai:${ai.id}`, label: `${ai.name} · ${ai.categoryName}` }))
      : apps.filter((app) => app.kind === appKind).map((app) => ({ value: `app:${app.slug}`, label: app.name }));
  const slotChoices = sponsorSlotsFor(targetType, listKey);
  const booked = (key: SponsorSlotKey) => availability[`${listKey}:${key}`]?.booked ?? false;
  const bookedUntil = (key: SponsorSlotKey) => availability[`${listKey}:${key}`]?.until ?? null;
  const quoteFor = (key: SponsorSlotKey) =>
    key === "top3" && targetType === "ai" && listKey !== "all" && listKey !== "trending"
      ? (categoryPrices[listKey] ?? prices.top3 ?? 0)
      : (prices[key] ?? 0);
  const estimate = Math.max(0, Math.round(budget));
  const estimatedViews = chatCpm > 0 ? Math.floor((Math.max(0, budget) / chatCpm) * 1000) : 0;

  function firstFree(nextList: string, choices = sponsorSlotsFor(targetType, nextList)) {
    return choices.find((row) => !(availability[`${nextList}:${row.key}`]?.booked ?? false))?.key ?? choices[0]?.key ?? "list5";
  }

  function switchType(next: "ai" | "app") {
    setTargetType(next);
    if (next === "ai") {
      setListKey("all");
      setTarget(ais[0] ? `ai:${ais[0].id}` : "");
      setSlot(firstFree("all", sponsorSlotsFor("ai", "all")));
    } else {
      setListKey("mobile");
      setSlot(firstFree("mobile", sponsorSlotsFor("app", "mobile")));
      const first = apps.find((app) => app.kind === "mobile");
      setTarget(first ? `app:${first.slug}` : "");
    }
  }

  function switchList(next: string) {
    setListKey(next);
    const choices = sponsorSlotsFor(targetType, next);
    if (booked(slot) || !choices.some((row) => row.key === slot)) setSlot(firstFree(next, choices));
    if (targetType === "app") {
      const first = apps.find((app) => app.kind === (next === "desktop" ? "desktop" : "mobile"));
      setTarget(first ? `app:${first.slug}` : "");
    }
  }

  if (!canEdit) {
    return (
      <div className="card p-4 text-sm leading-relaxed text-slate-600">
        This campaign has finished or expired, so it can no longer be edited. The delivery numbers below stay available.
      </div>
    );
  }

  return (
    <form action={updateSponsorBookingAction} className="card space-y-3 p-4">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="currency" value={currency} />
      <div>
        <h2 className="display text-base text-ink">Change the selection</h2>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
          Picked the wrong tool or position? Fix it here before the campaign goes live. Availability and price are
          checked again on save; a paid booking keeps the amount it was charged.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="manageTargetType">
            What are you promoting?
          </label>
          <select
            id="manageTargetType"
            value={targetType}
            onChange={(event) => switchType(event.target.value === "app" ? "app" : "ai")}
            className="field"
          >
            <option value="ai">An AI tool</option>
            <option value="app">An app or software</option>
          </select>
        </div>
        {kind === "placement" ? (
          <div>
            <label className="label" htmlFor="manageListKey">
              Where should it appear?
            </label>
            <select
              id="manageListKey"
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
        ) : (
          <div>
            <label className="label" htmlFor="manageStart">
              Start date
            </label>
            <input
              id="manageStart"
              name="startsAt"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              className="field"
            />
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="label" htmlFor="manageTarget">
            Which listing?
          </label>
          <select
            id="manageTarget"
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
        </div>
        <div>
          <label className="label" htmlFor="manageDevice">
            Show on which screen?
          </label>
          <select
            id="manageDevice"
            name="device"
            value={device}
            onChange={(event) => setDevice(event.target.value === "mobile" ? "mobile" : event.target.value === "desktop" ? "desktop" : "all")}
            className="field"
          >
            <option value="all">Dono (Mobile + Desktop)</option>
            <option value="mobile">Mobile only</option>
            <option value="desktop">Desktop only</option>
          </select>
        </div>
      </div>

      {kind === "placement" ? (
        <div className="space-y-2">
          <span className="label">Position</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {slotChoices.map((row) => {
              const isBooked = booked(row.key);
              const active = row.key === slot;
              return (
                <label
                  key={row.key}
                  className={`flex cursor-pointer items-start justify-between gap-2 rounded-xl border px-3 py-2 ${
                    isBooked
                      ? "cursor-not-allowed border-slate-200 bg-slate-100/70 opacity-80"
                      : active
                        ? "border-brand bg-brand-soft"
                        : "border-line bg-white"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-[12px] font-bold text-ink">{row.short}</span>
                    {isBooked ? (
                      <span className="mt-0.5 block text-[10px] font-semibold text-amber-700">
                        Booked {bookedUntil(row.key) ? `till ${bookedUntil(row.key)}` : "· open-ended"}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-[11.5px] font-bold text-ink">≈ {money(quoteFor(row.key), currency, rate)}</span>
                  <input
                    type="radio"
                    name="slot"
                    value={row.key}
                    checked={active && !isBooked}
                    disabled={isBooked}
                    onChange={() => setSlot(row.key)}
                    className="sr-only"
                  />
                </label>
              );
            })}
          </div>
          <div>
            <label className="label" htmlFor="manageStartPlacement">
              Start date
            </label>
            <input
              id="manageStartPlacement"
              name="startsAt"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              className="field sm:w-52"
            />
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="manageHeadline">
              Headline
            </label>
            <input
              id="manageHeadline"
              name="headline"
              required
              minLength={4}
              maxLength={80}
              value={headline}
              onChange={(event) => setHeadline(event.target.value)}
              className="field"
            />
          </div>
          <div>
            <label className="label" htmlFor="manageCta">
              Button label
            </label>
            <input
              id="manageCta"
              name="ctaLabel"
              maxLength={24}
              value={cta}
              onChange={(event) => setCta(event.target.value)}
              className="field"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="manageBody">
              One-line description
            </label>
            <input
              id="manageBody"
              name="body"
              required
              minLength={4}
              maxLength={160}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              className="field"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="manageUrl">
              Destination URL
            </label>
            <input id="manageUrl" name="url" defaultValue={initial.url} className="field" placeholder="https://…" />
          </div>
          <div>
            <label className="label" htmlFor="manageBudget">
              Budget (₹)
            </label>
            <input
              id="manageBudget"
              name="budget"
              type="number"
              min={minBudget}
              max={100000000}
              step={1}
              value={budget}
              onChange={(event) => setBudget(Number(event.target.value) || 0)}
              className="field"
              disabled={initial.paid}
            />
            <p className="mt-1 text-[10px] text-muted">
              {initial.paid
                ? "The budget is fixed after payment. Use Add budget on this page to fund the campaign further."
                : `Quote ${money(estimate, currency, rate)} · about ${estimatedViews.toLocaleString("en-IN")} views.`}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-slate-50/70 p-2.5 text-[11px] leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-700">Locked rates</p>
            <p className="mt-0.5">
              ₹{Math.max(0, chatCpm).toLocaleString("en-IN")} per 1000 views · ₹{Math.max(0, chatClickRate).toLocaleString("en-IN")} per click
            </p>
            <p className="text-[10px] text-muted">These rates stay with this campaign. A later rate change applies only to new bookings.</p>
          </div>
          <div>
            <label className="label" htmlFor="manageDayCap">
              Day cap (0 = view budget only)
            </label>
            <input
              id="manageDayCap"
              name="days"
              type="number"
              min={0}
              max={3650}
              value={dayCap}
              onChange={(event) => setDayCap(Number(event.target.value) || 0)}
              className="field"
            />
          </div>
        </div>
      )}

      <button className="btn btn-primary !py-2 text-xs">Save changes</button>
      {initial.paid ? (
        <p className="text-[10.5px] leading-relaxed text-muted">
          This booking is already paid, so changing the slot or dates does not change the amount charged.
        </p>
      ) : null}
    </form>
  );
}
