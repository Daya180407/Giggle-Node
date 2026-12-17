import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requestChatTopUpAction, restartChatAdAction } from "@/app/actions";
import SponsorManageForm from "@/components/SponsorManageForm";
import {
  chatAdAnalytics,
  chatAdLowBalance,
  chatAdRates,
  chatAdReportPath,
  chatAdStatus,
  chatAdTerms,
  isChatAdLive,
  placementAnalytics,
  placementReportPath,
  walletBalance,
} from "@/lib/ads";
import { getCategories } from "@/lib/categories";
import { displayCurrency, exchangeRateLabel, inrPerUsd } from "@/lib/currency";
import { requestCountry } from "@/lib/payment-flow";
import { getSiteSettings } from "@/lib/settings";
import { allApps } from "@/lib/software";
import {
  money,
  placementListLabel,
  slotMeta,
  sponsorCategoryPrice,
  sponsorEnded,
  sponsorPrices,
  sponsorSlotAvailabilityMap,
  sponsorToday,
} from "@/lib/sponsors";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Manage your sponsored booking",
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ saved?: string; error?: string; currency?: string }>;
};

const ERRORS: Record<string, string> = {
  target: "Pick the listing you want to promote.",
  list: "That list does not match the listing type.",
  slot: "That position is already booked or not valid for this list. Pick a free one.",
  category: "That tool is not in this category's ranking. Choose its own category or the all-AI leaderboard.",
  creative: "Write a headline and description of at least 4 characters.",
  url: "The destination URL must start with http:// or https://.",
  views: "Views bought must be between 100 and 5,000,000.",
  live: "This campaign has finished or expired, so it can no longer be edited.",
  rejected: "This booking was rejected, so it cannot be edited.",
  budget: "Enter a budget of at least the minimum.",
  wallet: "The wallet balance is too low to restart. Add funds first.",
  payment: "Could not open the checkout. Please try again.",
  notfound: "That campaign no longer exists.",
};

/**
 * The advertiser's private self-serve page. Its unguessable token is the only
 * credential: it shows the booking status and analytics, and lets the company
 * correct a wrong tool, position or creative without waiting for support.
 */
