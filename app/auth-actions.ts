"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  clearSession,
  normalizeEmail,
  requestIp,
  startSession,
  verifyCredentials,
} from "@/lib/auth";
import { hashPassword, randomToken, sha256Hex } from "@/lib/crypto";
import { publicHostFor } from "@/lib/allowed-origins";
import { deliverEmails, mailerConfigured } from "@/lib/mailer";

/**
 * Showing a verification, reset or login link on screen is a local convenience
 * for testing without a mail provider. A production host must never do it: a
 * printed reset link would let anyone take over any account by typing its email.
 */
function showFallbackLink() {
  return !mailerConfigured() && process.env.NODE_ENV !== "production";
}

/**
 * Without a mail provider a verification, reset or login link can never reach
 * the user, so the flows stop before they create an unusable account or a
 * token nobody can open.
 */
const MAIL_UNAVAILABLE =
  "Email delivery is not configured on this site yet, so this is unavailable. Please contact the site team.";
import { queueEmail, renderTemplate } from "@/lib/notify";
import { getSiteSettings } from "@/lib/settings";
import { flushPendingWrites, mutateDb, readDb, refreshDb, uid } from "@/lib/store";
import type { AuthEvent, DB, User } from "@/lib/types";

export type AuthState = {
  ok: boolean;
  error?: string;
  message?: string;
  resetLink?: string;
  /** only when email delivery is not configured, so the flow stays testable */
  verifyLink?: string;
  /** one-time login link, shown on screen only when mail delivery is not configured */
  magicLink?: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const RESET_WINDOW_MS = 60 * 60 * 1000;
const RESET_MAX_REQUESTS = 3;
const RESET_TTL_MS = 60 * 60 * 1000;
const EVENT_TTL_MS = 24 * 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const VERIFY_WINDOW_MS = 60 * 60 * 1000;
const VERIFY_MAX_REQUESTS = 3;
const MAGIC_TTL_MS = 20 * 60 * 1000;
const MAGIC_WINDOW_MS = 15 * 60 * 1000;
const MAGIC_MAX_REQUESTS = 5;
/**
 * One account is throttled on its own, independent of the source IP: rotating
 * IPs must not turn a single account into an unlimited password guess target.
 * The window expires by itself, so a real user is never locked out for good.
 */
const ACCOUNT_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_MAX_FAILURES = 5;
/** One address may not be sprayed with login links, again regardless of IP. */
const MAGIC_ACCOUNT_MAX = 3;
const TOO_MANY_LOGINS = "Too many login attempts. Please try again in 15 minutes.";

/** Only same-origin relative paths, so `//evil.com` cannot be used as an open redirect. */
function safeNext(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}

/**
 * Absolute origin for links inside email, taken from the request the user came
 * from. A proxy hop often forwards to an internal host, so prefer the public
 * host that middleware restored and fall back to the configured site origin.
 */
async function siteOrigin(): Promise<string> {
  const headerList = await headers();
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const host = publicHostFor(
    headerList.get("origin"),
    headerList.get("x-forwarded-host") ?? headerList.get("host"),
  );
  return `${proto}://${host ?? "gigglenode.com"}`;
}

/** Fresh single-use magic link for a new account (valid for 24 hours). */
async function issueVerifyLink(user: User): Promise<string> {
  const token = randomToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + VERIFY_TTL_MS).toISOString();
  mutateDb((d) => {
    const target = d.users.find((u) => u.id === user.id);
    if (target) {
      target.emailVerified = false;
      target.verifyTokenHash = tokenHash;
      target.verifyTokenExpiresAt = expiresAt;
    }
  });
  return token;
}

