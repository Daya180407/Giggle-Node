import Link from "next/link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  markPaymentPaidAction,
  markRefundSettledAction,
  releaseRefundAction,
  savePaymentSettingsAction,
  testCashfreeKeysAction,
  testCashfreeWebhookAction,
  testRazorpayKeysAction,
} from "@/app/actions";
import { AdminSetting, AdminToggle } from "@/components/admin/SettingHelp";
import { requireAreaPage } from "@/lib/permissions";
import {
  cashfreeConfigured,
  cashfreeEnabled,
  formatPaymentMoney,
  maskSecret,
  onlinePaymentsEnabled,
  PAYMENT_STATUS_LABELS,
  paymentMethodLabel,
  paymentTotals,
  providerLabel,
  razorpayConfigured,
  REFUND_STATUS_LABELS,
} from "@/lib/payments";
import { getSiteSettings } from "@/lib/settings";
import { refreshDb } from "@/lib/store";
import type { PaymentStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Payments",
  robots: { index: false, follow: false },
};

const STATUS_STYLE: Record<PaymentStatus, string> = {
  paid: "bg-emerald-50 text-emerald-700",
  created: "bg-amber-50 text-amber-700",
  failed: "bg-rose-50 text-rose-600",
  cancelled: "bg-slate-100 text-slate-500",
  refunded: "bg-sky-50 text-sky-700",
};

