"use client";

import { useState } from "react";
import { saveChatAdAction } from "@/app/actions";
import { formatConvertedMoney } from "@/lib/currency";

/**
 * Admin form for a sponsored chat card. Budget is prepaid into the advertiser's
 * Ad Credits wallet; every view and every click has its own locked rate. The
 * card stops as soon as the budget cannot pay for another view.
 */
export default function ChatAdForm({
  ais,
  apps,
  defaultCpm,
  defaultClickRate = 0,
  minBudget = 500,
  rate,
}: {
  ais: { id: string; name: string; categoryName: string }[];
  apps: { slug: string; name: string; kind: "mobile" | "desktop" }[];
  defaultCpm: number;
  /** default price per click (rupees) */
  defaultClickRate?: number;
  /** smallest budget (rupees) */
  minBudget?: number;
  /** rupees per US dollar, only used for the converted estimate */
  rate: number;
}) {
  const safeRate = Math.max(1, rate);
  const toUsd = (value: number) => Math.round((value / safeRate) * 100) / 100;
  const minBudgetUsd = Math.max(1, Math.ceil(minBudget / safeRate));
  const [targetType, setTargetType] = useState<"ai" | "app">("ai");
  const [target, setTarget] = useState(ais[0] ? `ai:${ais[0].id}` : "");
  const [budget, setBudget] = useState(minBudgetUsd);
  const [viewRate, setViewRate] = useState(toUsd(defaultCpm));
  const [clickRate, setClickRate] = useState(toUsd(defaultClickRate));
  const [dailyCap, setDailyCap] = useState(0);
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [cta, setCta] = useState("Try it free");
  const [device, setDevice] = useState<"all" | "mobile" | "desktop">("all");

  const targets =
    targetType === "ai"
      ? ais.map((ai) => ({ value: `ai:${ai.id}`, label: `${ai.name} · ${ai.categoryName}` }))
      : apps.map((app) => ({ value: `app:${app.slug}`, label: `${app.name} · ${app.kind}` }));
  const estimatedViews = viewRate > 0 ? Math.floor((Math.max(0, budget) / viewRate) * 1000) : 0;
  const usdText = (value: number) =>
    `$${Math.max(0, value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  function switchType(next: "ai" | "app") {
    setTargetType(next);
    if (next === "ai") setTarget(ais[0] ? `ai:${ais[0].id}` : "");
    else setTarget(apps[0] ? `app:${apps[0].slug}` : "");
  }

  return (
    <form action={saveChatAdAction} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="currency" value="USD" />
      <div>
        <label className="label" htmlFor="chatAdName">
          Campaign / advertiser name
        </label>
        <input
          id="chatAdName"
          name="name"
          required
          minLength={2}
          maxLength={90}
          className="field"
          placeholder="Acme AI — launch week"
        />
      </div>
      <div>
        <label className="label" htmlFor="chatAdEmail">
          Advertiser email (wallet + report link)
        </label>
        <input
          id="chatAdEmail"
          name="advertiserEmail"
          type="email"
          required
          className="field"
          placeholder="ads@acme.com"
        />
      </div>
      <div>
        <label className="label" htmlFor="chatAdTargetType">
          What is being promoted?
        </label>
        <select
          id="chatAdTargetType"
          value={targetType}
          onChange={(event) => switchType(event.target.value === "app" ? "app" : "ai")}
          className="field"
        >
          <option value="ai">AI tool</option>
          <option value="app">App / software</option>
        </select>
      </div>
      <div>
        <label className="label" htmlFor="chatAdTarget">
          Listing
        </label>
        <select
          id="chatAdTarget"
          name="target"
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          className="field"
          required
        >
          {targets.map((row) => (
            <option key={row.value} value={row.value}>
              {row.label}
            </option>
          ))}
        </select>
        {targets.length === 0 ? (
          <p className="mt-1 text-[11px] text-rose-600">Add a listing of this type first.</p>
        ) : null}
      </div>
      <div>
        <label className="label" htmlFor="chatAdHeadline">
          Headline (shown in chat)
        </label>
        <input
          id="chatAdHeadline"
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
        <label className="label" htmlFor="chatAdCta">
          Button label
        </label>
        <input
          id="chatAdCta"
          name="ctaLabel"
          maxLength={24}
          value={cta}
          onChange={(event) => setCta(event.target.value)}
          className="field"
        />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="chatAdBody">
          One-line description
        </label>
        <input
          id="chatAdBody"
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
        <label className="label" htmlFor="chatAdUrl">
          Destination URL (optional — defaults to the listing)
        </label>
        <input id="chatAdUrl" name="url" className="field" placeholder="https://acme.com/offer" inputMode="url" />
      </div>
      <div>
        <label className="label" htmlFor="chatAdBudget">
          Budget (USD) — prepaid Ad Credits
        </label>
        <input
          id="chatAdBudget"
          name="budget"
          type="number"
          min={minBudgetUsd}
          max={1000000}
          step="0.01"
          value={budget}
          onChange={(event) => setBudget(Number(event.target.value) || 0)}
          className="field"
          required
        />
        <p className="mt-1 text-[11px] text-muted">
          Minimum {usdText(minBudgetUsd)}. Added to the wallet, then spent per view and per click.
        </p>
      </div>
      <div>
        <label className="label" htmlFor="chatAdViewRate">
          View rate — price per 1000 views (USD)
        </label>
        <input
          id="chatAdViewRate"
          name="viewRate"
          type="number"
          min={0}
          max={1000}
          step="0.01"
          value={viewRate}
          onChange={(event) => setViewRate(Number(event.target.value) || 0)}
          className="field"
          required
        />
        <button type="button" onClick={() => setViewRate(toUsd(defaultCpm))} className="mt-1 text-[11px] font-semibold text-brand">
          Use default view rate
        </button>
      </div>
      <div>
        <label className="label" htmlFor="chatAdClickRate">
          Click rate — price per click (USD)
        </label>
        <input
          id="chatAdClickRate"
          name="clickRate"
          type="number"
          min={0}
          max={1000}
          step="0.01"
          value={clickRate}
          onChange={(event) => setClickRate(Number(event.target.value) || 0)}
          className="field"
          required
        />
        <button
          type="button"
          onClick={() => setClickRate(toUsd(defaultClickRate))}
          className="mt-1 text-[11px] font-semibold text-brand"
        >
          Use default click rate
        </button>
      </div>
      <div>
        <label className="label" htmlFor="chatAdDailyCap">
          Daily spend cap (USD, 0 = off)
        </label>
        <input
          id="chatAdDailyCap"
          name="dailyCap"
          type="number"
          min={0}
          max={1000000}
          step="0.01"
          value={dailyCap}
          onChange={(event) => setDailyCap(Number(event.target.value) || 0)}
          className="field"
        />
      </div>
      <div>
        <label className="label" htmlFor="chatAdDevice">
          Show on which screen?
        </label>
        <select
          id="chatAdDevice"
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
      <div>
        <label className="label" htmlFor="chatAdDays">
          Also end after (days, 0 = budget only)
        </label>
        <input id="chatAdDays" name="days" type="number" min={0} max={3650} defaultValue={0} className="field" />
      </div>
      <div>
        <label className="label" htmlFor="chatAdStart">
          Start date (optional)
        </label>
        <input id="chatAdStart" name="startsAt" type="date" className="field" />
        <p className="mt-1 text-[11px] text-muted">Leave empty to start serving right away.</p>
      </div>
      <div>
        <label className="label" htmlFor="chatAdWeight">
          Rotation weight (1–10, kept for compatibility)
        </label>
        <input id="chatAdWeight" name="weight" type="number" min={1} max={10} step={1} defaultValue={1} className="field" />
        <p className="mt-1 text-[11px] text-muted">Chat shows ONE fixed card per visitor (least-shown first), so weight does not rotate cards.</p>
      </div>

      <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-700">Campaign budget</p>
        <p className="mt-1 text-xl font-extrabold text-ink">{usdText(budget)}</p>
        <p className="text-[10.5px] text-emerald-800">
          ≈ {estimatedViews.toLocaleString("en-US")} views (at {usdText(viewRate)} / 1000) + clicks at {usdText(clickRate)} each ·{" "}
          {formatConvertedMoney(Math.round(Math.max(0, budget) * safeRate), "USD", rate)} on the public site
        </p>
      </div>

      <div className="rounded-xl border border-line bg-slate-50/70 p-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Live preview</p>
        <div className="mt-2 rounded-xl border border-indigo-100 bg-white p-3 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="chip bg-amber-50 text-[9.5px] text-amber-700">Sponsored</span>
            <span className="text-[9.5px] text-slate-400">Community chat</span>
          </div>
          <p className="mt-2 text-sm font-bold leading-snug text-ink">{headline || "Your headline appears here"}</p>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-600">
            {body || "A one-line description of the offer."}
          </p>
          <span className="mt-2 inline-block rounded-lg bg-brand px-3 py-1.5 text-[11px] font-semibold text-white">
            {cta || "Learn more"}
          </span>
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11.5px] leading-relaxed text-amber-900 sm:col-span-2">
        One fixed chat card per visitor, after every block of messages. Budget is added to the advertiser wallet and
        deducted per view and per click at the locked rates. When the budget cannot pay for another view the campaign
        expires; restarting is a new booking at the current rates. Every card carries a <strong>Sponsored</strong> label.
      </div>

      <button className="btn btn-primary !py-2 text-xs sm:col-span-2" disabled={!targets.length}>
        Create sponsored chat campaign
      </button>
    </form>
  );
}
