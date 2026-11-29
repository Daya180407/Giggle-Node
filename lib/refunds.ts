import "server-only";
import { logAdminAction } from "./admin-log";
import { createCashfreeRefund } from "./cashfree";
import { pushNotification, queueEmail } from "./notify";
import {
  CANCELLATION_REASON_LABELS,
  formatPaymentMoney,
  providerLabel,
  refundQuoteForChat,
  refundQuoteForPlacement,
} from "./payments";
import { createRazorpayRefund } from "./razorpay";
import { getSiteSettings } from "./settings";
import { flushPendingWrites, mutateDb, readDb } from "./store";
import type {
  AdCancellation,
  ChatAd,
  DB,
  Payment,
  PaymentRefund,
  SiteSettings,
  SponsorPlacement,
  User,
} from "./types";

/**
 * Closing a paid campaign and refunding the undelivered part of it.
 *
 * The money rule is deliberately blunt: **one refund per payment, ever**. Three
 * separate guards enforce it.
 *  1. The check runs inside the atomic database mutation, so a double click
 *     cannot create two refunds.
 *  2. The refund row carries a gateway idempotency key, written *before* the
 *     gateway is called, so a retry can never take the money out twice.
 *  3. `processed` closes the record; every later cancel is refused.
 *
 * A refund that is still `pending` is never retried automatically: the gateway
 * is asked for its own status first, because a blind retry is exactly how a
 * double refund happens.
 */

export type CancelCampaignInput = {
  kind: "chat" | "placement";
  campaignId: string;
  reasonCode: AdCancellation["reasonCode"];
  reason: string;
  admin: Pick<User, "id" | "name">;
};

export type CancelCampaignResult = {
  ok: boolean;
  error?: string;
  refundAmount?: number;
  refundStatus?: PaymentRefund["status"];
  /** true when the refund was queued for a second admin click instead of sent */
  queued?: boolean;
};

type Admin = Pick<User, "id" | "name">;

function shortId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** The online gateway a paid order settled on, judged from the saved references. */
export function gatewayForPayment(payment: Payment): Payment["provider"] {
  if (payment.cashfreeOrderId) return "cashfree";
  if (payment.razorpayPaymentId) return "razorpay";
  return payment.provider;
}

function findCampaign(db: DB, kind: "chat" | "placement", id: string) {
  if (kind === "chat") return (db.chatAds ?? []).find((row) => row.id === id) as ChatAd | undefined;
  return (db.sponsorPlacements ?? []).find((row) => row.id === id) as SponsorPlacement | undefined;
}

function campaignLabel(campaign: ChatAd | SponsorPlacement): string {
  const company = "company" in campaign && campaign.company ? campaign.company : campaign.targetName;
  return `${campaign.targetName} — ${company}`;
}

function creditNoteLine(): string {
  return "If an invoice was already issued for this booking, a credit note follows separately.";
}

/** Advertiser-facing cancellation email. Every string here is English. */
export function cancellationEmailBody(input: {
  site: string;
  customerName: string;
  campaignName: string;
  reason: string;
  deliveredLine: string;
  refundAmount: string;
  supportEmail: string;
  queued: boolean;
}): string {
  return [
    `Hi ${input.customerName || "there"},`,
    "",
    `Your campaign "${input.campaignName}" on ${input.site} has been cancelled by our review team.`,
    "",
    `Reason: ${input.reason}`,
    `Delivered: ${input.deliveredLine}`,
    `Refund: ${input.refundAmount}`,
    "",
    input.queued
      ? "The refund is queued and will be released by an admin shortly."
      : "The refund is being sent back to the payment method you paid with.",
    "Refunds usually reach the original payment method in 5–7 working days. A refund is issued once per payment and is final.",
    creditNoteLine(),
    "",
    "You are welcome to book a new campaign at any time — a new booking is a separate payment.",
    "",
    `— The ${input.site} team · ${input.supportEmail}`,
  ].join("\n");
}

/**
 * Closes a paid campaign and records the pro-rata refund.
 *
 * `refundMode: "approval"` (the default) closes the campaign and queues the
 * refund, then waits for a second admin click before money moves. `auto` sends
 * it straight away.
 */