const ERRORS: Record<string, string> = {
  keyid: "That key id does not look like a Razorpay key. It starts with rzp_test_ or rzp_live_.",
  keys: "Add both the Razorpay key id and key secret before switching online payments on.",
  methods: "Turn on at least one gateway — Razorpay, Cashfree, or both — before saving.",
  test: "Razorpay rejected the saved keys. Check the key id and secret.",
  cashfreeid: "Save the Cashfree app id and secret key before enabling Cashfree.",
  cashfreetest: "Cashfree rejected the saved credentials. Check the app id, the secret key and the mode.",
  cashfreehook: "The test webhook did not pass. Save the webhook secret first, then try again.",
  missing: "That payment order no longer exists.",
  refunded: "That payment already has a refund. A payment can be refunded only once.",
  refundmode: "Only a queued refund can be released and only a failed refund can be retried.",
};

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; paid?: string; error?: string }>;
}) {
  await requireAreaPage("payments");
  const { saved, paid, error } = await searchParams;
  const db = await refreshDb(2000);
  const settings = getSiteSettings(db);
  const payments = settings.payments;
  const cashfree = payments.cashfree;
  const totals = paymentTotals(db.payments ?? []);
  const ledger = [...(db.payments ?? [])].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const refundQueue = ledger.filter((payment) => payment.refund && payment.refund.status !== "processed");
  const headerList = await headers();
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const host = headerList.get("host") ?? "gigglenode.com";
  const origin = `${proto}://${host}`;
  const razorpayWebhookUrl = `${origin}/api/payments/razorpay/webhook`;
  const cashfreeWebhookUrl = `${origin}/api/payments/cashfree/webhook`;
  const online = onlinePaymentsEnabled(payments);
  const cfLive = cashfreeEnabled(payments);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Revenue</p>
          <h2 className="display mt-1 text-2xl text-ink">Payments &amp; checkout</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
            Two online gateways: Razorpay and Cashfree. Both are configured here, both stay on the server, and either one
            can carry a booking on its own if the other has an outage.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className={`chip ${online ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
            {online ? "Razorpay live" : "Razorpay off"}
          </span>
          <span className={`chip ${cfLive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
            {cfLive ? `Cashfree live${cashfree.mode === "sandbox" ? " · test" : ""}` : "Cashfree off"}
          </span>
          <Link href="/sponsor" className="btn btn-ghost text-xs">
            Open sponsor page ↗
          </Link>
        </div>
      </div>

      {saved === "1" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Payment settings saved and live.
        </div>
      ) : null}
      {saved === "test" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Razorpay accepted the saved keys.
        </div>
      ) : null}
      {saved === "cashfreetest" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Cashfree accepted the saved credentials.
        </div>
      ) : null}
      {saved === "cashfreehook" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Our webhook accepted the signed test event. Cashfree can now reach this endpoint.
        </div>
      ) : null}
      {saved === "refund" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Refund updated. The advertiser email already carries the amount and the reason.
        </div>
      ) : null}
      {paid === "1" ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          Payment confirmed and the slip is queued.
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          {ERRORS[error] ?? "That change could not be saved."}
        </div>
      ) : null}

      <section className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "Collected (all time)", value: formatPaymentMoney(totals.paidTotal, payments.currency), hint: `${totals.paidCount} paid orders` },
          { label: "This month", value: formatPaymentMoney(totals.monthTotal, payments.currency), hint: `${totals.monthCount} paid this month` },
          { label: "Awaiting payment", value: formatPaymentMoney(totals.openTotal, payments.currency), hint: `${totals.openCount} open orders` },
          { label: "Refunds to handle", value: String(refundQueue.length), hint: "Queued, failed or manual" },
        ].map((card) => (
          <div key={card.label} className="card p-3.5">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">{card.label}</p>
            <p className="mt-1 text-xl font-extrabold text-ink">{card.value}</p>
            <p className="mt-0.5 text-[11px] text-muted">{card.hint}</p>
          </div>
        ))}
      </section>

      <form action={savePaymentSettingsAction} className="space-y-4">
        {/* ------------------------------ Razorpay ------------------------------ */}
        <section className="card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Razorpay — UPI and cards</h3>
              <p className="text-xs text-muted">The primary gateway. Best UPI success rate in India.</p>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
              <input
                type="checkbox"
                name="razorpayEnabled"
                defaultChecked={payments.razorpayEnabled}
                className="h-4 w-4 accent-indigo-600"
              />
              Enable Razorpay
            </label>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminSetting
              id="razorpayKeyId"
              label="Key id"
              help={{
                what: "Identifies your Razorpay account to the checkout script. It is public and safe to show.",
                setup: "Razorpay Dashboard → Account & Settings → API Keys → Key id.",
                when: "When you rotate keys or move from test keys to live keys.",
              }}
            >
              <input
                id="razorpayKeyId"
                name="razorpayKeyId"
                defaultValue={payments.razorpayKeyId}
                className="field font-mono text-xs"
                placeholder="rzp_live_xxxxxxxxxxxx"
                maxLength={80}
                spellCheck={false}
                autoComplete="off"
              />
            </AdminSetting>

            <AdminSetting
              id="razorpayKeySecret"
              label="Key secret"
              hint={payments.razorpayKeySecret ? `Stored: ${maskSecret(payments.razorpayKeySecret)}` : undefined}
              help={{
                what: "Signs server-side order and refund calls. It never reaches the browser.",
                setup: "Same screen as the key id; Razorpay shows it only once when the key is generated.",
                when: "Rotate immediately if it was ever pasted into a chat, a log or a public file.",
              }}
            >
              <input
                id="razorpayKeySecret"
                name="razorpayKeySecret"
                type="password"
                defaultValue=""
                className="field font-mono text-xs"
                placeholder={payments.razorpayKeySecret ? "Saved — leave blank to keep it" : "Key secret"}
                maxLength={200}
                autoComplete="new-password"
              />
              {payments.razorpayKeySecret ? (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-rose-600">
                  <input type="checkbox" name="clearRazorpaySecret" className="h-3.5 w-3.5 accent-rose-600" />
                  Remove the stored secret
                </label>
              ) : null}
            </AdminSetting>

            <AdminSetting
              id="razorpayWebhookSecret"
              label="Webhook secret"
              help={{
                what: "Proves that a webhook really came from Razorpay, so a payment cannot be faked.",
                setup: "Razorpay Dashboard → Settings → Webhooks → add the URL below → copy the secret it gives you.",
                when: "Whenever the webhook is recreated, which changes the secret.",
              }}
            >
              <input
                id="razorpayWebhookSecret"
                name="razorpayWebhookSecret"
                type="password"
                defaultValue=""
                className="field font-mono text-xs"
                placeholder={payments.razorpayWebhookSecret ? "Saved — leave blank to keep it" : "Webhook secret"}
                maxLength={200}
                autoComplete="new-password"
              />
              {payments.razorpayWebhookSecret ? (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-rose-600">
                  <input type="checkbox" name="clearWebhookSecret" className="h-3.5 w-3.5 accent-rose-600" />
                  Remove the stored webhook secret
                </label>
              ) : null}
            </AdminSetting>

            <AdminSetting
              id="razorpayWebhookUrl"
              label="Webhook URL"
              help={{
                what: "The address Razorpay posts payment results to, even when the buyer closes the tab.",
                setup: "Copy this value into Razorpay → Settings → Webhooks.",
                when: "Never, unless the site domain changes.",
              }}
            >
              <code className="block select-all break-all rounded-lg border border-line bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
                {razorpayWebhookUrl}
              </code>
            </AdminSetting>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <AdminToggle
              name="upiIndiaOnly"
              label="UPI for Indian visitors only"
              detail="Hides the UPI method outside India; cards and netbanking stay available everywhere."
              defaultChecked={payments.upiIndiaOnly}
              help={{
                what: "Controls whether UPI is offered to visitors outside India.",
                setup: "Keep it on: UPI only works for Indian bank accounts.",
                when: "Turn it off only if a non-Indian advertiser asks for a UPI QR code.",
              }}
            />
            <AdminToggle
              name="autoBookPaid"
              label="Book a campaign as soon as payment succeeds"
              detail="Off means every paid booking waits for an admin approval in Sponsors & Ads."
              defaultChecked={payments.autoBookPaid}
              help={{
                what: "Decides whether a confirmed online payment goes live by itself.",
                setup: "Keep it on; the payment is already verified by the gateway before this runs.",
                when: "Turn it off during a period where you want to review every creative first.",
              }}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600">
            <span>
              {razorpayConfigured(payments) ? "Keys saved on the server." : "No Razorpay keys saved yet."}
              {payments.lastCheckedAt ? ` Last checked ${new Date(payments.lastCheckedAt).toLocaleString("en-IN")}.` : ""}
            </span>
            <span className={payments.lastError ? "font-semibold text-rose-600" : "text-emerald-700"}>
              {payments.lastError ? payments.lastError.slice(0, 120) : "No gateway errors."}
            </span>
          </div>
        </section>

        {/* ------------------------------ Cashfree ------------------------------ */}
        <section className="card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Cashfree — UPI, wallets, cards and international</h3>
              <p className="text-xs text-muted">
                The second gateway. Everything it needs is on this screen: credentials, methods, refunds and the webhook.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
              <input
                type="checkbox"
                name="cashfreeEnabled"
                defaultChecked={cashfree.enabled}
                className="h-4 w-4 accent-indigo-600"
              />
              Enable Cashfree
            </label>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminSetting
              id="cashfreeMode"
              label="Environment"
              help={{
                what: "Chooses the Cashfree endpoint and the credentials that go with it.",
                setup: "Start on sandbox, complete one test payment, then switch to production.",
                when: "Only after the connection test passes in the new mode.",
              }}
            >
              <select id="cashfreeMode" name="cashfreeMode" defaultValue={cashfree.mode} className="field text-xs">
                <option value="sandbox">Sandbox (test money)</option>
                <option value="production">Production (real money)</option>
              </select>
            </AdminSetting>

            <AdminSetting
              id="cashfreeOrderExpiry"
              label="Order expiry (minutes)"
              help={{
                what: "How long an unpaid Cashfree order stays payable before it expires.",
                setup: "45 minutes suits most advertisers; anything from 5 to 1440 is accepted.",
                when: "Raise it if advertisers often pay late from a corporate card.",
              }}
            >
              <input
                id="cashfreeOrderExpiry"
                name="cashfreeOrderExpiry"
                type="number"
                min={5}
                max={1440}
                defaultValue={cashfree.orderExpiryMinutes}
                className="field text-xs"
              />
            </AdminSetting>

            <AdminSetting
              id="cashfreeAppId"
              label="App id (client id)"
              help={{
                what: "Identifies your Cashfree merchant account on every server call.",
                setup: "Cashfree Dashboard → Developers → API Keys → App id.",
                when: "When you rotate the key pair or move to a new account.",
              }}
            >
              <input
                id="cashfreeAppId"
                name="cashfreeAppId"
                defaultValue={cashfree.appId}
                className="field font-mono text-xs"
                placeholder="CF_APP_ID"
                maxLength={120}
                spellCheck={false}
                autoComplete="off"
              />
            </AdminSetting>

            <AdminSetting
              id="cashfreeSecretKey"
              label="Secret key"
              hint={cashfree.secretKey ? `Stored: ${maskSecret(cashfree.secretKey)}` : undefined}
              help={{
                what: "Authenticates server-side order and refund calls. It never reaches the browser.",
                setup: "Cashfree Dashboard → Developers → API Keys → Secret key (shown once when generated).",
                when: "Rotate it if it was ever exposed, then save and run the connection test.",
              }}
            >
              <input
                id="cashfreeSecretKey"
                name="cashfreeSecretKey"
                type="password"
                defaultValue=""
                className="field font-mono text-xs"
                placeholder={cashfree.secretKey ? "Saved — leave blank to keep it" : "Secret key"}
                maxLength={200}
                autoComplete="new-password"
              />
              {cashfree.secretKey ? (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-rose-600">
                  <input type="checkbox" name="clearCashfreeSecret" className="h-3.5 w-3.5 accent-rose-600" />
                  Remove the stored secret
                </label>
              ) : null}
            </AdminSetting>

            <AdminSetting
              id="cashfreeWebhookSecret"
              label="Webhook secret"
              hint={cashfree.webhookSecret ? `Stored: ${maskSecret(cashfree.webhookSecret)}` : undefined}
              help={{
                what: "Verifies that a webhook really came from Cashfree before a payment is trusted.",
                setup: "Cashfree Dashboard → Developers → Webhooks → create the endpoint, then copy its secret here.",
                when: "Whenever the webhook is recreated, because the secret changes with it.",
              }}
            >
              <input
                id="cashfreeWebhookSecret"
                name="cashfreeWebhookSecret"
                type="password"
                defaultValue=""
                className="field font-mono text-xs"
                placeholder={cashfree.webhookSecret ? "Saved — leave blank to keep it" : "Webhook secret"}
                maxLength={200}
                autoComplete="new-password"
              />
              {cashfree.webhookSecret ? (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-rose-600">
                  <input type="checkbox" name="clearCashfreeWebhook" className="h-3.5 w-3.5 accent-rose-600" />
                  Remove the stored webhook secret
                </label>
              ) : null}
            </AdminSetting>

            <AdminSetting
              id="cashfreeWebhookUrl"
              label="Webhook URL"
              help={{
                what: "The address Cashfree posts payment results to, even when the buyer closes the tab.",
                setup: "Copy this into Cashfree → Developers → Webhooks, then save the webhook secret above.",
                when: "Never, unless the site domain changes.",
              }}
            >
              <code className="block select-all break-all rounded-lg border border-line bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
                {cashfreeWebhookUrl}
              </code>
            </AdminSetting>

            <AdminSetting
              id="cashfreeRefundMode"
              label="Refund mode"
              help={{
                what: "Decides whether a cancellation refunds immediately or waits for a second admin click.",
                setup: "Start on approval: the campaign closes at once and the refund appears in the queue below.",
                when: "Switch to automatic after two cancellations have gone through cleanly.",
              }}
            >
              <select
                id="cashfreeRefundMode"
                name="cashfreeRefundMode"
                defaultValue={cashfree.refundMode}
                className="field text-xs"
              >
                <option value="approval">Approval — queue the refund</option>
                <option value="auto">Automatic — send it on cancel</option>
              </select>
            </AdminSetting>

            <div className="rounded-xl border border-line bg-slate-50/60 p-3 text-[11px] leading-relaxed text-slate-600">
              <p className="font-semibold text-slate-700">Current state</p>
              <p className="mt-1">
                {cashfreeConfigured(cashfree) ? "Credentials saved on the server." : "No Cashfree credentials saved yet."}
              </p>
              <p className="mt-0.5">
                {cfLive ? "Cashfree is offered at checkout." : "Cashfree is hidden from checkout until it is enabled."}
              </p>
              <p className="mt-0.5">
                {cashfree.lastCheckedAt
                  ? `Last connection test ${new Date(cashfree.lastCheckedAt).toLocaleString("en-IN")}.`
                  : "No connection test has run yet."}
              </p>
              {cashfree.lastError ? (
                <p className="mt-1 break-words font-semibold text-rose-600">{cashfree.lastError.slice(0, 200)}</p>
              ) : (
                <p className="mt-1 font-semibold text-emerald-700">No gateway errors.</p>
              )}
            </div>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <AdminToggle
              name="cashfreeUpi"
              label="UPI"
              detail="Highest converting method in India. Keep it on."
              defaultChecked={cashfree.upi}
              help={{
                what: "Shows the UPI option on the Cashfree checkout.",
                setup: "Leave it on; Cashfree handles the QR and the intent flow.",
                when: "Off only during a confirmed UPI outage.",
              }}
            />
            <AdminToggle
              name="cashfreeCards"
              label="Cards"
              detail="Debit and credit cards, domestic and international."
              defaultChecked={cashfree.cards}
              help={{
                what: "Shows the card form on the Cashfree checkout.",
                setup: "Keep it on: it is the fallback when UPI is not available.",
                when: "Off only during a card network incident.",
              }}
            />
            <AdminToggle
              name="cashfreeNetbanking"
              label="Netbanking"
              detail="Lets a buyer pay from a bank account."
              defaultChecked={cashfree.netbanking}
              help={{
                what: "Adds the netbanking option for corporate advertisers.",
                setup: "Optional. Turn it on if invoices are usually paid from a company account.",
                when: "Review it if netbanking fees change.",
              }}
            />
            <AdminToggle
              name="cashfreeWallets"
              label="Wallets"
              detail="Paytm, PhonePe and similar wallet balances."
              defaultChecked={cashfree.wallets}
              help={{
                what: "Adds wallet payments to the Cashfree checkout.",
                setup: "Optional; harmless to leave on.",
                when: "Turn it off if you want card and UPI only.",
              }}
            />
            <AdminToggle
              name="cashfreeInternational"
              label="International cards"
              detail="Only works after Cashfree approves international acceptance on your account."
              defaultChecked={cashfree.internationalCards}
              help={{
                what: "Lets buyers outside India pay by card on Cashfree.",
                setup: "Ask Cashfree support to enable international payments, then turn this on.",
                when: "Turn it off if international payments start failing at the gateway.",
              }}
            />
            <AdminToggle
              name="cashfreeAutoCapture"
              label="Capture payments immediately"
              detail="Captures an authorised payment without a second step."
              defaultChecked={cashfree.autoCapture}
              help={{
                what: "Decides whether an authorised payment is captured at once.",
                setup: "Keep it on for one-time ad purchases.",
                when: "Turn it off only if you want to review each authorisation by hand.",
              }}
            />
            <AdminToggle
              name="cashfreeAbsorbFee"
              label="Absorb the gateway fee on refunds"
              detail="The advertiser's refund is not reduced by the processing fee."
              defaultChecked={cashfree.absorbFee}
              help={{
                what: "Keeps the refund promise simple: the undelivered amount, nothing deducted.",
                setup: "Recommended on; the fee on a cancellation is a few rupees.",
                when: "Turn it off only if cancellations become frequent enough to matter.",
              }}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-xl text-[11px] leading-relaxed text-muted">
              Save first, then run the two tests below. A gateway that fails its test is not offered at checkout, even if
              it is enabled.
            </p>
            <button className="btn btn-primary text-xs">Save payment settings</button>
          </div>
        </section>
      </form>

      <div className="flex flex-wrap gap-2">
        <form action={testRazorpayKeysAction}>
          <button className="btn btn-ghost text-xs">Test Razorpay keys</button>
        </form>
        <form action={testCashfreeKeysAction}>
          <button className="btn btn-ghost text-xs">Test Cashfree connection</button>
        </form>
        <form action={testCashfreeWebhookAction}>
          <button className="btn btn-ghost text-xs">Send a signed test webhook</button>
        </form>
      </div>

      <section className="card p-4 text-[11px] leading-relaxed text-slate-600">
        <p className="font-semibold text-slate-700">Legacy manual transfers</p>
        <p className="mt-1">
          Manual payment is no longer offered to advertisers; every booking pays through Razorpay or Cashfree. Orders
          created before this change stay readable here, and an old manual transfer can still be confirmed with{" "}
          <strong>Mark paid</strong> in the ledger so its booking and slip are completed.
        </p>
      </section>

      {refundQueue.length ? (
        <section className="card border-amber-200 bg-amber-50/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Refund queue</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                A payment is refunded once. Releasing a queued refund sends it now; a failed one is retried with the same
                gateway reference so it can never pay out twice.
              </p>
            </div>
            <span className="chip bg-amber-100 text-amber-800">{refundQueue.length} waiting</span>
          </div>
          <div className="mt-3 space-y-2">
            {refundQueue.map((payment) => (
              <div key={payment.id} className="rounded-xl border border-amber-200 bg-white/80 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink">{payment.reference}</p>
                    <p className="truncate text-[11px] text-muted">
                      {payment.customerName} · {payment.description}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-600">
                      Refund {formatPaymentMoney(payment.refund!.amount, payment.refund!.currency)} via{" "}
                      {providerLabel(payment.refund!.provider)} · {REFUND_STATUS_LABELS[payment.refund!.status]}
                      {payment.refund!.error ? ` · ${payment.refund!.error.slice(0, 120)}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {payment.refund!.status === "pending" ? (
                      <form action={releaseRefundAction}>
                        <input type="hidden" name="id" value={payment.id} />
                        <input type="hidden" name="mode" value="release" />
                        <button className="btn btn-primary !py-1 text-xs">Release refund</button>
                      </form>
                    ) : null}
                    {payment.refund!.status === "failed" ? (
                      <form action={releaseRefundAction}>
                        <input type="hidden" name="id" value={payment.id} />
                        <input type="hidden" name="mode" value="retry" />
                        <button className="btn btn-primary !py-1 text-xs">Retry refund</button>
                      </form>
                    ) : null}
                    <form action={markRefundSettledAction}>
                      <input type="hidden" name="id" value={payment.id} />
                      <button className="btn btn-ghost !py-1 text-xs">Mark settled by bank</button>
                    </form>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Payment ledger</h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
              Every checkout order, with the gateway that settled it and any refund recorded against it.
            </p>
          </div>
          <span className="chip bg-slate-100 text-slate-500">{ledger.length} orders</span>
        </div>

        {ledger.length === 0 ? (
          <p className="py-4 text-sm text-muted">
            No orders yet. They appear here when an advertiser pays for a booking.
          </p>
        ) : (
          <div className="admin-table-scroll mt-2">
            <table className="admin-table w-full text-[11px] sm:text-xs">
              <thead>
                <tr className="border-b border-line text-left text-[10px] uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Gateway</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ledger.slice(0, 80).map((payment) => (
                  <tr key={payment.id}>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      <Link href={`/checkout/${payment.id}`} className="font-semibold text-brand hover:underline">
                        {payment.reference}
                      </Link>
                      <span className="block max-w-[220px] truncate text-[10px] text-muted">{payment.description}</span>
                    </td>
                    <td className="py-2 pr-3">
                      <span className="block font-medium text-ink">{payment.customerName}</span>
                      <a href={`mailto:${payment.customerEmail}`} className="text-[10px] text-brand hover:underline">
                        {payment.customerEmail}
                      </a>
                    </td>
                    <td className="py-2 pr-3 font-semibold text-ink">
                      {formatPaymentMoney(payment.amount, payment.currency)}
                      {payment.refund ? (
                        <span className="block text-[10px] font-medium text-sky-700">
                          {REFUND_STATUS_LABELS[payment.refund.status]}{" "}
                          {formatPaymentMoney(payment.refund.amount, payment.refund.currency)}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="block text-[11px] font-medium">
                        {payment.method ? paymentMethodLabel(payment.method) : "—"}
                      </span>
                      <span className="text-[10px] text-muted">{providerLabel(payment.gateway ?? payment.provider)}</span>
                    </td>
                    <td className="py-2 pr-3">
                      <span className={`chip ${STATUS_STYLE[payment.status]}`}>{PAYMENT_STATUS_LABELS[payment.status]}</span>
                    </td>
                    <td className="py-2 pr-3 text-[10.5px] text-muted">
                      {(payment.paidAt ?? payment.createdAt).slice(0, 10)}
                    </td>
                    <td className="py-2 text-right">
                      {payment.status !== "paid" ? (
                        <form action={markPaymentPaidAction}>
                          <input type="hidden" name="id" value={payment.id} />
                          <button className="text-[11px] font-semibold text-brand hover:underline">Mark paid</button>
                        </form>
                      ) : (
                        <span className="text-[10px] text-emerald-700">
                          {payment.slipEmailedAt ? "Slip sent" : "Slip queued"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card p-4 text-[11px] leading-relaxed text-slate-600">
        <p className="font-semibold text-slate-700">How the checkout works</p>
        <p className="mt-1">
          Advertiser submits <Link href="/sponsor" className="font-semibold text-brand">/sponsor</Link> → an order is
          created with the quoted price → the advertiser pays on Razorpay or Cashfree → our server verifies the signature
          and the gateway amount → the booking goes live, staff get a notification and the payment slip is emailed. If one
          gateway is off, checkout simply shows the other.
        </p>
      </section>
    </div>
  );
}
