import "server-only";
import { headers } from "next/headers";
import { chatAdClickRate, chatAdCpm, chatAdTerms, chatAdWeight, creditWallet, isChatAdLive, normalizeDevice } from "./ads";
import { getCategories } from "./categories";
import { deliverEmails, mailerConfigured } from "./mailer";
import { pushNotification, queueEmail } from "./notify";
import { inrFromUsd, inrPerUsd } from "./currency";
import { countryFromHeaders, formatPaymentMoney, paymentSlipBody } from "./payments";
import { getSiteSettings } from "./settings";
import { flushPendingWrites, mutateDb, readDb } from "./store";
import { bookingEndDate, money, placementListLabel, slotSeatInfo, firstFreeSlot, sponsorToday, slotMeta, sponsorManagePath } from "./sponsors";
import type { ChatAd, DB, Payment, PaymentProvider, SponsorPlacement, SponsorRequest } from "./types";

/**
 * Server-side payment lifecycle: a Razorpay order (or a manual transfer) becomes
 * a paid booking, an in-app staff notification and a payment-slip email.
 * The gateway callback only *asks* this module to complete a payment; the
 * signature and the gateway's own payment record are verified before it runs.
 */

export const BOOKING_DAYS = 30;

/** Advertiser country from the hosting platform's geo headers. */
export async function requestCountry(): Promise<string> {
  const headerList = await headers();
  return countryFromHeaders(headerList);
}

/** Booking description shared by checkout, the slip and the admin ledger. */
export function sponsorPaymentDescription(
  db: DB,
  request: Pick<
    SponsorRequest,
    "company" | "targetName" | "slot" | "listKey" | "targetType" | "kind" | "viewsPurchased" | "cpm" | "budget" | "viewRate" | "clickRate" | "topUpAdId" | "startsAt" | "days"
  >,
): string {
  if (request.kind === "chat") {
    const budget = Math.max(0, Math.round(request.budget ?? 0));
    const viewRate = Math.max(0, Math.round(request.viewRate ?? request.cpm ?? 0));
    const clickRate = Math.max(0, Math.round(request.clickRate ?? 0));
    const rate = inrPerUsd(getSiteSettings(db).appearance);
    if (request.topUpAdId) {
      return `${request.company} — ${request.targetName} · chat budget top-up · ${money(budget, "USD", rate)}${request.startsAt ? ` · starts ${request.startsAt}` : ""}`;
    }
    return `${request.company} — ${request.targetName} · chat campaign · ${money(budget, "USD", rate)} budget · ${money(viewRate, "USD", rate)} per 1000 views + ${money(clickRate, "USD", rate)} per click${request.startsAt ? ` · starts ${request.startsAt}` : ""}`;
  }
  const names = new Map(getCategories(db).map((category) => [category.slug, category.name]));
  const listLabel = placementListLabel(request, (slug) => names.get(slug) ?? slug);
  const days = Math.max(1, Math.round(request.days ?? BOOKING_DAYS));
  return `${request.company} — ${request.targetName} · ${slotMeta(request.slot)?.short ?? request.slot} in ${listLabel} · ${days} days${request.startsAt ? ` · starts ${request.startsAt}` : ""}`;
}

/**
 * Creates (or refreshes) the payable order behind a sponsorship request.
 * A paid order is never reopened.
 */
export function openPaymentForRequest(
  db: DB,
  request: SponsorRequest,
  input: { id: string; site: string; country?: string; provider: PaymentProvider },
): Payment | null {
  if (!Array.isArray(db.payments)) db.payments = [];
  const existing = db.payments.find(
    (payment) => payment.sponsorRequestId === request.id && payment.status !== "paid",
  );
  if (existing) {
    existing.amount = request.price;
    // A request taken while Razorpay was off is a manual order; if the admin turns
    // the gateway on before it is paid, the same reference can be paid online.
    existing.provider = input.provider;
    existing.updatedAt = new Date().toISOString();
    existing.description = sponsorPaymentDescription(db, request);
    return existing;
  }
  if (db.payments.some((payment) => payment.sponsorRequestId === request.id && payment.status === "paid")) {
    return null;
  }
  db.paymentSequence = Math.max(0, Math.floor(Number(db.paymentSequence) || 0)) + 1;
  const now = new Date().toISOString();
  const row: Payment = {
    id: input.id,
    reference: `GN-${String(db.paymentSequence).padStart(6, "0")}`,
    provider: input.provider,
    purpose: "sponsor",
    sponsorRequestId: request.id,
    description: sponsorPaymentDescription(db, request),
    amount: request.price,
    // Razorpay collects in INR and the card issuer converts at its live rate;
    // the request price is always saved in rupees.
    currency: "INR",
    customerName: request.contactName,
    customerEmail: request.email,
    customerCountry: input.country ?? "",
    method: null,
    status: "created",
    razorpayOrderId: null,
    razorpayPaymentId: null,
    verifiedAt: null,
    failureReason: null,
    slipEmailedAt: null,
    createdAt: now,
    paidAt: null,
    updatedAt: now,
  };
  db.payments.unshift(row);
  return row;
}

