import { NextResponse } from "next/server";
import { verifyCashfreeWebhook } from "@/lib/cashfree";
import { completePayment, failPayment } from "@/lib/payment-flow";
import { getSiteSettings } from "@/lib/settings";
import { readDb, refreshDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Cashfree webhook: the safety net for a closed browser tab. The signature is
 * verified against the admin-saved webhook secret over the raw body, then the
 * order is matched by its Cashfree order id and the amount is re-checked.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const signature = request.headers.get("x-webhook-signature");
  const timestamp = request.headers.get("x-webhook-timestamp");
  const settings = getSiteSettings(await refreshDb(0)).payments.cashfree;

  if (!settings.webhookSecret) {
    return NextResponse.json({ ok: false, error: "Webhook secret is not configured." }, { status: 503 });
  }
  if (!(await verifyCashfreeWebhook({ raw, signature, timestamp, secret: settings.webhookSecret }))) {
    return NextResponse.json({ ok: false, error: "Invalid signature." }, { status: 400 });
  }

  let event: {
    type?: string;
    event?: string;
    data?: {
      order?: { order_id?: string; order_amount?: number | string; order_status?: string };
      payment?: {
        cf_payment_id?: number | string;
        payment_status?: string;
        payment_amount?: number | string;
        payment_method?: unknown;
      };
    };
  };
  try {
    event = JSON.parse(raw) as typeof event;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid payload." }, { status: 400 });
  }

  const orderId = event.data?.order?.order_id;
  const paymentEntity = event.data?.payment;
  if (!orderId || !paymentEntity || event.event === "test") {
    // Signed test events and payloads we do not track are acknowledged, not acted on.
    return NextResponse.json({ ok: true, ignored: true });
  }

  const db = readDb();
  const payment =
    (db.payments ?? []).find((row) => row.cashfreeOrderId === orderId) ??
    (db.payments ?? []).find((row) => row.reference === orderId);
  if (!payment) return NextResponse.json({ ok: true, ignored: true });

  if (paymentEntity.payment_status === "SUCCESS") {
    const paidAmount = Math.round(Number(paymentEntity.payment_amount ?? 0) * 100);
    if (paidAmount !== Math.round(payment.amount * 100)) {
      return NextResponse.json({ ok: false, error: "Amount mismatch." }, { status: 409 });
    }
    const result = await completePayment(payment.id, {
      method: "card",
      gatewayPaymentId: paymentEntity.cf_payment_id ? String(paymentEntity.cf_payment_id) : null,
      gateway: "cashfree",
    });
    if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 500 });
    return NextResponse.json({ ok: true, reference: result.payment?.reference });
  }

  if (paymentEntity.payment_status === "FAILED" || paymentEntity.payment_status === "USER_DROPPED") {
    failPayment(payment.id, `Cashfree reported ${paymentEntity.payment_status.toLowerCase()}`);
  }

  return NextResponse.json({ ok: true });
}