/** Queue the verification mail and deliver it right away when Resend is configured. */
async function sendVerifyMail(user: User, token: string, next: string): Promise<void> {
  const link = `${await siteOrigin()}/verify-email/${token}?next=${encodeURIComponent(next)}`;
  mutateDb((d) => {
    const current = getSiteSettings(d);
    queueEmail(d, current.email, {
      to: user.email,
      kind: "verify",
      subject: renderTemplate("Verify your {{site}} email", { site: current.siteName }),
      body: renderTemplate(
        `Hi {{name}},\n\nOpen this link to finish creating your {{site}} account:\n\n${link}\n\nThe link works once and expires in 24 hours. If you did not sign up, ignore this email.\n\n— The {{site}} team`,
        { name: user.name, site: current.siteName },
      ),
      force: true,
    });
  });
  await flushPendingWrites();
  if (!mailerConfigured()) return;

  const queued = (readDb().emailOutbox ?? []).filter(
    (m) => m.status === "queued" && m.kind === "verify" && m.to.toLowerCase() === user.email.toLowerCase(),
  );
  if (queued.length === 0) return;
  const results = await deliverEmails(queued);
  mutateDb((d) => {
    for (const result of results) {
      const row = d.emailOutbox?.find((m) => m.id === result.id);
      if (!row) continue;
      if (result.ok) {
        row.status = "sent";
        row.sentAt = new Date().toISOString();
      } else {
        row.status = "failed";
        row.error = (result.error ?? "Delivery failed").slice(0, 220);
      }
    }
  });
}

/** Queue the password-reset mail and deliver it right away when Resend is configured. */
async function sendResetMail(user: User, token: string): Promise<void> {
  const link = `${await siteOrigin()}/reset-password/${token}`;
  mutateDb((d) => {
    const current = getSiteSettings(d);
    queueEmail(d, current.email, {
      to: user.email,
      kind: "reset",
      subject: renderTemplate("Reset your {{site}} password", { site: current.siteName }),
      body: renderTemplate(
        `Hi {{name}},\n\nOpen this link to choose a new {{site}} password:\n\n${link}\n\nThe link works once and expires in one hour. If you did not ask for this, ignore this email — your current password still works.\n\n— The {{site}} team`,
        { name: user.name, site: current.siteName },
      ),
      force: true,
    });
  });
  await flushPendingWrites();
  if (!mailerConfigured()) return;

  const queued = (readDb().emailOutbox ?? []).filter(
    (m) => m.status === "queued" && m.kind === "reset" && m.to.toLowerCase() === user.email.toLowerCase(),
  );
  if (queued.length === 0) return;
  const results = await deliverEmails(queued);
  mutateDb((d) => {
    for (const result of results) {
      const row = d.emailOutbox?.find((m) => m.id === result.id);
      if (!row) continue;
      if (result.ok) {
        row.status = "sent";
        row.sentAt = new Date().toISOString();
      } else {
        row.status = "failed";
        row.error = (result.error ?? "Delivery failed").slice(0, 220);
      }
    }
  });
}

function pruneAuthEvents(db: DB) {
  const cutoff = Date.now() - EVENT_TTL_MS;
  db.authEvents = db.authEvents.filter((event) => +new Date(event.at) > cutoff);
}

function countEvents(db: DB, kind: AuthEvent["kind"], ip: string, windowMs: number): number {
  const cutoff = Date.now() - windowMs;
  return db.authEvents.filter((e) => e.kind === kind && e.ip === ip && +new Date(e.at) > cutoff).length;
}

/** Attempts aimed at one account, counted without looking at the source IP. */
function countAccountEvents(db: DB, kind: AuthEvent["kind"], who: string, windowMs: number): number {
  const cutoff = Date.now() - windowMs;
  return db.authEvents.filter((e) => e.kind === kind && e.who === who && +new Date(e.at) > cutoff).length;
}

/* -------------------------------- login ------------------------------- */