export type BookingResult = {
  placement?: SponsorPlacement;
  chatAd?: ChatAd;
  /** set when the requested slot was taken and the booking moved to the next free one */
  movedFrom?: string;
};

/**
 * Turns a paid / approved self-serve request into the live booking. Idempotent:
 * the row is reused when a request already has a placement or chat campaign.
 *
 * A slot is exclusive. If another advertiser took it while the payment was in
 * flight, the booking moves to the next free position on the same list instead
 * of displacing a customer who already paid — and the admin gets a notification.
 */
export function bookRequestForPayment(
  db: DB,
  request: SponsorRequest,
  payment: Pick<Payment, "id" | "reference" | "amount" | "currency">,
  adminNote?: string,
): BookingResult {
  const amountInr =
    payment.currency === "USD"
      ? inrFromUsd(payment.amount, inrPerUsd(getSiteSettings(db).appearance))
      : payment.amount;

  if (request.kind === "chat") {
    if (!Array.isArray(db.chatAds)) db.chatAds = [];
    const amount = Math.max(0, Math.round(amountInr));
    const creativeName = request.company || request.targetName;
    const fallbackUrl = /^https?:\/\//i.test(request.url ?? "")
      ? (request.url as string)
      : request.targetType === "ai"
        ? `/ai/${request.targetSlug}`
        : "/#apps";

    const makeAd = (budget: number, viewRate: number, clickRate: number, idSeed: string): ChatAd => {
      const id = `cad_${idSeed}`;
      const row: ChatAd = {
        id,
        name: creativeName,
        advertiserEmail: request.email,
        targetType: request.targetType,
        targetId: request.targetId,
        targetName: request.targetName,
        targetSlug: request.targetSlug,
        headline: request.headline || `${request.targetName} on ${getSiteSettings(db).siteName}`,
        body: request.body || "Sponsored recommendation from our partner.",
        ctaLabel: request.ctaLabel || "Learn more",
        url: fallbackUrl,
        cpm: viewRate,
        viewRate,
        clickRate,
        budget,
        spent: 0,
        dailyCap: Math.max(0, Math.round(request.dailyCap ?? 0)),
        spentByDay: {},
        viewsPurchased: viewRate > 0 ? Math.floor((budget / viewRate) * 1000) : 0,
        viewsServed: 0,
        clicks: 0,
        until: request.until ?? null,
        startsAt: request.startsAt ?? null,
        weight: Math.min(10, Math.max(1, Math.round(request.weight ?? 1))),
        device: normalizeDevice(request.device),
        expiredAt: null,
        active: true,
        reportToken: `adrep_${idSeed}_${request.id.slice(-6)}`,
        createdAt: new Date().toISOString(),
        createdBy: adminNote ? "Self-serve · approved" : "Self-serve · online payment",
        requestId: request.id,
        company: request.company,
      };
      db.chatAds!.unshift(row);
      return row;
    };

    // Top-up of an existing campaign: before expiry the old locked rates continue;
    // after expiry it restarts as a new campaign at the current (new) rates.
    if (request.topUpAdId) {
      const target = db.chatAds.find((ad) => ad.id === request.topUpAdId);
      if (target) {
        creditWallet(db, request.email, request.company, amount, `Budget top-up · ${target.name}`, {
          adId: target.id,
          paymentId: payment.id,
        });
        const stillLive = isChatAdLive(target) && !target.expiredAt;
        if (stillLive) {
          target.budget = Math.round((Number(target.budget) || 0) + amount);
          target.spentByDay = target.spentByDay ?? {};
          target.active = true;
          request.chatAdId = target.id;
          return { chatAd: target };
        }
        // Expired: restart = new booking. The new rate applies, the new budget is the top-up.
        const newRate = chatAdCpm(db);
        const newClick = chatAdClickRate(db);
        const fresh = makeAd(amount, newRate, newClick, `${payment.id.slice(-10)}r`);
        Object.assign(fresh, {
          name: target.name,
          headline: target.headline,
          body: target.body,
          ctaLabel: target.ctaLabel,
          url: target.url,
          targetType: target.targetType,
          targetId: target.targetId,
          targetName: target.targetName,
          targetSlug: target.targetSlug,
        });
        request.chatAdId = fresh.id;
        request.budget = amount;
        request.viewRate = newRate;
        request.clickRate = newClick;
        // Keep the advertiser's original manage request pointing at the restarted campaign.
        for (const row of db.sponsorRequests ?? []) {
          if (row.id !== request.id && row.chatAdId === target.id) {
            row.chatAdId = fresh.id;
            row.budget = amount;
            row.viewRate = newRate;
            row.clickRate = newClick;
            row.price = amount;
            row.paymentStatus = "paid";
            row.status = "approved";
          }
        }
        return { chatAd: fresh };
      }
    }

    const existing = db.chatAds.find((ad) => ad.requestId === request.id || ad.id === request.chatAdId);
    if (existing) {
      existing.name = creativeName;
      existing.headline = request.headline ?? existing.headline;
      existing.body = request.body ?? existing.body;
      existing.ctaLabel = request.ctaLabel || existing.ctaLabel;
      existing.url = fallbackUrl;
      existing.targetId = request.targetId;
      existing.targetType = request.targetType;
      existing.targetName = request.targetName;
      existing.targetSlug = request.targetSlug;
      existing.startsAt = request.startsAt ?? null;
      existing.until = request.until ?? null;
      existing.device = normalizeDevice(request.device ?? existing.device);
      existing.active = true;
      existing.company = request.company;
      request.chatAdId = existing.id;
      return { chatAd: existing };
    }
    const viewRate = Math.max(0, Math.round(request.viewRate ?? request.cpm ?? chatAdCpm(db)));
    const clickRate = Math.max(0, Math.round(request.clickRate ?? chatAdClickRate(db)));
    const budget = amount > 0 ? amount : Math.max(0, Math.round(request.budget ?? request.price ?? 0));
    // Prepaid wallet model: the paid budget lands in Ad Credits, then spends down per view/click.
    creditWallet(db, request.email, request.company, budget, `Chat budget · ${creativeName}`, {
      paymentId: payment.id,
    });
    const row = makeAd(budget, viewRate, clickRate, payment.id.slice(-10));
    // makeAd generated its id before the wallet reference; link the ledger note.
    if (db.adWalletLedger?.[0]) db.adWalletLedger[0].adId = row.id;
    request.chatAdId = row.id;
    request.budget = budget;
    request.viewRate = viewRate;
    request.clickRate = clickRate;
    void chatAdTerms;
    void chatAdWeight;
    return { chatAd: row };
  }

  if (!Array.isArray(db.sponsorPlacements)) db.sponsorPlacements = [];
  const start = request.startsAt && /^\d{4}-\d{2}-\d{2}$/.test(request.startsAt) ? request.startsAt : sponsorToday();
  const days = Math.max(1, Math.min(3650, Math.round(request.days ?? BOOKING_DAYS)));
  const until = bookingEndDate(start, days);
  const note = adminNote ?? `Paid online · ${payment.reference} · ${request.company}`;
  const existing = db.sponsorPlacements.find(
    (placement) => placement.requestId === request.id || placement.id === request.placementId,
  );
  if (existing) {
    existing.targetType = request.targetType;
    existing.targetId = request.targetId;
    existing.targetName = request.targetName;
    existing.targetSlug = request.targetSlug;
    existing.listKey = request.listKey;
    existing.slot = request.slot;
    existing.startsAt = start;
    existing.days = days;
    existing.until = until;
    existing.device = normalizeDevice(request.device ?? existing.device);
    existing.active = true;
    existing.amount = amountInr;
    existing.priceLocked = existing.priceLocked ?? amountInr;
    existing.note = note;
    request.placementId = existing.id;
    return { placement: existing };
  }

  let slot = request.slot;
  let movedFrom: string | undefined;
  const seat = slotSeatInfo(db, request.targetType, request.listKey, request.slot, start, days);
  if (seat.full) {
    // Continue from the requested position, not from the top of the list, so a
    // paid booking lands on the next free slot instead of a premium podium.
    const free = firstFreeSlot(db, request.targetType, request.listKey, start, days, request.slot);
    if (free) {
      movedFrom = slotMeta(request.slot)?.short ?? request.slot;
      slot = free;
      // Keep the request in sync with the booking that was actually created, so
      // the advertiser's manage page and the staff notification show the moved
      // position instead of the one that was taken.
      request.slot = free;
      request.note = `${request.note ? `${request.note} · ` : ""}Moved from ${movedFrom} because the slot was booked`;
    }
  }
  const id = `sp_${payment.id.slice(-10)}`;
  const row: SponsorPlacement = {
    id,
    targetType: request.targetType,
    targetId: request.targetId,
    targetName: request.targetName,
    targetSlug: request.targetSlug,
    listKey: request.listKey,
    slot,
    amount: amountInr,
    until,
    active: true,
    startsAt: start,
    days,
    device: normalizeDevice(request.device),
    // Price lock: the amount paid is saved on the booking and never re-priced later.
    priceLocked: amountInr,
    requestId: request.id,
    company: request.company,
    advertiserEmail: request.email,
    note: movedFrom ? `${note} · moved from ${movedFrom} (slot was booked)` : note,
    views: 0,
    clicks: 0,
    reportToken: `sprpt_${payment.id.slice(-10)}_${request.id.slice(-6)}`,
    createdAt: new Date().toISOString(),
  };
  db.sponsorPlacements.unshift(row);
  request.placementId = id;
  return { placement: row, movedFrom };
}

