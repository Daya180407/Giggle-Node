/**
 * Currency display rules.
 *
 * Every sponsor price, chat CPM and placement amount is saved in rupees — that
 * is the currency the site is paid in. The public site shows US dollars, so the
 * rupee amount is *converted* with the admin-set exchange rate. It is never a
 * 1:1 symbol swap: ₹15,000 must read as $161, not $15,000.
 *
 * Razorpay still charges the order in INR, so the rate here is an estimate for
 * the buyer; the card issuer converts at its own live rate at checkout.
 */

export const DEFAULT_INR_PER_USD = 88;

/** A sane, admin-editable rupee-per-dollar rate (1–1000). */
export function inrPerUsd(value: { usdRate?: number } | number | null | undefined): number {
  const raw = typeof value === "number" ? value : Number(value?.usdRate);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_INR_PER_USD;
  return Math.min(1000, Math.max(1, Math.round(raw * 100) / 100));
}

/** Converts a rupee amount to US dollars at the saved rate. */
export function usdFromInr(amountInr: number, rate: number = DEFAULT_INR_PER_USD): number {
  const amount = Number(amountInr);
  const perUsd = inrPerUsd(rate);
  return Number.isFinite(amount) && amount > 0 ? amount / perUsd : 0;
}

/** Converts a dollar amount back to whole rupees (used for the rupee ledger). */
export function inrFromUsd(amountUsd: number, rate: number = DEFAULT_INR_PER_USD): number {
  const amount = Number(amountUsd);
  const perUsd = inrPerUsd(rate);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * perUsd) : 0;
}

function safeAmount(value: number): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

/**
 * Formats an amount that is stored in rupees for display. Dollars are rounded
 * to cents below $100 and to whole dollars above it.
 */
export function formatConvertedMoney(
  amountInr: number,
  currency: string,
  rate: number = DEFAULT_INR_PER_USD,
  approx = false,
): string {
  const amount = safeAmount(amountInr);
  if (currency !== "USD") return `₹${Math.round(amount).toLocaleString("en-IN")}`;
  const usd = usdFromInr(amount, rate);
  if (usd === 0) return "$0";
  const digits = usd < 100 ? 2 : 0;
  return `${approx ? "≈ " : ""}$${usd.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** A short "₹93/$1" label for admin panels and price notes. */
export function exchangeRateLabel(rate: number): string {
  return `₹${inrPerUsd(rate).toLocaleString("en-IN")}/$1`;
}
