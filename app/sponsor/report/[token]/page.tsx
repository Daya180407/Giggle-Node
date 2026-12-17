import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  adCtr,
  chatAdAnalytics,
  chatAdBookedValue,
  chatAdDeliveredValue,
  chatAdEnded,
  chatAdProgress,
  chatAdStatus,
  chatAdTerms,
  chatAdViewsLeft,
  normalizeDevice,
  placementAnalytics,
  walletBalance,
} from "@/lib/ads";
import { displayCurrency, inrPerUsd } from "@/lib/currency";
import { requestCountry } from "@/lib/payment-flow";
import { getSiteSettings } from "@/lib/settings";
import { money, placementListLabel, sponsorManagePath } from "@/lib/sponsors";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sponsored campaign report",
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ currency?: string }>;
};

/**
 * Advertiser-facing performance report. The link carries an unguessable token
 * generated with the campaign, so no login is needed and no other campaign can
 * be read from the same page. Chat campaigns are view-budgeted; list placements
 * are day-priced, but both reports show the same views / clicks / CTR.
 */
export default async function SponsorReportPage({ params, searchParams }: Props) {
  const { token } = await params;
  const { currency: wantedCurrency } = await searchParams;
  const db = readDb();
  const settings = getSiteSettings(db);
  const country = await requestCountry();
  const currency = displayCurrency(country, wantedCurrency);
  const otherCurrency = currency === "INR" ? "USD" : "INR";
  const rate = inrPerUsd(settings.appearance);

  const chatAd = (db.chatAds ?? []).find((row) => row.reportToken === token);
  const placement = chatAd
    ? undefined
    : (db.sponsorPlacements ?? []).find((row) => row.reportToken === token || row.id === token);

  if (!chatAd && !placement) notFound();

  const request = (db.sponsorRequests ?? []).find(
    (row) =>
      (chatAd && (row.id === chatAd.requestId || row.chatAdId === chatAd.id)) ||
      (placement && (row.id === placement.requestId || row.placementId === placement.id)),
  );
  const chatInfo = chatAd ? chatAdAnalytics(chatAd) : null;
  const placementInfo = placement ? placementAnalytics(placement) : null;
  const views = chatAd ? chatAd.viewsServed : placement?.views ?? 0;
  const clicks = chatAd ? chatAd.clicks : placement?.clicks ?? 0;
  const ctr = adCtr(views, clicks);
  const status = chatAd ? chatAdStatus(chatAd) : (placementInfo?.status ?? "Paused");
  const booked = chatAd ? chatAdBookedValue(chatAd) : placement?.amount ?? 0;
  const delivered = chatAd ? chatAdDeliveredValue(chatAd) : 0;
  const terms = chatAd ? chatAdTerms(chatAd) : null;
  const wallet = chatAd ? walletBalance(db, chatAd.advertiserEmail) : 0;
  const title = chatAd?.name ?? placement?.targetName ?? "Sponsored campaign";
  const targetName = chatAd?.targetName ?? placement?.targetName ?? "";
  const listLabel = placement ? placementListLabel(placement) : "Community chat · all rooms";
  const progress = chatAd ? chatAdProgress(chatAd) : (placementInfo?.progress ?? 0);
  const remaining = chatAd ? chatAdViewsLeft(chatAd) : 0;
  const dateRange = chatAd
    ? `${chatAd.createdAt.slice(0, 10)}${chatAd.until ? ` → ${chatAd.until}` : " → until views are delivered"}`
    : `${placement?.createdAt.slice(0, 10)}${placement?.until ? ` → ${placement.until}` : " → open-ended"}`;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="eyebrow">
            {settings.siteName} · advertiser report ·{" "}
            <Link href={`/sponsor/report/${token}?currency=${otherCurrency}`} className="font-semibold text-brand hover:underline">
              show in {otherCurrency}
            </Link>
          </p>
          <h1 className="display mt-1 text-2xl text-ink sm:text-3xl">{title}</h1>
          <p className="mt-1 text-sm text-muted">
            {targetName} · {listLabel}
          </p>
        </div>
        <span
          className={`chip ${
            status === "Running"
              ? "bg-emerald-50 text-emerald-700"
              : status === "Finished"
                ? "bg-indigo-50 text-indigo-700"
                : status === "Expired"
                  ? "bg-amber-50 text-amber-700"
                  : status === "Scheduled"
                    ? "bg-sky-50 text-sky-700"
                    : "bg-slate-100 text-slate-500"
          }`}
        >
          {status}
        </span>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[
          { label: "Views delivered", value: views.toLocaleString("en-IN") },
          { label: "Clicks", value: clicks.toLocaleString("en-IN") },
          { label: "CTR", value: `${ctr.toFixed(2)}%` },
          {
            label: chatAd ? "Views left" : "Booking",
            value: chatAd ? remaining.toLocaleString("en-IN") : money(booked, currency, rate),
          },
        ].map((card) => (
          <div key={card.label} className="card p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{card.label}</p>
            <p className="mt-1 text-xl font-extrabold">{card.value}</p>
          </div>
        ))}
      </div>

      {chatAd ? (
        <section className="card mt-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Campaign budget</h2>
            <span className="text-xs text-muted">
              {views.toLocaleString("en-IN")} views · {clicks.toLocaleString("en-IN")} clicks
            </span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
            <span
              className={`block h-full rounded-full ${progress >= 100 ? "bg-indigo-500" : "bg-emerald-500"}`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            This card is prepaid from the Ad Credits wallet. Views and clicks spend from the budget at the rates locked
            at booking{chatAdEnded(chatAd.until) ? "; the day cap also ends it" : ""}. It stops automatically when the budget
            cannot pay for another view.
            {status === "Expired"
              ? " The budget has run out. Add funds or restart from the manage link; a restart is a new booking at the new rates."
              : ` About ${remaining.toLocaleString("en-IN")} views remain at the locked rate.`}
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Locked view rate</p>
              <p className="text-sm font-bold">{money(terms?.viewRate ?? 0, currency, rate)} / 1000 views</p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Locked click rate</p>
              <p className="text-sm font-bold">{money(terms?.clickRate ?? 0, currency, rate)} / click</p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Device</p>
              <p className="text-sm font-bold">
                {normalizeDevice(chatAd.device) === "all" ? "Mobile + Desktop" : normalizeDevice(chatAd.device) === "mobile" ? "Mobile only" : "Desktop only"}
              </p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Budget</p>
              <p className="text-sm font-bold">{money(terms?.budget ?? booked, currency, rate)}</p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Spent (delivered value)</p>
              <p className="text-sm font-bold">{money(terms?.spent ?? delivered, currency, rate)}</p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Budget left · Wallet</p>
              <p className="text-sm font-bold">
                {money(Math.max(0, terms?.remaining ?? 0), currency, rate)} · {money(wallet, currency, rate)}
              </p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Views (Mobile / Desktop)</p>
              <p className="text-sm font-bold">
                {(chatAd.viewsMobile ?? 0).toLocaleString("en-IN")} / {(chatAd.viewsDesktop ?? 0).toLocaleString("en-IN")}
              </p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Clicks (Mobile / Desktop)</p>
              <p className="text-sm font-bold">
                {(chatAd.clicksMobile ?? 0).toLocaleString("en-IN")} / {(chatAd.clicksDesktop ?? 0).toLocaleString("en-IN")}
              </p>
            </div>
            <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">Daily cap</p>
              <p className="text-sm font-bold">{chatAd.dailyCap ? money(chatAd.dailyCap, currency, rate) : "Off"}</p>
            </div>
          </div>
        </section>
      ) : (
        <section className="card mt-4 p-4 text-sm text-slate-600">
          <p>
            This is a day-priced list placement. Views and clicks are counted from the sponsored row on{" "}
            <strong>{listLabel}</strong>; the booking amount is {money(booked, currency, rate)} (converted from the
            rupee price).
          </p>
        </section>
      )}

      <section className="card mt-4 p-4">
        <h2 className="text-sm font-bold">Delivery pace</h2>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {[
            {
              label: chatInfo ? "Views / day" : "Impressions / day",
              value: (chatInfo ? chatInfo.viewsPerDay : placementInfo?.viewsPerDay ?? 0).toLocaleString("en-IN"),
            },
            {
              label: chatInfo ? "Projected finish" : "Days left",
              value: chatInfo
                ? (chatInfo.projectedFinish ?? "Waiting for first views")
                : placementInfo?.daysLeft != null
                  ? `${placementInfo.daysLeft} days`
                  : "Open-ended",
            },
            {
              label: "Value delivered",
              value: money(chatInfo ? chatInfo.deliveredValue : placementInfo?.deliveredValue ?? 0, currency, rate),
            },
            {
              label: "Effective rate",
              value: chatInfo
                ? `${money(chatInfo.effectiveCpm, currency, rate)} CPM`
                : `${money(placementInfo?.bookedValue ?? 0, currency, rate)} booked`,
            },
            {
              label: chatInfo ? "Day cap" : "Booked days",
              value: chatInfo
                ? chatInfo.daysLeft != null
                  ? `${chatInfo.daysLeft} days left`
                  : "None"
                : `${placementInfo?.daysRun ?? 0} of ${placementInfo?.days ?? 0} days`,
            },
            {
              label: "Status",
              value: chatInfo ? chatInfo.status : placementInfo?.status ?? "—",
            },
          ].map((row) => (
            <div key={row.label} className="rounded-lg border border-line bg-slate-50/70 p-2.5">
              <p className="text-[10px] uppercase tracking-wide text-muted">{row.label}</p>
              <p className="text-sm font-bold text-ink">{row.value}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="card mt-4 p-4">
        <h2 className="text-sm font-bold">Campaign details</h2>
        <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Advertiser</dt>
            <dd className="font-semibold text-ink">{chatAd?.advertiserEmail ?? "List placement"}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Dates</dt>
            <dd className="font-semibold text-ink">{dateRange}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Placement</dt>
            <dd className="font-semibold text-ink">{listLabel}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Price model</dt>
            <dd className="font-semibold text-ink">
              {chatAd ? "Prepaid budget · per 1000 views + per click" : "Per day booking"}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-[11px] leading-relaxed text-muted">
          A view is counted once per ad per page load when the sponsored card is visible on screen (paused while the tab
          is hidden or the card is hovered). A click is counted once per visitor per ad per day, and a click on your own
          ad is ignored. A screen that does not match the chosen device sees the house ad instead. Expired campaigns
          stop collecting views and clicks.
        </p>
      </section>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <Link href="/sponsor" className="text-sm font-semibold text-brand hover:underline">
          ← Sponsorship options
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          {request?.manageToken ? (
            <Link
              href={sponsorManagePath(request.manageToken)}
              className="text-sm font-semibold text-brand hover:underline"
            >
              Manage this booking →
            </Link>
          ) : null}
          <p className="text-[10.5px] text-muted">Private report link — do not share publicly.</p>
        </div>
      </div>
    </div>
  );
}
