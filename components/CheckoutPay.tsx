"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (...args: unknown[]) => void) => void;
    };
    Cashfree?: (options: { mode: "sandbox" | "production" }) => {
      checkout: (options: { paymentSessionId: string; redirectTarget?: "_self" | "_blank" | "_modal" }) => Promise<void>;
    };
  }
}

export type CheckoutPayment = {
  id: string;
  reference: string;
  amount: number;
  currency: "INR" | "USD";
  description: string;
  customerName: string;
  customerEmail: string;
};

export type CheckoutConfig = {
  online: boolean;
  keyId: string;
  cashfree: {
    enabled: boolean;
    mode: "sandbox" | "production";
    upi: boolean;
    internationalCards: boolean;
  };
  upiIndiaOnly: boolean;
};

function money(amount: number, currency: string): string {
  return currency === "USD"
    ? `$${Math.round(amount).toLocaleString("en-US")}`
    : `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

function loadScript(src: string, attr: string): Promise<void> {
  const existing = document.querySelector<HTMLScriptElement>(`script[data-${attr}="1"]`);
  if (existing) {
    return new Promise((resolve, reject) => {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Checkout script failed to load")));
    });
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset[attr] = "1";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Checkout script failed to load"));
    document.body.appendChild(script);
  });
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return loadScript("https://checkout.razorpay.com/v1/checkout.js", "razorpayCheckout");
}

function loadCashfree(): Promise<void> {
  if (window.Cashfree) return Promise.resolve();
  return loadScript("https://sdk.cashfree.com/js/v3/cashfree.js", "cashfreeCheckout");
}

export default function CheckoutPay({
  payment,
  config,
  siteName,
  upiAvailable,
  country,
}: {
  payment: CheckoutPayment;
  config: CheckoutConfig;
  siteName: string;
  /** false when the visitor is outside India and UPI is India-only */
  upiAvailable: boolean;
  country: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<"idle" | "opening" | "verifying">("idle");
  const [error, setError] = useState("");
  const [phone, setPhone] = useState("");

  async function payRazorpay() {
    setError("");
    setStatus("opening");
    try {
      await loadRazorpay();
      const response = await fetch("/api/payments/razorpay/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paymentId: payment.id }),
      });
      const order = (await response.json()) as {
        ok?: boolean;
        error?: string;
        orderId?: string;
        amount?: number;
        currency?: string;
        keyId?: string;
        name?: string;
        description?: string;
      };
      if (!response.ok || !order.ok || !order.orderId || !order.keyId) {
        setStatus("idle");
        setError(order.error ?? "Could not start the payment. Please try again.");
        return;
      }
      if (!window.Razorpay) {
        setStatus("idle");
        setError("The payment window could not load. Check your connection and try again.");
        return;
      }

      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: order.name ?? siteName,
        description: order.description ?? payment.description,
        order_id: order.orderId,
        prefill: { name: payment.customerName, email: payment.customerEmail },
        notes: { reference: payment.reference, paymentId: payment.id },
        // UPI is hidden for visitors outside India when the admin keeps it India-only.
        config: {
          display: upiAvailable
            ? { preferences: { show_default_blocks: true } }
            : { hide: [{ method: "upi" }], preferences: { show_default_blocks: true } },
        },
        theme: { color: "#4f46e5" },
        modal: {
          ondismiss: () => {
            setStatus("idle");
            setError("Payment window closed. Nothing was charged — you can try again.");
          },
        },
        handler: async (result: {
          razorpay_payment_id?: string;
          razorpay_order_id?: string;
          razorpay_signature?: string;
        }) => {
          setStatus("verifying");
          try {
            const verify = await fetch("/api/payments/razorpay/verify", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                paymentId: payment.id,
                razorpay_payment_id: result.razorpay_payment_id,
                razorpay_order_id: result.razorpay_order_id,
                razorpay_signature: result.razorpay_signature,
              }),
            });
            const verified = (await verify.json()) as { ok?: boolean; error?: string };
            if (verify.ok && verified.ok) {
              router.push(`/payment/success?id=${encodeURIComponent(payment.id)}`);
              return;
            }
            router.push(
              `/payment/failed?id=${encodeURIComponent(payment.id)}&reason=${encodeURIComponent(verified.error ?? "verification")}`,
            );
          } catch {
            router.push(`/payment/failed?id=${encodeURIComponent(payment.id)}&reason=network`);
          }
        },
      });
      checkout.on("payment.failed", (args: unknown) => {
        const detail = args as { error?: { description?: string } } | undefined;
        setStatus("idle");
        setError(detail?.error?.description ?? "The payment did not go through. You can try again.");
      });
      checkout.open();
    } catch {
      setStatus("idle");
      setError("Could not open the payment window. Check your connection and try again.");
    }
  }

  async function payCashfree() {
    setError("");
    const digits = phone.replace(/\D+/g, "");
    if (digits.length !== 10) {
      setError("Enter a 10 digit mobile number. Cashfree sends the payment receipt to it.");
      return;
    }
    setStatus("opening");
    try {
      await loadCashfree();
      const response = await fetch("/api/payments/cashfree/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paymentId: payment.id, phone: digits }),
      });
      const order = (await response.json()) as {
        ok?: boolean;
        error?: string;
        paymentSessionId?: string;
        mode?: "sandbox" | "production";
      };
      if (!response.ok || !order.ok || !order.paymentSessionId || !window.Cashfree) {
        setStatus("idle");
        setError(order.error ?? "Could not start the Cashfree payment. Please try again.");
        return;
      }
      const checkout = window.Cashfree({ mode: order.mode === "production" ? "production" : "sandbox" });
      // The gateway sends the buyer back to our return route, which verifies the
      // order on the server before the payment is marked paid.
      await checkout.checkout({ paymentSessionId: order.paymentSessionId, redirectTarget: "_self" });
    } catch {
      setStatus("idle");
      setError("Could not open the Cashfree payment page. Check your connection and try again.");
    }
  }

  return (
    <div className="mt-5 space-y-4">
      {error ? (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium leading-relaxed text-rose-700">
          {error}
        </p>
      ) : null}

      {config.online ? (
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-bold text-ink">Pay by UPI or card</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Secure Razorpay checkout. Your card details never touch our server.
              </p>
            </div>
            <span className="chip bg-emerald-50 text-emerald-700">Instant confirmation</span>
          </div>

          <div className="mt-3 flex flex-wrap gap-2 text-[11px] font-semibold">
            <span className={`chip ${upiAvailable ? "bg-brand-soft text-brand" : "bg-slate-100 text-slate-400 line-through"}`}>
              UPI {upiAvailable ? "" : "· India only"}
            </span>
            <span className="chip bg-slate-100 text-slate-600">Credit / debit card</span>
            <span className="chip bg-slate-100 text-slate-600">Netbanking</span>
          </div>

          {!upiAvailable ? (
            <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
              UPI is shown to Indian accounts only{country ? ` (we detected ${country})` : ""}. Cards and netbanking work
              from anywhere.
            </p>
          ) : null}

          <button
            type="button"
            onClick={payRazorpay}
            disabled={status !== "idle"}
            className="btn btn-primary mt-3 w-full !py-2.5 text-sm"
          >
            {status === "opening"
              ? "Opening secure checkout…"
              : status === "verifying"
                ? "Verifying payment…"
                : `Pay ${money(payment.amount, payment.currency)}`}
          </button>
          <p className="mt-2 text-center text-[10.5px] text-muted">
            A payment slip is emailed to {payment.customerEmail} as soon as the payment is confirmed.
          </p>
        </div>
      ) : null}

      {config.cashfree.enabled ? (
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-bold text-ink">Pay with UPI, wallet or card</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                Secure Cashfree checkout. Works for Indian UPI and for international cards.
              </p>
            </div>
            {config.cashfree.mode === "sandbox" ? (
              <span className="chip bg-amber-50 text-amber-700">Test mode</span>
            ) : (
              <span className="chip bg-emerald-50 text-emerald-700">Instant confirmation</span>
            )}
          </div>

          <div className="mt-3 flex flex-wrap gap-2 text-[11px] font-semibold">
            {config.cashfree.upi ? <span className="chip bg-brand-soft text-brand">UPI</span> : null}
            <span className="chip bg-slate-100 text-slate-600">Cards</span>
            <span className="chip bg-slate-100 text-slate-600">Netbanking</span>
            <span className="chip bg-slate-100 text-slate-600">Wallets</span>
            {config.cashfree.internationalCards ? (
              <span className="chip bg-slate-100 text-slate-600">International cards</span>
            ) : null}
          </div>

          <label className="label mt-3" htmlFor="cashfreePhone">
            Mobile number
          </label>
          <input
            id="cashfreePhone"
            name="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={14}
            className="field text-sm"
            placeholder="10 digit mobile number"
          />
          <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
            Cashfree needs a 10 digit number to issue the payment receipt. It is used for this payment only.
          </p>

          <button
            type="button"
            onClick={payCashfree}
            disabled={status !== "idle"}
            className="btn btn-primary mt-3 w-full !py-2.5 text-sm"
          >
            {status === "opening" ? "Opening Cashfree checkout…" : `Pay ${money(payment.amount, payment.currency)} with Cashfree`}
          </button>
        </div>
      ) : null}

      <p className="rounded-xl border border-line bg-slate-50 px-3 py-2.5 text-[10.5px] leading-relaxed text-slate-600">
        All creatives and destinations are subject to review. A campaign may be cancelled at any time. If a campaign is
        cancelled, the undelivered portion is refunded pro rata and the reason is sent by email. Refunds are issued once
        per payment and are final.
      </p>
    </div>
  );
}
