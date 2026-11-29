import "server-only";
import type { CashfreeSettings } from "./types";

/**
 * Minimal Cashfree Payments (PG) REST client built on fetch, so it runs on Node,
 * Vercel and Cloudflare Workers alike. Credentials come from the admin panel and
 * never leave the server: callers only receive the gateway's own responses.
 *
 * API version is pinned to 2023-08-01, the stable order API used by the hosted
 * checkout SDK.
 */

const SANDBOX_API = "https://sandbox.cashfree.com/pg";
const LIVE_API = "https://api.cashfree.com/pg";
const API_VERSION = "2023-08-01";

export type CashfreeOrder = {
  order_id?: string;
  order_amount?: number;
  order_currency?: string;
  order_status?: "ACTIVE" | "PAID" | "EXPIRED" | "TERMINATED" | string;
  payment_session_id?: string;
  order_meta?: { return_url?: string | null; notify_url?: string | null };
  [key: string]: unknown;
};

export type CashfreeRefund = {
  refund_id?: string;
  cf_refund_id?: string;
  refund_status?: "SUCCESS" | "PENDING" | "CANCELLED" | "ONHOLD" | string;
  refund_amount?: number;
  status?: string;
  message?: string;
  [key: string]: unknown;
};

type Result<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

function baseUrl(settings: CashfreeSettings): string {
  return settings.mode === "production" ? LIVE_API : SANDBOX_API;
}

function authHeaders(settings: CashfreeSettings): Record<string, string> {
  return {
    "x-client-id": settings.appId.trim(),
    "x-client-secret": settings.secretKey.trim(),
    "x-api-version": API_VERSION,
    "content-type": "application/json",
    accept: "application/json",
  };
}

