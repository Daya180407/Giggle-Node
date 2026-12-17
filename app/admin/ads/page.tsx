import Link from "next/link";
import {
  cancelPaidCampaignAction,
  creditAdWalletAction,
  deleteChatAdAction,
  restartChatAdAction,
  reviewSponsorRequestAction,
  saveAdControlsAction,
  saveChatAdRatesAction,
  setChatAdsBookingOpenAction,
  setSlotBookingOpenAction,
  setSponsorsEnabledAction,
  toggleAllChatAdsAction,
  toggleChatAdAction,
  topUpChatAdAction,
} from "@/app/actions";
import ChatAdForm from "@/components/admin/ChatAdForm";
import DeleteButton from "@/components/admin/DeleteButton";
import { AiLogo } from "@/components/ui";
import {
  chatAdAnalytics,
  chatAdBookedValue,
  chatAdClickRate,
  chatAdCpm,
  chatAdCreative,
  chatAdDailyCap,
  chatAdDeliveredValue,
  chatAdLowBalance,
  chatAdMinBudget,
  chatAdProgress,
  chatAdRates,
  chatAdReportPath,
  chatAdScheduled,
  chatAdStatus,
  chatAdTerms,
  chatAdViewsLeft,
  chatAdWeight,
  chatAdsSummary,
  normalizeDevice,
  placementInsights,
  walletBalance,
} from "@/lib/ads";
import { categoryName, getCategories } from "@/lib/categories";
import { formatConvertedMoney } from "@/lib/currency";
import { requireAreaPage } from "@/lib/permissions";
import { buildView, rankedAis } from "@/lib/rank";
import { getSiteSettings } from "@/lib/settings";
import { allApps } from "@/lib/software";
import {
  CANCELLATION_REASON_LABELS,
  REFUND_STATUS_LABELS,
  refundQuoteForChat,
  refundQuoteForPlacement,
} from "@/lib/payments";
import { money, placementListLabel, slotMeta } from "@/lib/sponsors";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  name: "Give the campaign a name of at least 2 characters.",
  email: "Enter a valid advertiser email for the report link.",
  headline: "Write a headline of at least 4 characters.",
  body: "Write a short description of at least 4 characters.",
  views: "Views bought must be between 100 and 5,000,000.",
  cpm: "Enter a CPM between 0 and 100,000.",
  url: "The destination URL must start with http:// or https://.",
  target: "Pick the AI, app or software you want to promote.",
  budget: "Enter a valid budget (at or above the minimum).",
  viewrate: "View rate must be between 0 and 100000.",
  clickrate: "Click rate must be between 0 and 100000.",
  minbudget: "Minimum budget must be at least 1.",
  dailycap: "Daily cap must be 0 or a positive USD amount.",
  expired: "This campaign has expired. Add budget (restart at the new rate) or restart it; it cannot simply be resumed.",
  wallet: "Enter a valid advertiser email and a non-zero amount.",
  live: "Only an expired campaign can be restarted.",
  notfound: "That campaign was not found.",
};

const STATUS_STYLE: Record<string, string> = {
  Running: "bg-emerald-50 text-emerald-700",
  Scheduled: "bg-sky-50 text-sky-700",
  Paused: "bg-slate-100 text-slate-500",
  Finished: "bg-indigo-50 text-indigo-700",
  Expired: "bg-amber-50 text-amber-700",
};

