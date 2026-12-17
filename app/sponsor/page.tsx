import type { Metadata } from "next";
import Link from "next/link";
import SponsorRequestForm from "@/components/SponsorRequestForm";
import { getCategories } from "@/lib/categories";
import { chatAdRates } from "@/lib/ads";
import { displayCurrency, inrPerUsd } from "@/lib/currency";
import { requestCountry } from "@/lib/payment-flow";
import { onlinePaymentsEnabled } from "@/lib/payments";
import { getSiteSettings } from "@/lib/settings";
import {
  money,
  SPONSOR_SLOTS,
  sponsorCategoryPrice,
  sponsorPrices,
  sponsorSlotAvailabilityMap,
} from "@/lib/sponsors";
import { allApps } from "@/lib/software";
import { requestDb } from "@/lib/request-db";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sponsor GiggleNode — sponsored AI & app placements",
  description:
    "Put your AI tool, app or software in front of people actively comparing tools. Sponsored rows are always labelled and never change the ratings or the real ranking.",
  alternates: { canonical: "/sponsor" },
};

export default async function SponsorPage({
  searchParams,
}: {
  searchParams: Promise<{ currency?: string; ai?: string; target?: string }>;
}) {
  const { currency: wantedCurrency, ai: wantedAi, target: wantedTarget } = await searchParams;
  const db = await requestDb();
  const settings = getSiteSettings(db);
  const online = onlinePaymentsEnabled(settings.payments);
  const bookingsOpen = settings.slotBookingOpen;
  const chatBookingOpen = settings.chatAdsBookingOpen;
  // Public prices are always shown in USD; internal ledger amounts stay INR.
  const country = await requestCountry();
  const currency = displayCurrency(country, wantedCurrency);
  const rate = inrPerUsd(settings.appearance);
  const prices = sponsorPrices(db);
  const availability = sponsorSlotAvailabilityMap(db);
  const chatRates = chatAdRates(db);
  const cpm = chatRates.viewRate;
  const categories = getCategories(db);
  // Every category has its own top-3 price (fallback: the shared top-3 price).
  const categoryPrices = Object.fromEntries(categories.map((category) => [category.slug, sponsorCategoryPrice(db, category.slug)]));
  const categoryNames = new Map(categories.map((category) => [category.slug, category.name]));
  const ais = db.ai
    .filter((ai) => !ai.hidden)
    .map((ai) => ({
      id: ai.id,
      name: ai.name,
      categoryName: categoryNames.get(ai.category) ?? ai.category,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const apps = allApps(db.customApps)
    .map((app) => ({ slug: app.slug, name: app.name, kind: app.kind }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const requestedAi = String(wantedAi ?? "").trim();
  const requestedTarget = String(wantedTarget ?? "").trim();
  const initialTarget =
    requestedAi && ais.some((ai) => ai.id === requestedAi)
      ? `ai:${requestedAi}`
      : requestedTarget && (ais.some((ai) => `ai:${ai.id}` === requestedTarget) || apps.some((app) => `app:${app.slug}` === requestedTarget))
        ? requestedTarget
        : undefined;

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <header className="text-center">
        <span className="chip chip-brand mx-auto">💼 Advertise</span>
        <h1 className="display mt-3 text-3xl text-ink sm:text-4xl">Sponsor GiggleNode</h1>
        <p className="mx-auto mt-2 max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base">
          Get your AI tool, app or software in front of people who are actively comparing tools. Set up everything
          yourself — the product, the exact position, the creative and the dates. Your card is always labelled{" "}
          <strong>Sponsored</strong> and keeps its real rank, so the leaderboard stays honest.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2 text-[11px]">
          <span className="chip bg-emerald-50 text-emerald-700">Always labelled</span>
          <span className="chip bg-slate-100 text-slate-600">Ratings &amp; rank untouched</span>
          <span className="chip bg-slate-100 text-slate-600">
            {online ? "Secure UPI / card checkout" : "Manual invoice · UPI / bank"}
          </span>
          {!bookingsOpen ? (
            <span className="chip bg-amber-50 text-amber-800">List bookings paused</span>
          ) : null}
          {!chatBookingOpen ? (
            <span className="chip bg-amber-50 text-amber-800">Chat bookings paused</span>
          ) : null}
        </div>
      </header>

      {!bookingsOpen || !chatBookingOpen ? (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] leading-relaxed text-amber-900">
          {!bookingsOpen ? (
            <p>
              <strong>List placements are paused for now.</strong> Cards that are already booked keep running until their
              last day at their locked price.
            </p>
          ) : null}
          {!chatBookingOpen ? (
            <p>
              <strong>New chat campaigns are paused for now.</strong> Running chat campaigns keep going at their locked
              view and click rates.
            </p>
          ) : null}
        </div>
      ) : null}

      <section className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="eyebrow">Price list</p>
            <h2 className="display mt-1 text-xl text-ink sm:text-2xl">Where you can appear</h2>
          </div>
          <span className="text-[11px] text-muted">
            {bookingsOpen ? "Per month · 1, 3, 6 or 12 months" : "List prices per month for when bookings reopen"} · shown in USD
          </span>
        </div>
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {SPONSOR_SLOTS.map((slot) => (
            <div
              key={slot.key}
              className={`card p-4 ${slot.key === "top3" ? "border-amber-200 bg-gradient-to-b from-amber-50/80 to-white" : ""}`}
            >
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                {slot.key === "top3" ? "Best visibility" : `Position ${slot.position}`}
              </p>
              <p className="mt-1 text-sm font-bold text-ink">{slot.short}</p>
              <p className="mt-2 text-xl font-extrabold text-ink">
                {money(prices[slot.key], currency, rate)}
                <span className="ml-1 text-[10px] font-normal text-muted">/ month</span>
              </p>
              <p className="mt-2 text-[11px] leading-relaxed text-muted">{slot.blurb}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 card p-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="eyebrow">Category sponsorships</p>
              <h3 className="display mt-1 text-base text-ink">Top-3 podium price per category</h3>
            </div>
            <span className="text-[11px] text-muted">Per month · all categories</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {categories.map((category) => (
              <div key={category.slug} className="rounded-xl border border-line bg-slate-50/60 px-2.5 py-2">
                <p className="truncate text-[11px] font-semibold text-slate-600">
                  {category.emoji} {category.name}
                </p>
                <p className="mt-0.5 text-sm font-extrabold text-ink">
                  {money(categoryPrices[category.slug] ?? prices.top3, currency, rate)}
                  <span className="ml-1 text-[10px] font-normal text-muted">/ month</span>
                </p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
            A category podium books the extra card right after that category&apos;s champion. List prices are per month.
            Book 3 months for 2% off, 6 months for 5% off or 12 months for 10% off — the discount is applied when you
            choose the booking length in the form. Your card issuer converts at its live rate at checkout.
          </p>
        </div>
      </section>

      <section className="mt-10 grid gap-3 sm:grid-cols-3">
        {[
          {
            step: "01",
            title: bookingsOpen ? "Pick the tool and position" : "Pick the tool and the campaign",
            body: bookingsOpen
              ? "Booked positions show their end date and cannot be bought twice. Free positions can be booked for today or a future start date."
              : "List positions are paused for now, so the form sells chat campaigns by views. The price list stays up for when bookings reopen.",
          },
          {
            step: "02",
            title: online ? "Pay online — it goes live" : "Pay, then admin approval",
            body: online
              ? "Pay on the secure checkout — UPI from India, card or netbanking from anywhere. Razorpay confirms the money and the campaign starts automatically."
              : "Manual transfer is on: pay by UPI or bank, and an admin approves the booking once the money is confirmed.",
          },
          {
            step: "03",
            title: "Change or track it yourself",
            body: "Every booking gets a private manage link: correct a wrong tool or position and see views, clicks, CTR and delivery pace in one place.",
          },
        ].map((item) => (
          <div key={item.step} className="card p-4">
            <p className="text-[10px] font-bold tracking-[0.14em] text-brand">{item.step}</p>
            <h3 className="display mt-1 text-sm text-ink">{item.title}</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{item.body}</p>
          </div>
        ))}
      </section>

      <div className="mt-10 grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
        <div id="request">
          <SponsorRequestForm
            ais={ais}
            apps={apps}
            categories={categories.map((category) => ({ slug: category.slug, name: category.name }))}
            prices={prices}
            categoryPrices={categoryPrices}
            currency={currency}
            rate={rate}
            chatCpm={cpm}
            chatClickRate={chatRates.clickRate}
            chatMinBudget={chatRates.minBudget}
            chatDailyCap={chatRates.dailyCap}
            chatBookingOpen={chatBookingOpen}
            availability={availability}
            online={online}
            bookingsOpen={bookingsOpen}
            initialTarget={initialTarget}
          />
        </div>

        <aside className="space-y-3">
          <section className="card p-4">
            <h2 className="display text-base text-ink">The rules</h2>
            <ul className="mt-2 space-y-2 text-[12px] leading-relaxed text-slate-600">
              <li>• Every paid row carries a visible <strong>Sponsored</strong> tag.</li>
              <li>• The listing keeps its real rank. A tool ranked #120 still shows #120, even when its card sits after the 5th row.</li>
              <li>• Paid placement never changes a rating, a score or the ranking formula.</li>
              <li>• AI tools can only appear in AI lists; apps and software only in app lists.</li>
              <li>• Sponsored rows skip filtered or searched views, so visitors never see an unrelated paid card.</li>
              <li>• Up to 3 bookings share one position. Each ad stays for a few seconds, then the next swaps in (no sliding). A full position says so.</li>
              <li>• Prices are locked at booking: a later price or rate change applies only to new bookings.</li>
              <li>• Chat campaigns use a prepaid Ad Credits wallet with a separate per-view and per-click rate. A running campaign keeps its locked rates; after the budget runs out the card expires, and a restart is a new booking at the new rates.</li>
              <li>• Mobile, Desktop or both (Dono): a screen that does not match does not see the ad.</li>
              <li>• Online payment books automatically; a manual transfer needs one admin approval after the money arrives.</li>
            </ul>
          </section>
          <section className="card p-4">
            <h2 className="display text-base text-ink">Not listed yet?</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
              A sponsored row links to an existing listing. If your product is not on GiggleNode yet, suggest it first —
              an editor verifies the site and pricing before it goes live.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link href="/submit" className="btn btn-ghost !py-2 text-xs">
                Submit a tool
              </Link>
              <Link href="/contact" className="btn btn-ghost !py-2 text-xs">
                Talk to us
              </Link>
            </div>
          </section>
          <section className="card border-slate-200 bg-slate-50/70 p-4">
            <h2 className="display text-base text-ink">Questions before paying?</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
              Write to{" "}
              <a href={`mailto:${settings.supportEmail}`} className="font-semibold text-brand hover:underline">
                {settings.supportEmail}
              </a>{" "}
              with the campaign you want. For a manual transfer we confirm the money and approve the booking; online
              payment needs no approval.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
