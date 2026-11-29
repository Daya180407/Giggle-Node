import { NextResponse } from "next/server";
import { createCashfreeOrder } from "@/lib/cashfree";
import { canRetryPayment, cashfreeEnabled } from "@/lib/payments";
import { requestCountry } from "@/lib/payment-flow";
import { getSiteSettings } from "@/lib/settings";
import { mutateDb, refreshDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Origin of this request, used for the return and notify URLs. */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  return `${proto}://${host}`;
}

/**
 * Creates (or reuses) the Cashfree order for one payable booking and returns the
 * session id the browser checkout is opened with. The amount always comes from
 * the saved order, never from the browser.
 */
export async function POST(request: Request) {
  let body: { paymentId?: string; phone?: string };
  try {
    body = (await request.json()) as { paymentId?: string; phone?: string };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }

  const paymentId = String(body.paymentId ?? "");
  const phone = String(body.phone ?? "").trim();
  if (!paymentId) return NextResponse.json({ ok: false, error: "Missing order." }, { status: 400 });

  const db = await refreshDb(0);
  const settings = getSiteSettings(db);
  if (!cashfreeEnabled(settings.payments)) {
    return NextResponse.json({ ok: false, error: "Cashfree is turned off." }, { status: 409 });
  }

  const payment = (db.payments ?? []).find((row) => row.id === paymentId);
  if (!payment) return NextResponse.json({ ok: false, error: "That order no longer exists." }, { status: 404 });
  if (payment.status === "paid") {
    return NextResponse.json({ ok: false, error: "This order is already paid." }, { status: 409 });
  }
  if (!canRetryPayment(payment) || payment.amount <= 0) {
    return NextResponse.json({ ok: false, error: "This order cannot be paid again." }, { status: 409 });
  }

  const sponsor = (db.sponsorRequests ?? []).find((row) => row.id === payment.sponsorRequestId);
  if (!sponsor) {
    return NextResponse.json({ ok: false, error: "The booking behind this order is gone." }, { status: 409 });
  }

  const origin = requestOrigin(request);
  const country = await requestCountry();
  const orderId = payment.reference;
  // Cashfree fills {order_id} on the return URL and appends the order id itself.
  const returnUrl = `${origin}/api/payments/cashfree/return?p=${encodeURIComponent(payment.id)}&order_id={order_id}`;

  const created = await createCashfreeOrder(settings.payments.cashfree, {
    orderId,
    amount: payment.amount,
    currency: payment.currency,
    customerId: payment.id,
    customerName: payment.customerName,
    customerEmail: payment.customerEmail,
    customerPhone: phone,
    returnUrl,
    expiryMinutes: settings.payments.cashfree.orderExpiryMinutes,
  });

  if (!created.ok) {
    // A rejected credential pair is an admin problem, not a random glitch.
    const keyRejected = created.status === 401 || created.status === 403;
    mutateDb((draft) => {
      const current = getSiteSettings(draft);
      draft.settings = {
        ...current,
        payments: {
          ...current.payments,
          cashfree: { ...current.payments.cashfree, lastError: created.error.slice(0, 240) },
        },
      };
    });
    return NextResponse.json(
      {
        ok: false,
        error: keyRejected
          ? "Cashfree rejected the saved credentials. The site admin needs to check the Cashfree app id and secret key."
          : created.error.includes("10 digit")
            ? "Enter a 10 digit mobile number to continue with Cashfree."
            : "Cashfree could not create the order. Please try again or pay with Razorpay.",
      },
      { status: 502 },
    );
  }

  mutateDb((draft) => {
    const row = (draft.payments ?? []).find((item) => item.id === payment.id);
    if (!row) return;
    row.cashfreeOrderId = created.data.order_id ?? orderId;
    row.status = "created";
    row.failureReason = null;
    row.customerCountry = row.customerCountry || country;
    row.updatedAt = new Date().toISOString();
  });

  const sessionId = created.data.payment_session_id;
  if (!sessionId) {
    return NextResponse.json(
      { ok: false, error: "Cashfree did not return a checkout session. Please try again." },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    orderId: created.data.order_id ?? orderId,
    paymentSessionId: sessionId,
    mode: settings.payments.cashfree.mode,
  });
}
