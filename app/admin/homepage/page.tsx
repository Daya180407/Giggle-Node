import Link from "next/link";
import { deletePromoBookingAction, saveHomepageAction, savePromoBookingAction } from "@/app/actions";
import { AiLogo, Stars } from "@/components/ui";
import { getCategories } from "@/lib/categories";
import { formatConvertedMoney, inrPerUsd } from "@/lib/currency";
import { requireAreaPage } from "@/lib/permissions";
import { promoBookingStatus, promoDateAfter, promoToday } from "@/lib/promo-shelf";
import { buildView, rankedAis, timeAgo } from "@/lib/rank";
import { getSiteSettings } from "@/lib/settings";
import { readDb } from "@/lib/store";
import type { PromoBooking } from "@/lib/types";

export const dynamic = "force-dynamic";

const PROMO_ERRORS: Record<string, string> = {
  ai: "Pick a valid, visible AI tool.",
  row: "Pick a row between 1 and 3.",
  slot: "Pick a slot between 1 and 3.",
  price: "Enter a price of 0 or more.",
  date: "Enter valid dates. The end date cannot be before the start date.",
  conflict: "That row and slot already has an active booking in these dates.",
  notfound: "That booking was not found.",
};

const SAVED_MESSAGES: Record<string, string> = {
  "booking-created": "Paid shelf booking added.",
  "booking-updated": "Paid shelf booking updated.",
  "booking-deleted": "Paid shelf booking deleted.",
};

const STATUS_STYLE: Record<string, string> = {
  Live: "bg-emerald-50 text-emerald-700",
  Scheduled: "bg-sky-50 text-sky-700",
  Paused: "bg-slate-100 text-slate-500",
  Expired: "bg-amber-50 text-amber-700",
};

type ToolRow = { ai: { id: string; name: string; slug: string; logo: string; color: string; priceType: string }; score: number };