async function call<T>(settings: CashfreeSettings, path: string, init?: RequestInit): Promise<Result<T>> {
  if (!settings.appId.trim() || !settings.secretKey.trim()) {
    return { ok: false, error: "Cashfree app id and secret key are not configured in the admin panel." };
  }
  try {
    const response = await fetch(`${baseUrl(settings)}${path}`, {
      ...init,
      headers: { ...authHeaders(settings), ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, error: `Cashfree ${response.status}: ${text.slice(0, 240)}`, status: response.status };
    }
    return { ok: true, data: (text ? JSON.parse(text) : {}) as T };
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { ok: false, error: detail.slice(0, 240) };
  }
}

/** Cashfree wants a plain 10 digit Indian mobile number on every order. */
export function cashfreePhone(value: string): string {
  const digits = (value ?? "").replace(/\D+/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** Creates the order the hosted checkout is opened with. Amount is in rupees, not paise. */
export async function createCashfreeOrder(
  settings: CashfreeSettings,
  input: {
    orderId: string;
    amount: number;
    currency: "INR" | "USD";
    customerId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    returnUrl: string;
    notifyUrl?: string;
    expiryMinutes?: number;
  },
): Promise<Result<CashfreeOrder>> {
  const amount = Math.round(Math.max(0, Number(input.amount) || 0) * 100) / 100;
  if (amount < 1) return { ok: false, error: "The order amount is too small for Cashfree (minimum 1.00)." };
  const phone = cashfreePhone(input.customerPhone);
  if (phone.length !== 10) {
    return { ok: false, error: "Cashfree needs a 10 digit mobile number for this order." };
  }
  const minutes = Math.min(1440, Math.max(5, Math.round(input.expiryMinutes ?? 45)));
  return call<CashfreeOrder>(settings, "/orders", {
    method: "POST",
    headers: { "x-idempotency-key": `ord-${input.orderId}`.slice(0, 60) },
    body: JSON.stringify({
      order_id: input.orderId,
      order_amount: amount,
      order_currency: input.currency,
      customer_details: {
        customer_id: input.customerId.slice(0, 50),
        customer_name: (input.customerName || "Advertiser").slice(0, 100),
        customer_email: input.customerEmail.slice(0, 200),
        customer_phone: phone,
      },
      order_meta: {
        return_url: input.returnUrl,
        ...(input.notifyUrl ? { notify_url: input.notifyUrl } : {}),
      },
      order_note: `Sponsored booking ${input.orderId}`.slice(0, 200),
      order_expiry_time: new Date(Date.now() + minutes * 60_000).toISOString(),
    }),
  });
}

/** Reads the order back from Cashfree so a status is never trusted from the browser. */
export async function fetchCashfreeOrder(
  settings: CashfreeSettings,
  orderId: string,
): Promise<Result<CashfreeOrder>> {
  if (!orderId) return { ok: false, error: "Missing Cashfree order id." };
  return call<CashfreeOrder>(settings, `/orders/${encodeURIComponent(orderId)}`);
}

/**
 * Creates a refund. `refundId` is Cashfree's own idempotency field: retrying the
 * same id returns the first refund instead of sending the money twice.
 */
export async function createCashfreeRefund(
  settings: CashfreeSettings,
  input: { orderId: string; refundId: string; amount: number; note?: string },
): Promise<Result<CashfreeRefund>> {
  const amount = Math.round(Math.max(0, Number(input.amount) || 0) * 100) / 100;
  if (amount <= 0) return { ok: false, error: "The refund amount must be more than zero." };
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(input.refundId)) {
    return { ok: false, error: "The refund reference is not valid for Cashfree." };
  }
  return call<CashfreeRefund>(settings, `/orders/${encodeURIComponent(input.orderId)}/refunds`, {
    method: "POST",
    body: JSON.stringify({
      refund_id: input.refundId,
      refund_amount: amount,
      refund_note: (input.note ?? "Campaign cancelled").slice(0, 200),
      refund_speed: "STANDARD",
    }),
  });
}

/** Small credential probe for the admin panel ("Test connection"). */
export async function checkCashfreeKeys(
  settings: CashfreeSettings,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const result = await call<unknown>(settings, "/orders?limit=1");
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, message: "Cashfree accepted the credentials." };
}

/* ------------------------------ signatures ------------------------------ */

const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacBase64(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toBase64(new Uint8Array(signature));
}

/**
 * Cashfree signs `timestamp + rawBody` with the merchant secret and sends the
 * result base64-encoded in x-webhook-signature. Some of their documents show the
 * two parts joined with a dot, so both readings are accepted; a forged body
 * validates against neither.
 */
export async function verifyCashfreeWebhook(input: {
  raw: string;
  signature: string | null;
  timestamp: string | null;
  secret: string;
}): Promise<boolean> {
  const { raw, signature, timestamp, secret } = input;
  if (!raw || !signature || !timestamp || !secret) return false;
  try {
    const candidates = [
      await hmacBase64(secret, `${timestamp}${raw}`),
      await hmacBase64(secret, `${timestamp}.${raw}`),
    ];
    const given = signature.trim();
    return candidates.some((candidate) => constantTimeEqual(candidate, given));
  } catch {
    return false;
  }
}

/** Signs a sample body exactly as Cashfree would, used by the "send test webhook" button. */
export async function signCashfreeWebhook(
  secret: string,
  raw: string,
  timestamp: string,
): Promise<string> {
  return hmacBase64(secret, `${timestamp}${raw}`);
}

/**
 * Posts a signed, harmless event to our own webhook so the admin can prove the
 * endpoint, the secret and the route all line up. The webhook ignores an event
 * with no payment payload, which keeps the test free of side effects.
 */
export async function sendCashfreeTestWebhook(
  settings: CashfreeSettings,
  origin: string,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  if (!settings.webhookSecret.trim()) {
    return { ok: false, error: "Save a webhook secret before sending a test event." };
  }
  if (!origin) return { ok: false, error: "The site origin could not be detected." };
  const timestamp = Date.now().toString();
  const raw = JSON.stringify({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    event: "test",
    data: { order: { order_id: "test_order" }, payment: {}, customer_details: {} },
  });
  const signature = await signCashfreeWebhook(settings.webhookSecret.trim(), raw, timestamp);
  try {
    const response = await fetch(`${origin.replace(/\/+$/, "")}/api/payments/cashfree/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-signature": signature,
        "x-webhook-timestamp": timestamp,
        "x-webhook-version": "2023-08-01",
      },
      body: raw,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const text = await response.text();
      return { ok: false, error: `Our webhook answered ${response.status}: ${text.slice(0, 160)}` };
    }
    return { ok: true, message: "Our webhook accepted the signed test event." };
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { ok: false, error: `Could not reach our own webhook: ${detail}`.slice(0, 240) };
  }
}