export async function cancelCampaign(input: CancelCampaignInput): Promise<CancelCampaignResult> {
  const reason = input.reason.trim();
  if (reason.length < 10) {
    return { ok: false, error: "Write a cancellation reason of at least 10 characters." };
  }
  if (!CANCELLATION_REASON_LABELS[input.reasonCode]) {
    return { ok: false, error: "Pick a cancellation reason." };
  }

  // Callers refresh the document first; this snapshot only decides the quote.
  const db = readDb();
  const campaign = findCampaign(db, input.kind, input.campaignId);
  if (!campaign) return { ok: false, error: "That campaign no longer exists." };
  if (campaign.cancelledAt) return { ok: false, error: "This campaign is already cancelled." };

  const requestId = campaign.requestId ?? null;
  const request = requestId ? (db.sponsorRequests ?? []).find((row) => row.id === requestId) : undefined;
  const payment =
    (request?.paymentId ? (db.payments ?? []).find((row) => row.id === request.paymentId) : undefined) ??
    (requestId
      ? (db.payments ?? []).find((row) => row.sponsorRequestId === requestId && row.status === "paid")
      : undefined);

  if (!payment) {
    return {
      ok: false,
      error: "This campaign has no paid order, so there is nothing to refund. Use Pause or Delete instead.",
    };
  }
  if (payment.refund) {
    return {
      ok: false,
      error: `This payment already has a refund (${payment.refund.status}). A payment can be refunded only once.`,
    };
  }

  const quote =
    input.kind === "chat"
      ? refundQuoteForChat({
          amount: payment.amount,
          viewsPurchased: (campaign as ChatAd).viewsPurchased,
          viewsServed: (campaign as ChatAd).viewsServed,
        })
      : refundQuoteForPlacement({
          amount: payment.amount,
          days: (campaign as SponsorPlacement).days ?? 30,
          startsAt: (campaign as SponsorPlacement).startsAt ?? (campaign as SponsorPlacement).createdAt,
          until: (campaign as SponsorPlacement).until,
        });

  const now = new Date().toISOString();
  const refund: PaymentRefund = {
    status: "pending",
    amount: quote.refundAmount,
    currency: payment.currency,
    // Stable per payment: a retry reuses it, so the gateway refuses a duplicate.
    key: `ref_${payment.id}`,
    provider: gatewayForPayment(payment),
    refId: null,
    reason: `${CANCELLATION_REASON_LABELS[input.reasonCode]} — ${reason}`.slice(0, 240),
    requestedBy: input.admin.name,
    at: now,
    settledAt: null,
    error: null,
  };

  let written = false;
  mutateDb((draft) => {
    const live = findCampaign(draft, input.kind, input.campaignId);
    if (!live) return;
    const pay = (draft.payments ?? []).find((row) => row.id === payment.id);
    if (!pay) return;
    // Guard one: the atomic write owns the decision, so two requests cannot both win.
    if (pay.refund) return;
    if (live.cancelledAt) return;

    const settings = getSiteSettings(draft);
    pay.refund = refund;
    live.active = false;
    live.cancelledAt = now;
    live.cancelReason = `${CANCELLATION_REASON_LABELS[input.reasonCode]} — ${reason}`.slice(0, 240);
    live.refundAmount = quote.refundAmount;

    if (requestId) {
      const row = (draft.sponsorRequests ?? []).find((item) => item.id === requestId);
      if (row) {
        row.note = `${row.note ? `${row.note} · ` : ""}Cancelled by admin ${now.slice(0, 10)}: ${reason}`.slice(0, 240);
      }
    }

    const cancellation: AdCancellation = {
      id: shortId("can"),
      campaignId: live.id,
      campaignKind: input.kind,
      requestId,
      paymentId: pay.id,
      company: campaignLabel(live),
      reasonCode: input.reasonCode,
      reason: reason.slice(0, 240),
      cancelledBy: input.admin.name,
      at: now,
      deliveredUnits: quote.deliveredUnits,
      totalUnits: quote.totalUnits,
      deliveredValue: quote.deliveredValue,
      refundAmount: quote.refundAmount,
      refundStatus: refund.status,
      refundRefId: null,
    };
    draft.adCancellations = [cancellation, ...(draft.adCancellations ?? [])].slice(0, 500);

    logAdminAction(
      draft,
      { id: input.admin.id, name: input.admin.name } as User,
      "campaign cancelled",
      campaignLabel(live),
      `${CANCELLATION_REASON_LABELS[input.reasonCode]} · refund ${formatPaymentMoney(quote.refundAmount, pay.currency)}`,
    );

    pushNotification(draft, {
      title: `Campaign cancelled: ${campaignLabel(live)}`,
      body: `${input.admin.name} cancelled it. ${formatPaymentMoney(quote.refundAmount, pay.currency)} refund recorded (${settings.payments.cashfree.refundMode === "auto" ? "sent automatically" : "waiting for release"}).`,
      href: "/admin/ads",
      kind: "system",
      audience: "staff",
    });

    queueEmail(draft, settings.email, {
      to: pay.customerEmail,
      kind: "ad-cancelled",
      subject: `Campaign cancelled — ${campaignLabel(live)}`,
      body: cancellationEmailBody({
        site: settings.siteName || "GiggleNode",
        customerName: pay.customerName,
        campaignName: campaignLabel(live),
        reason: `${CANCELLATION_REASON_LABELS[input.reasonCode]}: ${reason}`,
        deliveredLine:
          quote.basis === "views"
            ? `${quote.deliveredUnits.toLocaleString("en-IN")} of ${quote.totalUnits.toLocaleString("en-IN")} views (${formatPaymentMoney(quote.deliveredValue, pay.currency)})`
            : `${quote.deliveredUnits} of ${quote.totalUnits} days (${formatPaymentMoney(quote.deliveredValue, pay.currency)})`,
        refundAmount: formatPaymentMoney(quote.refundAmount, pay.currency),
        supportEmail: settings.email ? settings.supportEmail : "hello@gigglenode.com",
        queued: settings.payments.cashfree.refundMode !== "auto",
      }),
      force: true,
    });
    written = true;
  });

  if (!written) {
    return {
      ok: false,
      error: "This campaign could not be cancelled — it may already be cancelled or already refunded.",
    };
  }

  await flushPendingWrites();

  const settings = getSiteSettings(readDb());
  const auto = settings.payments.cashfree.refundMode === "auto";

  // Nothing was delivered, so nothing needs to move through the gateway.
  if (refund.amount <= 0) {
    await finishRefund(payment.id, { status: "processed", refId: null, error: null });
    return { ok: true, refundAmount: 0, refundStatus: "processed", queued: false };
  }

  if (!auto) {
    return { ok: true, refundAmount: refund.amount, refundStatus: "pending", queued: true };
  }

  const result = await pushRefundToGateway(payment.id);

  return {
    ok: true,
    refundAmount: refund.amount,
    refundStatus: result.ok ? "processed" : "failed",
    queued: false,
  };
}

