import test from "node:test";
import assert from "node:assert/strict";
import {
  clearAuthToken,
  countMatchingEvents,
  findUserByTokenHash,
  signupValidationError,
  tokenNotExpired,
} from "../lib/auth-flow";
import { createSessionToken, hashPassword, readSessionToken, sha256Hex, verifyPassword } from "../lib/crypto";
import { migrateDb } from "../lib/accounts";
import { buildSeed } from "../lib/seed";
import type { AuthEvent, DB, User } from "../lib/types";

const NOW = new Date("2026-12-17T12:00:00Z").getTime();

function baseUser(overrides: Partial<User> = {}): User {
  return {
    id: "u_test",
    name: "Test User",
    email: "test@example.com",
    avatar: "T",
    role: "user",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

test("password hashing verifies the right password and rejects a wrong one", async () => {
  const hash = await hashPassword("correct-horse-battery");
  assert.equal(await verifyPassword("correct-horse-battery", hash), true);
  assert.equal(await verifyPassword("wrong-password", hash), false);
});

test("session tokens survive a round trip and reject tampering", async () => {
  const token = await createSessionToken("u_test");
  assert.equal(await readSessionToken(token), "u_test");
  assert.equal(await readSessionToken(`${token}x`), null);
  assert.equal(await readSessionToken("u_test.1.bad"), null);
});

test("hashed single-use token lookup rejects expired and consumed tokens", async () => {
  const token = "secret-token";
  const hash = await sha256Hex(token);
  const user = baseUser({
    verifyTokenHash: hash,
    verifyTokenExpiresAt: new Date(NOW + 60_000).toISOString(),
  });
  assert.equal(tokenNotExpired(user.verifyTokenExpiresAt, NOW), true);
  assert.equal(tokenNotExpired(new Date(NOW - 1).toISOString(), NOW), false);
  assert.equal(tokenNotExpired(undefined, NOW), false);

  assert.equal(findUserByTokenHash([user], hash, "verify", NOW)?.id, "u_test");
  assert.equal(findUserByTokenHash([user], hash, "verify", NOW + 120_000), undefined);
  assert.equal(findUserByTokenHash([user], hash, "reset", NOW), undefined);
  assert.equal(findUserByTokenHash([user], "other-hash", "verify", NOW), undefined);

  // Opening the link clears the token, so a replay of the same link fails.
  clearAuthToken(user, "verify");
  assert.equal(user.verifyTokenHash, undefined);
  assert.equal(user.verifyTokenExpiresAt, undefined);
  assert.equal(findUserByTokenHash([user], hash, "verify", NOW), undefined);
});

test("reset token expiry stops both the page lookup and the reset action", async () => {
  const token = "reset-token";
  const hash = await sha256Hex(token);
  const user = baseUser({
    resetTokenHash: hash,
    resetTokenExpiresAt: new Date(NOW + 3_600_000).toISOString(),
  });
  assert.equal(findUserByTokenHash([user], hash, "reset", NOW)?.id, "u_test");
  assert.equal(findUserByTokenHash([user], hash, "reset", NOW + 3_600_001), undefined);
  clearAuthToken(user, "reset");
  assert.equal(findUserByTokenHash([user], hash, "reset", NOW), undefined);
});

test("auth event counts respect kind, IP/account scope and rolling window", () => {
  const events: AuthEvent[] = [
    { ip: "1.1.1.1", at: new Date(NOW - 60_000).toISOString(), kind: "login" },
    { ip: "1.1.1.1", at: new Date(NOW - 120_000).toISOString(), kind: "login" },
    { ip: "2.2.2.2", at: new Date(NOW - 60_000).toISOString(), kind: "login" },
    { ip: "1.1.1.1", at: new Date(NOW - 20 * 60_000).toISOString(), kind: "login" },
    { ip: "1.1.1.1", at: new Date(NOW - 60_000).toISOString(), kind: "password-failed", who: "a@example.com" },
    { ip: "3.3.3.3", at: new Date(NOW - 60_000).toISOString(), kind: "password-failed", who: "a@example.com" },
  ];
  const window = 15 * 60_000;
  assert.equal(countMatchingEvents(events, { kind: "login", ip: "1.1.1.1", windowMs: window, now: NOW }), 2);
  assert.equal(countMatchingEvents(events, { kind: "password-failed", who: "a@example.com", windowMs: window, now: NOW }), 2);
  assert.equal(countMatchingEvents(events, { kind: "login", windowMs: window, now: NOW }), 3);
});

test("signup rules reject duplicate email, paused signups and bad input", () => {
  const valid = {
    name: "Test User",
    emailValid: true,
    password: "password123",
    confirm: "password123",
    allowSignups: true,
    emailExists: false,
  };
  assert.equal(signupValidationError(valid), null);
  assert.match(signupValidationError({ ...valid, emailExists: true }) ?? "", /already registered/i);
  assert.match(signupValidationError({ ...valid, allowSignups: false }) ?? "", /paused/i);
  assert.match(signupValidationError({ ...valid, password: "short", confirm: "short" }) ?? "", /at least 8/i);
  assert.match(signupValidationError({ ...valid, confirm: "different" }) ?? "", /do not match/i);
  assert.match(signupValidationError({ ...valid, emailValid: false }) ?? "", /valid email/i);
});

test("migrateDb backfills missing collections and is idempotent", async () => {
  const seed = buildSeed();
  const db = seed as DB & Record<string, unknown>;
  // Simulate an older document that is missing the newer fields.
  delete (db as Partial<DB>).authEvents;
  delete (db as Partial<DB>).adminLog;
  delete (db as Partial<DB>).toolSubmissions;
  delete (db as Partial<DB>).polls;
  delete (db as Partial<DB>).categories;

  const first = await migrateDb(seed);
  assert.equal(first, true);
  assert.equal(Array.isArray(seed.authEvents), true);
  assert.equal(Array.isArray(seed.adminLog), true);
  assert.equal(Array.isArray(seed.toolSubmissions), true);
  assert.equal(Array.isArray(seed.polls), true);
  assert.equal(Array.isArray(seed.categories), true);
  assert.ok((seed.categories ?? []).length > 0);

  const snapshot = JSON.stringify(seed);
  const second = await migrateDb(seed);
  assert.equal(second, false);
  assert.equal(JSON.stringify(seed), snapshot);
});

test("migrateDb removes duplicate prompt rows but keeps the first copy", async () => {
  const seed = buildSeed();
  const first = seed.prompts[0];
  assert.ok(first);
  seed.prompts.push({ ...first }, { ...seed.prompts[1] });
  const before = seed.prompts.length;
  await migrateDb(seed);
  assert.ok(seed.prompts.length < before);
  assert.equal(new Set(seed.prompts.map((prompt) => prompt.id)).size, seed.prompts.length);
  assert.deepEqual(seed.prompts.find((prompt) => prompt.id === first.id), first);
});