export async function loginAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  const next = safeNext(String(formData.get("next") ?? "/"));

  if (!EMAIL_RE.test(email) || password.length === 0) {
    return { ok: false, error: "Enter both your email and password." };
  }

  const ip = await requestIp();
  // Another isolate may have created this account; verify against the latest document.
  const db = await refreshDb();
  if (!getSiteSettings(db).security.emailLogin) {
    return { ok: false, error: "Email login is turned off by the administrator." };
  }
  // Two independent limits: the IP limit stops one source hammering the site,
  // the account limit stops many sources hammering one address. Legacy `login`
  // rows (and Google sign-ins) still count toward the IP limit as before.
  const ipAttempts =
    countEvents(db, "password-failed", ip, LOGIN_WINDOW_MS) + countEvents(db, "login", ip, LOGIN_WINDOW_MS);
  const accountAttempts = countAccountEvents(db, "password-failed", email, ACCOUNT_WINDOW_MS);
  if (ipAttempts >= LOGIN_MAX_ATTEMPTS || accountAttempts >= ACCOUNT_MAX_FAILURES) {
    return { ok: false, error: TOO_MANY_LOGINS };
  }

  const user = await verifyCredentials(db, email, password);
  if (!user) {
    mutateDb((d) => {
      d.authEvents.push({ ip, at: new Date().toISOString(), kind: "password-failed", who: email });
      pruneAuthEvents(d);
    });
    return { ok: false, error: "Incorrect email or password." };
  }
  if (user.emailVerified === false) {
    return {
      ok: false,
      error: "Verify your email first — open the magic link we sent when you signed up, or request a new one on the verify-email page.",
    };
  }

  // A correct password clears this account's failure streak, so an occasional
  // typo never accumulates toward a lockout for a legitimate user.
  if (accountAttempts > 0) {
    mutateDb((d) => {
      d.authEvents = d.authEvents.filter(
        (event) => !(event.kind === "password-failed" && event.who === email),
      );
    });
  }

  await startSession(user.id);
  revalidatePath("/");
  redirect(next);
}

/* ----------------------------- magic link ----------------------------- */

/**
 * Passwordless login generated and checked entirely on this server: a one-time
 * token is hashed into the account, mailed as a link, and consumed on open.
 * No OAuth provider is involved.
 */
export async function magicLinkAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const next = safeNext(String(formData.get("next") ?? "/"));
  if (!EMAIL_RE.test(email)) return { ok: false, error: "Please enter a valid email address." };

  const db = await refreshDb();
  const settings = getSiteSettings(db);
  if (!settings.security.magicLink) {
    return { ok: false, error: "One-time login links are turned off by the administrator." };
  }

  const ip = await requestIp();
  // Same dual limit as the password form: one IP and one address are each
  // capped, so neither IP rotation nor many visitors can spray a mailbox.
  const ipRequests =
    countEvents(db, "magic", ip, MAGIC_WINDOW_MS) + countEvents(db, "login", ip, MAGIC_WINDOW_MS);
  const accountRequests = countAccountEvents(db, "magic", email, MAGIC_WINDOW_MS);
  if (ipRequests >= MAGIC_MAX_REQUESTS || accountRequests >= MAGIC_ACCOUNT_MAX) {
    return { ok: false, error: "Too many login link requests. Please try again in 15 minutes." };
  }

  // Count the request before delivery is attempted: a mail provider that is down
  // or unconfigured must not turn this into an unlimited link-spray endpoint.
  mutateDb((d) => {
    d.authEvents.push({ ip, at: new Date().toISOString(), kind: "magic", who: email });
    pruneAuthEvents(d);
  });

  if (!mailerConfigured()) return { ok: false, error: MAIL_UNAVAILABLE };

  const user = db.users.find((row) => row.email.toLowerCase() === email && !row.banned);
  let magicLink: string | undefined;

  if (user) {
    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + MAGIC_TTL_MS).toISOString();
    mutateDb((d) => {
      const target = d.users.find((row) => row.id === user.id);
      if (target) {
        target.loginTokenHash = tokenHash;
        target.loginTokenExpiresAt = expiresAt;
      }
    });

    const link = `${await siteOrigin()}/login/magic/${token}?next=${encodeURIComponent(next)}`;
    mutateDb((d) => {
      const current = getSiteSettings(d);
      queueEmail(d, current.email, {
        to: user.email,
        kind: "magic-link",
        subject: renderTemplate("Your one-time login link for {{site}}", { site: current.siteName }),
        body: renderTemplate(
          `Hi {{name}},\n\nOpen this link to sign in to {{site}}:\n\n${link}\n\nThe link works once and expires in 20 minutes. If you did not ask for it, ignore this email — your account is unchanged.\n\n— The {{site}} team`,
          { name: user.name, site: current.siteName },
        ),
        force: true,
      });
    });
    await flushPendingWrites();

    if (mailerConfigured()) {
      const queued = (readDb().emailOutbox ?? []).filter(
        (message) =>
          message.status === "queued" && message.kind === "magic-link" && message.to.toLowerCase() === user.email.toLowerCase(),
      );
      if (queued.length) {
        const results = await deliverEmails(queued);
        mutateDb((d) => {
          for (const result of results) {
            const row = d.emailOutbox?.find((message) => message.id === result.id);
            if (!row) continue;
            if (result.ok) {
              row.status = "sent";
              row.sentAt = new Date().toISOString();
            } else {
              row.status = "failed";
              row.error = (result.error ?? "Delivery failed").slice(0, 220);
            }
          }
        });
      }
    } else if (showFallbackLink()) {
      magicLink = `/login/magic/${token}?next=${encodeURIComponent(next)}`;
    }
  }

  return {
    ok: true,
    message: "If that email has an account, a one-time login link is on its way (valid for 20 minutes).",
    magicLink,
  };
}