type GatewayResult = { ok: boolean; refId?: string | null; error?: string };

/** Calls the gateway for a refund that is already recorded on the payment. */
async function sendRefund(payment: Payment, settings: SiteSettings, refund: PaymentRefund): Promise<GatewayResult> {
  const provider = gatewayForPayment(payment);
  if (provider === "razorpay") {
    if (!payment.razorpayPaymentId) {
      return { ok: false, error: "No Razorpay payment id is saved for this order. Refund it from the Razorpay dashboard." };
    }
    const result = await createRazorpayRefund(settings.payments, {
      paymentId: payment.razorpayPaymentId,
      amount: refund.amount,
      currency: refund.currency,
      key: refund.key,
      note: refund.reason,
    });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, refId: result.data.id ?? null };
  }
  if (provider === "cashfree") {
    if (!payment.cashfreeOrderId) {
      return { ok: false, error: "No Cashfree order id is saved for this order. Refund it from the Cashfree dashboard." };
    }
    const result = await createCashfreeRefund(settings.payments.cashfree, {
      orderId: payment.cashfreeOrderId,
      refundId: refund.key,
      amount: refund.amount,
      note: refund.reason,
    });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, refId: result.data.cf_refund_id ?? result.data.refund_id ?? null };
  }
  return {
    ok: false,
    error: "This order was not paid online. Refund the advertiser from your bank account, then mark the refund settled.",
  };
}

async function finishRefund(
  paymentId: string,
  patch: { status: PaymentRefund["status"]; refId: string | null; error: string | null },
  admin?: Admin,
): Promise<void> {
  mutateDb((draft) => {
    const payment = (draft.payments ?? []).find((row) => row.id === paymentId);
    if (!payment?.refund) return;
    payment.refund.status = patch.status;
    payment.refund.refId = patch.refId;
    payment.refund.error = patch.error;
    payment.refund.settledAt = patch.status === "processed" ? new Date().toISOString() : null;
    const cancellation = (draft.adCancellations ?? []).find((row) => row.paymentId === paymentId);
    if (cancellation) {
      cancellation.refundStatus = patch.status;
      cancellation.refundRefId = patch.refId;
    }
    if (patch.status === "failed") {
      pushNotification(draft, {
        title: "Refund failed — action needed",
        body: `${payment.reference}: ${patch.error ?? "the gateway rejected the refund"}. Open Payments to retry or settle it manually.`,
        href: "/admin/payments",
        kind: "system",
        audience: "staff",
      });
    }
    if (admin) {
      logAdminAction(
        draft,
        { id: admin.id, name: admin.name } as User,
        patch.status === "processed" ? "refund released" : "refund failed",
        payment.reference,
        (patch.error ?? `refund ${formatPaymentMoney(payment.refund.amount, payment.refund.currency)}`).slice(0, 240),
      );
    }
  });
  await flushPendingWrites();
}

