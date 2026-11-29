import { NextResponse } from "next/server";
import { fetchCashfreeOrder } from "@/lib/cashfree";
import { completePayment, failPayment } from "@/lib/payment-flow";
import { cashfreeEnabled } from "@/lib/payments";
import { requestPublicOrigin } from "@/lib/request-origin";
import { getSiteSettings } from "@/lib/settings";
import { refreshDb } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Where Cashfree sends the buyer after checkout. The browser is never trusted:
 * the order is fetched from Cashfree, its status and amount are checked, and only
 * then is the payment marked paid.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = await requestPublicOrigin();
  const paymentId = url.searchParams.get("p") ?? "";
  const orderId = url.searchParams.get("order_id") ?? "";

  const db = await refreshDb(0);
  const payment = (db.payments ?? []).find((row) => row.id === paymentId);
  if (!payment) return NextResponse.redirect(`${origin}/sponsor?error=missing`);

  const success = `${origin}/payment/success?id=${encodeURIComponent(payment.id)}`;
  const failed = (reason: string) =>
    `${origin}/payment/failed?id=${encodeURIComponent(payment.id)}&reason=${encodeURIComponent(reason)}`;

  if (payment.status === "paid") return NextResponse.redirect(success);

  const settings = getSiteSettings(db);
  if (!cashfreeEnabled(settings.payments)) return NextResponse.redirect(failed("offline"));

  const savedOrderId = payment.cashfreeOrderId ?? "";
  if (!orderId || (savedOrderId && savedOrderId !== orderId)) {
    return NextResponse.redirect(failed("order"));
  }

  const fetched = await fetchCashfreeOrder(settings.payments.cashfree, orderId);
  if (!fetched.ok) return NextResponse.redirect(failed("network"));

  const order = fetched.data;
  if (order.order_status !== "PAID") {
    if (order.order_status === "EXPIRED" || order.order_status === "TERMINATED") {
      failPayment(payment.id, `Cashfree order ${order.order_status.toLowerCase()}`);
      return NextResponse.redirect(failed("expired"));
    }
    return NextResponse.redirect(failed("declined"));
  }

  const paidAmount = Math.round(Number(order.order_amount ?? 0) * 100);
  if (paidAmount !== Math.round(payment.amount * 100)) {
    failPayment(payment.id, "Paid amount did not match the order");
    return NextResponse.redirect(failed("amount"));
  }

  const result = await completePayment(payment.id, {
    method: "card",
    gatewayPaymentId: order.order_id ?? orderId,
    gateway: "cashfree",
  });
  if (!result.ok) return NextResponse.redirect(failed("verify"));

  return NextResponse.redirect(success);
}