/* ------------------------------- signup ------------------------------- */

export async function signupAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const name = String(formData.get("name") ?? "").trim();
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const next = safeNext(String(formData.get("next") ?? "/profile"));

  if (name.length < 2) return { ok: false, error: "Please enter your name (at least 2 characters)." };
  if (!EMAIL_RE.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (password.length < MIN_PASSWORD) {
    return { ok: false, error: `Password must be at least ${MIN_PASSWORD} characters long.` };
  }
  if (password !== confirm) return { ok: false, error: "The passwords do not match." };

  const db = await refreshDb();
  if (!getSiteSettings(db).allowSignups) {
    return { ok: false, error: "New signups are paused right now. Please try again later." };
  }
  if (db.users.some((u) => u.email.toLowerCase() === email)) {
    return { ok: false, error: "This email is already registered. Please log in." };
  }
  // Creating the row without a way to send its verification link would leave
  // the account permanently unverified, so refuse before writing anything.
  if (!mailerConfigured()) {
    return {
      ok: false,
      error: "New signups are paused because email delivery is not configured yet. Please contact the site team.",
    };
  }

  const ip = await requestIp();
  const passwordHash = await hashPassword(password);
  // Built outside the mutator: a CAS replay must not create a second user with a new id
  // (the session cookie already points at this id).
  const created: User = {
    id: uid("u"),
    name,
    email,
    avatar: name.slice(0, 1).toUpperCase(),
    role: "user",
    createdAt: new Date().toISOString(),
    passwordHash,
    emailVerified: false,
  };
  const user = mutateDb((d) => {
    if (!d.users.some((u) => u.id === created.id || u.email.toLowerCase() === email)) {
      d.users.push(created);
    }
    d.authEvents.push({ ip, at: new Date().toISOString(), kind: "signup" });
    pruneAuthEvents(d);
    return created;
  });

  await flushPendingWrites();

  // Account is created but signed out until the emailed magic link is opened.
  const token = await issueVerifyLink(user);
  await sendVerifyMail(user, token, next);

  revalidatePath("/");
  return {
    ok: true,
    message: showFallbackLink()
      ? `Almost done — open the verification link below to finish creating ${created.email}.`
      : `Almost done — open the verification link we emailed to ${created.email} to finish creating your account.`,
    verifyLink: showFallbackLink() ? `/verify-email/${token}?next=${encodeURIComponent(next)}` : undefined,
  };
}