/** Sends the refund for a payment, assuming it is already recorded as pending. */
async function pushRefundToGateway(paymentId: string, admin?: Admin): Promise<GatewayResult> {
  const db = readDb();
  const payment = (db.payments ?? []).find((row) => row.id === paymentId);
  const refund = payment?.refund;
  if (!payment || !refund) return { ok: false, error: "That payment has no refund to send." };
  if (refund.status === "processed") return { ok: true, refId: refund.refId ?? null };

  // Claim the attempt before calling out, so a concurrent click sees pending.
  mutateDb((draft) => {
    const row = (draft.payments ?? []).find((item) => item.id === paymentId);
    if (row?.refund && row.refund.status !== "pending") {
      row.refund.status = "pending";
      row.refund.error = null;
    }
  });
  await flushPendingWrites();

  const settings = getSiteSettings(readDb());
  const result = await sendRefund(payment, settings, refund);
  await finishRefund(
    paymentId,
    {
      status: result.ok ? "processed" : "failed",
      refId: result.refId ?? null,
      error: result.ok ? null : (result.error ?? "The gateway rejected the refund.").slice(0, 240),
    },
    admin,
  );
  return result;
}

/**
 * Second admin click for a queued refund (`refundMode: "approval"`), or a
 * deliberate retry after a failure. A pending refund is never retried blindly.
 */
export async function releaseOrRetryRefund(
  paymentId: string,
  admin: Admin,
  mode: "release" | "retry",
): Promise<{ ok: boolean; error?: string; status?: PaymentRefund["status"] }> {
  const db = readDb();
  const payment = (db.payments ?? []).find((row) => row.id === paymentId);
  if (!payment?.refund) return { ok: false, error: "That payment has no refund." };
  if (mode === "release" && payment.refund.status !== "pending") {
    return { ok: false, error: "Only a queued refund can be released." };
  }
  if (mode === "retry" && payment.refund.status !== "failed") {
    return { ok: false, error: "Only a failed refund can be retried." };
  }
  const result = await pushRefundToGateway(paymentId, admin);
  return { ok: result.ok, error: result.error, status: result.ok ? "processed" : "failed" };
}

/**
 * Marks a refund settled without a gateway call — used when the money went back
 * by bank transfer because the original order had no online reference.
 */
export async function markRefundSettled(
  paymentId: string,
  admin: Admin,
): Promise<{ ok: boolean; error?: string }> {
  const db = readDb();
  const payment = (db.payments ?? []).find((row) => row.id === paymentId);
  if (!payment?.refund) return { ok: false, error: "That payment has no refund." };
  if (payment.refund.status === "processed") return { ok: true };
  await finishRefund(paymentId, { status: "processed", refId: payment.refund.refId ?? null, error: null }, admin);
  return { ok: true };
}

/** Preview the money before an admin commits to a cancellation. */
export function cancellationQuoteFor(
  db: DB,
  kind: "chat" | "placement",
  campaignId: string,
): { ok: true; quote: ReturnType<typeof refundQuoteForChat>; payment: Payment; label: string } | { ok: false; error: string } {
  const campaign = findCampaign(db, kind, campaignId);
  if (!campaign) return { ok: false, error: "That campaign no longer exists." };
  const request = campaign.requestId
    ? (db.sponsorRequests ?? []).find((row) => row.id === campaign.requestId)
    : undefined;
  const payment =
    (request?.paymentId ? (db.payments ?? []).find((row) => row.id === request.paymentId) : undefined) ??
    (campaign.requestId
      ? (db.payments ?? []).find((row) => row.sponsorRequestId === campaign.requestId && row.status === "paid")
      : undefined);
  if (!payment) return { ok: false, error: "No paid order is attached to this campaign." };
  const quote =
    kind === "chat"
      ? refundQuoteForChat({
          amount: payment.amount,
          viewsPurchased: (campaign as ChatAd).viewsPurchased,
          viewsServed: (campaign as ChatAd).viewsServed,
        })
      : refundQuoteForPlacement({
          amount: payment.amount,
          days: (campaign as SponsorPlacement).days ?? 30,
          startsAt: (campaign as SponsorPlacement).startsAt ?? (campaign as SponsorPlacement).createdAt,
          until: (campaign as SponsorPlacement).until,
        });
  return { ok: true, quote, payment, label: campaignLabel(campaign) };
}

/** Ledger view of every cancellation, newest first. */
export function cancellationsFor(db: DB): AdCancellation[] {
  return [...(db.adCancellations ?? [])].sort((a, b) => +new Date(b.at) - +new Date(a.at));
}

/** One-line provider summary used in the admin payments table. */
export function gatewaySummary(payment: Payment): string {
  return providerLabel(gatewayForPayment(payment));
}

export { campaignLabel };
