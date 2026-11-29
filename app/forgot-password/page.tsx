import type { Metadata } from "next";
import Link from "next/link";
import ForgotPasswordForm from "@/components/ForgotPasswordForm";
import { mailerConfigured } from "@/lib/mailer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Password reset",
  description: "Reset your GiggleNode password.",
};

export default function ForgotPasswordPage() {
  const mailOn = mailerConfigured();
  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-16">
      <div className="card p-6 sm:p-7">
        <span className="eyebrow">Account recovery</span>
        <h1 className="display mt-1.5 text-2xl text-ink">Forgot your password?</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          {mailOn
            ? "Enter your registered email and we will generate a reset link that stays valid for one hour."
            : "Password reset needs an email provider. Until delivery is configured, ask the site team to reset it from the admin panel."}
        </p>
        <div className="mt-5">
          {mailOn ? (
            <ForgotPasswordForm />
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Reset links are unavailable</p>
              <p className="mt-1 text-xs leading-relaxed">
                Email delivery is not configured yet, so a reset link cannot reach you. You can still log in with your
                current password.
              </p>
              <Link href="/login" className="btn btn-ghost mt-3 !py-2 text-xs">
                Go to login
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