export default async function AdminAdsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string; why?: string }>;
}) {
  await requireAreaPage("sponsors");
  const { saved, error, why } = await searchParams;
  const db = readDb();
  const settings = getSiteSettings(db);
  const currency = "USD";
  const rate = Number(settings.appearance?.usdRate) > 0 ? Number(settings.appearance.usdRate) : 92;
  const toUsd = (value: number) => Math.round((value / Math.max(1, rate)) * 100) / 100;
  const cpm = chatAdCpm(db);
  const clickRate = chatAdClickRate(db);
  const minBudget = chatAdMinBudget(db);
  const dailyCap = chatAdDailyCap(db);
  const chatRates = chatAdRates(db);
  const summary = chatAdsSummary(db);
  const wallets = [...(db.adWallets ?? [])].sort((a, b) => b.balance - a.balance);
  const walletLedger = [...(db.adWalletLedger ?? [])].slice(0, 12);
  const ads = [...(db.chatAds ?? [])].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const savedAd = saved && saved !== "cpm" && saved !== "campaign" ? ads.find((ad) => ad.id === saved) : undefined;
  const selfServeRequests = (db.sponsorRequests ?? [])
    .filter((request) => request.kind === "chat" && request.status === "pending")
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));

  const categories = getCategories(db);
  const catName = (slug: string) => categories.find((row) => row.slug === slug)?.name ?? categoryName(slug);
  const view = buildView(db);
  const aisForForm = rankedAis(view)
    .map((s) => ({ id: s.ai.id, name: s.ai.name, categoryName: catName(s.ai.category) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const appsForForm = allApps(db.customApps).map((app) => ({ slug: app.slug, name: app.name, kind: app.kind }));
  const placements = placementInsights(db, (placement) => placementListLabel(placement, catName));
  const placementTotals = placements.reduce(
    (sum, row) => ({
      views: sum.views + row.views,
      clicks: sum.clicks + row.clicks,
    }),
    { views: 0, clicks: 0 },
  );

  // Every paid campaign that can be closed with a refund: the chat campaigns and
  // the day-priced list placements, as long as a paid order is attached.
  type RefundRow = {
    kind: "chat" | "placement";
    id: string;
    name: string;
    detail: string;
    delivered: string;
    cancelled: boolean;
    cancelReason: string;
    currency: "INR" | "USD";
    refundAmount: number;
    refundStatus: string;
  };
  const paidPaymentFor = (requestId?: string) => {
    if (!requestId) return undefined;
    const request = (db.sponsorRequests ?? []).find((row) => row.id === requestId);
    const byId = request?.paymentId ? (db.payments ?? []).find((row) => row.id === request.paymentId) : undefined;
    return byId ?? (db.payments ?? []).find((row) => row.sponsorRequestId === requestId && row.status === "paid");
  };
  const refundRows: RefundRow[] = [];
  for (const ad of ads) {
    const payment = paidPaymentFor(ad.requestId);
    if (!payment) continue;
    const quote = refundQuoteForChat({
      amount: payment.amount,
      viewsPurchased: ad.viewsPurchased,
      viewsServed: ad.viewsServed,
    });
    refundRows.push({
      kind: "chat",
      id: ad.id,
      name: ad.name,
      detail: `Chat campaign · ${ad.company ?? ad.advertiserEmail}`,
      delivered: `${ad.viewsServed.toLocaleString("en-IN")} of ${ad.viewsPurchased.toLocaleString("en-IN")} views delivered`,
      cancelled: Boolean(ad.cancelledAt),
      cancelReason: ad.cancelReason ?? "",
      currency: payment.currency,
      refundAmount: quote.refundAmount,
      refundStatus: payment.refund ? REFUND_STATUS_LABELS[payment.refund.status] : "",
    });
  }
  for (const placement of db.sponsorPlacements ?? []) {
    const payment = paidPaymentFor(placement.requestId);
    if (!payment) continue;
    const quote = refundQuoteForPlacement({
      amount: payment.amount,
      days: placement.days ?? 30,
      startsAt: placement.startsAt ?? placement.createdAt,
      until: placement.until,
    });
    refundRows.push({
      kind: "placement",
      id: placement.id,
      name: placement.targetName,
      detail: `List placement · ${slotMeta(placement.slot)?.short ?? placement.slot} · ${placement.company ?? placement.advertiserEmail ?? ""}`,
      delivered: `${quote.deliveredUnits} of ${quote.totalUnits} days delivered`,
      cancelled: Boolean(placement.cancelledAt),
      cancelReason: placement.cancelReason ?? "",
      currency: payment.currency,
      refundAmount: quote.refundAmount,
      refundStatus: payment.refund ? REFUND_STATUS_LABELS[payment.refund.status] : "",
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Growth</p>
          <h2 className="display mt-1 text-2xl text-ink">Chat ads &amp; insights</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
            Sponsored cards inside the community chat, sold by views: buy 10,000 views at a CPM and the card stops
            automatically once they have been delivered. Every campaign has its own advertiser report with views,
            clicks and CTR. Day-priced list placements get the same insights below.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="chip bg-emerald-50 text-emerald-700">{summary.live} live campaigns</span>
          {summary.scheduled ? (
            <span className="chip bg-sky-50 text-sky-700">{summary.scheduled} scheduled</span>
          ) : null}
          <span className="chip bg-slate-100 text-slate-600">USD</span>
          <Link href="/admin/sponsors" className="btn btn-ghost text-xs">
            List placements
          </Link>
          <Link href="/community" className="btn btn-ghost text-xs">
            Open chat ↗
          </Link>
        </div>
      </div>

      {/* One-click ads master switch */}
      <section
        className={`card p-4 ${settings.sponsorsEnabled ? "border-emerald-200" : "border-rose-200 bg-rose-50/40"}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold">Ads master switch — one click</h3>
            <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-muted">
              Pause hides every paid placement, every chat campaign and the home “Paid AI picks” shelf. Bookings,
              counters, wallets and reports stay safe. Resume puts the same ads back.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`chip ${settings.sponsorsEnabled ? "bg-emerald-50 text-emerald-700" : "bg-rose-100 text-rose-700"}`}>
              {settings.sponsorsEnabled ? "Ads On" : "Ads Paused"}
            </span>
            <form action={setSponsorsEnabledAction}>
              <input type="hidden" name="back" value="ads" />
              <button
                name="enabled"
                value={settings.sponsorsEnabled ? "off" : "on"}
                className={`btn !py-2 text-xs ${settings.sponsorsEnabled ? "!bg-rose-600 !text-white" : "btn-primary"}`}
              >
                {settings.sponsorsEnabled ? "Pause all ads" : "Resume ads"}
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* Two separate booking switches */}
      <section className="grid gap-3 lg:grid-cols-2">
        <div className="card p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Banner &amp; list booking</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Off stops new list placements only. Running placements keep serving at their locked price.
              </p>
            </div>
            <span className={`chip ${settings.slotBookingOpen ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
              {settings.slotBookingOpen ? "Open" : "Paused"}
            </span>
          </div>
          <form action={setSlotBookingOpenAction} className="mt-3 flex flex-wrap items-center gap-2">
            <input type="hidden" name="back" value="ads" />
            <label className="flex flex-1 cursor-pointer items-center gap-2 text-[12px] font-semibold text-ink">
              <input type="checkbox" name="open" defaultChecked={settings.slotBookingOpen} className="h-4 w-4 accent-indigo-600" />
              Accept new banner / list bookings
            </label>
            <button className="btn btn-primary !py-1.5 text-xs">Save</button>
          </form>
        </div>
        <div className="card p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Chat ads booking</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Separate switch: off stops new chat campaigns only. Running chat campaigns keep going at their locked rates.
              </p>
            </div>
            <span className={`chip ${settings.chatAdsBookingOpen ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
              {settings.chatAdsBookingOpen ? "Open" : "Paused"}
            </span>
          </div>
          <form action={setChatAdsBookingOpenAction} className="mt-3 flex flex-wrap items-center gap-2">
            <label className="flex flex-1 cursor-pointer items-center gap-2 text-[12px] font-semibold text-ink">
              <input type="checkbox" name="open" defaultChecked={settings.chatAdsBookingOpen} className="h-4 w-4 accent-indigo-600" />
              Accept new chat campaigns
            </label>
            <button className="btn btn-primary !py-1.5 text-xs">Save</button>
          </form>
        </div>
      </section>

      {/* Slot controls + chat rates */}
      <section className="grid gap-3 lg:grid-cols-2">
        <div className="card p-4">
          <h3 className="text-sm font-bold">Rotation &amp; slots</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            Up to 3 bookings share one slot; each ad stays for the set seconds, then the next swaps in (plain swap, no
            sliding). One ad stays static. Click guard counts one click per visitor per ad per day and ignores your own ad.
          </p>
          <form action={saveAdControlsAction} className="mt-3 grid gap-2 sm:grid-cols-3">
            <div>
              <label className="label !text-[10px]" htmlFor="adSeatsPerSlot">
                Seats per slot (1–3)
              </label>
              <input id="adSeatsPerSlot" name="adSeatsPerSlot" type="number" min={1} max={3} defaultValue={settings.adSeatsPerSlot} className="field !py-1.5 text-xs" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="adRotationSeconds">
                Rotation seconds (1–30)
              </label>
              <input id="adRotationSeconds" name="adRotationSeconds" type="number" min={1} max={30} defaultValue={settings.adRotationSeconds} className="field !py-1.5 text-xs" />
            </div>
            <label className="flex items-end gap-2 pb-2 text-[11px] font-semibold text-ink">
              <input type="checkbox" name="adClickGuard" defaultChecked={settings.adClickGuard} className="h-4 w-4 accent-indigo-600" />
              Click guard on
            </label>
            <button className="btn btn-primary !py-2 text-xs sm:col-span-3">Save ad controls</button>
          </form>
        </div>
        <div className="card p-4">
          <h3 className="text-sm font-bold">Chat rates</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            Separate rates for views and clicks, plus the minimum budget and an optional daily cap. New rates apply only
            to new bookings; running campaigns keep their locked rates. 0 view rate = chat ads do not run.
          </p>
          <form action={saveChatAdRatesAction} className="mt-3 grid gap-2 sm:grid-cols-2">
            <input type="hidden" name="currency" value="USD" />
            <div>
              <label className="label !text-[10px]" htmlFor="viewRate">
                View rate ($ per 1000 views)
              </label>
              <input id="viewRate" name="viewRate" type="number" min={0} max={1000} step="0.01" defaultValue={toUsd(cpm)} className="field !py-1.5 text-xs" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="clickRate">
                Click rate ($ per click)
              </label>
              <input id="clickRate" name="clickRate" type="number" min={0} max={1000} step="0.01" defaultValue={toUsd(clickRate)} className="field !py-1.5 text-xs" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="minBudget">
                Minimum budget ($)
              </label>
              <input id="minBudget" name="minBudget" type="number" min={1} max={10000} step="0.01" defaultValue={toUsd(minBudget)} className="field !py-1.5 text-xs" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="dailyCap">
                Default daily cap ($, 0 = off)
              </label>
              <input id="dailyCap" name="dailyCap" type="number" min={0} max={10000} step="0.01" defaultValue={toUsd(dailyCap)} className="field !py-1.5 text-xs" />
            </div>
            <button className="btn btn-primary !py-2 text-xs sm:col-span-2">Save chat rates</button>
          </form>
        </div>
      </section>

      {saved === "cancelled" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Campaign cancelled. The refund was recorded and the advertiser email is queued; any queued refund waits in the
          Payments panel.
        </div>
      ) : null}

      {savedAd ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Campaign created. Share this advertiser report link:{" "}
          <Link href={chatAdReportPath(savedAd.reportToken)} className="font-semibold underline">
            {chatAdReportPath(savedAd.reportToken)}
          </Link>
        </div>
      ) : saved ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          {saved === "cpm"
            ? "Default chat view rate saved."
            : saved === "rates"
              ? "Chat rates saved. New rates apply only to new bookings; running campaigns keep their locked rates."
              : saved === "controls"
                ? "Ad controls saved: seats per slot, rotation seconds and click guard."
                : saved === "wallet"
                  ? "Ad Credits wallet updated."
                  : saved === "restart"
                    ? "Campaign restarted at the current rates using the wallet balance."
                    : saved === "master"
                      ? "Ads switch saved."
                      : saved === "bookings"
                        ? "Booking switch saved. Live ads keep running."
                        : "Campaign updated."}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          {error === "cancel" ? (why || "That campaign could not be cancelled.") : (ERRORS[error] ?? "That campaign could not be saved.")}
        </div>
      ) : null}

      {summary.lowBalance ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900">
          {summary.lowBalance} live campaign{summary.lowBalance === 1 ? " has" : "s have"} 20% or less of their budget
          left. Add funds before the budget reaches zero to keep the locked rate, or pause the card.
        </div>
      ) : null}

      {!settings.sponsorsEnabled ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900">
          The sponsor system is paused, so every chat campaign is hidden on the site.{" "}
          <Link href="/admin/sponsors" className="font-semibold underline">
            Open the master switch
          </Link>
          .
        </div>
      ) : null}

      {selfServeRequests.length ? (
        <section className="card border-amber-200 bg-amber-50/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Self-serve chat bookings awaiting approval</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                The company configured these campaigns itself. Online payments book automatically; a manual transfer
                needs the payment confirmed first, then one approval here.
              </p>
            </div>
            <span className="chip bg-amber-100 text-amber-800">{selfServeRequests.length} pending</span>
          </div>
          <div className="mt-3 space-y-2">
            {selfServeRequests.map((request) => (
              <div key={request.id} className="rounded-xl border border-amber-200 bg-white/80 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink">{request.company}</p>
                    <p className="truncate text-[11px] text-muted">
                      {request.targetName} · {(request.viewsPurchased ?? 0).toLocaleString("en-IN")} views at{" "}
                      {money(request.cpm ?? 0, currency, rate)} CPM · starts {request.startsAt}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-extrabold text-ink">{money(request.price, currency, rate)}</p>
                    <span
                      className={`chip ${
                        request.paymentStatus === "paid"
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-rose-50 text-rose-600"
                      }`}
                    >
                      {request.paymentStatus === "paid" ? "Paid" : "Unpaid"}
                    </span>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <form action={reviewSponsorRequestAction} className="flex flex-1 flex-wrap items-end gap-2">
                    <input type="hidden" name="id" value={request.id} />
                    <input
                      name="note"
                      className="field min-w-[160px] flex-1 !py-1 text-xs"
                      placeholder="Admin note (payment reference…)"
                      aria-label={`Note for ${request.company}`}
                    />
                    {request.paymentStatus === "paid" ? (
                      <button name="decision" value="approve" className="btn btn-primary !py-1.5 text-xs">
                        Approve &amp; go live
                      </button>
                    ) : (
                      <Link href="/admin/payments" className="btn border border-amber-200 bg-amber-50 !py-1.5 text-xs text-amber-800">
                        Confirm payment first
                      </Link>
                    )}
                    <button name="decision" value="reject" className="btn btn-ghost !py-1.5 text-xs text-rose-600">
                      Reject
                    </button>
                  </form>
                  {request.manageToken ? (
                    <Link
                      href={`/sponsor/manage/${request.manageToken}`}
                      className="text-[11px] font-semibold text-brand hover:underline"
                    >
                      Advertiser view ↗
                    </Link>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[
          { label: "Live campaigns", value: summary.live.toLocaleString("en-IN") },
          { label: "Scheduled", value: summary.scheduled.toLocaleString("en-IN") },
          { label: "Views delivered", value: summary.viewsServed.toLocaleString("en-IN") },
          { label: "Clicks", value: summary.clicks.toLocaleString("en-IN") },
          { label: "CTR", value: `${summary.ctr.toFixed(2)}%` },
          { label: "Effective CPM", value: money(summary.effectiveCpm, currency, rate) },
          { label: "Booked value", value: money(summary.bookedValue, currency, rate) },
          { label: "Delivered value", value: money(summary.deliveredValue, currency, rate) },
        ].map((card) => (
          <div key={card.label} className="card p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{card.label}</p>
            <p className="mt-1 text-lg font-extrabold">{card.value}</p>
          </div>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className="card p-4">
          <h3 className="text-sm font-bold">New chat campaign</h3>
          <p className="mt-0.5 text-[11px] text-muted">
            Payment is collected manually. The view budget is enforced by the site, not by an honour system.
          </p>
          <div className="mt-3">
            <ChatAdForm
              ais={aisForForm}
              apps={appsForForm}
              defaultCpm={cpm}
              defaultClickRate={clickRate}
              minBudget={minBudget}
              rate={rate}
            />
          </div>
        </section>

        <div className="space-y-4">
          <section className="card p-4">
            <h3 className="text-sm font-bold">How chat billing works</h3>
            <div className="mt-3 rounded-xl border border-line bg-slate-50/70 p-3 text-[11px] leading-relaxed text-slate-600">
              <p>
                Current default rates: {money(cpm || 0, currency, rate)} per 1000 views and{" "}
                {money(clickRate || 0, currency, rate)} per click. Minimum budget {money(minBudget || 0, currency, rate)}.
              </p>
              <p className="mt-1">
                A booking pays a prepaid budget. That budget goes into the advertiser&apos;s Ad Credits wallet (virtual
                money, not real money) and is spent down per view and per click at the rates locked at booking time.
              </p>
              <p className="mt-1">
                When the budget cannot pay for another view the campaign expires. Adding funds before that keeps the locked
                rates; restarting after expiry is a new booking at the new rates. All public prices are shown in USD.
              </p>
            </div>
          </section>

          <section className="card p-4">
            <h3 className="text-sm font-bold">List placement insights</h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
              Day-priced rows now count impressions and clicks too, with per-placement reports.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Placement views</p>
                <p className="mt-0.5 text-lg font-extrabold">{placementTotals.views.toLocaleString("en-IN")}</p>
              </div>
              <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Clicks</p>
                <p className="mt-0.5 text-lg font-extrabold">{placementTotals.clicks.toLocaleString("en-IN")}</p>
              </div>
            </div>
            <div className="admin-table-scroll mt-2">
              <table className="admin-table w-full text-xs">
                <thead>
                  <tr className="border-b border-line text-left text-[10px] uppercase tracking-wide text-slate-500">
                    <th className="p-1.5">Placement</th>
                    <th className="p-1.5 text-right">Views</th>
                    <th className="p-1.5 text-right">Clicks</th>
                    <th className="p-1.5 text-right">CTR</th>
                    <th className="p-1.5 text-right">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {placements.slice(0, 12).map((row) => (
                    <tr key={row.id}>
                      <td className="p-1.5">
                        <p className="font-medium text-ink">{row.name}</p>
                        <p className="text-[10px] text-muted">{row.label}</p>
                      </td>
                      <td className="p-1.5 text-right">{row.views.toLocaleString("en-IN")}</td>
                      <td className="p-1.5 text-right">{row.clicks.toLocaleString("en-IN")}</td>
                      <td className="p-1.5 text-right">{row.ctr.toFixed(2)}%</td>
                      <td className="p-1.5 text-right">
                        <Link href={row.reportHref} className="font-semibold text-brand hover:underline">
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {placements.length === 0 ? <p className="py-3 text-xs text-muted">No list placements yet.</p> : null}
            </div>
          </section>
        </div>
      </div>

      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Chat campaigns ({ads.length})</h3>
            <p className="mt-0.5 text-[11px] text-muted">
              A finished campaign disappears from chat automatically. Pausing keeps the counters and the report.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip bg-slate-100 text-slate-500">
              Delivered {money(summary.deliveredValue, currency, rate)}
            </span>
            <form action={toggleAllChatAdsAction}>
              <input type="hidden" name="state" value="pause" />
              <button className="btn btn-ghost !px-2 !py-1.5 text-xs">Pause all</button>
            </form>
            <form action={toggleAllChatAdsAction}>
              <input type="hidden" name="state" value="resume" />
              <button className="btn btn-ghost !px-2 !py-1.5 text-xs">Resume all</button>
            </form>
          </div>
        </div>

        <div className="mt-3 space-y-2">
          {ads.map((ad) => {
            const creative = chatAdCreative(db, ad);
            const status = chatAdStatus(ad);
            const progress = chatAdProgress(ad);
            const info = chatAdAnalytics(ad);
            return (
              <div key={ad.id} className="rounded-xl border border-line bg-slate-50/50 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <AiLogo
                    slug={creative.slug}
                    logo={creative.logo}
                    color={creative.color}
                    size={34}
                    rounded="rounded-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-sm font-bold text-ink">{ad.name}</p>
                      <span className={`chip ${STATUS_STYLE[status] ?? "bg-slate-100 text-slate-500"}`}>{status}</span>
                      <span className="chip bg-white text-slate-600">{creative.name}</span>
                      <span className={`chip ${ad.requestId ? "bg-sky-50 text-sky-700" : "bg-slate-100 text-slate-500"}`}>
                        {ad.requestId ? "Self-serve" : "Admin added"}
                      </span>
                    </div>
                    <p className="truncate text-[11px] text-muted">
                      {ad.advertiserEmail} · locked {money(chatAdTerms(ad).viewRate, currency, rate)} / 1000 views +{" "}
                      {money(chatAdTerms(ad).clickRate, currency, rate)} / click · device {normalizeDevice(ad.device)} · created{" "}
                      {ad.createdAt.slice(0, 10)}
                    </p>
                    <p className="truncate text-[10px] text-slate-500">
                      Budget {money(chatAdTerms(ad).budget, currency, rate)} · spent {money(chatAdTerms(ad).spent, currency, rate)} · left{" "}
                      {money(Math.max(0, chatAdTerms(ad).remaining), currency, rate)} · wallet{" "}
                      {money(walletBalance(db, ad.advertiserEmail), currency, rate)} · daily cap{" "}
                      {ad.dailyCap ? money(ad.dailyCap, currency, rate) : "off"}
                      {chatAdLowBalance(ad) && status === "Running" ? " · ⚠ low balance (≤20%)" : ""}
                    </p>
                    <p className="truncate text-[10px] text-slate-500">
                      {info.viewsPerDay.toLocaleString("en-IN")} views/day · projected finish{" "}
                      {info.projectedFinish ?? "waiting for views"} ·{" "}
                      {info.daysLeft != null ? `${info.daysLeft} days to day cap` : "no day cap"}
                      {ad.company ? ` · ${ad.company}` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-bold text-ink">
                      {ad.viewsServed.toLocaleString("en-IN")} / {ad.viewsPurchased.toLocaleString("en-IN")} views
                    </p>
                    <p className="text-[10px] text-muted">
                      {chatAdViewsLeft(ad).toLocaleString("en-IN")} left · {ad.clicks.toLocaleString("en-IN")} clicks ·{" "}
                      {ad.viewsServed > 0 ? ((ad.clicks / ad.viewsServed) * 100).toFixed(2) : "0.00"}% CTR
                    </p>
                  </div>
                </div>

                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
                  <span
                    className={`block h-full rounded-full ${progress >= 100 ? "bg-indigo-500" : "bg-emerald-500"}`}
                    style={{ width: `${progress}%` }}
                  />
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                  <span>
                    Booked <strong>{money(chatAdBookedValue(ad), currency, rate)}</strong> · delivered{" "}
                    <strong>{money(chatAdDeliveredValue(ad), currency, rate)}</strong>
                  </span>
                  <Link href={chatAdReportPath(ad.reportToken)} className="font-semibold text-brand hover:underline">
                    Advertiser report ↗
                  </Link>
                  <form action={topUpChatAdAction} className="ml-auto flex items-center gap-1">
                    <input type="hidden" name="id" value={ad.id} />
                    <input type="hidden" name="currency" value="USD" />
                    <input
                      name="amount"
                      type="number"
                      min={1}
                      max={1000000}
                      step="0.01"
                      defaultValue={10}
                      aria-label={`Budget to add to ${ad.name}`}
                      className="field !w-20 !py-1 text-xs"
                    />
                    <button className="btn btn-ghost !px-2 !py-1 text-xs">
                      {status === "Expired" ? "Add budget (new rate)" : "Add budget"}
                    </button>
                  </form>
                  {status === "Expired" ? (
                    <form action={restartChatAdAction}>
                      <input type="hidden" name="id" value={ad.id} />
                      <button className="btn btn-ghost !px-2 !py-1 text-xs">Restart (wallet, new rate)</button>
                    </form>
                  ) : (
                    <form action={toggleChatAdAction}>
                      <input type="hidden" name="id" value={ad.id} />
                      <button
                        className="btn btn-ghost !px-2 !py-1 text-xs"
                        disabled={chatAdTerms(ad).remaining + 1e-9 < chatAdTerms(ad).viewCost || Boolean(ad.expiredAt)}
                      >
                        {ad.active ? "Pause" : "Resume"}
                      </button>
                    </form>
                  )}
                  <form action={deleteChatAdAction}>
                    <input type="hidden" name="id" value={ad.id} />
                    <DeleteButton label="Delete" message={`Remove the chat campaign ${ad.name}?`} />
                  </form>
                </div>
              </div>
            );
          })}
          {ads.length === 0 ? (
            <p className="rounded-xl border border-line bg-slate-50/60 p-6 text-center text-sm text-muted">
              No chat campaigns yet. Create one above and it appears in every community room.
            </p>
          ) : null}
        </div>
      </section>

      <section className="card p-4">
        <h3 className="text-sm font-bold">Ad Credits wallets</h3>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
          Prepaid virtual balance per advertiser email. Budget from every chat booking or top-up lands here; views and
          clicks spend from it. It cannot be withdrawn. Leftover money stays in the wallet for the next booking.
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div>
            {wallets.length === 0 ? (
              <p className="rounded-xl border border-line bg-slate-50/60 p-4 text-xs text-muted">No wallets yet.</p>
            ) : (
              <div className="admin-table-scroll">
                <table className="admin-table w-full text-xs">
                  <thead>
                    <tr className="border-b border-line text-left text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="p-1.5">Advertiser</th>
                      <th className="p-1.5 text-right">Balance</th>
                      <th className="p-1.5">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {wallets.map((wallet) => (
                      <tr key={wallet.email}>
                        <td className="p-1.5">
                          <p className="font-medium text-ink">{wallet.name || wallet.email}</p>
                          <p className="text-[10px] text-muted">{wallet.email}</p>
                        </td>
                        <td className="p-1.5 text-right font-semibold">{money(wallet.balance, currency, rate)}</td>
                        <td className="p-1.5 text-[10px] text-muted">{wallet.updatedAt.slice(0, 10)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {walletLedger.length > 0 ? (
              <div className="mt-3">
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted">Recent ledger</p>
                <ul className="mt-1 space-y-1 text-[10.5px] text-slate-600">
                  {walletLedger.map((row) => (
                    <li key={row.id} className="flex justify-between gap-2 border-b border-line/60 pb-1">
                      <span className="truncate">
                        <strong className={row.amount >= 0 ? "text-emerald-700" : "text-rose-600"}>
                          {row.amount >= 0 ? "+" : "−"}
                          {money(Math.abs(row.amount), currency, rate)}
                        </strong>{" "}
                        {row.email} · {row.note}
                      </span>
                      <span className="shrink-0 text-muted">{row.at.slice(5, 16).replace("T", " ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <form action={creditAdWalletAction} className="grid gap-2 rounded-xl border border-line bg-slate-50/60 p-3 sm:grid-cols-2">
            <div>
              <label className="label !text-[10px]" htmlFor="walletEmail">
                Advertiser email
              </label>
              <input id="walletEmail" name="email" type="email" required className="field !py-1.5 text-xs" placeholder="ads@acme.com" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="walletName">
                Name (optional)
              </label>
              <input id="walletName" name="name" className="field !py-1.5 text-xs" placeholder="Acme AI" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="walletAmount">
                Amount (USD, negative removes)
              </label>
              <input type="hidden" name="currency" value="USD" />
              <input id="walletAmount" name="amount" type="number" required step="0.01" className="field !py-1.5 text-xs" placeholder="10" />
            </div>
            <div>
              <label className="label !text-[10px]" htmlFor="walletNote">
                Note
              </label>
              <input id="walletNote" name="note" className="field !py-1.5 text-xs" placeholder="Bank transfer / bonus / correction" />
            </div>
            <button className="btn btn-primary !py-2 text-xs sm:col-span-2">Adjust Ad Credits</button>
          </form>
        </div>
      </section>

      <section className="card border-rose-200/80 bg-rose-50/30 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Paid campaign control</h3>
            <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-muted">
              Close a paid campaign with a written reason. The campaign stops serving immediately, the undelivered
              share is refunded pro rata, and a payment can only ever be refunded once.
            </p>
          </div>
          <span className="chip bg-rose-100 text-rose-700">{refundRows.length} paid</span>
        </div>

        <div className="mt-3 space-y-2">
          {refundRows.length === 0 ? (
            <p className="rounded-xl border border-line bg-white/70 p-4 text-center text-sm text-muted">
              No paid campaign has an order attached yet.
            </p>
          ) : null}
          {refundRows.map((row) => (
            <div key={`${row.kind}-${row.id}`} className="rounded-xl border border-line bg-white/80 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-ink">{row.name}</p>
                  <p className="truncate text-[11px] text-muted">{row.detail}</p>
                  <p className="text-[11px] text-slate-600">
                    {row.delivered} · refund {formatConvertedMoney(row.refundAmount, "USD", rate)}
                  </p>
                  {row.cancelled ? (
                    <p className="mt-0.5 text-[11px] font-semibold text-rose-700">Cancelled — {row.cancelReason}</p>
                  ) : null}
                </div>
                {row.refundStatus ? (
                  <span
                    className={`chip ${
                      row.refundStatus === "Refunded"
                        ? "bg-emerald-50 text-emerald-700"
                        : row.refundStatus === "Refund failed"
                          ? "bg-rose-50 text-rose-600"
                          : "bg-amber-50 text-amber-700"
                    }`}
                  >
                    {row.refundStatus}
                  </span>
                ) : null}
              </div>

              {!row.cancelled ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-[11px] font-semibold text-rose-700">
                    Cancel this campaign and refund the undelivered part
                  </summary>
                  <form action={cancelPaidCampaignAction} className="mt-2 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="kind" value={row.kind} />
                    <input type="hidden" name="id" value={row.id} />
                    <input type="hidden" name="back" value="/admin/ads" />
                    <div>
                      <label className="label !text-[10px]" htmlFor={`reason_code_${row.id}`}>
                        Reason
                      </label>
                      <select
                        id={`reason_code_${row.id}`}
                        name="reasonCode"
                        defaultValue="policy"
                        className="field !py-1 text-xs"
                      >
                        {Object.entries(CANCELLATION_REASON_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="min-w-[220px] flex-1">
                      <label className="label !text-[10px]" htmlFor={`reason_${row.id}`}>
                        What happened (at least 10 characters)
                      </label>
                      <input
                        id={`reason_${row.id}`}
                        name="reason"
                        required
                        minLength={10}
                        maxLength={240}
                        className="field !py-1 text-xs"
                        placeholder="Creative claimed a result the advertiser could not support"
                      />
                    </div>
                    <button
                      className="btn !border-rose-300 !bg-rose-600 !py-1 text-xs text-white"
                      disabled={row.refundStatus === "Refunded"}
                    >
                      Cancel and refund
                    </button>
                  </form>
                  <p className="mt-1 text-[10px] leading-relaxed text-muted">
                    The refund is {row.refundStatus === "" ? "calculated from what was delivered" : "already recorded"}{" "}
                    and goes out once per payment. A closed campaign never goes live again.
                  </p>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