/* --------------------------- resend verification --------------------------- */

export async function resendVerificationAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  if (!EMAIL_RE.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (!mailerConfigured()) return { ok: false, error: MAIL_UNAVAILABLE };

  const ip = await requestIp();
  const db = await refreshDb();
  if (countEvents(db, "verify", ip, VERIFY_WINDOW_MS) >= VERIFY_MAX_REQUESTS) {
    return { ok: false, error: "Too many verification emails. Please try again in an hour." };
  }

  const user = db.users.find((u) => u.email.toLowerCase() === email && u.emailVerified === false);
  let verifyLink: string | undefined;
  if (user) {
    const token = await issueVerifyLink(user);
    await sendVerifyMail(user, token, "/profile");
    verifyLink = showFallbackLink() ? `/verify-email/${token}?next=%2Fprofile` : undefined;
  }
  mutateDb((d) => {
    d.authEvents.push({ ip, at: new Date().toISOString(), kind: "verify" });
    pruneAuthEvents(d);
  });

  return {
    ok: true,
    message: "If that email is waiting for verification, a fresh link is on its way (valid for 24 hours).",
    verifyLink,
  };
}

/* --------------------------- forgot password --------------------------- */

export async function forgotPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  if (!EMAIL_RE.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (!mailerConfigured()) return { ok: false, error: MAIL_UNAVAILABLE };

  const ip = await requestIp();
  const db = await refreshDb();
  if (countEvents(db, "reset", ip, RESET_WINDOW_MS) >= RESET_MAX_REQUESTS) {
    return { ok: false, error: "Too many reset requests. Please try again in an hour." };
  }

  const user = db.users.find((u) => u.email.toLowerCase() === email);
  let resetLink: string | undefined;

  if (user) {
    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();
    mutateDb((d) => {
      const target = d.users.find((u) => u.id === user.id);
      if (target) {
        target.resetTokenHash = tokenHash;
        target.resetTokenExpiresAt = expiresAt;
      }
      d.authEvents.push({ ip, at: new Date().toISOString(), kind: "reset" });
      pruneAuthEvents(d);
    });
    await sendResetMail(user, token);
    // Never hand the token back to the browser once real email delivery exists:
    // that would let anyone reset any account by typing its email address.
    resetLink = showFallbackLink() ? `/reset-password/${token}` : undefined;
  } else {
    mutateDb((d) => {
      d.authEvents.push({ ip, at: new Date().toISOString(), kind: "reset" });
      pruneAuthEvents(d);
    });
  }

  return {
    ok: true,
    message: "If this email is registered, a reset link has been generated (valid for one hour).",
    resetLink,
  };
}

/* ---------------------------- reset password --------------------------- */

export async function resetPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const token = String(formData.get("token") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  if (password.length < MIN_PASSWORD) {
    return { ok: false, error: `Password must be at least ${MIN_PASSWORD} characters long.` };
  }
  if (password !== confirm) return { ok: false, error: "The passwords do not match." };

  const tokenHash = await sha256Hex(token);
  const user = (await refreshDb()).users.find(
    (u) => u.resetTokenHash === tokenHash && u.resetTokenExpiresAt && +new Date(u.resetTokenExpiresAt) > Date.now(),
  );
  if (!user) {
    return { ok: false, error: "This reset link is invalid or has expired. Please request a new one." };
  }

  const passwordHash = await hashPassword(password);
  mutateDb((d) => {
    const target = d.users.find((u) => u.id === user.id);
    if (target) {
      target.passwordHash = passwordHash;
      delete target.resetTokenHash;
      delete target.resetTokenExpiresAt;
    }
  });
  await flushPendingWrites();

  revalidatePath("/login");
  redirect("/login?reset=1");
}

/* -------------------------------- logout ------------------------------- */

export async function logoutAction() {
  await clearSession();
  revalidatePath("/");
  redirect("/");
}
