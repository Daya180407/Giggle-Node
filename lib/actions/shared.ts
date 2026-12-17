// Shared helpers and types for the server actions in `app/actions.ts`.
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { allApps } from "@/lib/software";
import { ATTACHMENT_LIMITS } from "@/lib/community-chat";
import { normalizeDevice } from "@/lib/ads";
import { getCurrentUser } from "@/lib/auth";
import { getCategories } from "@/lib/categories";
import { pushNotification, queueEmail } from "@/lib/notify";
import { SPONSOR_SLOT_KEYS, sponsorToday } from "@/lib/sponsors";
import { canAccess, isStaffRole, resolveRoles, type AdminArea } from "@/lib/roles";
import { getSiteSettings } from "@/lib/settings";
import { readDb, uid } from "@/lib/store";
import type { CommunityAttachment, CommunityMessageKind, DB, PriceType, Rating, SubscriptionPlan, User } from "@/lib/types";

export type ActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  payUrl?: string;
  /** private advertiser page where the booking can be changed and analysed */
  manageUrl?: string;
};

export type NewsletterState = ActionState & { confirmUrl?: string };

export const MAX_RATINGS_PER_DAY = 20;

export const EDIT_LOCK_MS = 24 * 60 * 60 * 1000;

export function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function uniqueSlug(base: string, taken: string[]) {
  let slug = base || "item";
  let i = 2;
  while (taken.includes(slug)) slug = `${base}-${i++}`;
  return slug;
}

export function optionalNumber(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function readPlans(formData: FormData): SubscriptionPlan[] {
  const names = formData.getAll("planName").map(String);
  const prices = formData.getAll("planPrice").map(String);
  const yearly = formData.getAll("planYearly").map(String);
  const notes = formData.getAll("planNote").map(String);
  const plans: SubscriptionPlan[] = [];
  const seen = new Set<string>();

  names.forEach((rawName, index) => {
    const name = rawName.trim().slice(0, 40);
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const monthly = Math.max(0, Number(prices[index] ?? 0) || 0);
    const yearlyPrice = Math.max(0, Number(yearly[index] ?? 0) || 0);
    plans.push({
      id: `plan_${slugify(name)}`,
      name,
      priceMonthly: Math.round(monthly * 100) / 100,
      priceYearly: yearlyPrice > 0 ? Math.round(yearlyPrice * 100) / 100 : null,
      // Legacy optional field: UI prices are USD; keep it null until needed.
      priceInr: null,
      note: (notes[index] ?? "").trim().slice(0, 140),
    });
  });

  return plans.slice(0, 6);
}

export function ratingTarget(db: DB, rating: Rating): string {
  if (rating.modelId) return db.models.find((m) => m.id === rating.modelId)?.name ?? rating.modelId;
  const ai = rating.aiId ? db.ai.find((a) => a.id === rating.aiId) : undefined;
  return ai ? `${ai.name} (overall)` : "Overall rating";
}

export const MAX_HELPFUL_VOTES = 50000;

export async function assertAdmin(area: AdminArea = "settings") {
  const user = await getCurrentUser();
  const roles = resolveRoles(readDb().roles);
  if (!user || !isStaffRole(user.role, roles)) redirect("/login?next=/admin");
  if (!canAccess(user.role, area, roles)) redirect(`/admin?denied=${area}`);
  return user;
}

export function rememberLogoInMedia(db: DB, admin: User, aiName: string, logo: string) {
  if (!logo.startsWith("data:image/")) return;
  if (!Array.isArray(db.media)) db.media = [];
  if (db.media.some((item) => item.url === logo)) return;
  if (db.media.length >= 80) return;
  const separator = logo.indexOf(";");
  const mime = (separator > 5 ? logo.slice(5, separator) : "image/png").slice(0, 60);
  const base64 = logo.slice(logo.indexOf(",") + 1);
  db.media.unshift({
    id: uid("media"),
    name: `${aiName} logo`.slice(0, 80),
    url: logo,
    mime,
    bytes: Math.round((base64.length * 3) / 4),
    createdAt: new Date().toISOString(),
    uploadedBy: admin.name,
  });
  logAdminAction(db, admin, "media added", `Media: ${aiName} logo`, "Saved from the AI logo upload");
}

export const MAX_PROMPTS_PER_DAY = 10;

export const MAX_COMMUNITY_ATTACHMENT_NAME = 120;

export const UNSAFE_COMMUNITY_MIME = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/javascript|text\/javascript|application\/x-shockwave-flash)/i;

