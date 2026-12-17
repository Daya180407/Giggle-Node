import type { AuthEvent, User } from "./types";

export const MIN_PASSWORD = 8;

export type TokenKind = "reset" | "verify" | "login";

const TOKEN_FIELDS: Record<TokenKind, { hash: "resetTokenHash" | "verifyTokenHash" | "loginTokenHash"; expires: "resetTokenExpiresAt" | "verifyTokenExpiresAt" | "loginTokenExpiresAt" }> = {
  reset: { hash: "resetTokenHash", expires: "resetTokenExpiresAt" },
  verify: { hash: "verifyTokenHash", expires: "verifyTokenExpiresAt" },
  login: { hash: "loginTokenHash", expires: "loginTokenExpiresAt" },
};

/** A token is live only when it has a valid future expiry time. */
export function tokenNotExpired(expiresAt: string | undefined | null, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  return Number.isFinite(time) && time > now;
}

/** Find a user by a hashed single-use token. Expired or missing tokens never match. */
export function findUserByTokenHash(
  users: User[],
  tokenHash: string,
  kind: TokenKind,
  now = Date.now(),
): User | undefined {
  if (!tokenHash) return undefined;
  const fields = TOKEN_FIELDS[kind];
  return users.find((user) => user[fields.hash] === tokenHash && tokenNotExpired(user[fields.expires], now));
}

/** Consume a single-use token so the same link cannot be replayed. */
export function clearAuthToken(user: User, kind: TokenKind): void {
  const fields = TOKEN_FIELDS[kind];
  delete user[fields.hash];
  delete user[fields.expires];
}

/** Count recent auth events for one IP or one account inside a rolling window. */
export function countMatchingEvents(
  events: AuthEvent[],
  options: { kind: AuthEvent["kind"]; ip?: string; who?: string; windowMs: number; now?: number },
): number {
  const now = options.now ?? Date.now();
  const cutoff = now - options.windowMs;
  return events.filter((event) => {
    if (event.kind !== options.kind) return false;
    if (options.ip !== undefined && event.ip !== options.ip) return false;
    if (options.who !== undefined && event.who !== options.who) return false;
    const at = new Date(event.at).getTime();
    return Number.isFinite(at) && at > cutoff && at <= now;
  }).length;
}

/**
 * Shared signup checks so the server action and tests use the same rules and
 * error messages for bad input, paused signups and duplicate email addresses.
 */
export function signupValidationError(input: {
  name: string;
  emailValid: boolean;
  password: string;
  confirm: string;
  allowSignups: boolean;
  emailExists: boolean;
}): string | null {
  if (input.name.length < 2) return "Please enter your name (at least 2 characters).";
  if (!input.emailValid) return "Please enter a valid email address.";
  if (input.password.length < MIN_PASSWORD) {
    return `Password must be at least ${MIN_PASSWORD} characters long.`;
  }
  if (input.password !== input.confirm) return "The passwords do not match.";
  if (!input.allowSignups) return "New signups are paused right now. Please try again later.";
  if (input.emailExists) return "This email is already registered. Please log in.";
  return null;
}