export default async function SponsorManagePage({ params, searchParams }: Props) {
  const { token } = await params;
  const { saved, error, currency: wantedCurrency } = await searchParams;
  const db = readDb();
  const request = (db.sponsorRequests ?? []).find((row) => row.manageToken === token);
  if (!request) notFound();

  const settings = getSiteSettings(db);
  const country = await requestCountry();
  const currency = displayCurrency(country, wantedCurrency);
  const otherCurrency = currency === "INR" ? "USD" : "INR";
  const rate = inrPerUsd(settings.appearance);
  const minBudget = chatAdRates(db).minBudget;
  const kind = request.kind === "chat" ? "chat" : "placement";
  const categories = getCategories(db);
  const categoryNames = new Map(categories.map((category) => [category.slug, category.name]));
  const catName = (slug: string) => categoryNames.get(slug) ?? slug;
  const placement = (db.sponsorPlacements ?? []).find(
    (row) => row.id === request.placementId || row.requestId === request.id,
  );
  const chatAd = (db.chatAds ?? []).find((row) => row.id === request.chatAdId || row.requestId === request.id);
  const payments = (db.payments ?? [])
    .filter((payment) => payment.sponsorRequestId === request.id)
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const payment = payments[0];
  const paid = request.paymentStatus === "paid";
  const openPayment = !paid ? payments.find((row) => row.status !== "paid") : undefined;

  const placementInfo = placement ? placementAnalytics(placement) : null;
  const chatInfo = chatAd ? chatAdAnalytics(chatAd) : null;
  // Running campaigns stay editable so a wrong tool or position can be fixed;
  // a finished / expired booking is closed.
  const locked = Boolean(
    (chatAd &&
      (chatAd.expiredAt ||
        !isChatAdLive(chatAd) ||
        chatAdTerms(chatAd).remaining + 1e-9 < chatAdTerms(chatAd).viewCost ||
        chatAdStatus(chatAd) === "Expired")) ||
      (placement && sponsorEnded(placement.until)),
  );
  const walletTotal = walletBalance(db, request.email);
  const chatTermsNow = chatAd ? chatAdTerms(chatAd) : null;
  const canEdit = request.status !== "rejected" && !locked;

  const status = chatAd
    ? chatAdStatus(chatAd)
    : placementInfo?.status ??
      (request.status === "rejected"
        ? "Rejected"
        : paid
          ? "Awaiting admin approval"
          : "Awaiting payment");
  const statusStyle =
    status === "Running"
      ? "bg-emerald-50 text-emerald-700"
      : status === "Scheduled"
        ? "bg-sky-50 text-sky-700"
        : status === "Finished"
          ? "bg-indigo-50 text-indigo-700"
          : status === "Rejected"
            ? "bg-rose-50 text-rose-600"
            : "bg-amber-50 text-amber-700";
  const reportHref = chatAd
    ? chatAdReportPath(chatAd.reportToken)
    : placement
      ? placementReportPath(placement)
      : null;
  // A paid booking can be moved to the next free slot when the chosen one was
  // taken; the placement row is the truth once it exists.
  const bookingSlot = placement?.slot ?? request.slot;
  const bookingListKey = placement?.listKey ?? request.listKey;
  const listLabel =
    kind === "chat"
      ? "Community chat · all rooms"
      : placementListLabel({ targetType: request.targetType, listKey: bookingListKey }, catName);
  const startDay = request.startsAt ?? sponsorToday();
  const availability = sponsorSlotAvailabilityMap(db, startDay, request.days ?? 30, placement?.id ?? null);
  const prices = sponsorPrices(db);
  const categoryPrices = Object.fromEntries(categories.map((category) => [category.slug, sponsorCategoryPrice(db, category.slug)]));
  const ais = db.ai
    .filter((ai) => !ai.hidden)
    .map((ai) => ({ id: ai.id, name: ai.name, categoryName: catName(ai.category) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const apps = allApps(db.customApps)
    .map((app) => ({ slug: app.slug, name: app.name, kind: app.kind }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="eyebrow">{settings.siteName} · advertiser self-service</p>
          <h1 className="display mt-1 text-2xl text-ink sm:text-3xl">{request.company}</h1>
          <p className="mt-1 text-sm text-muted">
            {request.targetName} · {listLabel}
            {kind === "placement" ? ` · ${slotMeta(bookingSlot)?.short ?? bookingSlot}` : ""}
          </p>
        </div>
        <span className={`chip ${statusStyle}`}>{status}</span>
      </div>

      {saved ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          {saved === "restart"
            ? "Campaign restarted as a new booking at the current rates. The new budget came from your Ad Credits wallet."
            : "Booking updated. Availability and the quote were checked again."}
        </div>
      ) : null}
      {chatAd && !locked && chatAdLowBalance(chatAd) ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900">
          <strong>Budget is low (20% or less left).</strong> Add funds before it reaches zero to keep the same locked
          rates. If the card expires, restarting is a new booking at the new rates.
        </div>
      ) : null}
      {locked && kind === "chat" && chatAd ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          <strong>Budget over — this campaign has expired.</strong> The old rate no longer applies. Restart it below as a
          new booking; the current rates will apply and the budget will come from your wallet balance (₹{walletTotal.toLocaleString("en-IN")}).
        </div>
      ) : null}
      {error ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          {ERRORS[error] ?? "That change could not be saved."}
        </div>
      ) : null}

      {!paid ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm leading-relaxed text-amber-900">
          <strong>Not paid yet.</strong> {openPayment ? <>Reference {openPayment.reference}. </> : null}
          Pay online and it books itself, or use the manual UPI/bank details on the checkout page — a manual transfer
          needs one admin approval after the money is confirmed.
          {openPayment ? (
            <Link href={`/checkout/${openPayment.id}`} className="ml-1 font-semibold underline">
              Open checkout →
            </Link>
          ) : null}
        </div>
      ) : request.status === "pending" ? (
        <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 text-sm leading-relaxed text-sky-900">
          <strong>Payment received.</strong> A manual transfer is confirmed, and an admin approval puts the booking
          live. You can still correct the tool or position below before it starts.
        </div>
      ) : null}

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[
          {
            label: kind === "chat" ? "Views delivered" : "Impressions",
            value: (chatInfo ? chatAd!.viewsServed : placementInfo?.views ?? 0).toLocaleString("en-IN"),
          },
          { label: "Clicks", value: (chatInfo ? chatAd!.clicks : placementInfo?.clicks ?? 0).toLocaleString("en-IN") },
          { label: "CTR", value: `${(chatInfo ? chatInfo.ctr : placementInfo?.ctr ?? 0).toFixed(2)}%` },
          {
            label: kind === "chat" ? "Views left" : "Days left",
            value: chatInfo
              ? chatInfo.viewsLeft.toLocaleString("en-IN")
              : placementInfo?.daysLeft != null
                ? `${placementInfo.daysLeft} days`
                : "—",
          },
        ].map((card) => (
          <div key={card.label} className="card p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{card.label}</p>
            <p className="mt-1 text-xl font-extrabold">{card.value}</p>
          </div>
        ))}
      </div>

      {chatInfo ? (
        <section className="card mt-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Delivery analytics</h2>
            <span className="text-xs text-muted">
              {chatAd!.viewsServed.toLocaleString("en-IN")} of {chatAd!.viewsPurchased.toLocaleString("en-IN")} views ·{" "}
              {chatInfo.progress}%
            </span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
            <span
              className={`block h-full rounded-full ${chatInfo.progress >= 100 ? "bg-indigo-500" : "bg-emerald-500"}`}
              style={{ width: `${chatInfo.progress}%` }}
            />
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {[
              { label: "Views / day", value: chatInfo.viewsPerDay.toLocaleString("en-IN") },
              { label: "Projected finish", value: chatInfo.projectedFinish ?? "Waiting for the first views" },
              {
                label: chatInfo.daysLeft != null ? "Days to day cap" : "Pace",
                value: chatInfo.daysLeft != null ? `${chatInfo.daysLeft} days` : `${chatInfo.viewsPerDay.toLocaleString("en-IN")} views/day`,
              },
              { label: "Booked value", value: money(chatInfo.bookedValue, currency, rate) },
              { label: "Delivered value", value: money(chatInfo.deliveredValue, currency, rate) },
              { label: "Effective CPM", value: money(chatInfo.effectiveCpm, currency, rate) },
            ].map((row) => (
              <div key={row.label} className="rounded-lg border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-muted">{row.label}</p>
                <p className="text-sm font-bold text-ink">{row.value}</p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
            Pace is derived from the views already delivered since the start date. The card stops by itself when the
            bought views are delivered{request.until ? ` or on ${request.until}` : ""}.
          </p>
        </section>
      ) : placementInfo ? (
        <section className="card mt-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Delivery analytics</h2>
            <span className="text-xs text-muted">
              {placementInfo.daysRun} of {placementInfo.days} booked days · {placementInfo.status}
            </span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
            <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${placementInfo.progress}%` }} />
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {[
              { label: "Impressions / day", value: placementInfo.viewsPerDay.toLocaleString("en-IN") },
              { label: "Days left", value: placementInfo.daysLeft != null ? `${placementInfo.daysLeft} days` : "Open-ended" },
              { label: "Progress", value: `${placementInfo.progress}%` },
              { label: "Booked value", value: money(placementInfo.bookedValue, currency, rate) },
              { label: "Value delivered", value: money(placementInfo.deliveredValue, currency, rate) },
              { label: "Start", value: startDay },
            ].map((row) => (
              <div key={row.label} className="rounded-lg border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-muted">{row.label}</p>
                <p className="text-sm font-bold text-ink">{row.value}</p>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <section className="card mt-4 p-4 text-sm leading-relaxed text-slate-600">
          Analytics start as soon as the booking goes live.{" "}
          {kind === "chat"
            ? request.topUpAdId
              ? `₹${Math.round(request.budget ?? request.price ?? 0).toLocaleString("en-IN")} top-up will be added to your chat budget at the locked view and click rates once payment is confirmed.`
              : `₹${Math.round(request.budget ?? request.price ?? 0).toLocaleString("en-IN")} chat budget is reserved at ₹${Math.round(request.viewRate ?? request.cpm ?? 0).toLocaleString("en-IN")} per 1000 views + ₹${Math.round(request.clickRate ?? 0).toLocaleString("en-IN")} per click.`
            : `The card is reserved for ${request.days ?? 30} days from ${startDay}.`}
        </section>
      )}

      {kind === "chat" ? (
        <section className="card mt-4 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">Ad Credits wallet</h2>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Virtual ad balance for {request.email}. It is not real money and cannot be withdrawn; views and clicks
                spend from it at the campaign&apos;s locked rates.
              </p>
            </div>
            <span className="chip bg-emerald-50 text-emerald-700">{money(walletTotal, currency, rate)} Ad Credits</span>
          </div>
          {chatAd && chatTermsNow ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-muted">Campaign budget</p>
                <p className="text-sm font-bold text-ink">
                  {money(chatTermsNow.budget, currency, rate)} · spent {money(chatTermsNow.spent, currency, rate)}
                </p>
              </div>
              <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-muted">Budget left</p>
                <p className="text-sm font-bold text-ink">{money(chatTermsNow.remaining, currency, rate)}</p>
              </div>
              <div className="rounded-lg border border-line bg-slate-50/70 p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-muted">Locked rates</p>
                <p className="text-sm font-bold text-ink">
                  {money(chatTermsNow.viewRate, currency, rate)} / 1000 views · {money(chatTermsNow.clickRate, currency, rate)} / click
                </p>
              </div>
            </div>
          ) : null}
          {chatAd ? (
            locked ? (
              <form action={restartChatAdAction} className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                <input type="hidden" name="token" value={token} />
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-semibold text-ink">Restart at the current rates</p>
                  <p className="text-[10.5px] leading-relaxed text-muted">
                    New rates: {chatAdRates(db).viewRate} per 1000 views + {chatAdRates(db).clickRate} per click. The new
                    budget is your wallet balance ({money(walletTotal, currency, rate)}). Minimum budget is ₹{minBudget.toLocaleString("en-IN")}.
                  </p>
                </div>
                <button className="btn btn-primary !py-2 text-xs">Restart (new rate)</button>
              </form>
            ) : (
              <form action={requestChatTopUpAction} className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-line bg-slate-50/60 p-3">
                <input type="hidden" name="token" value={token} />
                <div>
                  <label className="label !text-[10px]" htmlFor="topUpAmount">
                    Add budget (₹)
                  </label>
                  <input id="topUpAmount" name="amount" type="number" min={1} max={100000000} step={1} defaultValue={1000} className="field !w-32 !py-1 text-xs" />
                </div>
                <button className="btn btn-primary !py-2 text-xs">Add funds</button>
                <p className="w-full text-[10.5px] leading-relaxed text-muted">
                  Adding funds before the budget reaches zero keeps this campaign&apos;s locked rates. The payment opens
                  the checkout; the amount is credited to your wallet and added to this campaign.
                </p>
              </form>
            )
          ) : null}
        </section>
      ) : null}

      <div className="mt-4">
        <SponsorManageForm
          token={token}
          kind={kind}
          canEdit={canEdit}
          ais={ais}
          apps={apps}
          categories={categories.map((category) => ({ slug: category.slug, name: category.name }))}
          prices={prices}
          categoryPrices={categoryPrices}
          availability={availability}
          currency={currency}
          rate={rate}
          chatCpm={Math.max(0, Math.round(chatTermsNow?.viewRate ?? request.viewRate ?? request.cpm ?? 0))}
          chatClickRate={Math.max(0, Math.round(chatTermsNow?.clickRate ?? request.clickRate ?? 0))}
          minBudget={minBudget}
          initial={{
            targetType: request.targetType,
            targetId: request.targetId,
            listKey: bookingListKey,
            slot: bookingSlot,
            startsAt: startDay,
            days: request.days ?? 30,
            viewsPurchased: request.viewsPurchased ?? 1000,
            headline: request.headline ?? "",
            body: request.body ?? "",
            ctaLabel: request.ctaLabel ?? "Learn more",
            url: request.url ?? "",
            dayCap: kind === "chat" ? (request.days ?? 0) : 0,
            paid,
            device: chatAd?.device ?? placement?.device ?? request.device ?? "all",
            budget: chatTermsNow?.budget ?? request.budget ?? request.price,
          }}
        />
      </div>

      <section className="card mt-4 p-4">
        <h2 className="text-sm font-bold">Booking details</h2>
        <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Advertiser</dt>
            <dd className="font-semibold text-ink">{request.email}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Quote</dt>
            <dd className="font-semibold text-ink">{money(request.price, currency, rate)}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Reference</dt>
            <dd className="font-mono font-semibold text-ink">{payment?.reference ?? "—"}</dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1.5">
            <dt className="text-muted">Dates</dt>
            <dd className="font-semibold text-ink">
              {startDay} → {request.until ?? (kind === "chat" ? "until views delivered" : "30 days")}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
          Indian visitors see rupees; other countries see dollars at {exchangeRateLabel(rate)}. {" "}
          <Link href={`/sponsor/manage/${token}?currency=${otherCurrency}`} className="font-semibold text-brand hover:underline">
            Show in {otherCurrency}
          </Link>
          . The order is charged in INR; a card issuer converts at its live rate.
        </p>
      </section>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <Link href="/sponsor" className="text-sm font-semibold text-brand hover:underline">
          ← Sponsorship options
        </Link>
        <div className="flex flex-wrap gap-2">
          {reportHref ? (
            <Link href={reportHref} className="btn btn-ghost !py-2 text-xs">
              Full report ↗
            </Link>
          ) : null}
          <span className="self-center text-[10px] text-muted">Private link — do not share publicly.</span>
        </div>
      </div>
    </div>
  );
}