export function readCommunityAttachment(
  formData: FormData,
  kind: CommunityMessageKind,
): { attachment: CommunityAttachment } | { error: string } {
  const dataUrl = String(formData.get("attachmentData") ?? "");
  if (!dataUrl.startsWith("data:") || !dataUrl.includes(",")) {
    return { error: kind === "voice" ? "Record a voice note first." : "Choose a file to share first." };
  }

  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(;base64)?,/i.exec(dataUrl);
  if (!match) return { error: "That attachment could not be read. Try a different file." };
  const mime = match[1].toLowerCase();
  if (UNSAFE_COMMUNITY_MIME.test(mime)) return { error: "This file type cannot be shared in the community." };
  if (kind === "image" && !mime.startsWith("image/")) return { error: "Only image files can be shared as a photo." };
  if (kind === "voice" && !mime.startsWith("audio/")) return { error: "Only audio can be shared as a voice note." };

  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const size = match[2] ? Math.floor(encoded.length * 0.75) : encoded.length;
  const limit = ATTACHMENT_LIMITS[kind as Exclude<CommunityMessageKind, "text">];
  if (size > limit) {
    return { error: `That attachment is too large. Keep it under ${Math.round(limit / 1024)} KB.` };
  }

  const fallbackName = kind === "image" ? "image.jpg" : kind === "voice" ? "voice-note.webm" : "attachment";
  const name = String(formData.get("attachmentName") ?? "").trim().slice(0, MAX_COMMUNITY_ATTACHMENT_NAME) || fallbackName;
  return { attachment: { name, mime, size, dataUrl } };
}

export const SPONSOR_MAX_DAYS = 3650;

export function sponsorDevice(formData: FormData): "all" | "mobile" | "desktop" {
  return normalizeDevice(String(formData.get("device") ?? "all"));
}

export function sponsorStartDay(raw: unknown): string {
  const value = String(raw ?? "").trim();
  const today = sponsorToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return today;
  const at = new Date(`${value}T00:00:00`).getTime();
  if (!Number.isFinite(at)) return today;
  if (at < new Date(`${today}T00:00:00`).getTime()) return today;
  if (at > Date.now() + 366 * 86400000) return today;
  return value;
}

export function banDaysUntil(days: number): string | null {
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(Date.now() + Math.min(3650, Math.round(days)) * 86400000).toISOString().slice(0, 10);
}

export function writeCommunityBan(
  db: DB,
  admin: User,
  input: {
    userId: string;
    scope: "room" | "ai" | "all";
    aiId: string | null;
    roomId: string | null;
    reason: string;
    days: number;
  },
) {
  if (!Array.isArray(db.communityBans)) db.communityBans = [];
  const target = db.users.find((row) => row.id === input.userId);
  const until = banDaysUntil(input.days);
  // Replace an earlier active ban with the same reach instead of stacking rows.
  const existing = db.communityBans.find(
    (ban) =>
      ban.userId === input.userId &&
      ban.active &&
      ban.scope === input.scope &&
      (ban.aiId ?? null) === (input.aiId ?? null) &&
      (ban.roomId ?? null) === (input.roomId ?? null),
  );
  if (existing) {
    existing.reason = input.reason;
    existing.until = until;
    existing.bannedBy = admin.name;
    existing.createdAt = new Date().toISOString();
    return existing;
  }
  const ban = {
    id: uid("cban"),
    userId: input.userId,
    userName: target?.name ?? input.userId,
    userEmail: target?.email ?? "",
    scope: input.scope,
    aiId: input.aiId,
    roomId: input.roomId,
    reason: input.reason,
    bannedBy: admin.name,
    createdAt: new Date().toISOString(),
    until,
    active: true,
  };
  db.communityBans.unshift(ban);
  return ban;
}