function BookingFields({
  idPrefix,
  tools,
  booking,
  defaultAmount,
  rate,
  defaultStartsAt = "",
  defaultEndsAt = "",
}: {
  idPrefix: string;
  tools: ToolRow[];
  booking?: PromoBooking;
  defaultAmount: number;
  rate: number;
  defaultStartsAt?: string;
  defaultEndsAt?: string;
}) {
  const amountUsd = Math.round(((booking ? booking.amount : defaultAmount) / Math.max(1, rate)) * 100) / 100;
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-aiId`}>
          AI tool
        </label>
        <select
          id={`${idPrefix}-aiId`}
          name="aiId"
          defaultValue={booking?.aiId ?? ""}
          required
          className="field !py-1.5 text-xs"
        >
          <option value="">— Pick a tool —</option>
          {tools.map((s) => (
            <option key={s.ai.id} value={s.ai.id}>
              {s.ai.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-row`}>
          Row
        </label>
        <select
          id={`${idPrefix}-row`}
          name="row"
          defaultValue={String(booking?.row ?? 1)}
          className="field !py-1.5 text-xs"
        >
          {[1, 2, 3].map((row) => (
            <option key={row} value={row}>
              Row {row}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-slot`}>
          Slot in row
        </label>
        <select
          id={`${idPrefix}-slot`}
          name="slot"
          defaultValue={String(booking?.slot ?? 1)}
          className="field !py-1.5 text-xs"
        >
          {[1, 2, 3].map((slot) => (
            <option key={slot} value={slot}>
              Slot {slot}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-startsAt`}>
          Start date
        </label>
        <input
          id={`${idPrefix}-startsAt`}
          name="startsAt"
          type="date"
          defaultValue={booking?.startsAt ?? defaultStartsAt}
          className="field !py-1.5 text-xs"
        />
      </div>
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-endsAt`}>
          End date
        </label>
        <input
          id={`${idPrefix}-endsAt`}
          name="endsAt"
          type="date"
          defaultValue={booking?.endsAt ?? defaultEndsAt}
          className="field !py-1.5 text-xs"
        />
      </div>
      <div>
        <label className="label !text-[10px]" htmlFor={`${idPrefix}-amount`}>
          Booking price (USD)
        </label>
        <input type="hidden" name="currency" value="USD" />
        <input
          id={`${idPrefix}-amount`}
          name="amount"
          type="number"
          min={0}
          step="0.01"
          defaultValue={amountUsd}
          required
          className="field !py-1.5 text-xs"
        />
      </div>
      <div className="flex flex-wrap items-center gap-4 sm:col-span-2 lg:col-span-3">
        <label className="flex cursor-pointer items-center gap-2 text-[11px] font-semibold text-ink">
          <input
            type="checkbox"
            name="paid"
            defaultChecked={booking?.paid ?? true}
            className="h-4 w-4 accent-indigo-600"
          />
          Paid
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-[11px] font-semibold text-ink">
          <input
            type="checkbox"
            name="active"
            defaultChecked={booking?.active ?? true}
            className="h-4 w-4 accent-indigo-600"
          />
          Active (show on homepage)
        </label>
        <span className="text-[10px] text-muted">Leave a date empty for an open-ended booking.</span>
      </div>
    </div>
  );
}

export default async function AdminHomepagePage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; promoError?: string }>;
}) {
  await requireAreaPage("homepage");
  const { saved, promoError } = await searchParams;
  const db = readDb();
  const settings = getSiteSettings(db);
  const rate = inrPerUsd(settings.appearance);
  const view = buildView(db);
  const categories = getCategories(db);
  const tools = [...view.aiStats.values()]
    .filter((s) => !s.ai.hidden)
    .sort((a, b) => a.ai.name.localeCompare(b.ai.name));
  const toolById = new Map(tools.map((s) => [s.ai.id, s.ai]));
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- server component reads the clock once per request
  const bookings = [...settings.promoBookings].sort(
    (a, b) => a.row - b.row || a.slot - b.slot || a.createdAt.localeCompare(b.createdAt),
  );
  const liveBookings = bookings.filter((booking) => promoBookingStatus(booking, now) === "Live").length;
  const keywords = [...(db.searchLogs ?? [])].sort((a, b) => b.count - a.count).slice(0, 20);
  const defaultStart = promoToday(now);
  const defaultEnd = promoDateAfter(30, now);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Growth</p>
          <h2 className="display mt-1 text-2xl text-ink">Homepage &amp; AI Finder</h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
            Control the trending section, category champions, compare page and quiz questions here. Banner and hero text
            live in Site Settings.
          </p>
        </div>
        <Link href="/admin/settings" className="btn btn-ghost text-xs">
          Banner &amp; hero →
        </Link>
      </div>

      {saved ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          {SAVED_MESSAGES[saved] ?? "Homepage controls saved."}
        </div>
      ) : null}

      {promoError ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          {PROMO_ERRORS[promoError] ?? "That shelf booking could not be saved."}
        </div>
      ) : null}

      <form action={saveHomepageAction} className="space-y-4">
        <section className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Trending section</h3>
              <p className="text-xs text-muted">Leave empty for automatic mode (visits + new ratings).</p>
            </div>
            <span className="chip bg-slate-100 text-slate-500">
              {settings.trendingAiIds.length ? `${settings.trendingAiIds.length} manual` : "Automatic"}
            </span>
          </div>
          <select
            name="trendingAiIds"
            multiple
            size={6}
            defaultValue={settings.trendingAiIds}
            className="field mt-3"
            aria-label="Manual trending tools"
          >
            {tools.map((s) => (
              <option key={s.ai.id} value={s.ai.id}>
                {s.ai.name} — {s.score.toFixed(1)}★ ({s.votes} votes)
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-muted">Pick up to 4 tools (Ctrl/Cmd for multiple).</p>
        </section>

        <section className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Paid promotions shelf</h3>
              <p className="text-xs text-muted">
                The “Promoted · Paid AI picks worth upgrading to” block on the homepage. It shows up to 3 rows, and each
                row rotates its up to 3 bookings one at a time. With no active booking inside its dates, the whole
                section stays hidden.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="chip bg-slate-100 text-slate-500">{liveBookings} live</span>
              <span
                className={`chip ${settings.showPromotions ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}
              >
                {settings.showPromotions ? "Section on" : "Section hidden"}
              </span>
            </div>
          </div>
          <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-slate-50/60 p-3">
            <input
              type="checkbox"
              name="showPromotions"
              defaultChecked={settings.showPromotions}
              className="mt-0.5 h-4 w-4 accent-indigo-600"
            />
            <span>
              <span className="block text-sm font-semibold">Show the paid promotions shelf</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-muted">
                Turn this off to remove the whole block from the homepage instantly. Bookings are kept, so turning it back
                on restores the shelf.
              </span>
            </span>
          </label>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="promoSpotPrice">
                Spot price (USD)
              </label>
              <input
                id="promoSpotPrice"
                name="promoSpotPrice"
                type="number"
                min={0}
                step="0.01"
                defaultValue={Math.round((settings.promoSpotPrice / Math.max(1, rate)) * 100) / 100}
                className="field"
              />
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
                Default price for a new booking. A saved booking keeps its own locked price.
              </p>
            </div>
            <div>
              <label className="label" htmlFor="promoHeading">
                Section heading
              </label>
              <input
                id="promoHeading"
                name="promoHeading"
                defaultValue={settings.promoHeading}
                maxLength={80}
                className="field"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="promoSubtitle">
                Section subtitle
              </label>
              <input
                id="promoSubtitle"
                name="promoSubtitle"
                defaultValue={settings.promoSubtitle}
                maxLength={200}
                className="field"
              />
            </div>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            Add, edit or remove individual bookings in the “Paid shelf bookings” section below. Rows with no live booking
            are skipped; if every row is empty, the block disappears even when this switch is on.
          </p>
        </section>

        <section className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Compare page defaults</h3>
              <p className="text-xs text-muted">These tools appear in the compare table when /compare opens.</p>
            </div>
            <span className="chip bg-slate-100 text-slate-500">{settings.compareAiIds.length} picked</span>
          </div>
          <select
            name="compareAiIds"
            multiple
            size={5}
            defaultValue={settings.compareAiIds}
            className="field mt-3"
            aria-label="Default compare tools"
          >
            {tools.map((s) => (
              <option key={s.ai.id} value={s.ai.id}>
                {s.ai.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-muted">Up to 3 tools.</p>
        </section>

        <section className="card p-4">
          <h3 className="text-sm font-bold">Category champions</h3>
          <p className="text-xs text-muted">
            Champions are automatic: the homepage podium always shows the live #1, #2 and #3 by weighted score, so it
            updates as new ratings arrive. Leave every box on “Automatic” unless you need a deliberate editorial pick.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {categories.map((c) => {
              const current = settings.championOverrides[c.slug] ?? "";
              const options = rankedAis(view, c.slug);
              return (
                <div key={c.slug}>
                  <label className="label" htmlFor={`champion_${c.slug}`}>
                    {c.emoji} {c.name}
                  </label>
                  <select
                    id={`champion_${c.slug}`}
                    name={`champion_${c.slug}`}
                    defaultValue={current}
                    className="field"
                  >
                    <option value="">Automatic ({options[0]?.ai.name ?? "none"})</option>
                    {options.slice(0, 12).map((s) => (
                      <option key={s.ai.id} value={s.ai.id}>
                        {s.ai.name} — {s.score.toFixed(2)}★
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card p-4">
          <h3 className="text-sm font-bold">AI Finder quiz</h3>
          <p className="text-xs text-muted">
            Edit the three question texts. Options come from categories, so a new category is added to the quiz
            automatically.
          </p>
          <div className="mt-3 space-y-2">
            {settings.quizQuestions.map((q) => (
              <div key={q.id}>
                <label className="label" htmlFor={`quiz_${q.id}`}>
                  {q.id === "work"
                    ? "Question 1 (task)"
                    : q.id === "budget"
                      ? "Question 2 (budget)"
                      : "Question 3 (experience)"}
                </label>
                <input
                  id={`quiz_${q.id}`}
                  name={`quiz_${q.id}`}
                  defaultValue={q.question}
                  maxLength={140}
                  className="field"
                />
              </div>
            ))}
          </div>
        </section>

        <div className="flex justify-end">
          <button className="btn btn-primary">Save homepage controls</button>
        </div>
      </form>

      <section id="promo-bookings" className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Paid shelf bookings ({bookings.length})</h3>
            <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-muted">
              Each row holds up to 3 bookings and shows one at a time, rotating every{" "}
              {settings.adRotationSeconds} seconds. A booking appears only while it is active and today is inside its start
              and end dates.
            </p>
          </div>
          <span className="chip bg-emerald-50 text-emerald-700">{liveBookings} live now</span>
        </div>

        <div className="mt-3 rounded-xl border border-line bg-slate-50/60 p-3">
          <h4 className="text-xs font-bold">Add a booking</h4>
          <form action={savePromoBookingAction} className="mt-2 space-y-2">
            <BookingFields
              idPrefix="promoNew"
              tools={tools}
              defaultAmount={settings.promoSpotPrice}
              rate={rate}
              defaultStartsAt={defaultStart}
              defaultEndsAt={defaultEnd}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-primary !py-1.5 text-xs">Add booking</button>
              <span className="text-[10px] text-muted">
                Dates start at today ({defaultStart}) for 30 days; edit them as needed.
              </span>
            </div>
          </form>
        </div>

        <div className="mt-3 space-y-2">
          {bookings.length === 0 ? (
            <p className="rounded-xl border border-line bg-slate-50/60 p-4 text-center text-xs text-muted">
              No shelf bookings yet. The section stays hidden on the homepage until a booking is active and inside its
              dates.
            </p>
          ) : null}
          {bookings.map((booking) => {
            const tool = toolById.get(booking.aiId);
            const status = promoBookingStatus(booking, now);
            return (
              <div key={booking.id} className="rounded-xl border border-line bg-slate-50/50 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <AiLogo
                      slug={tool?.slug}
                      logo={tool?.logo ?? "🤖"}
                      color={tool?.color ?? "#4F46E5"}
                      size={32}
                      rounded="rounded-lg"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-ink">{tool?.name ?? booking.aiId}</p>
                      <p className="truncate text-[11px] text-muted">
                        Row {booking.row} · Slot {booking.slot} · {formatConvertedMoney(booking.amount, "USD", rate)} ·{" "}
                        {booking.paid ? "Paid" : "Unpaid"} · {booking.startsAt ?? "Open"} → {booking.endsAt ?? "Open"}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`chip ${STATUS_STYLE[status] ?? "bg-slate-100 text-slate-500"}`}>{status}</span>
                    <span
                      className={`chip ${booking.paid ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}
                    >
                      {booking.paid ? "Paid" : "Unpaid"}
                    </span>
                  </div>
                </div>

                <details className="mt-2 rounded-xl border border-line bg-white/70 p-2.5">
                  <summary className="cursor-pointer text-[11px] font-semibold text-brand">Edit booking</summary>
                  <form action={savePromoBookingAction} className="mt-2 space-y-2">
                    <input type="hidden" name="id" value={booking.id} />
                    <BookingFields
                      idPrefix={`promoEdit-${booking.id}`}
                      tools={tools}
                      booking={booking}
                      defaultAmount={booking.amount}
                      rate={rate}
                    />
                    <button className="btn btn-primary !py-1.5 text-xs">Save booking</button>
                  </form>
                </details>

                <form action={deletePromoBookingAction} className="mt-2">
                  <input type="hidden" name="id" value={booking.id} />
                  <button className="text-[11px] font-semibold text-rose-600 hover:underline">Delete booking</button>
                </form>
              </div>
            );
          })}
        </div>
      </section>

      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Search keywords</h3>
            <p className="text-xs text-muted">Terms coming from public search — see what people are looking for.</p>
          </div>
          <span className="chip bg-slate-100 text-slate-500">{keywords.length} tracked</span>
        </div>
        {keywords.length ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {keywords.map((k) => (
              <span key={k.q} className="chip bg-slate-100 text-slate-700">
                {k.q} · {k.count}× <span className="text-muted">({timeAgo(k.lastAt)})</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">No searches recorded yet.</p>
        )}
      </section>

      <section className="card p-4">
        <h3 className="text-sm font-bold">Current top 5</h3>
        <ol className="mt-2 divide-y divide-line">
          {rankedAis(view)
            .slice(0, 5)
            .map((s, i) => (
              <li key={s.ai.id} className="flex items-center gap-2 py-2 text-xs">
                <span className="w-4 font-bold text-slate-400">{i + 1}</span>
                <AiLogo slug={s.ai.slug} logo={s.ai.logo} color={s.ai.color} size={26} rounded="rounded-lg" />
                <span className="min-w-0 flex-1 truncate font-medium">{s.ai.name}</span>
                {s.ai.featured ? <span className="chip bg-indigo-50 text-indigo-700">Featured</span> : null}
                <Stars value={s.score} size={11} />
                <span className="font-semibold">{s.score.toFixed(1)}</span>
              </li>
            ))}
        </ol>
      </section>
    </div>
  );
}
