"use client";

import { useActionState, useState } from "react";
import { submitSponsorRequestAction } from "@/app/actions";
import { money, sponsorSlotsFor, type SlotAvailabilityMap } from "@/lib/sponsors";
import type { SponsorSlotKey } from "@/lib/types";

/**
 * Public self-serve booking. The company picks the product, the tool, the exact
 * slot (booked positions are disabled with their end date), the creative and the
 * dates. The quote is shown live but always re-read server-side on submit.
 */
export default function SponsorRequestForm({
  ais,
  apps,
  categories,
  prices,
  categoryPrices,
  currency,
  rate,
  chatCpm,
  chatClickRate = 0,
  chatMinBudget = 500,
  chatDailyCap = 0,
  chatBookingOpen = true,
  availability,
  online,
  bookingsOpen,
}: {
  ais: { id: string; name: string; categoryName: string }[];
  apps: { slug: string; name: string; kind: "mobile" | "desktop" }[];
  categories: { slug: string; name: string }[];
  prices: Record<SponsorSlotKey, number>;
  /** per-category top-3 price; fallback is the shared top3 price */
  categoryPrices: Record<string, number>;
  currency: string;
  /** rupees per US dollar, used only to show a converted quote */
  rate: number;
  /** admin-set chat view rate in rupees per 1000 views */
  chatCpm: number;
  /** admin-set chat click rate in rupees per click */
  chatClickRate?: number;
  /** smallest chat budget in rupees */
  chatMinBudget?: number;
  /** admin default daily cap (0 = off) */
  chatDailyCap?: number;
  /** false = new chat campaigns are paused */
  chatBookingOpen?: boolean;
  /** listKey:slotKey -> live booking state */
  availability: SlotAvailabilityMap;
  online: boolean;
  /** false = list placements are paused; only chat campaigns can be booked */
  bookingsOpen: boolean;
}) {
  const [state, formAction, pending] = useActionState(submitSponsorRequestAction, { ok: false });
  const [kind, setKind] = useState<"placement" | "chat">(bookingsOpen ? "placement" : "chat");
  const [device, setDevice] = useState<"all" | "mobile" | "desktop">("all");
  const [budget, setBudget] = useState(Math.max(500, chatMinBudget));
  const [dailyCap, setDailyCap] = useState(chatDailyCap);
  const [targetType, setTargetType] = useState<"ai" | "app">("ai");
  const [listKey, setListKey] = useState("all");
  const [target, setTarget] = useState(ais[0] ? `ai:${ais[0].id}` : "");
  const [slot, setSlot] = useState<SponsorSlotKey>("list5");
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [dayCap, setDayCap] = useState(0);
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [cta, setCta] = useState("Try it free");

  const appKind = listKey === "desktop" ? "desktop" : "mobile";
  const targets =
    targetType === "ai"
      ? ais.map((ai) => ({ value: `ai:${ai.id}`, label: `${ai.name} · ${ai.categoryName}` }))
      : apps.filter((app) => app.kind === appKind).map((app) => ({ value: `app:${app.slug}`, label: app.name }));
  const slotChoices = sponsorSlotsFor(targetType, listKey);
  const selectedSlot = slotChoices.find((row) => row.key === slot) ?? slotChoices[0];
  const booked = (key: SponsorSlotKey) => availability[`${listKey}:${key}`]?.booked ?? false;
  const bookedUntil = (key: SponsorSlotKey) => availability[`${listKey}:${key}`]?.until ?? null;
  const seatsLeft = (key: SponsorSlotKey) => availability[`${listKey}:${key}`]?.left;
  const seatBadge = (key: SponsorSlotKey) => {
    const left = seatsLeft(key);
    if (left == null) return null;
    if (left <= 0) return "Full";
    return `${left} seat${left === 1 ? "" : "s"} left`;
  };
  const freeChoices = slotChoices.filter((row) => !booked(row.key));
  const slotAvailable = !booked(slot);
  const quoteFor = (key: SponsorSlotKey) =>
    key === "top3" && targetType === "ai" && listKey !== "all" && listKey !== "trending"
      ? (categoryPrices[listKey] ?? prices.top3 ?? 0)
      : (prices[key] ?? 0);
  const listLabel =
    targetType === "ai"
      ? listKey === "trending"
        ? "Trending AI tools this week"
        : listKey === "all"
          ? "All AI leaderboard"
          : `${categories.find((row) => row.slug === listKey)?.name ?? listKey} AI ranking`
      : listKey === "desktop"
        ? "PC software list"
        : "Mobile apps list";
  const chatEstimate = Math.max(0, Math.round(budget));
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
      if (slot === "top3" || slot === "trending") setSlot(firstFree("mobile", sponsorSlotsFor("app", "mobile")));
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

  if (!bookingsOpen && !chatBookingOpen) {
    return (
      <div className="card border-amber-200 bg-amber-50/70 p-5">
        <h2 className="display text-lg text-ink">Bookings are paused</h2>
        <p className="mt-2 text-sm leading-relaxed text-amber-900">
          New list placements and new chat campaigns are both paused right now. Ads that are already running keep
          serving (and keep their locked prices). Please check back later or write to us.
        </p>
      </div>
    );
  }

  if (state.ok && state.message) {
    return (
      <div className="card border-emerald-200 bg-emerald-50/70 p-5">
        <h2 className="display text-lg text-emerald-900">Booking saved ✓</h2>
        <p className="mt-2 text-sm leading-relaxed text-emerald-800">{state.message}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {state.payUrl ? (
            <a href={state.payUrl} className="btn btn-primary !py-2.5 text-xs">
              Open the checkout page →
            </a>
          ) : null}
          {state.manageUrl ? (
            <a href={state.manageUrl} className="btn btn-ghost !py-2.5 text-xs">
              Manage booking &amp; analytics
            </a>
          ) : null}
        </div>
        {state.manageUrl ? (
          <p className="mt-3 rounded-lg bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-emerald-800">
            Save your private manage link. You can change the tool, list or position there — and see views, clicks,
            CTR and delivery pace. Nothing goes live while a slot is booked.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form action={formAction} className="card space-y-4 p-4 sm:p-5">
      <div>
        <h2 className="display text-lg text-ink">
          {bookingsOpen ? "Book your sponsored campaign" : "Book a chat campaign"}
          <span className="ml-2 text-[11px] font-medium normal-case tracking-normal text-muted">
            {bookingsOpen && chatBookingOpen ? "List + chat open" : bookingsOpen ? "List booking open · chat paused" : "Chat booking open · list paused"}
          </span>
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          {bookingsOpen ? (
            <>
              Set everything yourself — the product, the exact position, the creative and the dates. Up to 3 bookings
              share one slot and rotate every few seconds. Prices are locked at booking: later price changes apply only
              to new bookings.
            </>
          ) : (
            <>
              List placements are paused right now. Cards that are already booked keep running, and the form books
              community chat campaigns instead.
            </>
          )}
          {" "}Online payment goes live automatically; a manual transfer waits for one admin approval.
        </p>
      </div>

      {state.error ? (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
          {state.error}
        </p>
      ) : null}

      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="currency" value={currency} />

      <div className="grid gap-2 sm:grid-cols-2">
        {[
          {
            key: "placement" as const,
            title: "List placement",
            note: bookingsOpen ? "A labelled card inside one list, 30 days." : "Paused right now — existing cards keep running.",
          },
          {
            key: "chat" as const,
            title: "Community chat",
            note: chatBookingOpen
              ? "Prepaid wallet budget: per-view + per-click rate, unlimited bookings, no slot."
              : "Paused right now — running chat campaigns keep going.",
          },
        ].map((row) => {
          const disabled = row.key === "placement" ? !bookingsOpen : !chatBookingOpen;
          return (
          <button
            key={row.key}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              setKind(row.key);
            }}
            className={`rounded-xl border px-3 py-2.5 text-left transition ${
              disabled
                ? "cursor-not-allowed border-slate-200 bg-slate-100/70 opacity-70"
                : kind === row.key
                  ? "border-brand bg-brand-soft"
                  : "border-line bg-white hover:border-indigo-200"
            }`}
          >
            <span className="block text-[12.5px] font-bold text-ink">{row.title}</span>
            <span className="mt-0.5 block text-[10.5px] leading-snug text-muted">{row.note}</span>
          </button>
          );
        })}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="company">
            Company / product
          </label>
          <input id="company" name="company" required maxLength={90} className="field" placeholder="Acme AI" />
        </div>
        <div>
          <label className="label" htmlFor="contactName">
            Your name
          </label>
          <input id="contactName" name="contactName" required maxLength={80} className="field" placeholder="Full name" />
        </div>
        <div>
          <label className="label" htmlFor="email">
            Email
          </label>
          <input id="email" name="email" type="email" required maxLength={160} className="field" placeholder="you@company.com" />
        </div>
        <div>
          <label className="label" htmlFor="website">
            Website (optional)
          </label>
          <input id="website" name="website" className="field" placeholder="https://…" />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="targetType">
            What are you promoting?
          </label>
          <select
            id="targetType"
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
            <label className="label" htmlFor="listKey">
              Where should it appear?
            </label>
            <select
              id="listKey"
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
            <label className="label" htmlFor="startDateChat">
              Start date
            </label>
            <input
              id="startDateChat"
              name="startsAt"
              type="date"
              value={startDate}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(event) => setStartDate(event.target.value)}
              className="field"
            />
          </div>
        )}
        <div className={kind === "placement" ? "sm:col-span-2" : ""}>
          <label className="label" htmlFor="target">
            Which listing?
          </label>
          <select
            id="target"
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
            <p className="mt-1 text-[11px] text-rose-600">No listings of this type yet.</p>
          ) : null}
        </div>
        <div>
          <label className="label" htmlFor="device">
            Show on which screen?
          </label>
          <select
            id="device"
            name="device"
            value={device}
            onChange={(event) => setDevice(event.target.value === "mobile" ? "mobile" : event.target.value === "desktop" ? "desktop" : "all")}
            className="field"
          >
            <option value="all">Dono (Mobile + Desktop)</option>
            <option value="mobile">Mobile only</option>
            <option value="desktop">Desktop only</option>
          </select>
          <p className="mt-1 text-[10.5px] text-muted">A screen that does not match sees the house ad instead.</p>
        </div>
      </div>

      {kind === "placement" ? (
        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <span className="label">Choose a position</span>
            <span className="mb-1 text-[10.5px] text-muted">
              {freeChoices.length} of {slotChoices.length} positions free
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {slotChoices.map((row) => {
              const isBooked = booked(row.key);
              const active = row.key === slot;
              return (
                <label
                  key={row.key}
                  className={`flex cursor-pointer items-start justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                    isBooked
                      ? "cursor-not-allowed border-slate-200 bg-slate-100/70 opacity-80"
                      : active
                        ? "border-brand bg-brand-soft"
                        : "border-line bg-white hover:border-indigo-200"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-bold text-ink">{row.short}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-snug text-muted">{row.label}</span>
                    {seatBadge(row.key) ? (
                      <span className={`mt-1 inline-block rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold ${isBooked ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}`}>
                        {seatBadge(row.key)}
                        {bookedUntil(row.key) && !isBooked ? ` · booked till ${bookedUntil(row.key)}` : ""}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[12px] font-bold text-ink">≈ {money(quoteFor(row.key), currency, rate)}</span>
                    <span className="text-[9.5px] text-muted">/ 30 days</span>
                  </span>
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
          {freeChoices.length === 0 ? (
            <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              Every seat in this list is full right now. Switch the list or start after the booked dates shown above.
            </p>
          ) : null}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="startDate">
                Start date
              </label>
              <input
                id="startDate"
                name="startsAt"
                type="date"
                value={startDate}
                min={new Date().toISOString().slice(0, 10)}
                onChange={(event) => setStartDate(event.target.value)}
                className="field"
              />
              <p className="mt-1 text-[10.5px] text-muted">Today&apos;s bookings are shown; a future start is re-checked when you save.</p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Booking length</p>
              <p className="mt-0.5 text-sm font-bold text-ink">30 days</p>
              <p className="text-[10px] text-muted">The card hides itself automatically on the last day.</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="headline">
                Headline
              </label>
              <input
                id="headline"
                name="headline"
                required
                minLength={4}
                maxLength={80}
                value={headline}
                onChange={(event) => setHeadline(event.target.value)}
                className="field"
                placeholder="Write 10× faster with Acme AI"
              />
            </div>
            <div>
              <label className="label" htmlFor="ctaLabel">
                Button label
              </label>
              <input
                id="ctaLabel"
                name="ctaLabel"
                maxLength={24}
                value={cta}
                onChange={(event) => setCta(event.target.value)}
                className="field"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="body">
                One-line description
              </label>
              <input
                id="body"
                name="body"
                required
                minLength={4}
                maxLength={160}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                className="field"
                placeholder="Draft, edit and publish in one place. Free plan, no card needed."
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="url">
                Destination URL (optional — defaults to the listing)
              </label>
              <input id="url" name="url" className="field" placeholder="https://acme.com/offer" inputMode="url" />
            </div>
            <div>
              <label className="label" htmlFor="budget">
                Budget (₹) — prepaid from your wallet
              </label>
              <input
                id="budget"
                name="budget"
                type="number"
                min={chatMinBudget}
                max={100000000}
                step={1}
                value={budget}
                onChange={(event) => setBudget(Number(event.target.value) || 0)}
                className="field"
                required
              />
              <p className="mt-1 text-[10.5px] text-muted">
                Minimum ₹{chatMinBudget.toLocaleString("en-IN")}. The card stops when the budget runs out; the rest stays
                in your Ad Credits wallet.
              </p>
            </div>
            <div>
              <label className="label" htmlFor="dailyCap">
                Daily spend cap (₹, 0 = off)
              </label>
              <input
                id="dailyCap"
                name="dailyCap"
                type="number"
                min={0}
                max={100000000}
                value={dailyCap}
                onChange={(event) => setDailyCap(Number(event.target.value) || 0)}
                className="field"
              />
              <p className="mt-1 text-[10.5px] text-muted">The card pauses for the rest of a day once this much is spent.</p>
            </div>
            <div>
              <label className="label" htmlFor="chatDayCap">
                Day cap (optional)
              </label>
              <input
                id="chatDayCap"
                name="days"
                type="number"
                min={0}
                max={3650}
                value={dayCap}
                onChange={(event) => setDayCap(Number(event.target.value) || 0)}
                className="field"
              />
              <p className="mt-1 text-[10.5px] text-muted">0 = run until the budget runs out.</p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-2.5 text-[11px] leading-relaxed text-slate-600">
              <p className="font-semibold text-slate-700">Locked rates for this booking</p>
              <p className="mt-0.5">
                ₹{Math.max(0, chatCpm).toLocaleString("en-IN")} per 1000 views · ₹{Math.max(0, chatClickRate).toLocaleString("en-IN")} per
                click
              </p>
              <p className="text-[10px] text-muted">
                About {estimatedViews.toLocaleString("en-IN")} views if you spend only on views. Rate changes later apply
                only to new bookings.
              </p>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-700">Your quote</p>
              <p className="mt-1 text-xl font-extrabold text-ink">{money(chatEstimate, currency, rate)}</p>
              <p className="text-[10.5px] text-emerald-800">
                Budget ₹{Math.max(0, budget).toLocaleString("en-IN")} · ₹{Math.max(0, chatCpm).toLocaleString("en-IN")} per 1000
                views + ₹{Math.max(0, chatClickRate).toLocaleString("en-IN")} per click · locked at booking
              </p>
            </div>
            <div className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Live preview</p>
              <div className="mt-2 rounded-xl border border-indigo-100 bg-white p-2.5 shadow-sm">
                <span className="chip bg-amber-50 text-[9px] text-amber-700">Sponsored</span>
                <p className="mt-1.5 text-[12.5px] font-bold leading-snug text-ink">
                  {headline || "Your headline appears here"}
                </p>
                <p className="text-[11px] leading-relaxed text-slate-600">{body || "A one-line description of the offer."}</p>
                <span className="mt-1.5 inline-block rounded-lg bg-brand px-2.5 py-1 text-[10px] font-semibold text-white">
                  {cta || "Learn more"}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      <div>
        <label className="label" htmlFor="message">
          {kind === "placement" ? "Campaign goals (required)" : "Anything else? (optional)"}
        </label>
        <textarea
          id="message"
          name="message"
          required={kind === "placement"}
          minLength={kind === "placement" ? 15 : undefined}
          maxLength={1200}
          rows={3}
          className="field"
          placeholder="Goals, preferred start date, invoice details…"
        />
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2.5 text-[11.5px] leading-relaxed text-amber-900">
        {kind === "placement" ? (
          <>
            <strong>Your quote:</strong> ≈ {money(slotAvailable ? quoteFor(slot) : 0, currency, rate)} for 30 days — after #
            {selectedSlot.position === 1 ? "1 (top-3 card)" : selectedSlot.position} in <strong>{listLabel}</strong>.
            The listing keeps its real rank and is labelled Sponsored.
          </>
        ) : (
          <>
            <strong>Your budget:</strong> {money(chatEstimate, currency, rate)} in Ad Credits. Rates ₹{Math.max(0, chatCpm).toLocaleString("en-IN")} per
            1000 views and ₹{Math.max(0, chatClickRate).toLocaleString("en-IN")} per click are locked at booking. The card is labelled
            Sponsored and stops when the budget runs out. Add funds before it runs out to keep these rates; a restart after
            expiry is a new booking at the new rates.
          </>
        )}
      </div>

      <button
        className="btn btn-primary w-full !py-2.5 text-xs sm:w-auto"
        disabled={pending || !targets.length || (kind === "placement" && !slotAvailable) || (kind === "chat" && (chatCpm <= 0 || budget < chatMinBudget))}
      >
        {pending ? "Saving…" : online ? "Save & continue to payment" : "Save booking"}
      </button>
      <p className="text-[10.5px] leading-relaxed text-muted">
        Indian visitors see rupees; other countries see dollars converted at ₹{rate.toLocaleString("en-IN")}/$1. The order is
        charged in INR; a card issuer converts at its live rate. Bookings can be paused from the admin panel, and live ads
        keep running.
        {online
          ? " Online payment books the campaign automatically — no admin step."
          : " Manual transfer is on, so an admin approves the booking once the transfer is confirmed."}{" "}
        You can change the selected tool or position from your private manage link before it goes live.
      </p>
    </form>
  );
}