export function adminBack(formData: FormData, fallback: string) {
  const raw = String(formData.get("back") ?? "");
  return raw.startsWith("/admin") ? raw : fallback;
}

export const SPONSOR_SLOT_KEY_SET = new Set<string>(SPONSOR_SLOT_KEYS);

export function sponsoredTarget(db: DB, raw: string) {
  const [kind, value] = raw.split(":");
  if (kind === "ai") {
    const ai = db.ai.find((row) => row.id === value);
    return ai
      ? { targetType: "ai" as const, targetId: ai.id, targetName: ai.name, targetSlug: ai.slug }
      : null;
  }
  if (kind === "app") {
    const app = allApps(db.customApps).find((row) => row.slug === value);
    return app
      ? { targetType: "app" as const, targetId: app.slug, targetName: app.name, targetSlug: app.slug }
      : null;
  }
  return null;
}

export function sponsoredListKey(db: DB, targetType: "ai" | "app", raw: string): string {
  if (targetType === "app") return raw === "mobile" || raw === "desktop" ? raw : "";
  if (raw === "all" || raw === "trending") return raw;
  return getCategories(db).some((category) => category.slug === raw) ? raw : "";
}

export function invalidSponsorSlot(targetType: "ai" | "app", listKey: string, slot: string): boolean {
  if (targetType === "app" && (slot === "top3" || slot === "trending")) return true;
  if (listKey === "trending") return slot !== "trending";
  return slot === "trending";
}

export function sponsorAmount(formData: FormData): number {
  const value = Number(formData.get("amount") ?? 0);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(100000000, Math.round(value));
}

export function sponsorUntil(formData: FormData): string | null {
  const days = Number(formData.get("days") ?? 0);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(Date.now() + Math.min(3650, Math.round(days)) * 86400000).toISOString().slice(0, 10);
}

export const UNIT_KEYS = ["images", "videos", "words", "audio", "tasks"] as const;

export function normalizePriceType(value: string): PriceType | null {
  const raw = value.trim().toLowerCase();
  if (raw === "free" || raw === "paid" || raw === "freemium") return raw;
  return null;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string) {
  return EMAIL_RE.test(value.trim()) && value.trim().length <= 160;
}

export function normalizeUrl(value: string) {
  const raw = value.trim();
  if (!raw) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!url.hostname.includes(".")) return "";
    return url.toString();
  } catch {
    return "";
  }
}

export function notifyPriceWatchers(db: DB, ai: { id: string; name: string; slug: string; planPrice: number }, previousPrice: number) {
  const watchers = (db.priceAlerts ?? []).filter((alert) => alert.aiId === ai.id);
  if (watchers.length === 0) return;
  const users = new Map(db.users.map((user) => [user.id, user]));
  const settings = getSiteSettings(db);
  const direction = ai.planPrice < previousPrice ? "dropped" : "changed";
  pushNotification(db, {
    title: `Price ${direction}: ${ai.name}`,
    body: `The starting plan went from $${previousPrice} to $${ai.planPrice} per month.`,
    href: `/ai/${ai.slug}#pricing`,
    kind: "ai",
  });
  const stamp = new Date().toISOString();
  for (const alert of watchers) alert.lastNotifiedAt = stamp;
  if (!settings.email.enabled) return;
  for (const alert of watchers) {
    const user = users.get(alert.userId);
    if (!user) continue;
    queueEmail(db, settings.email, {
      to: user.email,
      kind: "newsletter",
      subject: `Price ${direction} on {{site}}: ${ai.name}`,
      body: `Hi ${user.name},\n\nThe starting plan for ${ai.name} went from $${previousPrice} to $${ai.planPrice} per month.\n\nSee the full pricing history: https://gigglenode.com/ai/${ai.slug}#pricing\n\n— The ${settings.siteName} team`,
          });
  }
}

export const PROMPT_REPORT_REASONS = [
  "Harmful or unsafe instructions",
  "Spam or advertising",
  "Hateful or abusive content",
  "Broken or useless prompt",
  "Copied from somewhere else",
];