export type CompletePaymentResult = {
  ok: boolean;
  error?: string;
  payment?: Payment;
  alreadyPaid?: boolean;
  slipQueued?: boolean;
  slipDelivered?: boolean;
};

/**
 * Marks an order paid. Idempotent: a second callback for the same order returns
 * the existing paid record and sends no second slip.
 */
export async function completePayment(
  paymentId: string,
  options: {
    method?: "upi" | "card" | "manual";
    gatewayPaymentId?: string | null;
    /** which online gateway confirmed it; inferred from the saved order when omitted */
    gateway?: "razorpay" | "cashfree";
  } = {},
): Promise<CompletePaymentResult> {
  const current = (readDb().payments ?? []).find((payment) => payment.id === paymentId);
  if (!current) return { ok: false, error: "That payment order no longer exists." };
  if (current.status === "paid") return { ok: true, payment: current, alreadyPaid: true };

  let mailId: string | null = null;
  const method: "upi" | "card" | "manual" = options.method ?? (current.provider === "manual" ? "manual" : "card");

  const found = mutateDb((db) => {
    if (!Array.isArray(db.payments)) return false;
    const payment = db.payments.find((row) => row.id === paymentId);
    if (!payment) return false;
    // A parallel webhook may have completed it while we were verifying.
    if (payment.status === "paid") return true;
    const now = new Date().toISOString();
    const settings = getSiteSettings(db);
    payment.status = "paid";
    payment.paidAt = now;
    payment.verifiedAt = now;
    payment.updatedAt = now;
    payment.failureReason = null;
    payment.method = method;
    // The gateway that actually settled this order, so the refund goes back
    // through the same one and the slip prints the right name.
    const gateway =
      options.gateway ?? (method === "manual" ? null : payment.cashfreeOrderId ? "cashfree" : "razorpay");
    if (gateway) {
      payment.gateway = gateway;
      if (gateway === "cashfree") {
        payment.cashfreePaymentId = options.gatewayPaymentId ?? payment.cashfreePaymentId ?? null;
      } else {
        payment.razorpayPaymentId = options.gatewayPaymentId ?? payment.razorpayPaymentId;
      }
    }

    const request = (db.sponsorRequests ?? []).find((row) => row.id === payment.sponsorRequestId);
    // A manual transfer is confirmed by the admin, so it always needs the second
    // approval step. Online money books itself when auto-book is on.
    const manualMoney = method === "manual";
    if (request) {
      request.paymentStatus = "paid";
      request.paymentId = payment.id;
      request.paidAt = now;
      if (settings.payments.autoBookPaid && !manualMoney) {
        const booked = bookRequestForPayment(db, request, payment);
        // Online money needs no admin step, so the request leaves the review queue.
        request.status = "approved";
        request.reviewedAt = now;
        request.reviewedBy = "Automatic · online payment";
        if (booked.movedFrom) {
          pushNotification(db, {
            title: "Paid slot was already taken",
            body: `${request.company}'s ${booked.movedFrom} booking moved to ${slotMeta(request.slot)?.short ?? request.slot} because the slot was already booked.`,
            href: "/admin/sponsors",
            kind: "system",
            audience: "staff",
          });
        }
      } else if (manualMoney) {
        pushNotification(db, {
          title: `Manual payment received: ${formatPaymentMoney(payment.amount, payment.currency)}`,
          body: `${request.company} paid by manual transfer. Open Sponsors to approve the booking for ${request.targetName}.`,
          href: "/admin/sponsors",
          kind: "system",
          audience: "staff",
        });
      }
    }

    pushNotification(db, {
      title: `Payment received: ${formatPaymentMoney(payment.amount, payment.currency)}`,
      body: `${payment.customerName} paid for ${payment.description}. Reference ${payment.reference}.`,
      href: "/admin/payments",
      kind: "system",
      audience: "staff",
    });

    const site = settings.siteName || "GiggleNode";
    // The advertiser can edit a wrong tool choice or read analytics from this
    // private link; it rides along on the payment slip.
    const manageLine = request?.manageToken ? `\n\nManage your booking: ${sponsorManagePath(request.manageToken)}` : "";
    const queued = queueEmail(
      db,
      settings.email,
      {
        to: payment.customerEmail,
        kind: "payment-slip",
        subject: `Payment slip ${payment.reference} — ${site}`,
        body:
          paymentSlipBody({
            site,
            reference: payment.reference,
            date: new Date(payment.paidAt ?? now).toLocaleDateString("en-IN", {
              day: "2-digit",
              month: "short",
              year: "numeric",
            }),
            customerName: payment.customerName,
            customerEmail: payment.customerEmail,
            description: payment.description,
            amount: payment.amount,
            currency: payment.currency,
            provider: payment.provider,
            method,
            gatewayPaymentId: payment.gateway === "cashfree" ? payment.cashfreePaymentId : payment.razorpayPaymentId,
            supportEmail: settings.supportEmail,
          }) + manageLine,
        force: true,
      },
    );
    mailId = queued.id;
    return true;
  });

  if (!found) return { ok: false, error: "That payment order no longer exists." };

  await flushPendingWrites();

  let slipDelivered = false;
  if (mailId && mailerConfigured()) {
    const queued = (readDb().emailOutbox ?? []).find((message) => message.id === mailId && message.status === "queued");
    if (queued) {
      const [result] = await deliverEmails([queued]);
      slipDelivered = Boolean(result?.ok);
      mutateDb((db) => {
        const row = db.emailOutbox?.find((message) => message.id === mailId);
        if (!row) return;
        if (result?.ok) {
          row.status = "sent";
          row.sentAt = new Date().toISOString();
        } else {
          row.status = "failed";
          row.error = (result?.error ?? "Delivery failed").slice(0, 220);
        }
      });
      await flushPendingWrites();
      if (slipDelivered) {
        mutateDb((db) => {
          const payment = db.payments?.find((row) => row.id === paymentId);
          if (payment) payment.slipEmailedAt = new Date().toISOString();
        });
      }
    }
  }

  return {
    ok: true,
    payment: (readDb().payments ?? []).find((payment) => payment.id === paymentId),
    slipQueued: Boolean(mailId),
    slipDelivered,
  };
}

/** Records a failed attempt without ever marking the order paid. */
export function failPayment(paymentId: string, reason: string): void {
  mutateDb((db) => {
    const payment = (db.payments ?? []).find((row) => row.id === paymentId);
    if (!payment || payment.status === "paid") return;
    payment.status = "failed";
    payment.failureReason = reason.slice(0, 240);
    payment.updatedAt = new Date().toISOString();
  });
}

/** Human-readable amount used in the admin ledger and pages. */
export function paymentMoney(payment: Pick<Payment, "amount" | "currency">): string {
  return formatPaymentMoney(payment.amount, payment.currency);
}
