"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { allApps, APP_ENTRIES, appGroupMeta } from "@/lib/software";
import { CONTRIBUTION_LABEL, contributionType } from "@/lib/contributions";
import { DESKTOP_GROUPS, MOBILE_GROUPS } from "@/lib/software";
import type { AppEntry } from "@/lib/apps/types";
import { activeSubscribers, hasVerifiedUse, recordPriceSnapshot } from "@/lib/community";
import {
  addCommunityMember,
  ATTACHMENT_LIMITS,
  communityBanFor,
  communityKindAllowed,
  isCommunityBanned,
  isCommunityMember,
  pruneCommunityMessages,
  REPORT_REASONS,
  UNIVERSAL_AI_ID,
  UNIVERSAL_ROOM_ID,
  UNIVERSAL_ROOM_SLUG,
} from "@/lib/community-chat";
import {
  CHAT_AD_MAX_BUDGET,
  CHAT_AD_MAX_VIEWS,
  CHAT_AD_MIN_VIEWS,
  chatAdClickRate,
  chatAdCpm,
  chatAdDailyCap,
  chatAdMinBudget,
  chatAdPrice,
  chatAdRates,
  chatAdTerms,
  creditWallet,
  isChatAdLive,
  normalizeDevice,
  roundAdMoney,
  walletBalance,
} from "@/lib/ads";
import { getCurrentUser, requestIp } from "@/lib/auth";
import { getCurrentOwner } from "@/lib/owner-auth";
import { ownsAi } from "@/lib/owners";
import { CATEGORIES, getCategories, slugifyCategory } from "@/lib/categories";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { parseCsv } from "@/lib/csv";
import { criteriaOverall, readCriteria } from "@/lib/criteria";
import { displayCurrency, inrFromUsd, inrPerUsd } from "@/lib/currency";
import { findBadWord, hashIp, isBlockedIp, normalizeIpList, normalizeWordList } from "@/lib/guard";
import { deliverEmails, mailerConfigured } from "@/lib/mailer";
import { pushNotification, queueEmail, renderTemplate } from "@/lib/notify";
import { normalizeAiLogo } from "@/lib/logo";
import {
  bookRequestForPayment,
  completePayment,
  openPaymentForRequest,
  requestCountry,
  sponsorPaymentDescription,
} from "@/lib/payment-flow";
import {
  cashfreeConfigured,
  DEFAULT_CASHFREE_SETTINGS,
  DEFAULT_PAYMENT_SETTINGS,
  onlinePaymentsEnabled,
  razorpayConfigured,
} from "@/lib/payments";
import { checkCashfreeKeys, sendCashfreeTestWebhook } from "@/lib/cashfree";
import { cancelCampaign, markRefundSettled, releaseOrRetryRefund } from "@/lib/refunds";
import { checkRazorpayKeys } from "@/lib/razorpay";
import {
  bookingEndDate,
  firstFreeSlot,
  isPlacementLive,
  money,
  slotConflicts,
  slotMeta,
  slotSeatInfo,
  SPONSOR_SLOTS,
  SPONSOR_SLOT_KEYS,
  sponsorEnded,
  sponsorManagePath,
  sponsorPrices,
  sponsorQuote,
  sponsorTerm,
  sponsorTermQuote,
  sponsorToday,
} from "@/lib/sponsors";
import { parseGuestVotes, POLL_DEVICE_COOKIE, POLL_VOTE_COOKIE, pollIsOpen, serializeGuestVotes } from "@/lib/polls";
import { PAGE_SLUGS } from "@/lib/pages";
import { ALL_AREAS, canAccess, isStaffRole, resolveRoles, type AdminArea } from "@/lib/roles";
import { AI_SEARCH_PROMPT, DEFAULT_SITE_SETTINGS, getSiteSettings } from "@/lib/settings";
import { legacyPromoBookings, normalizePromoBookings, promoBookingConflict } from "@/lib/promo-shelf";
import { classifyWithProvider, providerHasKey } from "@/lib/ai-search";
import { flushPendingWrites, mutateDb, readDb, refreshDb, uid } from "@/lib/store";
import { buildView, rankedAis } from "@/lib/rank";
import type {
  AiSearchProvider,
  CategorySlug,
  CommunityAttachment,
  CommunityMessageKind,
  CommunityRoom,
  DB,
  FeedbackKind,
  Platform,
  Poll,
  PollOption,
  PostStatus,
  PostType,
  PriceType,
  PromoBooking,
  Rating,
  RatingStatus,
  SponsorSlotKey,
  SubscriptionPlan,
  User,
  UserRole,
} from "@/lib/types";

export type ActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  payUrl?: string;
  /** private advertiser page where the booking can be changed and analysed */
  manageUrl?: string;
};

const MAX_RATINGS_PER_DAY = 20;
const EDIT_LOCK_MS = 24 * 60 * 60 * 1000;

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function uniqueSlug(base: string, taken: string[]) {
  let slug = base || "item";
  let i = 2;
  while (taken.includes(slug)) slug = `${base}-${i++}`;
  return slug;
}

function optionalNumber(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** Reads the repeatable plan rows rendered by components/admin/PlanFields. */
function readPlans(formData: FormData): SubscriptionPlan[] {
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

/** Human-readable rating target for admin logs and moderation rows. */
function ratingTarget(db: DB, rating: Rating): string {
  if (rating.modelId) return db.models.find((m) => m.id === rating.modelId)?.name ?? rating.modelId;
  const ai = rating.aiId ? db.ai.find((a) => a.id === rating.aiId) : undefined;
  return ai ? `${ai.name} (overall)` : "Overall rating";
}

/* ------------------------------ ratings ------------------------------ */

export async function rateModelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Please log in to submit a rating." };

  // The AI page submits aiId (whole product); a model page submits modelId.
  const aiTargetId = String(formData.get("aiId") ?? "").trim();
  const modelId = String(formData.get("modelId") ?? "").trim();
  const review = String(formData.get("review") ?? "").trim().slice(0, 600);
  const pros = String(formData.get("pros") ?? "").trim().slice(0, 160);
  const cons = String(formData.get("cons") ?? "").trim().slice(0, 160);
  // Every new rating scores five areas; the overall stars are their average.
  const criteria = readCriteria({
    ease: formData.get("criterion_ease"),
    quality: formData.get("criterion_quality"),
    speed: formData.get("criterion_speed"),
    reliability: formData.get("criterion_reliability"),
    value: formData.get("criterion_value"),
  });

  if (!aiTargetId && !modelId) return { ok: false, error: "Model not found." };
  if (!criteria) {
    return { ok: false, error: "Please rate all five areas from 1 to 5 stars." };
  }
  const stars = criteriaOverall(criteria);
  const reviewText = [review, pros, cons].filter(Boolean).join(" ");

  const db = readDb();
  const settings = getSiteSettings(db);
  if (!settings.allowRatings) {
    return { ok: false, error: "Ratings are temporarily paused by the administrator." };
  }

  const ip = await requestIp();
  const dayAgo = Date.now() - 86400000;
  const ipCount = db.rateEvents.filter((e) => e.ip === ip && +new Date(e.at) > dayAgo).length;
  if (isBlockedIp(settings.security, ip, ipCount)) {
    return { ok: false, error: "This network is blocked from submitting ratings. Contact the site team if this is a mistake." };
  }
  if (ipCount >= MAX_RATINGS_PER_DAY) {
    return { ok: false, error: `This network has reached the limit of ${MAX_RATINGS_PER_DAY} ratings per 24 hours.` };
  }

  const badWord = findBadWord(reviewText, settings.security.badWords);
  const needsApproval =
    reviewText.length > 0 &&
    (settings.requireReviewApproval || (Boolean(badWord) && settings.security.badWordAction === "pending"));
  const ratingStatus: RatingStatus =
    badWord && settings.security.badWordAction === "hide" ? "rejected" : needsApproval ? "pending" : "approved";
  const savedMessage = needsApproval
    ? "Thanks! Your review is waiting for moderator approval."
    : "Rating saved. Thank you!";
  const targetAi = aiTargetId ? db.ai.find((a) => a.id === aiTargetId && !a.hidden) : undefined;
  const model = modelId ? db.models.find((m) => m.id === modelId) : undefined;
  const parent = targetAi ?? (model ? db.ai.find((a) => a.id === model.aiId && !a.hidden) : undefined);
  if (!parent || (!targetAi && !model)) {
    return { ok: false, error: aiTargetId ? "AI not found." : "Model not found." };
  }
  // One rating per user per target: overall ratings never overwrite a model rating.
  const existing = db.ratings.find(
    (r) => r.userId === user.id && (targetAi ? r.aiId === targetAi.id && !r.modelId : r.modelId === modelId),
  );
  const modelPath = targetAi ? `/ai/${parent.slug}` : `/ai/${parent.slug}/${model!.slug}`;
  if (existing) {
    if (existing.lastEditedAt && Date.now() - +new Date(existing.lastEditedAt) < EDIT_LOCK_MS) {
      const hoursLeft = Math.ceil((EDIT_LOCK_MS - (Date.now() - +new Date(existing.lastEditedAt))) / 3600000);
      return {
        ok: false,
        error: `You edited this recently. You can edit again in ${hoursLeft} ${hoursLeft === 1 ? "hour" : "hours"}.`,
      };
    }
    mutateDb((d) => {
      const row = d.ratings.find((r) => r.id === existing.id)!;
      row.stars = stars;
      row.criteria = criteria;
      row.pros = pros || null;
      row.cons = cons || null;
      row.review = review || null;
      row.status = ratingStatus;
      row.verified = parent ? hasVerifiedUse(d, user.id, parent.id) : Boolean(row.verified);
      row.updatedAt = new Date().toISOString();
      row.lastEditedAt = new Date().toISOString();
      d.rateEvents.push({ ip, at: new Date().toISOString() });
    });
    revalidatePath(modelPath);
    revalidatePath("/");
    return { ok: true, message: needsApproval ? savedMessage : "Your rating has been updated." };
  }

  mutateDb((d) => {
    d.ratings.push({
      id: uid("rt"),
      userId: user.id,
      modelId: targetAi ? null : model!.id,
      aiId: targetAi ? targetAi.id : null,
      stars,
      criteria,
      pros: pros || null,
      cons: cons || null,
      review: review || null,
      status: ratingStatus,
      verified: parent ? hasVerifiedUse(d, user.id, parent.id) : false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastEditedAt: null,
    });
    d.rateEvents.push({ ip, at: new Date().toISOString() });
    if (settings.gamification.enabled) {
      if (!Array.isArray(d.pointEvents)) d.pointEvents = [];
      d.pointEvents.push({
        id: uid("pt"),
        userId: user.id,
        points:
          settings.gamification.pointsPerRating +
          (reviewText.length > 0 ? settings.gamification.pointsPerReview : 0),
        reason: reviewText.length > 0 ? "rating + review" : "rating",
        at: new Date().toISOString(),
      });
      d.pointEvents = d.pointEvents.slice(-1500);
    }
    if (settings.email.enabled && settings.email.ratingThanks) {
      const template = settings.email.templates.ratingThanks;
      queueEmail(d, settings.email, {
        to: user.email,
        kind: "rating-thanks",
        subject: template.subject,
        body: renderTemplate(template.body, {
          name: user.name,
          site: settings.siteName,
          ai: parent?.name ?? "this AI",
        }),
      });
    }
  });
  revalidatePath(modelPath);
  revalidatePath("/");
  return { ok: true, message: savedMessage };
}

/* --------------------------- helpful signal --------------------------- */

const MAX_HELPFUL_VOTES = 50000;

/**
 * Anonymous "was this helpful?" answer. Signed-in users vote once per target;
 * a visitor without an account votes once per IP. Answers can be changed, and
 * they never feed the weighted 1–5 rating or the ranking formula.
 */
export async function markHelpfulAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const aiId = String(formData.get("aiId") ?? "").trim();
  const modelIdRaw = String(formData.get("modelId") ?? "").trim();
  const raw = String(formData.get("answer") ?? "");
  const helpful = raw === "yes" ? true : raw === "no" ? false : null;
  if (!aiId || helpful === null) return { ok: false, error: "Choose yes or no first." };

  const db = readDb();
  const ai = db.ai.find((row) => row.id === aiId && !row.hidden);
  if (!ai) return { ok: false, error: "AI not found." };
  const model = modelIdRaw ? db.models.find((row) => row.id === modelIdRaw && row.aiId === ai.id) : undefined;
  if (modelIdRaw && !model) return { ok: false, error: "Model not found." };

  const [user, ip] = await Promise.all([getCurrentUser(), requestIp()]);
  const voter = user ? `user:${user.id}` : `ip:${ip}`;
  const targetModelId = model?.id ?? null;

  mutateDb((draft) => {
    if (!Array.isArray(draft.helpfulVotes)) draft.helpfulVotes = [];
    const existing = draft.helpfulVotes.find(
      (row) => row.voter === voter && row.aiId === ai.id && row.modelId === targetModelId,
    );
    if (existing) {
      existing.helpful = helpful;
      existing.at = new Date().toISOString();
      return;
    }
    draft.helpfulVotes.push({
      id: uid("hv"),
      aiId: ai.id,
      modelId: targetModelId,
      helpful,
      voter,
      at: new Date().toISOString(),
    });
    if (draft.helpfulVotes.length > MAX_HELPFUL_VOTES) {
      draft.helpfulVotes.splice(0, draft.helpfulVotes.length - MAX_HELPFUL_VOTES);
    }
  });

  revalidatePath(model ? `/ai/${ai.slug}/${model.slug}` : `/ai/${ai.slug}`);
  return { ok: true, message: helpful ? "Thanks — counted as useful." : "Thanks — noted." };
}

/* ------------------------- bookmark / follow ------------------------- */

export async function toggleBookmarkAction(formData: FormData) {
  const user = await getCurrentUser();
  const aiId = String(formData.get("aiId") ?? "");
  const back = String(formData.get("back") ?? "/");
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  mutateDb((db) => {
    const idx = db.bookmarks.findIndex((b) => b.userId === user.id && b.aiId === aiId);
    if (idx >= 0) db.bookmarks.splice(idx, 1);
    else db.bookmarks.push({ id: uid("bm"), userId: user.id, aiId, createdAt: new Date().toISOString() });
  });
  revalidatePath(back);
  redirect(back);
}

export async function toggleFollowAction(formData: FormData) {
  const user = await getCurrentUser();
  const aiId = String(formData.get("aiId") ?? "");
  const back = String(formData.get("back") ?? "/");
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  mutateDb((db) => {
    const idx = db.follows.findIndex((f) => f.userId === user.id && f.aiId === aiId);
    if (idx >= 0) db.follows.splice(idx, 1);
    else db.follows.push({ id: uid("fl"), userId: user.id, aiId, createdAt: new Date().toISOString() });
  });
  revalidatePath(back);
  redirect(back);
}

/* -------------------------------- admin ------------------------------- */

async function assertAdmin(area: AdminArea = "settings") {
  const user = await getCurrentUser();
  const roles = resolveRoles(readDb().roles);
  if (!user || !isStaffRole(user.role, roles)) redirect("/login?next=/admin");
  if (!canAccess(user.role, area, roles)) redirect(`/admin?denied=${area}`);
  return user;
}

/**
 * Stores a logo image uploaded through the AI form in the shared media library.
 * The same mark can then be picked from the library on the next listing, and a
 * data URL that is already stored is never duplicated.
 */
function rememberLogoInMedia(db: DB, admin: User, aiName: string, logo: string) {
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

export async function saveAiAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const rawSlug = String(formData.get("slug") ?? "").trim();
  if (!name) redirect("/admin/ai?error=name");
  let savedSlug = slugify(rawSlug || name) || "ai";

  mutateDb((db) => {
    const taken = db.ai.filter((a) => a.id !== id).map((a) => a.slug);
    const slug = uniqueSlug(slugify(rawSlug || name), taken);
    savedSlug = slug;
    const bestFor = String(formData.get("bestFor") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const prosInput = String(formData.get("pros") ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    const consInput = String(formData.get("cons") ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    const websiteRaw = String(formData.get("website") ?? "").trim();
    const affiliateRaw = String(formData.get("affiliateUrl") ?? "").trim();
    const payload = {
      name,
      slug,
      category: String(formData.get("category") ?? "writing") as CategorySlug,
      priceType: String(formData.get("priceType") ?? "freemium") as PriceType,
      // Only http(s) targets: the Visit button redirects to these values.
      website: /^https?:\/\//i.test(websiteRaw) ? websiteRaw : "",
      logo: normalizeAiLogo(String(formData.get("logo") ?? "")) || "🤖",
      color: String(formData.get("color") ?? "#4F46E5"),
      description: String(formData.get("description") ?? "").trim(),
      bestFor,
      pros: prosInput.length
        ? prosInput
        : [
            bestFor[0] ? `Strong output for ${bestFor[0]}` : "Usable output for everyday tasks",
            "You can start on a free or low-cost plan",
            "Simple interface with a short learning curve",
          ],
      cons: consInput.length
        ? consInput
        : [
            "Not 100% accurate on every task",
            "Advanced features sit behind a paid plan",
            "Output still needs a human review",
          ],
      plans: readPlans(formData),
      planPrice: Number(formData.get("startPrice") ?? 0) || 0,
      planPriceInr: inrFromUsd(
        Number(formData.get("startPrice") ?? 0) || 0,
        inrPerUsd(getSiteSettings(db).appearance),
      ),
      unitCost: Number(formData.get("unitCost") ?? 0) || 0,
      platforms: formData
        .getAll("platforms")
        .map(String)
        .filter((p): p is Platform => p === "web" || p === "android" || p === "pc"),
      affiliateUrl: /^https?:\/\//i.test(affiliateRaw) ? affiliateRaw : null,
      hidden: formData.get("hidden") === "on",
      featured: formData.get("featured") === "on",
      freeAlternativeId: String(formData.get("freeAlternativeId") ?? "") || null,
      sponsored: formData.get("sponsored") === "on",
      boost: Number(formData.get("boost") ?? 0) || 0,
    };
    // An uploaded logo also lands in the media library for reuse.
    rememberLogoInMedia(db, admin, name, payload.logo);
    if (id) {
      const ai = db.ai.find((a) => a.id === id);
      if (ai) {
        const beforePrice = Number(ai.planPrice) || 0;
        Object.assign(ai, payload);
        logAdminAction(db, admin, "updated", `AI: ${name}`, `Category: ${payload.category}`);
        if (recordPriceSnapshot(db, ai)) notifyPriceWatchers(db, ai, beforePrice);
      }
    } else {
      db.ai.push({
        id: `ai_${slug}`,
        ...payload,
        visits: 0,
        createdAt: new Date().toISOString(),
      });
      recordPriceSnapshot(db, db.ai[db.ai.length - 1]);
      logAdminAction(db, admin, "created", `AI: ${name}`, `Category: ${payload.category}`);
      if (getSiteSettings(db).notificationsAuto) {
        pushNotification(db, {
          title: `New AI added: ${name}`,
          body: `${name} is now listed under ${payload.category}. Rate it and help the ranking.`,
          href: `/ai/${slug}`,
          kind: "ai",
          auto: true,
        });
      }
    }
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/ai");
  revalidatePath(`/admin/ai/${savedSlug}`);
  redirect(`/admin/ai/${savedSlug}?saved=1`);
}

export async function deleteAiAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const deletedName = db.ai.find((a) => a.id === id)?.name ?? id;
    const modelIds = new Set(db.models.filter((m) => m.aiId === id).map((m) => m.id));
    db.ai = db.ai.filter((a) => a.id !== id);
    db.models = db.models.filter((m) => m.aiId !== id);
    // Overall (AI-level) ratings belong to the tool, so they go with it too.
    db.ratings = db.ratings.filter((r) => r.aiId !== id && (!r.modelId || !modelIds.has(r.modelId)));
    db.prompts = db.prompts.filter((p) => p.aiId !== id);
    db.communityRooms = (db.communityRooms ?? []).filter((room) => room.aiId !== id);
    db.communityMessages = (db.communityMessages ?? []).filter((message) => message.aiId !== id);
    db.communityMembers = (db.communityMembers ?? []).filter((row) => row.aiId !== id);
    db.bookmarks = db.bookmarks.filter((b) => b.aiId !== id);
    db.follows = db.follows.filter((f) => f.aiId !== id);
    db.priceAlerts = (db.priceAlerts ?? []).filter((row) => row.aiId !== id);
    db.priceHistory = (db.priceHistory ?? []).filter((row) => row.aiId !== id);
    db.claimRequests = (db.claimRequests ?? []).filter((row) => row.aiId !== id);
    db.toolSubmissions = (db.toolSubmissions ?? []).filter((row) => row.aiId !== id);
    db.reviewReplies = (db.reviewReplies ?? []).filter((row) => row.aiId !== id);
    db.aiVisits = (db.aiVisits ?? []).filter((row) => row.aiId !== id);
    db.ai.forEach((a) => {
      if (a.freeAlternativeId === id) a.freeAlternativeId = null;
    });
    db.posts.forEach((p) => {
      p.relatedAiIds = p.relatedAiIds.filter((x) => x !== id);
    });
    logAdminAction(db, admin, "deleted", `AI: ${deletedName}`, `${modelIds.size} models and their ratings removed`);
  });
  await flushPendingWrites();
  revalidatePath("/");
  redirect("/admin/ai");
}

export async function saveModelAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const aiId = String(formData.get("aiId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!aiId || !name) redirect(`/admin/ai/${aiId.replace(/^ai_/, "")}?error=fields`);
  let aiSlug = aiId.replace(/^ai_/, "");

  mutateDb((db) => {
    const taken = db.models.filter((m) => m.aiId === aiId && m.id !== id).map((m) => m.slug);
    const useCustomPricing = formData.get("pricingCustom") === "on";
    // Categories are optional: forms that do not send the picker leave the model
    // on its tool's category instead of wiping existing tags.
    const knownCategories = new Set(getCategories(db).map((row) => row.slug));
    const categoriesSubmitted = formData.get("categoriesSubmitted") === "on";
    const pickedCategories = categoriesSubmitted
      ? [...new Set(formData.getAll("categories").map((value) => String(value)))]
          .filter((slug) => knownCategories.has(slug))
          .slice(0, 4)
      : [];
    const payload = {
      aiId,
      name,
      slug: uniqueSlug(slugify(String(formData.get("slug") ?? "") || name), taken),
      description: String(formData.get("description") ?? "").trim(),
      launchDate: String(formData.get("launchDate") ?? "") || new Date().toISOString().slice(0, 10),
      bestFor: String(formData.get("bestFor") ?? "").trim(),
      ...(categoriesSubmitted ? { categories: pickedCategories.length ? pickedCategories : undefined } : {}),
      priceType: String(formData.get("priceType") ?? "freemium") as PriceType,
      pin: formData.get("pin") === "on",
      editorRating: Number(formData.get("editorRating") ?? 0) || null,
      pricing: useCustomPricing
        ? {
            available: formData.get("pricingAvailable") === "on",
            input: optionalNumber(formData.get("pricingInput")),
            output: optionalNumber(formData.get("pricingOutput")),
            unit: String(formData.get("pricingUnit") ?? "1M tokens").slice(0, 20),
            contextWindow: optionalNumber(formData.get("pricingContext")),
            note: String(formData.get("pricingNote") ?? "").trim().slice(0, 200),
            source: String(formData.get("pricingSource") ?? "").trim().slice(0, 300),
          }
        : null,
    };
    const parentAi = db.ai.find((a) => a.id === aiId);
    const aiName = parentAi?.name ?? aiId;
    if (parentAi) aiSlug = parentAi.slug;
    if (id) {
      const model = db.models.find((m) => m.id === id);
      if (model) {
        Object.assign(model, payload);
        logAdminAction(db, admin, "updated", `Model: ${aiName} / ${name}`, `Price: ${payload.priceType}`);
      }
    } else {
      db.models.push({ id: `mdl_${payload.slug}_${Date.now().toString(36)}`, ...payload });
      logAdminAction(db, admin, "created", `Model: ${aiName} / ${name}`, `Price: ${payload.priceType}`);
    }
  });
  revalidatePath("/");
  revalidatePath(`/admin/ai/${aiSlug}`);
  redirect(`/admin/ai/${aiSlug}?saved=1`);
}

export async function deleteModelAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const aiSlug = String(formData.get("aiSlug") ?? "");
  mutateDb((db) => {
    const modelName = db.models.find((m) => m.id === id)?.name ?? id;
    db.models = db.models.filter((m) => m.id !== id);
    db.ratings = db.ratings.filter((r) => r.modelId !== id);
    logAdminAction(db, admin, "deleted", `Model: ${modelName}`, "Model and its ratings removed");
  });
  revalidatePath("/");
  redirect(`/admin/ai/${aiSlug}`);
}

export async function savePromptAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const aiId = String(formData.get("aiId") ?? "");
  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const promptText = String(formData.get("promptText") ?? "").trim();
  const aiSlug = String(formData.get("aiSlug") ?? "");
  mutateDb((db) => {
    if (id) {
      const p = db.prompts.find((x) => x.id === id);
      if (p) {
        p.title = title;
        p.promptText = promptText;
        logAdminAction(db, admin, "updated", `Prompt: ${title}`, `AI id ${aiId}`);
      }
    } else if (title && promptText) {
      // Team-written prompts are the checked ones, so they carry the verified tick.
      db.prompts.push({
        id: uid("pr"),
        aiId,
        title,
        promptText,
        submittedBy: null,
        submittedByName: admin.name,
        verified: true,
        createdAt: new Date().toISOString(),
      });
      logAdminAction(db, admin, "created", `Prompt: ${title}`, `AI id ${aiId}`);
    }
  });
  // The library page edits prompts in place; the AI editor keeps its own flow.
  const back = String(formData.get("back") ?? "").trim();
  if (back.startsWith("/admin")) {
    redirect(`${back}${back.includes("?") ? "&" : "?"}saved=edited`);
  }
  redirect(`/admin/ai/${aiSlug}`);
}

const MAX_PROMPTS_PER_DAY = 10;

/** Signed-in members can add a prompt to the library; prompts stay free to use. */
export async function submitPromptAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Please log in to add a prompt." };

  const aiId = String(formData.get("aiId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim().slice(0, 80);
  const promptText = String(formData.get("promptText") ?? "").trim().slice(0, 2000);

  if (title.length < 3) return { ok: false, error: "Please give the prompt a title of at least 3 characters." };
  if (promptText.length < 15) return { ok: false, error: "Please write at least 15 characters of prompt text." };

  const db = readDb();
  const ai = db.ai.find((a) => a.id === aiId && !a.hidden);
  if (!ai) return { ok: false, error: "AI not found." };

  const badWord = findBadWord(`${title} ${promptText}`, getSiteSettings(db).security.badWords);
  if (badWord) return { ok: false, error: "Please remove inappropriate language and try again." };

  const prompts = db.prompts ?? [];
  const duplicate = prompts.find(
    (p) => p.aiId === aiId && p.submittedBy === user.id && p.promptText.toLowerCase() === promptText.toLowerCase(),
  );
  if (duplicate) return { ok: true, message: "This prompt is already in the library." };

  const dayAgo = Date.now() - 86400000;
  const addedToday = prompts.filter(
    (p) => p.submittedBy === user.id && p.createdAt && +new Date(p.createdAt) > dayAgo,
  ).length;
  if (addedToday >= MAX_PROMPTS_PER_DAY) {
    return { ok: false, error: `You can add up to ${MAX_PROMPTS_PER_DAY} prompts per day.` };
  }

  mutateDb((draft) => {
    draft.prompts.push({
      id: uid("pr"),
      aiId,
      title,
      promptText,
      submittedBy: user.id,
      submittedByName: user.name,
      verified: false,
      createdAt: new Date().toISOString(),
    });
  });
  revalidatePath(`/ai/${ai.slug}`);
  revalidatePath("/prompts");
  return { ok: true, message: "Prompt added to the library. Thanks for sharing!" };
}

export async function deletePromptAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const aiSlug = String(formData.get("aiSlug") ?? "");
  mutateDb((db) => {
    const promptTitle = db.prompts.find((p) => p.id === id)?.title ?? id;
    db.prompts = db.prompts.filter((p) => p.id !== id);
    logAdminAction(db, admin, "deleted", `Prompt: ${promptTitle}`, "Prompt removed");
  });
  redirect(`/admin/ai/${aiSlug}`);
}

/**
 * Prompt library moderation: an admin can give a community prompt the verified
 * tick (or take it away) and remove a prompt straight from the library list.
 */
export async function moderatePromptAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const intent = String(formData.get("intent") ?? "");
  const back = adminBack(formData, "/admin/prompts");
  let aiSlug = "";

  mutateDb((db) => {
    const prompt = db.prompts.find((p) => p.id === id);
    if (!prompt) return;
    aiSlug = db.ai.find((a) => a.id === prompt.aiId)?.slug ?? "";
    if (intent === "delete") {
      db.prompts = db.prompts.filter((p) => p.id !== id);
      logAdminAction(db, admin, "deleted", `Prompt: ${prompt.title}`, "Prompt removed from the library");
      return;
    }
    const verified = intent === "verify";
    prompt.verified = verified;
    logAdminAction(
      db,
      admin,
      verified ? "verified" : "unverified",
      `Prompt: ${prompt.title}`,
      verified ? "Verified tick added" : "Verified tick removed",
    );
  });

  revalidatePath("/prompts");
  revalidatePath("/");
  if (aiSlug) revalidatePath(`/ai/${aiSlug}`);
  revalidatePath(back);
  redirect(back);
}

/* ------------------------------ ai community ------------------------------ */

const MAX_COMMUNITY_ATTACHMENT_NAME = 120;
/** Formats that can execute in a browser are never accepted as community files. */
const UNSAFE_COMMUNITY_MIME = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/javascript|text\/javascript|application\/x-shockwave-flash)/i;

function readCommunityAttachment(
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

/** Signed-in members can post in any AI room; the admin decides what may be shared. */
export async function postCommunityMessageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Please log in to join the community." };

  const db = readDb();
  const settings = getSiteSettings(db);
  const community = settings.community;
  if (!community.enabled) return { ok: false, error: "The community is paused by the administrator right now." };

  const aiId = String(formData.get("aiId") ?? "").trim();
  const isUniversal = aiId === UNIVERSAL_AI_ID;

  // An admin-created room must exist, belong to this AI and still be public.
  const roomIdRaw = String(formData.get("roomId") ?? "").trim();
  let room: CommunityRoom | null = null;
  if (isUniversal) {
    if (roomIdRaw !== UNIVERSAL_ROOM_ID) return { ok: false, error: "This community room is not available." };
  } else {
    if (!db.ai.some((row) => row.id === aiId && !row.hidden)) return { ok: false, error: "AI not found." };
    if (roomIdRaw) {
      room = (db.communityRooms ?? []).find((row) => row.id === roomIdRaw && row.aiId === aiId && !row.hidden) ?? null;
      if (!room) return { ok: false, error: "This community room is not available." };
    }
  }

  const rawKind = String(formData.get("kind") ?? "text");
  const kind: CommunityMessageKind =
    rawKind === "image" || rawKind === "voice" || rawKind === "file" ? rawKind : "text";
  if (!communityKindAllowed(community, kind)) {
    return { ok: false, error: "The administrator has turned off this kind of post." };
  }

  const body = String(formData.get("body") ?? "").trim().slice(0, community.maxMessageLength);
  let attachment: CommunityAttachment | null = null;
  if (kind !== "text") {
    const parsed = readCommunityAttachment(formData, kind);
    if ("error" in parsed) return { ok: false, error: parsed.error };
    attachment = parsed.attachment;
  }

  const targetRoomId = isUniversal ? UNIVERSAL_ROOM_ID : room?.id ?? null;
  // A ban blocks posting (staff keep their moderation access). It is checked
  // before the membership rule so a banned member never sees "join first".
  const staffMember = isStaffRole(user.role, resolveRoles(db.roles));
  if (
    !staffMember &&
    isCommunityBanned(db, user.id, isUniversal ? UNIVERSAL_AI_ID : aiId, targetRoomId)
  ) {
    return {
      ok: false,
      error: "You are banned from this community. Contact the site team if you think this is a mistake.",
    };
  }
  // Staff can post in any room without joining it; everyone else must join.
  if (
    !staffMember &&
    !isCommunityMember(db, user.id, isUniversal ? UNIVERSAL_AI_ID : aiId, targetRoomId)
  ) {
    return { ok: false, error: "Join this community before posting a message." };
  }

  if (!body && !attachment) return { ok: false, error: "Write a message or attach something first." };
  if (!body && kind === "text") return { ok: false, error: "Write a message first." };
  if (body && body.length < 2) return { ok: false, error: "Please write a little more than that." };

  const badWord = findBadWord(`${body} ${attachment?.name ?? ""}`, settings.security.badWords);
  if (badWord) return { ok: false, error: "Please remove inappropriate language and try again." };

  const hourAgo = Date.now() - 3600000;
  const recent = (db.communityMessages ?? []).filter(
    (message) => message.userId === user.id && +new Date(message.createdAt) > hourAgo,
  ).length;
  if (recent >= community.maxPerHour) {
    return { ok: false, error: `You can post up to ${community.maxPerHour} messages per hour. Please slow down.` };
  }

  mutateDb((draft) => {
    if (!Array.isArray(draft.communityMessages)) draft.communityMessages = [];
    draft.communityMessages.push({
      id: uid("cm"),
      aiId: isUniversal ? UNIVERSAL_AI_ID : aiId,
      roomId: isUniversal ? UNIVERSAL_ROOM_ID : room?.id ?? null,
      userId: user.id,
      userName: user.name,
      avatar: user.avatar,
      body,
      kind,
      attachment,
      createdAt: new Date().toISOString(),
    });
    // Staff post without becoming members; the room stays a normal chat for them.
    if (!staffMember) addCommunityMember(draft, user.id, isUniversal ? UNIVERSAL_AI_ID : aiId, targetRoomId);
    pruneCommunityMessages(draft, getSiteSettings(draft).community.retentionDays);
  });

  const targetSlug = isUniversal
    ? UNIVERSAL_ROOM_SLUG
    : room?.slug ?? db.ai.find((row) => row.id === aiId)?.slug ?? "";
  revalidatePath(`/community/${targetSlug}`);
  revalidatePath("/community");
  return { ok: true, message: "Posted. Thanks for helping the community!" };
}

/** Joining a room is required before posting; members are counted per room. */
export async function joinCommunityAction(formData: FormData) {
  const backRaw = String(formData.get("back") ?? "/community");
  const back = backRaw.startsWith("/community") ? backRaw : "/community";
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  const db = readDb();
  const aiId = String(formData.get("aiId") ?? "").trim();
  const roomIdRaw = String(formData.get("roomId") ?? "").trim();
  let roomId: string | null = null;

  if (aiId === UNIVERSAL_AI_ID) {
    if (roomIdRaw !== UNIVERSAL_ROOM_ID) redirect(back);
    roomId = UNIVERSAL_ROOM_ID;
  } else {
    if (!db.ai.some((row) => row.id === aiId && !row.hidden)) redirect(back);
    if (roomIdRaw) {
      const room = (db.communityRooms ?? []).find(
        (row) => row.id === roomIdRaw && row.aiId === aiId && !row.hidden,
      );
      if (!room) redirect(back);
      roomId = room.id;
    }
  }

  if (isCommunityBanned(db, user.id, aiId, roomId)) redirect(`${back}?banned=1`);

  mutateDb((draft) => {
    addCommunityMember(draft, user.id, aiId, roomId);
  });
  revalidatePath(back);
  revalidatePath("/community");
  redirect(back);
}

/* --------------------------- community rooms --------------------------- */

/** Admin creates an extra room under any AI; the AI's default room already exists. */
export async function saveCommunityRoomAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const aiId = String(formData.get("aiId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim().slice(0, 60);
  const description = String(formData.get("description") ?? "").trim().slice(0, 240);
  if (title.length < 3) redirect("/admin/community?error=title");

  let savedSlug = "";
  mutateDb((db) => {
    const ai = db.ai.find((row) => row.id === aiId);
    if (!ai) return;
    if (!Array.isArray(db.communityRooms)) db.communityRooms = [];
    // A room slug can never shadow an AI slug or another room.
    const taken = new Set([...db.ai.map((row) => row.slug), ...db.communityRooms.map((row) => row.slug)]);
    const base = slugify(title) || "room";
    let slug = base;
    let suffix = 2;
    while (taken.has(slug)) slug = `${base}-${suffix++}`;
    savedSlug = slug;
    db.communityRooms.push({
      id: uid("cr"),
      aiId: ai.id,
      slug,
      title,
      description,
      createdAt: new Date().toISOString(),
      createdBy: admin.name,
    });
    logAdminAction(db, admin, "created", `Community room: ${title}`, `${ai.name} · /community/${slug}`);
  });

  if (!savedSlug) redirect("/admin/community?error=ai");
  revalidatePath("/admin/community");
  revalidatePath("/community");
  revalidatePath(`/community/${savedSlug}`);
  redirect(`/admin/community?saved=${savedSlug}`);
}

export async function toggleCommunityRoomAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const room = (db.communityRooms ?? []).find((row) => row.id === id);
    if (!room) return;
    room.hidden = !room.hidden;
    logAdminAction(
      db,
      admin,
      room.hidden ? "hidden" : "published",
      `Community room: ${room.title}`,
      room.hidden ? "Room hidden from the public index" : "Room published again",
    );
  });
  revalidatePath("/admin/community");
  revalidatePath("/community");
  redirect("/admin/community");
}

export async function deleteCommunityRoomAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const room = (db.communityRooms ?? []).find((row) => row.id === id);
    if (!room) return;
    db.communityRooms = (db.communityRooms ?? []).filter((row) => row.id !== id);
    db.communityMessages = (db.communityMessages ?? []).filter((message) => message.roomId !== id);
    db.communityMembers = (db.communityMembers ?? []).filter((row) => row.roomId !== id);
    logAdminAction(db, admin, "deleted", `Community room: ${room.title}`, "Room and its messages removed");
  });
  revalidatePath("/admin/community");
  revalidatePath("/community");
  redirect("/admin/community");
}

/** Authors can remove their own message; staff can remove any message. */
export async function deleteCommunityMessageAction(formData: FormData) {
  const user = await getCurrentUser();
  const backRaw = String(formData.get("back") ?? "/community");
  const back =
    backRaw.startsWith("/community") || backRaw.startsWith("/admin/community") ? backRaw : "/community";
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  const id = String(formData.get("id") ?? "");
  const db = readDb();
  const message = (db.communityMessages ?? []).find((row) => row.id === id);
  if (!message) redirect(back);

  const staff = isStaffRole(user.role, resolveRoles(db.roles));
  if (message.userId !== user.id && !staff) redirect(back);

  mutateDb((draft) => {
    draft.communityMessages = (draft.communityMessages ?? []).filter((row) => row.id !== id);
    if (message.userId !== user.id) {
      logAdminAction(
        draft,
        user,
        "deleted",
        `Community message: ${message.userName}`,
        `Room ${message.aiId} · ${message.kind}`,
      );
    }
  });
  revalidatePath(back);
  revalidatePath("/community");
  redirect(back);
}

/** One member report per message; the queue groups reports by message. */
export async function reportCommunityMessageAction(formData: FormData) {
  const user = await getCurrentUser();
  const backRaw = String(formData.get("back") ?? "/community");
  const back = backRaw.startsWith("/community") ? backRaw : "/community";
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  const id = String(formData.get("id") ?? "");
  const rawReason = String(formData.get("reason") ?? "other");
  const reason = (rawReason in REPORT_REASONS ? rawReason : "other") as keyof typeof REPORT_REASONS;
  const note = String(formData.get("note") ?? "").trim().slice(0, 300);

  const db = readDb();
  const message = (db.communityMessages ?? []).find((row) => row.id === id);
  // Own messages are deleted by their author, not reported.
  if (!message || message.userId === user.id) redirect(`${back}?reported=self`);

  mutateDb((draft) => {
    if (!Array.isArray(draft.communityReports)) draft.communityReports = [];
    const duplicate = draft.communityReports.some(
      (row) => row.messageId === id && row.reporterId === user.id && row.status === "open",
    );
    if (duplicate) return;
    draft.communityReports.unshift({
      id: uid("crp"),
      messageId: message.id,
      messageBody: message.body.slice(0, 400),
      messageUserId: message.userId,
      messageUserName: message.userName,
      aiId: message.aiId,
      roomId: message.roomId ?? null,
      reporterId: user.id,
      reporterName: user.name,
      reason,
      note,
      status: "open",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
      action: "",
    });
    pushNotification(draft, {
      title: `Message reported: ${message.userName}`,
      body: `${REPORT_REASONS[reason]}${message.body ? ` — ${message.body.slice(0, 120)}` : ""}`,
      href: "/admin/community/reports",
      kind: "system",
      audience: "staff",
    });
  });

  revalidatePath(back);
  revalidatePath("/admin/community/reports");
  redirect(`${back}?reported=1`);
}

const SPONSOR_MAX_DAYS = 3650;

/** A safe booking start date: today or a future day, never in the past. */
/** Reads the Mobile / Desktop / Dono option from a booking form. */
function sponsorDevice(formData: FormData): "all" | "mobile" | "desktop" {
  return normalizeDevice(String(formData.get("device") ?? "all"));
}

function sponsorStartDay(raw: unknown): string {
  const value = String(raw ?? "").trim();
  const today = sponsorToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return today;
  const at = new Date(`${value}T00:00:00`).getTime();
  if (!Number.isFinite(at)) return today;
  if (at < new Date(`${today}T00:00:00`).getTime()) return today;
  if (at > Date.now() + 366 * 86400000) return today;
  return value;
}

function banDaysUntil(days: number): string | null {
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(Date.now() + Math.min(3650, Math.round(days)) * 86400000).toISOString().slice(0, 10);
}

/**
 * Adds or refreshes a ban. A member can be blocked from the room where the
 * problem happened, from every room of that AI, or from every community.
 */
function writeCommunityBan(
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

/** Admin ban from the moderation queue, a room page or the reports table. */
export async function banCommunityUserAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const userId = String(formData.get("userId") ?? "").trim();
  const rawScope = String(formData.get("scope") ?? "room");
  const scope = rawScope === "all" || rawScope === "ai" ? rawScope : "room";
  const aiId = String(formData.get("aiId") ?? "").trim() || null;
  const roomId = String(formData.get("roomId") ?? "").trim() || null;
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 240) || "Community guideline violation";
  const days = Number(formData.get("days") ?? 0);
  const backRaw = String(formData.get("back") ?? "/admin/community/reports");
  const back = backRaw.startsWith("/admin/") || backRaw.startsWith("/community") ? backRaw : "/admin/community/reports";

  if (!userId) redirect(`${back}?error=user`);

  mutateDb((db) => {
    const target = db.users.find((row) => row.id === userId);
    if (!target) return;
    const ban = writeCommunityBan(db, admin, {
      userId,
      scope,
      aiId: scope === "all" ? null : aiId,
      roomId: scope === "room" ? roomId : null,
      reason,
      days,
    });
    logAdminAction(
      db,
      admin,
      "community ban",
      `Member: ${target.email}`,
      `${scope === "all" ? "All communities" : scope === "ai" ? `AI ${aiId}` : `Room ${roomId ?? "default"}`} · ${ban.until ?? "permanent"}`,
    );
  });

  revalidatePath("/admin/community/reports");
  revalidatePath("/admin/community/inbox");
  revalidatePath("/community");
  redirect(`${back}${back.includes("?") ? "&" : "?"}banned=1`);
}

export async function unbanCommunityUserAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const backRaw = String(formData.get("back") ?? "/admin/community/reports");
  const back = backRaw.startsWith("/admin/") ? backRaw : "/admin/community/reports";
  mutateDb((db) => {
    const ban = (db.communityBans ?? []).find((row) => row.id === id);
    if (!ban) return;
    ban.active = false;
    logAdminAction(db, admin, "community unban", `Member: ${ban.userEmail || ban.userName}`, "Ban lifted");
  });
  revalidatePath("/admin/community/reports");
  revalidatePath("/admin/community/inbox");
  revalidatePath("/community");
  redirect(back);
}

/**
 * Resolves a report: delete the message, delete and ban its author, or dismiss
 * the report. Deleting resolves every open report on that message.
 */
export async function reviewCommunityReportAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const intent = String(formData.get("intent") ?? "dismiss");
  const rawScope = String(formData.get("scope") ?? "room");
  const scope = rawScope === "all" || rawScope === "ai" ? rawScope : "room";
  const days = Number(formData.get("days") ?? 0);
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 240) || "Community guideline violation";
  const backRaw = String(formData.get("back") ?? "/admin/community/reports");
  const back = backRaw.startsWith("/admin/") ? backRaw : "/admin/community/reports";

  mutateDb((db) => {
    const report = (db.communityReports ?? []).find((row) => row.id === id);
    if (!report || report.status !== "open") return;
    const now = new Date().toISOString();
    const resolveReports = (action: "deleted" | "banned" | "dismissed") => {
      for (const row of db.communityReports ?? []) {
        if (row.messageId !== report.messageId || row.status !== "open") continue;
        row.status = "resolved";
        row.action = action;
        row.reviewedAt = now;
        row.reviewedBy = admin.name;
      }
    };

    if (intent === "dismiss") {
      report.status = "resolved";
      report.action = "dismissed";
      report.reviewedAt = now;
      report.reviewedBy = admin.name;
      logAdminAction(db, admin, "report dismissed", `Message by ${report.messageUserName}`, report.id);
      return;
    }

    // Both other choices remove the offending message from the room.
    db.communityMessages = (db.communityMessages ?? []).filter((row) => row.id !== report.messageId);

    if (intent === "ban") {
      writeCommunityBan(db, admin, {
        userId: report.messageUserId,
        scope,
        aiId: scope === "all" ? null : report.aiId,
        roomId: scope === "room" ? report.roomId ?? null : null,
        reason,
        days,
      });
      resolveReports("banned");
      logAdminAction(
        db,
        admin,
        "report: message deleted + author banned",
        `Member: ${report.messageUserName}`,
        `${scope} · ${days > 0 ? `${days} days` : "permanent"} · ${reason}`,
      );
      return;
    }

    resolveReports("deleted");
    logAdminAction(db, admin, "report: message deleted", `Message by ${report.messageUserName}`, report.id);
  });

  revalidatePath("/admin/community/reports");
  revalidatePath("/admin/community/inbox");
  revalidatePath("/community");
  redirect(back);
}

/* ------------------------------ chat ads ------------------------------ */

/** Admin default price per 1000 chat views (kept for the old form). */
export async function saveChatAdCpmAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const value = Number(formData.get("chatAdCpm") ?? 0);
  mutateDb((db) => {
    db.chatAdCpm = Number.isFinite(value) && value >= 0 ? Math.min(100000, Math.round(value)) : 0;
    logAdminAction(db, admin, "chat ad rate", "Chat view rate", `${money(db.chatAdCpm)} per 1000 views`);
  });
  revalidatePath("/admin/ads");
  redirect("/admin/ads?saved=cpm");
}

/**
 * Admin sets the chat rates: view rate (per 1000 views), click rate (per click),
 * smallest budget and the optional per-day cap. New bookings get the new rate;
 * running bookings keep the rates locked at their booking time.
 */
export async function saveChatAdRatesAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const rate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const usdInput = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
  const toInr = (name: string) => {
    const raw = Number(formData.get(name) ?? 0);
    return Number.isFinite(raw) && usdInput ? inrFromUsd(raw, rate) : Math.round(raw);
  };
  const viewRate = toInr("viewRate");
  const clickRate = toInr("clickRate");
  const minBudget = toInr("minBudget");
  const dailyCap = toInr("dailyCap");
  if (!Number.isFinite(viewRate) || viewRate < 0 || viewRate > 100000) redirect("/admin/ads?error=viewrate");
  if (!Number.isFinite(clickRate) || clickRate < 0 || clickRate > 100000) redirect("/admin/ads?error=clickrate");
  if (!Number.isFinite(minBudget) || minBudget < 1 || minBudget > 10000000) redirect("/admin/ads?error=minbudget");
  if (!Number.isFinite(dailyCap) || dailyCap < 0 || dailyCap > 100000000) redirect("/admin/ads?error=dailycap");
  mutateDb((db) => {
    db.chatAdCpm = Math.min(100000, Math.max(0, viewRate));
    db.chatAdClickRate = Math.min(100000, Math.max(0, clickRate));
    db.chatAdMinBudget = Math.min(10000000, Math.max(1, minBudget));
    db.chatAdDailyCap = Math.min(100000000, Math.max(0, dailyCap));
    logAdminAction(
      db,
      admin,
      "chat ad rates",
      "Chat view + click rates",
      `${money(viewRate, "USD", rate)}/1000 views · ${money(clickRate, "USD", rate)}/click · min budget ${money(minBudget, "USD", rate)} · daily cap ${dailyCap ? money(dailyCap, "USD", rate) : "off"}. New bookings only.`,
    );
  });
  revalidatePath("/admin/ads");
  revalidatePath("/sponsor");
  redirect("/admin/ads?saved=rates");
}

/** Admin controls: seats per slot, rotation seconds and the click guard switch. */
export async function saveAdControlsAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const seats = Math.round(Number(formData.get("adSeatsPerSlot") ?? 3));
  const seconds = Math.round(Number(formData.get("adRotationSeconds") ?? 5));
  const clickGuard = formData.get("adClickGuard") === "on";
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      adSeatsPerSlot: Math.min(3, Math.max(1, Number.isFinite(seats) ? seats : 3)),
      adRotationSeconds: Math.min(30, Math.max(1, Number.isFinite(seconds) ? seconds : 5)),
      adClickGuard: clickGuard,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "ad controls saved",
      "Seats · rotation · click guard",
      `${db.settings.adSeatsPerSlot} seats per slot · ${db.settings.adRotationSeconds}s rotation · click guard ${clickGuard ? "on" : "off"}. New slots use the seat count; live ads keep their seats.`,
    );
  });
  revalidatePath("/admin/ads");
  revalidatePath("/admin/sponsors");
  revalidatePath("/sponsor");
  redirect("/admin/ads?saved=controls");
}

/** Separate switch for new chat campaign bookings (list placements have their own). */
export async function setChatAdsBookingOpenAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const open = formData.get("open") === "on";
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      chatAdsBookingOpen: open,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      open ? "chat bookings opened" : "chat bookings paused",
      "Chat ad bookings",
      open ? "New chat campaigns can be booked again" : "New chat campaigns paused · live chat campaigns keep running",
    );
  });
  revalidatePath("/sponsor");
  revalidatePath("/admin/ads");
  revalidatePath("/admin/sponsors");
  // The switch is shown on both admin pages; return to the one that sent it.
  const back = String(formData.get("back") ?? "") === "sponsors" ? "/admin/sponsors" : "/admin/ads";
  redirect(`${back}?saved=bookings`);
}

/** Admin adds (or removes) Ad Credits in an advertiser wallet. Virtual credits only. */
export async function creditAdWalletAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const name = String(formData.get("name") ?? "").trim().slice(0, 90);
  const walletRate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const rawWalletAmount = Number(formData.get("amount") ?? 0);
  const walletUsd = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
  const amount = walletUsd && Number.isFinite(rawWalletAmount)
    ? rawWalletAmount < 0
      ? -inrFromUsd(Math.abs(rawWalletAmount), walletRate)
      : inrFromUsd(rawWalletAmount, walletRate)
    : Math.round(rawWalletAmount);
  const note = String(formData.get("note") ?? "").trim().slice(0, 160) || "Admin wallet adjustment";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100000000) {
    redirect("/admin/ads?error=wallet");
  }
  mutateDb((db) => {
    if (amount > 0) {
      creditWallet(db, email, name, amount, note, { type: "credit" });
    } else {
      const wallet = (db.adWallets ?? []).find((row) => row.email.toLowerCase() === email.toLowerCase());
      const debit = Math.min(Math.abs(amount), wallet?.balance ?? 0);
      if (wallet && debit > 0) {
        wallet.balance = roundAdMoney(Math.max(0, wallet.balance - debit));
        wallet.updatedAt = new Date().toISOString();
        if (!Array.isArray(db.adWalletLedger)) db.adWalletLedger = [];
        db.adWalletLedger.unshift({
          id: uid("led"),
          email: wallet.email,
          amount: -debit,
          type: "adjustment",
          note,
          at: new Date().toISOString(),
        });
      }
    }
    logAdminAction(db, admin, "wallet adjusted", email, `${amount > 0 ? "+" : "-"}${money(Math.abs(amount), "USD", walletRate)} Ad Credits · ${note}`);
  });
  revalidatePath("/admin/ads");
  redirect("/admin/ads?saved=wallet");
}

/**
 * Restart an expired chat campaign. This is a NEW booking: the current rates
 * apply and the budget comes from the advertiser's remaining wallet balance.
 */
export async function restartChatAdAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const token = String(formData.get("token") ?? "");
  let problem = "";
  mutateDb((db) => {
    const old = id ? (db.chatAds ?? []).find((row) => row.id === id) : undefined;
    const restartRate = inrPerUsd(getSiteSettings(db).appearance);
    const tokenRequest = token ? (db.sponsorRequests ?? []).find((row) => row.manageToken === token) : undefined;
    const source = old ?? (tokenRequest?.chatAdId ? (db.chatAds ?? []).find((row) => row.id === tokenRequest.chatAdId) : undefined);
    if (!source) {
      problem = "notfound";
      return;
    }
    // Keep the advertiser's manage link on the new campaign too: by token, or by
    // the request that created the expired campaign when an admin restarts it.
    const linkedRequests = (db.sponsorRequests ?? []).filter(
      (row) => tokenRequest ? row.id === tokenRequest.id : row.id === source.requestId || row.chatAdId === source.id,
    );
    if (isChatAdLive(source)) {
      problem = "live";
      return;
    }
    // One chain, one live campaign: an old expired row from the same booking must
    // not be restarted again while a newer replacement is already running.
    const emailLower = source.advertiserEmail.toLowerCase();
    const replacementLive = (db.chatAds ?? []).some(
      (row) =>
        row.id !== source.id &&
        isChatAdLive(row) &&
        (source.requestId ? row.requestId === source.requestId : row.advertiserEmail.toLowerCase() === emailLower),
    );
    if (replacementLive) {
      problem = "live";
      return;
    }
    const rates = chatAdRates(db);
    const balance = walletBalance(db, source.advertiserEmail);
    if (balance + 1e-9 < rates.minBudget) {
      problem = "wallet";
      return;
    }
    const budget = roundAdMoney(balance);
    const now = new Date().toISOString();
    const freshId = uid("cad");
    const fresh = {
      ...source,
      id: freshId,
      name: source.name,
      headline: source.headline,
      body: source.body,
      ctaLabel: source.ctaLabel,
      url: source.url,
      targetType: source.targetType,
      targetId: source.targetId,
      targetName: source.targetName,
      targetSlug: source.targetSlug,
      advertiserEmail: source.advertiserEmail,
      company: source.company,
      cpm: rates.viewRate,
      viewRate: rates.viewRate,
      clickRate: rates.clickRate,
      budget,
      spent: 0,
      spentByDay: {},
      dailyCap: source.dailyCap ?? 0,
      device: normalizeDevice(source.device),
      viewsPurchased: rates.viewRate > 0 ? Math.floor((budget / rates.viewRate) * 1000) : 0,
      viewsServed: 0,
      clicks: 0,
      viewsMobile: 0,
      viewsDesktop: 0,
      clicksMobile: 0,
      clicksDesktop: 0,
      active: true,
      expiredAt: null,
      lowBalanceNotifiedAt: null,
      cancelledAt: null,
      cancelReason: null,
      refundAmount: null,
      reportToken: uid("adrep"),
      createdAt: now,
      createdBy: `Restarted${admin?.name ? ` by ${admin.name}` : ""} · new rate`,
      requestId: source.requestId,
      startedAt: now,
    };
    if (!Array.isArray(db.chatAds)) db.chatAds = [];
    db.chatAds.unshift(fresh);
    for (const request of linkedRequests) {
      request.chatAdId = freshId;
      request.budget = budget;
      request.viewRate = rates.viewRate;
      request.clickRate = rates.clickRate;
      request.price = budget;
      request.status = "approved";
      request.paymentStatus = "paid";
      request.note = `${request.note ? `${request.note} · ` : ""}Restarted at new rate ${money(rates.viewRate, "USD", restartRate)}/1000 + ${money(rates.clickRate, "USD", restartRate)}/click`;
    }
    logAdminAction(
      db,
      admin,
      "chat ad restarted",
      `${source.name}`,
      `New rate ${money(rates.viewRate, "USD", restartRate)}/1000 views + ${money(rates.clickRate, "USD", restartRate)}/click · wallet budget ${money(budget, "USD", restartRate)}`,
    );
  });
  if (token) {
    redirect(problem ? `/sponsor/manage/${token}?error=${problem}` : `/sponsor/manage/${token}?saved=restart`);
  }
  redirect(problem ? `/admin/ads?error=${problem}` : `/admin/ads?saved=restart`);
}

/** Creates a sponsored chat campaign, sold by views with a hard view budget. */
export async function saveChatAdAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const name = String(formData.get("name") ?? "").trim().slice(0, 90);
  const email = String(formData.get("advertiserEmail") ?? "").trim().slice(0, 160);
  const headline = String(formData.get("headline") ?? "").trim().slice(0, 80);
  const body = String(formData.get("body") ?? "").trim().slice(0, 160);
  const ctaLabel = String(formData.get("ctaLabel") ?? "").trim().slice(0, 24) || "Learn more";
  const rawUrl = String(formData.get("url") ?? "").trim();
  const adminRate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const usdInput = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
  const readMoney = (name: string, fallback: number) => {
    const entry = formData.get(name);
    if (entry == null || entry === "") return fallback;
    const raw = Number(entry);
    if (!Number.isFinite(raw)) return raw;
    return usdInput ? inrFromUsd(raw, adminRate) : Math.round(raw);
  };
  const budget = readMoney("budget", 0);
  const viewRate = Math.round(readMoney("viewRate", readMoney("cpm", chatAdCpm(readDb()))));
  const clickRate = Math.round(readMoney("clickRate", chatAdClickRate(readDb())));
  const dailyCap = readMoney("dailyCap", 0);
  const device = sponsorDevice(formData);
  const days = Math.round(Number(formData.get("days") ?? 0));
  const startsAtRaw = String(formData.get("startsAt") ?? "").trim();
  const startsAt = /^\d{4}-\d{2}-\d{2}$/.test(startsAtRaw) ? startsAtRaw : null;
  const weight = Math.min(10, Math.max(1, Math.round(Number(formData.get("weight") ?? 1) || 1)));
  const minBudget = chatAdMinBudget(readDb());

  if (name.length < 2) redirect("/admin/ads?error=name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) redirect("/admin/ads?error=email");
  if (headline.length < 4) redirect("/admin/ads?error=headline");
  if (body.length < 4) redirect("/admin/ads?error=body");
  if (!Number.isFinite(budget) || budget < minBudget || budget > CHAT_AD_MAX_BUDGET) redirect("/admin/ads?error=budget");
  if (!Number.isFinite(viewRate) || viewRate < 0 || viewRate > 100000) redirect("/admin/ads?error=viewrate");
  if (!Number.isFinite(clickRate) || clickRate < 0 || clickRate > 100000) redirect("/admin/ads?error=clickrate");
  if (!Number.isFinite(dailyCap) || dailyCap < 0 || dailyCap > 100000000) redirect("/admin/ads?error=dailycap");
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) redirect("/admin/ads?error=url");

  let problem = "";
  let savedId = "";
  mutateDb((db) => {
    const rawTarget = String(formData.get("target") ?? "");
    const isApp = rawTarget.startsWith("app:");
    const targetId = rawTarget.slice(isApp ? 4 : 3);
    const ai = isApp ? undefined : db.ai.find((row) => row.id === targetId && !row.hidden);
    const app = isApp ? allApps(db.customApps).find((row) => row.slug === targetId) : undefined;
    if (!ai && !app) {
      problem = "target";
      return;
    }
    const fallbackUrl =
      ai?.website || app?.affiliateUrl || app?.website || (ai ? `/ai/${ai.slug}` : "/#apps");
    if (!Array.isArray(db.chatAds)) db.chatAds = [];
    const id = uid("cad");
    savedId = id;
    db.chatAds.unshift({
      id,
      name,
      advertiserEmail: email,
      targetType: isApp ? "app" : "ai",
      targetId,
      targetName: ai?.name ?? app?.name ?? targetId,
      targetSlug: ai?.slug ?? app?.slug ?? targetId,
      headline,
      body,
      ctaLabel,
      url: rawUrl || fallbackUrl,
      cpm: viewRate,
      viewRate,
      clickRate,
      budget,
      spent: 0,
      dailyCap: dailyCap > 0 ? dailyCap : 0,
      spentByDay: {},
      viewsPurchased: viewRate > 0 ? Math.floor((budget / viewRate) * 1000) : 0,
      viewsServed: 0,
      clicks: 0,
      until: banDaysUntil(days),
      startsAt,
      weight,
      device,
      expiredAt: null,
      active: true,
      reportToken: uid("adrep"),
      createdAt: new Date().toISOString(),
      createdBy: admin.name,
    });
    // Budget enters the advertiser's virtual wallet, then spends down per view/click.
    creditWallet(db, email, name, budget, `Admin campaign budget · ${name}`, { adId: id });
    logAdminAction(
      db,
      admin,
      "chat ad created",
      `${name} · ${ai?.name ?? app?.name ?? targetId}`,
      `${money(budget, "USD", adminRate)} wallet budget · ${money(viewRate, "USD", adminRate)}/1000 views + ${money(clickRate, "USD", adminRate)}/click · ${device}${startsAt ? ` · starts ${startsAt}` : ""}`,
    );
  });

  if (problem) redirect(`/admin/ads?error=${problem}`);
  revalidatePath("/admin/ads");
  revalidatePath("/community");
  redirect(`/admin/ads?saved=${savedId}`);
}

export async function toggleChatAdAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  let problem = "";
  mutateDb((db) => {
    const ad = (db.chatAds ?? []).find((row) => row.id === id);
    if (!ad) return;
    if (!ad.active) {
      const terms = chatAdTerms(ad);
      // An expired campaign cannot be resumed — it needs a top-up or a restart.
      if (ad.expiredAt || terms.remaining + 1e-9 < terms.viewCost || terms.viewRate <= 0) {
        problem = "expired";
        return;
      }
    }
    ad.active = !ad.active;
    logAdminAction(
      db,
      admin,
      ad.active ? "chat ad resumed" : "chat ad paused",
      ad.name,
      `${ad.viewsServed.toLocaleString("en-IN")} views served · ${money(chatAdTerms(ad).spent, "USD", inrPerUsd(getSiteSettings(db).appearance))} spent`,
    );
  });
  revalidatePath("/admin/ads");
  revalidatePath("/community");
  redirect(problem ? `/admin/ads?error=${problem}` : "/admin/ads?saved=campaign");
}

/** Pause or resume every chat campaign in one click, keeping all counters. */
export async function toggleAllChatAdsAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const pause = String(formData.get("state") ?? "") === "pause";
  let changed = 0;
  mutateDb((db) => {
    for (const ad of db.chatAds ?? []) {
      if (pause) {
        if (!ad.active) continue;
        ad.active = false;
        changed += 1;
        continue;
      }
      if (ad.active || ad.expiredAt) continue;
      const terms = chatAdTerms(ad);
      if (terms.remaining + 1e-9 < terms.viewCost || terms.viewRate <= 0) continue;
      ad.active = true;
      changed += 1;
    }
    logAdminAction(
      db,
      admin,
      pause ? "all chat ads paused" : "all chat ads resumed",
      "Bulk campaign control",
      `${changed} campaign${changed === 1 ? "" : "s"} changed`,
    );
  });
  revalidatePath("/admin/ads");
  revalidatePath("/community");
  redirect("/admin/ads?saved=campaign");
}

export async function deleteChatAdAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const ad = (db.chatAds ?? []).find((row) => row.id === id);
    if (!ad) return;
    db.chatAds = (db.chatAds ?? []).filter((row) => row.id !== id);
    logAdminAction(db, admin, "chat ad removed", ad.name, `${ad.viewsServed} views served before removal`);
  });
  revalidatePath("/admin/ads");
  revalidatePath("/community");
  redirect("/admin/ads?saved=campaign");
}

/** Adds more bought views to a running campaign and switches it back on. */
export async function topUpChatAdAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const topRate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const rawTop = Number(formData.get("amount") ?? 0);
  const topUsd = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
  const amount = topUsd && Number.isFinite(rawTop) ? inrFromUsd(rawTop, topRate) : Math.round(rawTop);
  if (!Number.isFinite(amount) || amount < 1 || amount > CHAT_AD_MAX_BUDGET) redirect("/admin/ads?error=budget");
  mutateDb((db) => {
    const ad = (db.chatAds ?? []).find((row) => row.id === id);
    if (!ad) return;
    const terms = chatAdTerms(ad);
    const expired = Boolean(ad.expiredAt) || terms.remaining + 1e-9 < terms.viewCost;
    creditWallet(db, ad.advertiserEmail, ad.company ?? ad.name, amount, `Admin budget for ${ad.name}`, {
      adId: ad.id,
      type: "credit",
    });
    if (expired) {
      // Restart at the current (new) rates with this amount as the new budget.
      const rates = chatAdRates(db);
      ad.viewRate = rates.viewRate;
      ad.clickRate = rates.clickRate;
      ad.cpm = rates.viewRate;
      ad.budget = amount;
      ad.spent = 0;
      ad.spentByDay = {};
      ad.viewsPurchased = rates.viewRate > 0 ? Math.floor((amount / rates.viewRate) * 1000) : 0;
      ad.viewsServed = 0;
      ad.clicks = 0;
      ad.expiredAt = null;
      ad.lowBalanceNotifiedAt = null;
      ad.active = true;
      logAdminAction(
        db,
        admin,
        "chat ad restarted",
        ad.name,
        `New rate ${money(rates.viewRate, "USD", topRate)}/1000 views + ${money(rates.clickRate, "USD", topRate)}/click · budget ${money(amount, "USD", topRate)}`,
      );
      return;
    }
    ad.budget = roundAdMoney((Number(ad.budget) || 0) + amount);
    ad.active = true;
    logAdminAction(db, admin, "chat ad budget added", ad.name, `+${money(amount, "USD", topRate)} · same locked rate`);
  });
  revalidatePath("/admin/ads");
  revalidatePath("/community");
  redirect("/admin/ads?saved=campaign");
}

export async function savePostAction(formData: FormData) {
  const admin = await assertAdmin("posts");
  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  if (!title) redirect("/admin/posts?error=title");

  // A single uploaded HTML file may carry its own <style> block (combined HTML + CSS).
  const htmlUpload = formData.get("htmlFile");
  let uploadedHtml = "";
  if (htmlUpload instanceof File && htmlUpload.size > 0 && htmlUpload.size <= 600_000) {
    uploadedHtml = await htmlUpload.text();
  }

  const statusRaw = String(formData.get("status") ?? "draft");
  const parsedStatus: PostStatus =
    statusRaw === "published" || statusRaw === "scheduled" ? statusRaw : "draft";

  mutateDb((db) => {
    const taken = db.posts.filter((p) => p.id !== id).map((p) => p.slug);
    const related = formData
      .getAll("relatedAiIds")
      .flatMap((v) => String(v).split(","))
      .map((s) => s.trim())
      .filter((s) => db.ai.some((a) => a.id === s));
    const payload = {
      title,
      slug: uniqueSlug(slugify(String(formData.get("slug") ?? "") || title), taken),
      excerpt: String(formData.get("excerpt") ?? "").trim(),
      content: String(formData.get("content") ?? ""),
      html: (uploadedHtml || String(formData.get("html") ?? "")).trim().slice(0, 600_000) || null,
      coverEmoji: String(formData.get("coverEmoji") ?? "📰").slice(0, 4) || "📰",
      coverImage: String(formData.get("coverImage") ?? "").trim(),
      type: String(formData.get("type") ?? "news") as PostType,
      status: parsedStatus,
      relatedAiIds: related,
      sponsored: formData.get("sponsored") === "on",
      featured: formData.get("featured") === "on",
      scheduledAt: String(formData.get("scheduledAt") ?? "").trim() || null,
      seoTitle: String(formData.get("seoTitle") ?? "").trim().slice(0, 70) || null,
      seoDescription: String(formData.get("seoDescription") ?? "").trim().slice(0, 170) || null,
      author: String(formData.get("author") ?? admin.name),
      updatedAt: new Date().toISOString(),
    };
    if (id) {
      const post = db.posts.find((p) => p.id === id);
      if (post) {
        Object.assign(post, payload);
        logAdminAction(db, admin, "updated", `Post: ${title}`, `Status: ${payload.status}`);
      }
    } else {
      db.posts.push({
        id: uid("post"),
        ...payload,
        createdAt: new Date().toISOString(),
      });
      logAdminAction(db, admin, "created", `Post: ${title}`, `Status: ${payload.status}`);
      if (payload.status === "published" && getSiteSettings(db).notificationsAuto) {
        pushNotification(db, {
          title: `New guide: ${title}`,
          body: payload.excerpt || "A new guide is live on GiggleNode.",
          href: `/blog/${payload.slug}`,
          kind: "post",
          auto: true,
        });
      }
    }
  });
  revalidatePath("/blog");
  revalidatePath("/");
  redirect("/admin/posts");
}

export async function deletePostAction(formData: FormData) {
  const admin = await assertAdmin("posts");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const title = db.posts.find((p) => p.id === id)?.title ?? id;
    db.posts = db.posts.filter((p) => p.id !== id);
    logAdminAction(db, admin, "deleted", `Post: ${title}`, "Post removed");
  });
  revalidatePath("/blog");
  redirect("/admin/posts");
}

export async function deleteRatingAction(formData: FormData) {
  const admin = await assertAdmin("ratings");
  const id = String(formData.get("id") ?? "");
  const backRaw = String(formData.get("back") ?? "/admin/ratings");
  const back = backRaw.startsWith("/admin/") ? backRaw : "/admin/ratings";
  mutateDb((db) => {
    const rating = db.ratings.find((r) => r.id === id);
    const target = rating ? ratingTarget(db, rating) : undefined;
    db.ratings = db.ratings.filter((r) => r.id !== id);
    logAdminAction(db, admin, "deleted", `Rating: ${target ?? id}`, `${rating?.stars ?? "?"}★ removed`);
  });
  revalidatePath(back);
  redirect(back);
}

export async function toggleRoleAction(formData: FormData) {
  const admin = await assertAdmin("users");
  // Role changes are super-admin only, same rule as the access editor on the user page.
  if (admin.role !== "admin") redirect("/admin/users?error=roles");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const u = db.users.find((x) => x.id === id);
    if (u && u.id !== admin.id) {
      u.role = u.role === "admin" ? "user" : "admin";
      logAdminAction(db, admin, "role changed", `User: ${u.email}`, `New role: ${u.role}`);
    }
  });
  revalidatePath("/admin/users");
  redirect("/admin/users");
}

export async function setSponsoredAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const ai = db.ai.find((a) => a.id === id);
    if (ai) {
      ai.sponsored = !ai.sponsored;
      logAdminAction(db, admin, ai.sponsored ? "sponsored on" : "sponsored off", `AI: ${ai.name}`, "Sponsored label updated");
    }
  });
  revalidatePath("/");
  redirect("/admin/sponsors");
}

export async function setBoostAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const boost = Number(formData.get("boost") ?? 0);
  mutateDb((db) => {
    const ai = db.ai.find((a) => a.id === id);
    if (ai) {
      ai.boost = Number.isFinite(boost) ? Math.min(1, Math.max(0, boost)) : 0;
      logAdminAction(db, admin, "boost set", `AI: ${ai.name}`, `Boost ${ai.boost.toFixed(2)}`);
    }
  });
  revalidatePath("/");
  redirect("/admin/sponsors");
}

/* --------------------------- site settings --------------------------- */

export async function saveSettingsAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  const supportEmail = String(formData.get("supportEmail") ?? "").trim().slice(0, 120);
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
    redirect("/admin/settings?error=email");
  }

  const siteName = String(formData.get("siteName") ?? "").trim().slice(0, 40) || "GiggleNode";
  const logoEmoji = String(formData.get("logoEmoji") ?? "🤖").slice(0, 4).trim() || "🤖";
  // Brand image from Site identity: an upload, a media URL or a path.
  const rawLogoImage = String(formData.get("logoImage") ?? "").trim();
  const language: "en" | "hi" = String(formData.get("language") ?? "en") === "hi" ? "hi" : "en";

  // Ad surfaces are first-party only: this switch decides whether a placement may
  // render at all, and the fill chain decides which ad wins it.
  const adSurfaces = {
    homeTop: formData.get("adSurfaceHomeTop") === "on",
    aiSidebar: formData.get("adSurfaceAiSidebar") === "on",
    blogInline: formData.get("adSurfaceBlogInline") === "on",
  };
  const intField = (key: string, fallback: number, min: number, max: number) => {
    const value = Number(formData.get(key));
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  };
  const previousSettings = getSiteSettings(readDb());
  const logoImage =
    !rawLogoImage || rawLogoImage.startsWith("data:image/") || rawLogoImage.startsWith("/") || /^https:\/\//.test(rawLogoImage)
      ? rawLogoImage
      : previousSettings.appearance.logoImage;
  let announcementHref = String(formData.get("announcementHref") ?? "").trim().slice(0, 200);
  if (announcementHref && !announcementHref.startsWith("/") && !announcementHref.startsWith("https://")) {
    announcementHref = "/";
  }

  const next = {
    announcementEnabled: formData.get("announcementEnabled") === "on",
    announcementText: String(formData.get("announcementText") ?? "").trim().slice(0, 180),
    announcementHref,
    heroTitle: String(formData.get("heroTitle") ?? "").trim().slice(0, 80) || "Find the AI that",
    heroHighlight: String(formData.get("heroHighlight") ?? "").trim().slice(0, 80) || "actually fits",
    heroSuffix: String(formData.get("heroSuffix") ?? "").trim().slice(0, 80) || "your work.",
    heroSubtitle: String(formData.get("heroSubtitle") ?? "").trim().slice(0, 400),
    allowSignups: formData.get("allowSignups") === "on",
    allowRatings: formData.get("allowRatings") === "on",
    showPromotions: formData.get("showPromotions") === "on",
    requireReviewApproval: formData.get("requireReviewApproval") === "on",
    siteName,
    logoEmoji,
    language,
    adSurfaces,
    adHouseText: previousSettings.adHouseText,
    adHouseHref: previousSettings.adHouseHref,
    supportEmail,
    community: {
      enabled: formData.get("communityEnabled") === "on",
      retentionDays: intField("communityRetentionDays", previousSettings.community.retentionDays, 1, 365),
      allowText: formData.get("communityAllowText") === "on",
      allowImages: formData.get("communityAllowImages") === "on",
      allowVoice: formData.get("communityAllowVoice") === "on",
      allowFiles: formData.get("communityAllowFiles") === "on",
      maxMessageLength: intField("communityMaxMessageLength", previousSettings.community.maxMessageLength, 40, 2000),
      maxPerHour: intField("communityMaxPerHour", previousSettings.community.maxPerHour, 1, 200),
      adsEnabled: formData.get("communityAdsEnabled") === "on",
      adEvery: intField("communityAdEvery", previousSettings.community.adEvery, 3, 50),
      houseAdText: previousSettings.community.houseAdText,
      houseAdHref: previousSettings.community.houseAdHref,
    },
  };

  mutateDb((db) => {
    const current = getSiteSettings(db);
    db.settings = {
      ...current,
      ...next,
      appearance: { ...current.appearance, logoImage },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Site settings",
      `Announcement ${next.announcementEnabled ? "on" : "off"}, signups ${next.allowSignups ? "on" : "off"}, ratings ${next.allowRatings ? "on" : "off"}, promo ${next.showPromotions ? "on" : "off"}, ad surfaces ${Object.entries(adSurfaces)
        .filter(([, on]) => on)
        .map(([key]) => key)
        .join(",") || "off"}, community ${next.community.enabled ? "on" : "off"} (${next.community.retentionDays} day retention)`.slice(0, 240),
    );
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/settings");
  redirect("/admin/settings?saved=1");
}

/**
 * SEO & analytics tags: the canonical domain, search-engine verification and the
 * tracking ids all live in the settings document, so no key ever needs a code
 * change or a redeploy.
 */
export async function saveSeoAction(formData: FormData) {
  const admin = await assertAdmin("settings");

  const siteUrlRaw = String(formData.get("siteUrl") ?? "").trim().replace(/\/+$/, "");
  if (siteUrlRaw && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(siteUrlRaw)) redirect("/admin/seo?error=siteurl");

  const gtmId = String(formData.get("gtmId") ?? "").trim().toUpperCase();
  if (gtmId && !/^GTM-[A-Z0-9]{4,12}$/.test(gtmId)) redirect("/admin/seo?error=gtm");

  const ga4Id = String(formData.get("ga4Id") ?? "").trim().toUpperCase();
  if (ga4Id && !/^(G-[A-Z0-9]{4,20}|UA-\d{4,12}-\d{1,4})$/.test(ga4Id)) redirect("/admin/seo?error=ga4");

  const metaPixelId = String(formData.get("metaPixelId") ?? "").trim();
  if (metaPixelId && !/^\d{5,25}$/.test(metaPixelId)) redirect("/admin/seo?error=pixel");

  const clarityId = String(formData.get("clarityId") ?? "").trim();
  if (clarityId && !/^[a-z0-9]{5,32}$/i.test(clarityId)) redirect("/admin/seo?error=clarity");

  const ogImageRaw = String(formData.get("ogImage") ?? "").trim().slice(0, 300);
  if (ogImageRaw && !ogImageRaw.startsWith("/") && !/^https:\/\//i.test(ogImageRaw)) {
    redirect("/admin/seo?error=image");
  }

  const handleRaw = String(formData.get("twitterHandle") ?? "").trim().replace(/^@+/, "").slice(0, 15);
  if (handleRaw && !/^[A-Za-z0-9_]+$/.test(handleRaw)) redirect("/admin/seo?error=twitter");

  const keywords = String(formData.get("keywords") ?? "")
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((word) => word.slice(0, 40));

  const previous = getSiteSettings(readDb());
  const seo = {
    ...previous.seo,
    siteUrl: siteUrlRaw || previous.seo.siteUrl,
    defaultTitle:
      String(formData.get("defaultTitle") ?? "").trim().slice(0, 120) || previous.seo.defaultTitle,
    defaultDescription: String(formData.get("defaultDescription") ?? "").trim().slice(0, 320),
    keywords: keywords.length ? keywords : previous.seo.keywords,
    ogImage: ogImageRaw || previous.seo.ogImage,
    twitterHandle: handleRaw ? `@${handleRaw}` : "",
    indexable: formData.get("indexable") === "on",
    googleVerification: String(formData.get("googleVerification") ?? "")
      .replace(/[\s"'<>]/g, "")
      .slice(0, 120),
    bingVerification: String(formData.get("bingVerification") ?? "")
      .replace(/[\s"'<>]/g, "")
      .slice(0, 120),
    gtmId,
    ga4Id,
    metaPixelId,
    clarityId,
  };

  mutateDb((db) => {
    const current = getSiteSettings(db);
    db.settings = {
      ...current,
      seo,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "SEO & analytics",
      `Domain ${seo.siteUrl}, indexing ${seo.indexable ? "on" : "off"}, GTM ${gtmId || "off"}, GA4 ${
        ga4Id || "off"
      }, Pixel ${metaPixelId ? "on" : "off"}, Clarity ${clarityId ? "on" : "off"}`.slice(0, 240),
    );
  });
  revalidatePath("/", "layout");
  revalidatePath("/admin/seo");
  revalidatePath("/sitemap.xml");
  revalidatePath("/robots.txt");
  redirect("/admin/seo?saved=1");
}

/* ------------------------------- users ------------------------------- */

/** Admin panel: create a member account directly, without the signup mail. */
export async function createUserAction(formData: FormData) {
  const admin = await assertAdmin("users");
  const name = String(formData.get("name") ?? "").trim().slice(0, 60);
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 140);
  const password = String(formData.get("password") ?? "");
  const roleRaw = String(formData.get("role") ?? "user") as UserRole;
  const verified = formData.get("verified") === "on";

  const db = readDb();
  const roles = resolveRoles(db.roles);
  const role = roles.some((row) => row.id === roleRaw) ? roleRaw : "user";
  // Only a full admin may hand out staff roles (same rule as setUserAccessAction).
  if (admin.role !== "admin" && role !== "user") redirect("/admin/users?error=roleguard");
  if (name.length < 2) redirect("/admin/users?error=name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) redirect("/admin/users?error=email");
  if (db.users.some((u) => u.email.toLowerCase() === email)) redirect("/admin/users?error=exists");
  if (password.length < 8) redirect("/admin/users?error=password");

  const passwordHash = await hashPassword(password);
  const created: User = {
    id: uid("u"),
    name,
    email,
    avatar: name.slice(0, 1).toUpperCase(),
    role,
    createdAt: new Date().toISOString(),
    passwordHash,
    emailVerified: verified,
  };

  mutateDb((d) => {
    if (d.users.some((u) => u.email.toLowerCase() === email)) return;
    d.users.push({ ...created });
    logAdminAction(
      d,
      admin,
      "created user",
      `User: ${email}`,
      `${name} · role ${role}${verified ? " · email verified" : " · email not verified"}`,
    );
  });
  await flushPendingWrites();
  revalidatePath("/admin/users");
  redirect(`/admin/users?saved=user&email=${encodeURIComponent(email)}`);
}

export async function toggleBanAction(formData: FormData) {
  const admin = await assertAdmin("users");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const user = db.users.find((u) => u.id === id);
    if (!user || user.id === admin.id) return;
    user.banned = !user.banned;
    logAdminAction(db, admin, user.banned ? "banned" : "unbanned", `User: ${user.email}`, user.name);
  });
  revalidatePath("/admin/users");
  redirect("/admin/users");
}

export async function deleteUserAction(formData: FormData) {
  const admin = await assertAdmin("users");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const user = db.users.find((u) => u.id === id);
    if (!user || user.id === admin.id) return;
    db.users = db.users.filter((u) => u.id !== id);
    db.ratings = db.ratings.filter((r) => r.userId !== id);
    db.bookmarks = db.bookmarks.filter((b) => b.userId !== id);
    db.follows = db.follows.filter((f) => f.userId !== id);
    db.communityMessages = (db.communityMessages ?? []).filter((message) => message.userId !== id);
    // A removed account must not keep showing up as a community member or stay banned.
    db.communityMembers = (db.communityMembers ?? []).filter((member) => member.userId !== id);
    db.communityBans = (db.communityBans ?? []).filter((ban) => ban.userId !== id);
    logAdminAction(db, admin, "deleted", `User: ${user.email}`, `${user.name} and their activity removed`);
  });
  revalidatePath("/admin/users");
  redirect("/admin/users");
}

export async function saveUserProfileAction(formData: FormData) {
  const admin = await assertAdmin("users");
  const id = String(formData.get("id") ?? "");
  const db = readDb();
  const target = db.users.find((u) => u.id === id);
  if (!target) redirect("/admin/users");

  const name = String(formData.get("name") ?? "").trim().slice(0, 60);
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 140);
  const avatar = String(formData.get("avatar") ?? "").trim().slice(0, 4);
  const roleRaw = String(formData.get("role") ?? "user") as UserRole;
  const role = resolveRoles(db.roles).some((row) => row.id === roleRaw) ? roleRaw : "user";
  const newPassword = String(formData.get("newPassword") ?? "");

  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    redirect(`/admin/users/${id}?error=fields`);
  }
  if (db.users.some((u) => u.id !== id && u.email.toLowerCase() === email)) {
    redirect(`/admin/users/${id}?error=email`);
  }
  if (newPassword && newPassword.length < 8) redirect(`/admin/users/${id}?error=password`);

  const passwordHash = newPassword ? await hashPassword(newPassword) : null;
  const self = id === admin.id;
  const canManageAccess = admin.role === "admin";

  mutateDb((d) => {
    const user = d.users.find((u) => u.id === id);
    if (!user) return;
    user.name = name;
    user.email = email;
    user.avatar = avatar || name.charAt(0).toUpperCase();
    if (!self && canManageAccess) {
      user.role = role;
      user.verified = formData.get("verified") === "on";
      user.banned = formData.get("banned") === "on";
    }
    if (passwordHash) {
      user.passwordHash = passwordHash;
      delete user.resetTokenHash;
      delete user.resetTokenExpiresAt;
    }
    logAdminAction(
      d,
      admin,
      "user updated",
      `User: ${email}`,
      `${name}${self ? " · self" : ` · ${role}${user.banned ? " · banned" : ""}`}${passwordHash ? " · password reset" : ""}`,
    );
  });

  revalidatePath("/admin/users");
  revalidatePath(`/admin/users/${id}`);
  revalidatePath("/profile");
  redirect(`/admin/users/${id}?saved=1`);
}

export async function deleteUserRatingsAction(formData: FormData) {
  const admin = await assertAdmin("users");
  const id = String(formData.get("id") ?? "");
  let removed = 0;
  mutateDb((db) => {
    const user = db.users.find((u) => u.id === id);
    if (!user) return;
    const before = db.ratings.length;
    db.ratings = db.ratings.filter((r) => r.userId !== id);
    removed = before - db.ratings.length;
    logAdminAction(db, admin, "ratings cleared", `User: ${user.email}`, `${removed} ratings removed`);
  });
  revalidatePath(`/admin/users/${id}`);
  revalidatePath("/admin/ratings");
  revalidatePath("/");
  redirect(`/admin/users/${id}?removed=${removed}`);
}

/* ------------------------------ ratings ------------------------------ */
export async function updateRatingAction(formData: FormData) {
  const admin = await assertAdmin("ratings");
  const id = String(formData.get("id") ?? "");
  const stars = Number(formData.get("stars"));
  const review = String(formData.get("review") ?? "").trim().slice(0, 600);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) redirect("/admin/ratings?error=stars");

  mutateDb((db) => {
    const rating = db.ratings.find((r) => r.id === id);
    if (!rating) return;
    rating.stars = stars;
    rating.review = review || null;
    rating.updatedAt = new Date().toISOString();
    logAdminAction(
      db,
      admin,
      "edited rating",
      `Rating: ${ratingTarget(db, rating)}`,
      `${stars}★${review ? " with review" : ""}`,
    );
  });
  revalidatePath("/admin/ratings");
  revalidatePath("/");
  redirect("/admin/ratings");
}

/* ------------------------------- posts ------------------------------- */

export async function setPostStatusAction(formData: FormData) {
  const admin = await assertAdmin("posts");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "draft") as PostStatus;
  mutateDb((db) => {
    const post = db.posts.find((p) => p.id === id);
    if (!post) return;
    post.status = status === "published" ? "published" : "draft";
    post.updatedAt = new Date().toISOString();
    logAdminAction(db, admin, post.status === "published" ? "published" : "unpublished", `Post: ${post.title}`, post.slug);
    if (post.status === "published" && getSiteSettings(db).notificationsAuto) {
      pushNotification(db, {
        title: `New guide: ${post.title}`,
        body: post.excerpt || "A new guide is live on GiggleNode.",
        href: `/blog/${post.slug}`,
        kind: "post",
        auto: true,
      });
    }
  });
  revalidatePath("/blog");
  revalidatePath("/");
  redirect("/admin/posts");
}

export async function toggleAppVisibilityAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const slug = String(formData.get("slug") ?? "");
  const app = allApps(readDb().customApps).find((entry) => entry.slug === slug);
  if (!app) redirect("/admin/apps");

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const hidden = new Set(settings.hiddenAppSlugs ?? []);
    if (hidden.has(slug)) hidden.delete(slug);
    else hidden.add(slug);
    db.settings = {
      ...settings,
      hiddenAppSlugs: [...hidden],
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      hidden.has(slug) ? "hid app" : "showed app",
      `${app.kind === "mobile" ? "Mobile" : "PC"}: ${app.name}`,
      hidden.has(slug) ? "Removed from public showcase" : "Restored to public showcase",
    );
  });
  revalidatePath("/");
  revalidatePath("/admin/apps");
  redirect("/admin/apps");
}

/** Adds or edits an app / desktop software entry, including its affiliate link. */
export async function saveAppAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const original = String(formData.get("originalSlug") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const rawSlug = String(formData.get("slug") ?? "").trim();
  const kind: "mobile" | "desktop" = String(formData.get("kind") ?? "mobile") === "desktop" ? "desktop" : "mobile";
  const group = String(formData.get("group") ?? "").trim();
  const priceRaw = String(formData.get("priceType") ?? "freemium");
  const price: PriceType = priceRaw === "free" || priceRaw === "paid" ? priceRaw : "freemium";
  const website = normalizeUrl(String(formData.get("website") ?? ""));
  const affiliateUrl = normalizeUrl(String(formData.get("affiliateUrl") ?? ""));
  const note = String(formData.get("note") ?? "").trim().slice(0, 140);
  const platforms = String(formData.get("platforms") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 8);
  // The icon may now be an uploaded image / SVG (LogoField), not only an emoji.
  const emoji = normalizeAiLogo(String(formData.get("emoji") ?? ""));
  const colorRaw = String(formData.get("color") ?? "").trim();
  const aiSlugRaw = String(formData.get("aiSlug") ?? "").trim();

  if (name.length < 2) redirect("/admin/apps/new?error=name");
  if (!website) redirect("/admin/apps/new?error=website");

  let savedSlug = "";
  let problem = "";

  mutateDb((db) => {
    if (APP_ENTRIES.some((entry) => entry.slug === original)) {
      problem = "builtin";
      return;
    }
    if (!Array.isArray(db.customApps)) db.customApps = [];
    const groups = kind === "mobile" ? MOBILE_GROUPS : DESKTOP_GROUPS;
    const safeGroup = groups.some((row) => row.key === group) ? group : groups[0].key;
    const meta = appGroupMeta(safeGroup);
    const base = slugify(rawSlug || name) || "app";
    const taken = [
      ...APP_ENTRIES.map((entry) => entry.slug),
      ...db.customApps.filter((entry) => entry.slug !== original).map((entry) => entry.slug),
    ];
    const slug = uniqueSlug(base, taken);
    const payload: AppEntry = {
      name,
      slug,
      group: safeGroup,
      price,
      website,
      note,
      aiSlug: db.ai.some((ai) => ai.slug === aiSlugRaw) ? aiSlugRaw : undefined,
      platforms: platforms.length ? platforms : kind === "mobile" ? ["iOS", "Android"] : ["Windows", "macOS"],
      kind,
      color: /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw : meta.color,
      emoji: emoji || meta.emoji,
      affiliateUrl: affiliateUrl || undefined,
    };
    const index = db.customApps.findIndex((entry) => entry.slug === original);
    if (index >= 0) db.customApps[index] = { ...db.customApps[index], ...payload };
    else db.customApps.push(payload);
    if (original && original !== slug && db.appPricing?.[original]) {
      db.appPricing[slug] = db.appPricing[original];
      delete db.appPricing[original];
    }
    savedSlug = slug;
    logAdminAction(
      db,
      admin,
      index >= 0 ? "updated app" : "added app",
      `${kind === "mobile" ? "Mobile" : "PC"}: ${name}`,
      `${safeGroup}${affiliateUrl ? " · affiliate link" : ""}`,
    );
  });

  if (problem) redirect(`/admin/apps/new?error=${problem}${original ? `&slug=${original}` : ""}`);
  revalidatePath("/");
  revalidatePath("/admin/apps");
  revalidatePath("/sponsor");
  redirect(`/admin/apps?added=${savedSlug}`);
}

export async function saveAppPricingAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const slug = String(formData.get("slug") ?? "");
  const app = allApps(readDb().customApps).find((entry) => entry.slug === slug);
  if (!app) redirect("/admin/apps");

  const plans = readPlans(formData);
  const apiFrom = String(formData.get("apiFrom") ?? "").trim().slice(0, 90);
  const apiNote = String(formData.get("apiNote") ?? "").trim().slice(0, 180);

  mutateDb((db) => {
    if (!db.appPricing) db.appPricing = {};
    db.appPricing[slug] = { plans, apiFrom, apiNote };
    logAdminAction(
      db,
      admin,
      "app pricing updated",
      `${app.kind === "mobile" ? "Mobile" : "PC"}: ${app.name}`,
      `${plans.length} plans${apiFrom ? ` · ${apiFrom}` : ""}`,
    );
  });

  revalidatePath("/");
  revalidatePath("/admin/apps");
  revalidatePath(`/admin/apps/${slug}`);
  redirect(`/admin/apps/${slug}?saved=1`);
}

export async function duplicatePostAction(formData: FormData) {
  const admin = await assertAdmin("posts");
  const id = String(formData.get("id") ?? "");
  const newId = uid("post");
  let created = false;
  mutateDb((db) => {
    const post = db.posts.find((p) => p.id === id);
    if (!post) return;
    let slug = `${post.slug}-copy`;
    let i = 2;
    while (db.posts.some((p) => p.slug === slug)) slug = `${post.slug}-copy-${i++}`;
    const now = new Date().toISOString();
    db.posts.push({
      ...post,
      id: newId,
      title: `${post.title} (Copy)`,
      slug,
      status: "draft",
      createdAt: now,
      updatedAt: now,
    });
    logAdminAction(db, admin, "duplicated", `Post: ${post.title}`, `New draft ${slug}`);
    created = true;
  });
  revalidatePath("/admin/posts");
  redirect(created ? `/admin/posts/${newId}` : "/admin/posts");
}

/* ------------------------- visibility & featured ------------------------- */

function adminBack(formData: FormData, fallback: string) {
  const raw = String(formData.get("back") ?? "");
  return raw.startsWith("/admin") ? raw : fallback;
}

export async function toggleAiFlagAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const flag = String(formData.get("flag") ?? "");
  const back = adminBack(formData, "/admin/ai");

  mutateDb((db) => {
    const ai = db.ai.find((a) => a.id === id);
    if (!ai) return;
    if (flag === "hidden") {
      ai.hidden = !ai.hidden;
      logAdminAction(
        db,
        admin,
        ai.hidden ? "hid AI" : "restored AI",
        `AI: ${ai.name}`,
        ai.hidden ? "Removed from public site, ratings kept" : "Visible on the public site again",
      );
    } else if (flag === "featured") {
      ai.featured = !ai.featured;
      logAdminAction(db, admin, ai.featured ? "featured" : "unfeatured", `AI: ${ai.name}`, "Homepage feature flag");
    }
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/ai");
  redirect(back);
}

/* ---------------------------- sponsorships ---------------------------- */

export async function saveSponsorshipAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const dealRate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const rawDeal = Number(formData.get("sponsorAmount") ?? 0);
  const dealUsd = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
  const amount = dealUsd && Number.isFinite(rawDeal) ? inrFromUsd(rawDeal, dealRate) : rawDeal;
  const days = Number(formData.get("sponsorDays") ?? 0);
  const affiliateRaw = String(formData.get("affiliateUrl") ?? "").trim();
  const sponsored = formData.get("sponsored") === "on";
  const clearEnd = formData.get("clearEnd") === "on";

  mutateDb((db) => {
    const ai = db.ai.find((a) => a.id === id);
    if (!ai) return;
    ai.sponsored = sponsored;
    ai.sponsorAmount = Number.isFinite(amount) && amount > 0 ? amount : null;
    ai.affiliateUrl = affiliateRaw && /^https?:\/\//.test(affiliateRaw) ? affiliateRaw : null;
    if (clearEnd) {
      ai.sponsorUntil = null;
    } else if (Number.isFinite(days) && days > 0) {
      ai.sponsorUntil = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    }
    logAdminAction(
      db,
      admin,
      sponsored ? "sponsorship on" : "sponsorship off",
      `AI: ${ai.name}`,
      `${ai.sponsorAmount ? money(ai.sponsorAmount, "USD", dealRate) : "no amount"}${ai.sponsorUntil ? ` until ${ai.sponsorUntil}` : ""}${ai.affiliateUrl ? " · affiliate set" : ""}`,
    );
  });
  revalidatePath("/");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=1");
}

/* --------------------------- sponsored slots --------------------------- */

const SPONSOR_SLOT_KEY_SET = new Set<string>(SPONSOR_SLOT_KEYS);

/** Reads the combined `ai:<id>` / `app:<slug>` target posted by the admin form. */
function sponsoredTarget(db: DB, raw: string) {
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

/** A placement can only point at a list that matches its target type. */
function sponsoredListKey(db: DB, targetType: "ai" | "app", raw: string): string {
  if (targetType === "app") return raw === "mobile" || raw === "desktop" ? raw : "";
  if (raw === "all" || raw === "trending") return raw;
  return getCategories(db).some((category) => category.slug === raw) ? raw : "";
}

/** The trending card and the list slots cannot be mixed. */
function invalidSponsorSlot(targetType: "ai" | "app", listKey: string, slot: string): boolean {
  if (targetType === "app" && (slot === "top3" || slot === "trending")) return true;
  if (listKey === "trending") return slot !== "trending";
  return slot === "trending";
}

function sponsorAmount(formData: FormData): number {
  const value = Number(formData.get("amount") ?? 0);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(100000000, Math.round(value));
}

function sponsorUntil(formData: FormData): string | null {
  const days = Number(formData.get("days") ?? 0);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(Date.now() + Math.min(3650, Math.round(days)) * 86400000).toISOString().slice(0, 10);
}

export async function saveSponsorPricesAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  mutateDb((db) => {
    const rate = inrPerUsd(getSiteSettings(db).appearance);
    const usdInput = String(formData.get("currency") ?? "USD").toUpperCase() !== "INR";
    const toInr = (value: number) => (usdInput ? inrFromUsd(value, rate) : Math.round(value));
    const prices: Partial<Record<SponsorSlotKey, number>> = {};
    for (const key of SPONSOR_SLOT_KEYS) {
      const value = Number(formData.get(`price_${key}`) ?? 0);
      prices[key] = Number.isFinite(value) && value > 0 ? Math.min(100000000, toInr(value)) : 0;
    }
    db.sponsorPrices = prices;

    // Per-category top-3 prices: an empty or invalid field falls back to the
    // shared top-3 price, so every category always shows a real number.
    const previous = db.sponsorCategoryPrices ?? {};
    const categoryPrices: Record<string, number> = {};
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("cat_")) continue;
      const slug = key.slice("cat_".length);
      const amount = Number(value);
      categoryPrices[slug] =
        Number.isFinite(amount) && amount > 0 ? Math.min(100000000, toInr(amount)) : (previous[slug] ?? prices.top3);
    }
    db.sponsorCategoryPrices = categoryPrices;

    logAdminAction(
      db,
      admin,
      "sponsor rates",
      "Sponsored slots",
      `${SPONSOR_SLOTS.map((slot) => `${slot.short}: ${money(prices[slot.key] ?? 0, "USD", rate)}`).join(" · ")} · ${Object.keys(categoryPrices).length} category prices`,
    );
  });
  revalidatePath("/admin/sponsors");
  revalidatePath("/sponsor");
  redirect("/admin/sponsors?saved=rates");
}

export async function addSponsorPlacementAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const slot = String(formData.get("slot") ?? "") as SponsorSlotKey;
  const placementRate = inrPerUsd(getSiteSettings(readDb()).appearance);
  const rawPlacementAmount = sponsorAmount(formData);
  const amount = String(formData.get("currency") ?? "USD").toUpperCase() === "USD" ? inrFromUsd(rawPlacementAmount, placementRate) : rawPlacementAmount;
  const device = sponsorDevice(formData);
  const startsAt = sponsorStartDay(formData.get("startsAt"));
  const days = Math.max(1, Math.min(SPONSOR_MAX_DAYS, Math.round(Number(formData.get("days") ?? 30) || 30)));
  const until = bookingEndDate(startsAt, days);
  const note = String(formData.get("note") ?? "").trim().slice(0, 200);
  let problem = "";

  mutateDb((db) => {
    if (!SPONSOR_SLOT_KEY_SET.has(slot)) {
      problem = "slot";
      return;
    }
    const target = sponsoredTarget(db, String(formData.get("target") ?? ""));
    if (!target) {
      problem = "target";
      return;
    }
    const listKey = sponsoredListKey(db, target.targetType, String(formData.get("listKey") ?? ""));
    if (!listKey) {
      problem = "list";
      return;
    }
    if (invalidSponsorSlot(target.targetType, listKey, slot)) {
      problem = "slot";
      return;
    }
    if (target.targetType === "ai" && listKey !== "all" && listKey !== "trending") {
      const ai = db.ai.find((row) => row.id === target.targetId);
      if (ai && ai.category !== listKey) {
        problem = "target";
        return;
      }
    }
    if (!Array.isArray(db.sponsorPlacements)) db.sponsorPlacements = [];
    const existing = db.sponsorPlacements.find(
      (row) =>
        row.targetType === target.targetType &&
        row.targetId === target.targetId &&
        row.listKey === listKey &&
        row.slot === slot,
    );
    // The slot is exclusive. Updating the same booking is fine; taking a slot
    // that another advertiser already paid for is not.
    if (!existing) {
      // Up to 3 bookings share one slot; reject only when every seat is taken.
      const seat = slotSeatInfo(db, target.targetType, listKey, slot, startsAt, days);
      if (seat.full) {
        problem = "slot_booked";
        return;
      }
    }
    if (existing) {
      existing.targetName = target.targetName;
      existing.targetSlug = target.targetSlug;
      existing.amount = amount;
      existing.priceLocked = existing.priceLocked ?? amount;
      existing.startsAt = startsAt;
      existing.days = days;
      existing.until = until;
      existing.device = device;
      existing.note = note;
      existing.active = true;
      logAdminAction(db, admin, "sponsor placement updated", `${target.targetName} · ${slot}`, `List ${listKey} · ${money(amount)} · ${device}`);
    } else {
      db.sponsorPlacements.unshift({
        id: uid("sp"),
        ...target,
        listKey,
        slot,
        amount,
        priceLocked: amount,
        device,
        until,
        startsAt,
        days,
        active: true,
        note,
        views: 0,
        clicks: 0,
        reportToken: uid("sprpt"),
        createdAt: new Date().toISOString(),
      });
      logAdminAction(db, admin, "sponsor placement added", `${target.targetName} · ${slot}`, `List ${listKey} · ${money(amount)} · ${device} · price locked`);
    }
  });

  if (problem) redirect(`/admin/sponsors?error=${problem}`);
  revalidatePath("/");
  revalidatePath("/category/all");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=placement");
}

export async function toggleSponsorPlacementAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
    if (!placement) return;
    placement.active = !placement.active;
    logAdminAction(
      db,
      admin,
      placement.active ? "sponsor placement on" : "sponsor placement paused",
      `${placement.targetName} · ${placement.slot}`,
      `List ${placement.listKey}`,
    );
  });
  revalidatePath("/");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=placement");
}

export async function deleteSponsorPlacementAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
    if (!placement) return;
    db.sponsorPlacements = (db.sponsorPlacements ?? []).filter((row) => row.id !== id);
    logAdminAction(db, admin, "sponsor placement removed", `${placement.targetName} · ${placement.slot}`, `List ${placement.listKey}`);
  });
  revalidatePath("/");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=placement");
}

/** Site-wide kill switch: hides every paid list row and sponsored chat card. */
export async function setSponsorsEnabledAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const enabled = formData.get("enabled") === "on";
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      sponsorsEnabled: enabled,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      enabled ? "sponsors enabled" : "sponsors paused",
      "Sponsor system",
      enabled
        ? "Every live placement, chat campaign and the paid AI picks shelf can render again"
        : "One-click pause: all paid ads, chat campaigns and the paid AI picks shelf are hidden; bookings, counters, wallets and reports stay intact",
    );
  });
  revalidatePath("/");
  revalidatePath("/community");
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/ads");
  // The same switch is shown on both admin pages; return to the one that sent it.
  const back = String(formData.get("back") ?? "") === "ads" ? "/admin/ads" : "/admin/sponsors";
  redirect(`${back}?saved=master`);
}

/**
 * Pause or resume new self-serve list bookings. This never touches live rows:
 * an already booked placement keeps serving until its last day, and chat
 * campaigns stay on sale either way.
 */
export async function setSlotBookingOpenAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const open = formData.get("open") === "on";
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      slotBookingOpen: open,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      open ? "slot bookings opened" : "slot bookings paused",
      "Sponsor bookings",
      open
        ? "New list placements can be booked again"
        : "New list placements paused · live rows keep serving · chat campaigns stay open",
    );
  });
  revalidatePath("/sponsor");
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/ads");
  // The switch is shown on both admin pages; return to the one that sent it.
  const back = String(formData.get("back") ?? "") === "ads" ? "/admin/ads" : "/admin/sponsors";
  redirect(`${back}?saved=bookings`);
}

/** Pause or resume every list placement in one click. */
export async function toggleAllSponsorPlacementsAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const pause = String(formData.get("state") ?? "" ) === "pause";
  let changed = 0;
  mutateDb((db) => {
    for (const placement of db.sponsorPlacements ?? []) {
      if (placement.active === pause) {
        placement.active = !pause;
        changed += 1;
      }
    }
    logAdminAction(
      db,
      admin,
      pause ? "all sponsor placements paused" : "all sponsor placements resumed",
      "Bulk placement control",
      `${changed} placement${changed === 1 ? "" : "s"} changed`,
    );
  });
  revalidatePath("/");
  revalidatePath("/category/all");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=bulk");
}

/** Extends one booking (default 30 days from today or the current end date). */
export async function renewSponsorPlacementAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const days = Math.min(3650, Math.max(1, Math.round(Number(formData.get("days") ?? 30) || 30)));
  const amountInput = Number(formData.get("amount"));
  mutateDb((db) => {
    const placement = (db.sponsorPlacements ?? []).find((row) => row.id === id);
    if (!placement) return;
    const currentEnd = placement.until ? new Date(`${placement.until}T23:59:59`).getTime() : 0;
    const from = Math.max(Date.now(), Number.isFinite(currentEnd) ? currentEnd : 0);
    placement.until = new Date(from + days * 86400000).toISOString().slice(0, 10);
    placement.active = true;
    if (Number.isFinite(amountInput) && amountInput > 0) placement.amount = Math.min(100000000, Math.round(amountInput));
    logAdminAction(
      db,
      admin,
      "sponsor placement renewed",
      `${placement.targetName} · ${placement.slot}`,
      `+${days} days → till ${placement.until} · ${money(placement.amount)}`,
    );
  });
  revalidatePath("/");
  revalidatePath("/admin/sponsors");
  redirect("/admin/sponsors?saved=placement");
}

/**
 * Public self-serve booking from /sponsor. The advertiser sets the product, the
 * listing, the position, the creative and the dates; this action only validates
 * them, re-quotes the price from the admin-set rates and opens the payment.
 * Online money books itself; a manual transfer waits for admin approval.
 */
export async function submitSponsorRequestAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const kind: "placement" | "chat" = String(formData.get("kind") ?? "placement") === "chat" ? "chat" : "placement";
  const company = String(formData.get("company") ?? "").trim().slice(0, 90);
  const contactName = String(formData.get("contactName") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const website = normalizeUrl(String(formData.get("website") ?? ""));
  const message = String(formData.get("message") ?? "").trim().slice(0, 1200);
  const startsAt = sponsorStartDay(formData.get("startsAt"));
  const headline = String(formData.get("headline") ?? "").trim().slice(0, 80);
  const body = String(formData.get("body") ?? "").trim().slice(0, 160);
  const ctaLabel = String(formData.get("ctaLabel") ?? "").trim().slice(0, 24) || "Learn more";
  const rawUrl = String(formData.get("url") ?? "").trim();
  const device = sponsorDevice(formData);
  const inputCurrency = String(formData.get("currency") ?? "USD").toUpperCase();
  const requestedMonths = Math.round(Number(formData.get("months") ?? 1));
  const requestedDays = Math.round(Number(formData.get("days") ?? 0));

  if (company.length < 2) return { ok: false, error: "Please enter your company or product name." };
  if (contactName.length < 2) return { ok: false, error: "Please enter a contact name." };
  if (!isEmail(email)) return { ok: false, error: "Please enter a valid email address." };
  if (kind === "chat") {
    if (headline.length < 4) return { ok: false, error: "Write a chat headline of at least 4 characters." };
    if (body.length < 4) return { ok: false, error: "Write a one-line description of at least 4 characters." };
    if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
      return { ok: false, error: "The destination URL must start with http:// or https://." };
    }
  } else if (message.length < 15) {
    return { ok: false, error: "Please tell us a little about the campaign (at least 15 characters)." };
  }

  // Another instance may have just saved a price or a booking; read the latest document.
  const db = await refreshDb(2000);
  const bookingSettings = getSiteSettings(db);
  const formRate = inrPerUsd(bookingSettings.appearance);
  const toBudgetInr = (value: FormDataEntryValue | null) => {
    const raw = Math.max(0, Number(value ?? 0));
    if (!Number.isFinite(raw)) return 0;
    return inputCurrency === "USD" ? inrFromUsd(raw, formRate) : Math.round(raw);
  };
  const budget = toBudgetInr(formData.get("budget"));
  const dailyCap = toBudgetInr(formData.get("dailyCap"));
  if (kind === "placement" && !bookingSettings.slotBookingOpen) {
    return {
      ok: false,
      error:
        "New list placements are paused right now. Live placements keep running. Chat campaigns have their own switch — pick Community chat if chat booking is open.",
    };
  }
  if (kind === "chat" && !bookingSettings.chatAdsBookingOpen) {
    return {
      ok: false,
      error: "New chat campaigns are paused right now. Live campaigns keep running at their locked rates. List placements have their own switch.",
    };
  }
  const target = sponsoredTarget(db, String(formData.get("target") ?? ""));
  if (!target) return { ok: false, error: "Please choose the AI, app or software you want to promote." };

  let listKey = "chat";
  let slot: SponsorSlotKey = "list5";
  let days = sponsorTerm(requestedMonths).days;
  let price = 0;
  let viewRate = 0;
  let clickRate = 0;
  let viewsPurchased = 0;
  let until: string | null = null;

  if (kind === "placement") {
    const rawSlot = String(formData.get("slot") ?? "") as SponsorSlotKey;
    if (!SPONSOR_SLOT_KEY_SET.has(rawSlot)) return { ok: false, error: "Please choose where you want to appear." };
    slot = rawSlot;
    listKey = sponsoredListKey(db, target.targetType, String(formData.get("listKey") ?? ""));
    if (!listKey) return { ok: false, error: "Please choose where the sponsored row should appear." };
    if (invalidSponsorSlot(target.targetType, listKey, slot)) {
      return { ok: false, error: "That position does not belong to this list. Pick the trending card for trending, or a list position elsewhere." };
    }
    if (target.targetType === "ai" && listKey !== "all" && listKey !== "trending") {
      const ai = db.ai.find((row) => row.id === target.targetId);
      if (ai && ai.category !== listKey) {
        return {
          ok: false,
          error: "That tool is not in this category's ranking. Choose its own category or the all-AI leaderboard.",
        };
      }
    }
    const term = sponsorTermQuote(sponsorQuote(db, slot, listKey), requestedMonths);
    days = term.days;
    // A slot holds up to 3 bookings at once. Sell only when a seat is free.
    const seat = slotSeatInfo(db, target.targetType, listKey, slot, startsAt, days);
    if (seat.full) {
      const conflict = slotConflicts(db, target.targetType, listKey, slot, startsAt, days);
      const busyUntil = conflict.map((row) => row.until).filter((value): value is string => Boolean(value)).sort().pop();
      const free = firstFreeSlot(db, target.targetType, listKey, startsAt, days, slot);
      return {
        ok: false,
        error: `This position is full right now (${seat.capacity}/${seat.capacity} seats booked${busyUntil ? `, last until ${busyUntil}` : ""}). ${
          free ? `The next free position in this list is ${slotMeta(free)?.short ?? free}.` : "Try another list."
        }`,
      };
    }
    price = term.payable;
    until = bookingEndDate(startsAt, days);
  } else {
    const rates = chatAdRates(db);
    if (rates.viewRate <= 0) return { ok: false, error: "Chat campaign pricing is not set yet. Please contact us." };
    if (!Number.isFinite(budget) || budget < rates.minBudget || budget > CHAT_AD_MAX_BUDGET) {
      return {
        ok: false,
        error: `Budget must be at least ${money(rates.minBudget, "USD", formRate)} and at most ${money(CHAT_AD_MAX_BUDGET, "USD", formRate)}.`,
      };
    }
    if (!Number.isFinite(dailyCap) || dailyCap < 0 || dailyCap > 100000000) {
      return { ok: false, error: "Daily cap must be 0 (off) or a valid USD amount." };
    }
    // Rates are locked into this request: later rate changes only touch new bookings.
    viewRate = rates.viewRate;
    clickRate = rates.clickRate;
    viewsPurchased = viewRate > 0 ? Math.floor((budget / viewRate) * 1000) : 0;
    days = requestedDays > 0 ? Math.min(SPONSOR_MAX_DAYS, requestedDays) : 0;
    until = days > 0 ? bookingEndDate(startsAt, days) : null;
    price = budget;
  }

  if (price <= 0) return { ok: false, error: "That booking has no payable price yet. Please contact us." };

  const quoteSettings = getSiteSettings(db);
  const quoteRate = inrPerUsd(quoteSettings.appearance);
  const country = await requestCountry();
  const wantedCurrency = String(formData.get("currency") ?? "");
  const quoteCurrency = displayCurrency(country, wantedCurrency);
  const online = onlinePaymentsEnabled(quoteSettings.payments);
  const existingRows = db.sponsorRequests ?? [];
  const duplicate = existingRows.find(
    (row) =>
      row.status === "pending" &&
      row.email.toLowerCase() === email.toLowerCase() &&
      row.targetId === target.targetId &&
      (row.kind ?? "placement") === kind &&
      (kind === "chat"
        ? Math.round(row.budget ?? row.price ?? 0) === budget && (row.topUpAdId ?? "") === ""
        : row.slot === slot && row.listKey === listKey && Math.round(row.days ?? 30) === days),
  );
  if (duplicate) {
    const openPayment = (db.payments ?? []).find(
      (payment) => payment.sponsorRequestId === duplicate.id && payment.status !== "paid",
    );
    return {
      ok: true,
      message: "This booking is already saved. Use the links below to pay or to change the selection.",
      payUrl: openPayment ? `/checkout/${openPayment.id}` : undefined,
      manageUrl: duplicate.manageToken ? sponsorManagePath(duplicate.manageToken) : undefined,
    };
  }

  const paymentId = uid("pay");
  const manageToken = uid("sprmg");
  let createdPaymentId: string | null = null;

  mutateDb((draft) => {
    if (!Array.isArray(draft.sponsorRequests)) draft.sponsorRequests = [];
    const request = {
      id: uid("spr"),
      company,
      contactName,
      email,
      website,
      ...target,
      listKey,
      slot,
      price,
      message,
      status: "pending" as const,
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
      paymentStatus: "unpaid" as const,
      kind,
      manageToken,
      startsAt,
      days,
      until,
      device,
      ...(kind === "chat"
        ? { headline, body, ctaLabel, url: rawUrl, viewsPurchased, cpm: viewRate, viewRate, clickRate, budget, dailyCap, weight: 1 }
        : {}),
    };
    draft.sponsorRequests.unshift(request);
    // Every booking gets a payable order, so the advertiser always has a checkout
    // page with its reference — Razorpay when the admin enabled it, manual details
    // otherwise. A manual order waits for the admin approval after the transfer.
    const payment = openPaymentForRequest(draft, request, {
      id: paymentId,
      site: getSiteSettings(draft).siteName,
      country,
      // Manual transfers are no longer offered; a booking always targets an online gateway.
      provider: online ? "razorpay" : "cashfree",
    });
    createdPaymentId = payment?.id ?? null;
    pushNotification(draft, {
      title: `New self-serve booking: ${company}`,
      body:
        kind === "chat"
          ? `${contactName} booked ${money(budget, "USD", quoteRate)} chat budget for ${target.targetName} at ${money(viewRate, "USD", quoteRate)}/1000 views + ${money(clickRate, "USD", quoteRate)}/click.`
          : `${contactName} booked ${target.targetName} at ${slotMeta(slot)?.short ?? slot} (${device}) for ${days} days — ${money(price, quoteCurrency, quoteRate)}.`,
      href: online ? "/admin/payments" : "/admin/sponsors",
      kind: "system",
      audience: "staff",
    });
  });
  // The checkout and manage links are opened immediately, so the order must be durable first.
  await flushPendingWrites();
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/payments");
  revalidatePath("/admin/ads");
  const quoted = money(price, quoteCurrency, quoteRate);
  return {
    ok: true,
    message: online
      ? `${kind === "chat" ? "Chat campaign" : "Placement"} saved. Quoted price: ${quoted}. Pay online and it goes live automatically the moment the payment gateway confirms the payment — no admin step. Prices are in USD; your card issuer converts at its live rate.`
      : `${kind === "chat" ? "Chat campaign" : "Placement"} saved. Quoted price: ${quoted}. Open the checkout page for payment details. Once the payment is confirmed, an admin approves the booking and it goes live.`,
    payUrl: createdPaymentId ? `/checkout/${createdPaymentId}` : undefined,
    manageUrl: sponsorManagePath(manageToken),
  };
}

/**
 * The advertiser's own edit, reached through the private manage token. Used to
 * correct a wrong tool, list or position before the booking starts, and to edit
 * the chat creative. The price is re-quoted server-side; an unpaid order is
 * updated, a paid booking keeps its amount and is only re-scheduled.
 */
export async function updateSponsorBookingAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "").trim();
  const back = sponsorManagePath(token);
  await refreshDb(0);
  const current = (readDb().sponsorRequests ?? []).find((row) => row.manageToken === token);
  if (!current) redirect("/sponsor?error=manage");
  const request = current!;
  const db = readDb();
  const kind = request.kind === "chat" ? "chat" : "placement";
  const placement = request.placementId
    ? (db.sponsorPlacements ?? []).find((row) => row.id === request.placementId)
    : undefined;
  const chatAd = request.chatAdId ? (db.chatAds ?? []).find((row) => row.id === request.chatAdId) : undefined;
  if (request.status === "rejected") redirect(`${back}?error=rejected`);
  // A running campaign can still be corrected (wrong tool, position or creative);
  // only a finished / expired one is closed. The price is frozen once paid.
  const chatTerms = chatAd ? chatAdTerms(chatAd) : null;
  if (
    (chatAd && (chatAd.expiredAt || chatTerms!.remaining + 1e-9 < chatTerms!.viewCost)) ||
    (placement && sponsorEnded(placement.until))
  ) {
    redirect(`${back}?error=live`);
  }

  const target = sponsoredTarget(db, String(formData.get("target") ?? ""));
  if (!target) redirect(`${back}?error=target`);
  const startsAt = sponsorStartDay(formData.get("startsAt"));
  const paid = request.paymentStatus === "paid";
  const device = sponsorDevice(formData);
  let budget = Math.max(0, Math.round(request.budget ?? request.price ?? 0));
  let price = request.price;
  let listKey = request.listKey;
  let slot = request.slot;
  let days = Math.max(1, Math.round(request.days ?? 30));
  let until = request.until ?? null;
  let viewsPurchased = Math.max(CHAT_AD_MIN_VIEWS, Math.round(request.viewsPurchased ?? 0));
  const cpm = Math.max(0, Math.round(request.cpm ?? chatAdCpm(db)));
  let headline = request.headline ?? "";
  let body = request.body ?? "";
  let ctaLabel = request.ctaLabel ?? "Learn more";
  let url = request.url ?? "";

  if (kind === "placement") {
    const rawSlot = String(formData.get("slot") ?? "") as SponsorSlotKey;
    if (!SPONSOR_SLOT_KEY_SET.has(rawSlot)) redirect(`${back}?error=slot`);
    slot = rawSlot;
    listKey = sponsoredListKey(db, target!.targetType, String(formData.get("listKey") ?? ""));
    if (!listKey) redirect(`${back}?error=list`);
    if (invalidSponsorSlot(target!.targetType, listKey, slot)) redirect(`${back}?error=slot`);
    if (target!.targetType === "ai" && listKey !== "all" && listKey !== "trending") {
      const ai = db.ai.find((row) => row.id === target!.targetId);
      if (ai && ai.category !== listKey) redirect(`${back}?error=category`);
    }
    if (!paid) {
      const requestedMonths = Math.round(Number(formData.get("months") ?? 0));
      const currentMonths = days === 365 ? 12 : days === 180 ? 6 : days === 90 ? 3 : 1;
      const term = sponsorTermQuote(sponsorQuote(db, slot, listKey), requestedMonths > 0 ? requestedMonths : currentMonths);
      days = term.days;
      price = term.payable;
    }
    const seat = slotSeatInfo(db, target!.targetType, listKey, slot, startsAt, days, placement?.id ?? null);
    if (seat.full) redirect(`${back}?error=slot`);
    until = bookingEndDate(startsAt, days);
  } else {
    headline = String(formData.get("headline") ?? "").trim().slice(0, 80);
    body = String(formData.get("body") ?? "").trim().slice(0, 160);
    ctaLabel = String(formData.get("ctaLabel") ?? "").trim().slice(0, 24) || "Learn more";
    url = String(formData.get("url") ?? "").trim();
    if (headline.length < 4 || body.length < 4) redirect(`${back}?error=creative`);
    if (url && !/^https?:\/\//i.test(url)) redirect(`${back}?error=url`);
    if (!paid) {
      const updateRate = inrPerUsd(getSiteSettings(db).appearance);
      const updateCurrency = String(formData.get("currency") ?? "USD").toUpperCase();
      const rawBudget = Math.max(0, Number(formData.get("budget") ?? budget));
      const nextBudget = updateCurrency === "USD" ? inrFromUsd(rawBudget, updateRate) : Math.round(rawBudget);
      const minBudget = chatAdMinBudget(db);
      if (!Number.isFinite(nextBudget) || nextBudget < minBudget || nextBudget > CHAT_AD_MAX_BUDGET) {
        redirect(`${back}?error=budget`);
      }
      budget = nextBudget;
      viewsPurchased = cpm > 0 ? Math.floor((budget / cpm) * 1000) : 0;
      price = budget;
    }
    const requestedDays = Math.round(Number(formData.get("days") ?? 0));
    days = requestedDays > 0 ? Math.min(SPONSOR_MAX_DAYS, requestedDays) : 0;
    until = days > 0 ? bookingEndDate(startsAt, days) : null;
  }

  mutateDb((draft) => {
    const row = (draft.sponsorRequests ?? []).find((item) => item.manageToken === token);
    if (!row) return;
    Object.assign(row, {
      ...target,
      listKey,
      slot,
      price,
      startsAt,
      days,
      until,
      headline,
      body,
      ctaLabel,
      url,
      viewsPurchased,
      cpm,
      device,
      ...(kind === "chat" ? { budget, viewRate: request.viewRate ?? cpm, clickRate: request.clickRate ?? 0 } : {}),
      note: `${row.note ? `${row.note} · ` : ""}Advertiser edited ${new Date().toISOString().slice(0, 10)}`,
    });
    if (!paid) {
      const openPayment = (draft.payments ?? []).find(
        (payment) => payment.sponsorRequestId === row.id && payment.status !== "paid",
      );
      if (openPayment) {
        openPayment.amount = price;
        openPayment.description = sponsorPaymentDescription(draft, row);
        openPayment.updatedAt = new Date().toISOString();
      }
    }
    const booked = (draft.sponsorPlacements ?? []).find((item) => item.id === row.placementId);
    if (booked) {
      Object.assign(booked, {
        ...target,
        listKey,
        slot,
        startsAt,
        days,
        until,
        device,
        active: true,
      });
      if (!paid) {
        booked.amount = price;
        booked.priceLocked = price;
      }
    }
    const campaign = (draft.chatAds ?? []).find((item) => item.id === row.chatAdId);
    if (campaign) {
      Object.assign(campaign, {
        ...target,
        headline: headline || campaign.headline,
        body: body || campaign.body,
        ctaLabel: ctaLabel || campaign.ctaLabel,
        url: url || campaign.url,
        startsAt,
        until,
        device,
        active: true,
      });
      if (!paid) {
        campaign.budget = budget;
        campaign.spent = 0;
        campaign.expiredAt = null;
      }
    }
    pushNotification(draft, {
      title: `Booking changed: ${row.company}`,
      body: `${row.targetName} · ${kind === "chat" ? "chat campaign" : `${slotMeta(slot)?.short ?? slot} in ${listKey}`}${paid ? " · paid, amount unchanged" : " · quote updated"}.`,
      href: kind === "chat" ? "/admin/ads" : "/admin/sponsors",
      kind: "system",
      audience: "staff",
    });
  });
  await flushPendingWrites();
  revalidatePath(back);
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/ads");
  revalidatePath("/");
  redirect(`${back}?saved=1`);
}

/**
 * Advertiser adds funds to a chat campaign from the manage page. Before expiry
 * the same locked rates continue; after expiry the paid amount restarts the
 * campaign as a new booking at the current (new) rates.
 */
export async function requestChatTopUpAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "").trim();
  const back = sponsorManagePath(token);
  const rawAmount = Math.max(0, Number(formData.get("amount") ?? 0));
  const topUpCurrency = String(formData.get("currency") ?? "USD").toUpperCase();
  await refreshDb(0);
  const db = readDb();
  const request = (db.sponsorRequests ?? []).find((row) => row.manageToken === token);
  if (!request || request.kind !== "chat") redirect("/sponsor?error=manage");
  const chatAd = request!.chatAdId ? (db.chatAds ?? []).find((row) => row.id === request!.chatAdId) : undefined;
  if (!chatAd) redirect(`${back}?error=live`);
  const settings = getSiteSettings(db);
  const topUpRate = inrPerUsd(settings.appearance);
  const amount = topUpCurrency === "USD" ? inrFromUsd(rawAmount, topUpRate) : Math.round(rawAmount);
  if (!Number.isFinite(amount) || amount < 1 || amount > CHAT_AD_MAX_BUDGET) redirect(`${back}?error=budget`);
  const country = await requestCountry();
  const online = onlinePaymentsEnabled(settings.payments);
  const paymentId = uid("pay");
  const now = new Date().toISOString();
  let createdPaymentId: string | null = null;
  mutateDb((draft) => {
    if (!Array.isArray(draft.sponsorRequests)) draft.sponsorRequests = [];
    const ad = (draft.chatAds ?? []).find((row) => row.id === chatAd!.id);
    if (!ad) return;
    const topUp = {
      id: uid("spr"),
      company: ad.company ?? request!.company,
      contactName: request!.contactName,
      email: request!.email,
      website: request!.website,
      targetType: ad.targetType,
      targetId: ad.targetId,
      targetName: ad.targetName,
      targetSlug: ad.targetSlug,
      listKey: "chat",
      slot: "list5" as SponsorSlotKey,
      price: amount,
      message: `Budget top-up for ${ad.name}`,
      status: "pending" as const,
      createdAt: now,
      reviewedAt: null,
      reviewedBy: null,
      paymentStatus: "unpaid" as const,
      kind: "chat" as const,
      headline: ad.headline,
      body: ad.body,
      ctaLabel: ad.ctaLabel,
      url: ad.url,
      budget: amount,
      viewRate: ad.viewRate ?? ad.cpm,
      clickRate: ad.clickRate ?? 0,
      viewsPurchased: 0,
      cpm: ad.viewRate ?? ad.cpm,
      topUpAdId: ad.id,
      device: ad.device ?? "all",
      dailyCap: ad.dailyCap ?? 0,
      startsAt: null,
      days: 0,
      until: null,
    };
    draft.sponsorRequests.unshift(topUp);
    const payment = openPaymentForRequest(draft, topUp, {
      id: paymentId,
      site: getSiteSettings(draft).siteName,
      country,
      provider: online ? "razorpay" : "cashfree",
    });
    createdPaymentId = payment?.id ?? null;
    pushNotification(draft, {
      title: `Chat budget added: ${topUp.company}`,
      body: `${topUp.contactName} added ${money(amount, "USD", topUpRate)} to ${ad.name}.`,
      href: "/admin/ads",
      kind: "system",
      audience: "staff",
    });
  });
  await flushPendingWrites();
  revalidatePath(back);
  revalidatePath("/admin/ads");
  if (createdPaymentId) redirect(`/checkout/${createdPaymentId}`);
  redirect(`${back}?error=payment`);
}

/* --------------------------- payment controls --------------------------- */

/** Admin panel: turn Razorpay on/off, store keys and edit the manual instructions. */
export async function savePaymentSettingsAction(formData: FormData) {
  const admin = await assertAdmin("payments");
  const current = getSiteSettings(readDb()).payments;
  const keyId = String(formData.get("razorpayKeyId") ?? "").trim().slice(0, 80);
  const secretInput = String(formData.get("razorpayKeySecret") ?? "").trim().slice(0, 200);
  const webhookInput = String(formData.get("razorpayWebhookSecret") ?? "").trim().slice(0, 200);
  const clearSecret = formData.get("clearRazorpaySecret") === "on";
  const clearWebhook = formData.get("clearWebhookSecret") === "on";

  if (keyId && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) redirect("/admin/payments?error=keyid");

  const keySecret = clearSecret ? "" : secretInput || current.razorpayKeySecret;
  const webhookSecret = clearWebhook ? "" : webhookInput || current.razorpayWebhookSecret;
  const razorpayEnabled = formData.get("razorpayEnabled") === "on";
  if (razorpayEnabled && (!keyId || !keySecret)) redirect("/admin/payments?error=keys");

  // Cashfree: every credential and switch is edited on the same screen.
  const cashfreeAppId = String(formData.get("cashfreeAppId") ?? "").trim().slice(0, 120);
  const cashfreeSecretInput = String(formData.get("cashfreeSecretKey") ?? "").trim().slice(0, 200);
  const cashfreeWebhookInput = String(formData.get("cashfreeWebhookSecret") ?? "").trim().slice(0, 200);
  const cashfreeSecretKey =
    formData.get("clearCashfreeSecret") === "on" ? "" : cashfreeSecretInput || current.cashfree.secretKey;
  const cashfreeWebhookSecret =
    formData.get("clearCashfreeWebhook") === "on" ? "" : cashfreeWebhookInput || current.cashfree.webhookSecret;
  const cashfreeOn = formData.get("cashfreeEnabled") === "on";
  if (cashfreeOn && (!cashfreeAppId || !cashfreeSecretKey)) redirect("/admin/payments?error=cashfreeid");

  // Manual transfers are no longer offered to advertisers, so a save must leave
  // at least one online gateway switched on.
  const manualEnabled = false;
  if (!razorpayEnabled && !cashfreeOn) redirect("/admin/payments?error=methods");

  // Razorpay collects in rupees and converts for the buyer's card at its live
  // rate, so the ledger stays in INR even though the site prices in dollars.
  const currency = "INR" as const;
  const cashfreeMode = formData.get("cashfreeMode") === "production" ? "production" : "sandbox";
  const refundMode = formData.get("cashfreeRefundMode") === "auto" ? "auto" : "approval";
  const orderExpiryMinutes = Math.min(
    1440,
    Math.max(5, Math.round(Number(formData.get("cashfreeOrderExpiry") ?? 45) || 45)),
  );

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      payments: {
        ...DEFAULT_PAYMENT_SETTINGS,
        ...settings.payments,
        razorpayEnabled,
        // Older manual orders stay readable; the flow itself is closed.
        manualEnabled,
        razorpayKeyId: keyId,
        razorpayKeySecret: keySecret,
        razorpayWebhookSecret: webhookSecret,
        upiIndiaOnly: formData.get("upiIndiaOnly") === "on",
        autoBookPaid: formData.get("autoBookPaid") === "on",
        cashfree: {
          ...DEFAULT_CASHFREE_SETTINGS,
          ...settings.payments.cashfree,
          enabled: cashfreeOn,
          mode: cashfreeMode,
          appId: cashfreeAppId,
          secretKey: cashfreeSecretKey,
          webhookSecret: cashfreeWebhookSecret,
          upi: formData.get("cashfreeUpi") === "on",
          cards: formData.get("cashfreeCards") === "on",
          netbanking: formData.get("cashfreeNetbanking") === "on",
          wallets: formData.get("cashfreeWallets") === "on",
          internationalCards: formData.get("cashfreeInternational") === "on",
          autoCapture: formData.get("cashfreeAutoCapture") === "on",
          absorbFee: formData.get("cashfreeAbsorbFee") === "on",
          orderExpiryMinutes,
          refundMode,
          lastError: null,
        },
        currency,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Payments & checkout",
      `Razorpay ${razorpayEnabled ? "on" : "off"}${razorpayEnabled ? ` (${keyId.startsWith("rzp_live") ? "live" : "test"} key)` : ""} · Cashfree ${cashfreeOn ? `on (${cashfreeMode})` : "off"} · refunds ${refundMode} · UPI ${formData.get("upiIndiaOnly") === "on" ? "India only" : "all countries"} · auto-book ${formData.get("autoBookPaid") === "on" ? "on" : "off"}`.slice(
        0,
        240,
      ),
    );
  });
  revalidatePath("/admin/payments");
  revalidatePath("/sponsor");
  redirect("/admin/payments?saved=1");
}

/** Admin panel: verify the saved keys against Razorpay without taking a payment. */
export async function testRazorpayKeysAction() {
  const admin = await assertAdmin("payments");
  const settings = getSiteSettings(readDb()).payments;
  const result = razorpayConfigured(settings)
    ? await checkRazorpayKeys(settings)
    : { ok: false, error: "Save a key id and key secret first." };
  mutateDb((db) => {
    const current = getSiteSettings(db);
    db.settings = {
      ...current,
      payments: {
        ...current.payments,
        lastCheckedAt: new Date().toISOString(),
        lastError: result.ok ? null : (result.error ?? "Key check failed").slice(0, 240),
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      result.ok ? "payment keys verified" : "payment key check failed",
      "Razorpay",
      result.ok ? "Razorpay accepted the saved keys" : (result.error ?? "Unknown error").slice(0, 200),
    );
  });
  revalidatePath("/admin/payments");
  redirect(result.ok ? "/admin/payments?saved=test" : "/admin/payments?error=test");
}

/** Admin panel: verify the saved Cashfree credentials without taking a payment. */
export async function testCashfreeKeysAction() {
  const admin = await assertAdmin("payments");
  const settings = getSiteSettings(readDb()).payments.cashfree;
  const result = cashfreeConfigured(settings)
    ? await checkCashfreeKeys(settings)
    : { ok: false as const, error: "Save the Cashfree app id and secret key first." };
  mutateDb((db) => {
    const current = getSiteSettings(db);
    db.settings = {
      ...current,
      payments: {
        ...current.payments,
        cashfree: {
          ...current.payments.cashfree,
          lastCheckedAt: new Date().toISOString(),
          lastError: result.ok ? null : (result.error ?? "Connection test failed").slice(0, 240),
        },
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      result.ok ? "cashfree keys verified" : "cashfree key check failed",
      "Cashfree",
      result.ok ? "Cashfree accepted the saved credentials" : (result.error ?? "Unknown error").slice(0, 200),
    );
  });
  revalidatePath("/admin/payments");
  redirect(result.ok ? "/admin/payments?saved=cashfreetest" : "/admin/payments?error=cashfreetest");
}

/**
 * Admin panel: post a signed, harmless event to our own webhook so the admin can
 * prove the endpoint and the stored secret agree. The webhook ignores it.
 */
export async function testCashfreeWebhookAction() {
  const admin = await assertAdmin("payments");
  const settings = getSiteSettings(readDb()).payments.cashfree;
  const headerList = await headers();
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const host = headerList.get("host") ?? "";
  const result = await sendCashfreeTestWebhook(settings, host ? `${proto}://${host}` : "");
  mutateDb((db) => {
    const current = getSiteSettings(db);
    db.settings = {
      ...current,
      payments: {
        ...current.payments,
        cashfree: {
          ...current.payments.cashfree,
          lastError: result.ok ? null : (result.error ?? "Test webhook failed").slice(0, 240),
        },
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      result.ok ? "cashfree test webhook accepted" : "cashfree test webhook failed",
      "Cashfree",
      (result.ok ? "Signed test event accepted" : (result.error ?? "Unknown error")).slice(0, 200),
    );
  });
  revalidatePath("/admin/payments");
  redirect(result.ok ? "/admin/payments?saved=cashfreehook" : "/admin/payments?error=cashfreehook");
}

/**
 * Admin panel: close a paid campaign and record its pro-rata refund. The reason is
 * mandatory, the amount is computed from what was actually delivered, and the
 * payment can only ever carry one refund.
 */
export async function cancelPaidCampaignAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const kind = String(formData.get("kind") ?? "chat") === "placement" ? "placement" : "chat";
  const id = String(formData.get("id") ?? "");
  const codes = ["policy", "advertiser", "technical", "payment", "other"] as const;
  const reasonCode = codes.find((code) => code === String(formData.get("reasonCode"))) ?? "other";
  const reason = String(formData.get("reason") ?? "").trim();
  const back = String(formData.get("back") ?? "/admin/ads");
  // The order may have been created by another instance.
  await refreshDb(0);
  const result = await cancelCampaign({ kind, campaignId: id, reasonCode, reason, admin });
  revalidatePath("/admin/ads");
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/payments");
  revalidatePath("/");
  if (!result.ok) {
    redirect(`${back}?error=cancel&why=${encodeURIComponent((result.error ?? "cancel").slice(0, 180))}`);
  }
  redirect(`${back}?saved=cancelled`);
}

/** Release a queued refund, or retry a failed one, with the same gateway key. */
export async function releaseRefundAction(formData: FormData) {
  const admin = await assertAdmin("payments");
  const id = String(formData.get("id") ?? "");
  const mode = formData.get("mode") === "retry" ? "retry" : "release";
  await refreshDb(0);
  const result = await releaseOrRetryRefund(id, admin, mode);
  revalidatePath("/admin/payments");
  revalidatePath("/admin/ads");
  if (!result.ok) redirect(`/admin/payments?error=refundmode`);
  redirect("/admin/payments?saved=refund");
}

/** Mark a refund settled by bank transfer when the order had no online reference. */
export async function markRefundSettledAction(formData: FormData) {
  const admin = await assertAdmin("payments");
  const id = String(formData.get("id") ?? "");
  await refreshDb(0);
  const result = await markRefundSettled(id, admin);
  revalidatePath("/admin/payments");
  if (!result.ok) redirect("/admin/payments?error=refunded");
  redirect("/admin/payments?saved=refund");
}

/** Admin panel: a manual transfer/bank payment arrived — mark the order paid. */
export async function markPaymentPaidAction(formData: FormData) {
  const admin = await assertAdmin("payments");
  const id = String(formData.get("id") ?? "");
  // The order may have been created by another serverless instance.
  await refreshDb(0);
  const payment = (readDb().payments ?? []).find((row) => row.id === id);
  if (!payment) redirect("/admin/payments?error=missing");

  const result = await completePayment(id, { method: "manual" });
  if (!result.ok) redirect("/admin/payments?error=missing");

  mutateDb((db) => {
    logAdminAction(db, admin, "payment marked paid", payment.reference, `${money(payment.amount, payment.currency)} · ${payment.customerEmail}`);
  });
  revalidatePath("/admin/payments");
  revalidatePath("/admin/sponsors");
  revalidatePath("/");
  redirect("/admin/payments?paid=1");
}

export async function reviewSponsorRequestAction(formData: FormData) {
  const admin = await assertAdmin("sponsors");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (decision !== "approve" && decision !== "reject") redirect("/admin/sponsors");
  const note = String(formData.get("note") ?? "").trim().slice(0, 240);

  // A manual transfer must be confirmed in the payment ledger before the booking
  // can be approved. Online payments have already been verified by Razorpay.
  await refreshDb(0);
  const current = (readDb().sponsorRequests ?? []).find((row) => row.id === id);
  if (!current || current.status !== "pending") redirect("/admin/sponsors?saved=request");
  if (decision === "approve" && current!.paymentStatus !== "paid") {
    redirect("/admin/sponsors?error=unpaid");
  }

  mutateDb((db) => {
    const request = (db.sponsorRequests ?? []).find((row) => row.id === id);
    if (!request || request.status !== "pending") return;
    request.status = decision === "approve" ? "approved" : "rejected";
    request.reviewedAt = new Date().toISOString();
    request.reviewedBy = admin.name;
    request.note = note;

    if (decision === "approve") {
      const paid = (db.payments ?? []).find(
        (payment) => payment.sponsorRequestId === request.id && payment.status === "paid",
      );
      const booking = bookRequestForPayment(
        db,
        request,
        paid ?? {
          id: `admin_${request.id}`,
          reference: "ADMIN",
          amount: request.price,
          currency: "INR",
        },
        `Approved by ${admin.name}${request.paymentStatus === "paid" ? " · payment confirmed" : ""}${note ? ` · ${note}` : ""}`,
      );
      if (booking.movedFrom && !request.note?.includes(`Moved from ${booking.movedFrom}`)) {
        request.note = `${request.note ? `${request.note} · ` : ""}Slot was booked, moved from ${booking.movedFrom}`;
      }
    }
    logAdminAction(
      db,
      admin,
      decision === "approve" ? "sponsorship approved" : "sponsorship rejected",
      `${request.company} · ${request.targetName}`,
      `${request.kind === "chat" ? `chat budget ${money(request.budget ?? request.price)}` : request.slot} · ${money(request.price)}${note ? ` · ${note}` : ""}`,
    );
  });
  revalidatePath("/admin/sponsors");
  revalidatePath("/admin/ads");
  revalidatePath("/");
  redirect("/admin/sponsors?saved=request");
}

/* ------------------------ rating moderation ------------------------ */

export async function setRatingStatusAction(formData: FormData) {
  const admin = await assertAdmin("ratings");
  const id = String(formData.get("id") ?? "");
  const next = String(formData.get("status") ?? "") as RatingStatus;
  if (next !== "approved" && next !== "rejected" && next !== "pending") redirect("/admin/ratings");
  const back = adminBack(formData, "/admin/ratings");

  mutateDb((db) => {
    const rating = db.ratings.find((r) => r.id === id);
    if (!rating) return;
    rating.status = next;
    rating.updatedAt = new Date().toISOString();
    logAdminAction(db, admin, `review ${next}`, `Rating: ${ratingTarget(db, rating)}`, `${rating.stars}★ by ${rating.userId}`);
  });
  revalidatePath(back);
  revalidatePath("/");
  redirect(back);
}

export async function clearRatingReportsAction(formData: FormData) {
  const admin = await assertAdmin("ratings");
  const id = String(formData.get("id") ?? "");
  const back = adminBack(formData, "/admin/ratings?reports=1");
  mutateDb((db) => {
    const rating = db.ratings.find((r) => r.id === id);
    if (!rating) return;
    rating.reports = 0;
    logAdminAction(db, admin, "cleared reports", "Review", rating.review?.slice(0, 60) ?? rating.id);
  });
  revalidatePath(back);
  redirect(back);
}

export async function recalculateRankingAction() {
  const admin = await assertAdmin("ratings");
  const at = new Date().toISOString();
  mutateDb((db) => {
    db.lastRankRecalc = at;
    logAdminAction(db, admin, "recalculated", "Ranking", "Weighted scores rebuilt from all current ratings");
  });
  revalidatePath("/");
  revalidatePath("/category/all");
  revalidatePath("/admin");
  redirect("/admin?recalculated=1");
}

/** Public: a signed-in visitor flags a review for moderators. */
export async function reportRatingAction(formData: FormData) {
  const user = await getCurrentUser();
  const id = String(formData.get("id") ?? "");
  const back = String(formData.get("back") ?? "/");
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);
  mutateDb((db) => {
    const rating = db.ratings.find((r) => r.id === id);
    if (!rating || rating.userId === user.id) return;
    rating.reports = (rating.reports ?? 0) + 1;
  });
  revalidatePath(back);
  redirect(back);
}

/* ------------------------------- users ------------------------------- */

export async function setUserAccessAction(formData: FormData) {
  const admin = await assertAdmin("users");
  if (admin.role !== "admin") redirect("/admin/users?error=roles");
  const id = String(formData.get("id") ?? "");
  const role = String(formData.get("role") ?? "user") as UserRole;
  const verified = formData.get("verified") === "on";
  if (!resolveRoles(readDb().roles).some((row) => row.id === role)) redirect("/admin/users");

  mutateDb((db) => {
    const user = db.users.find((u) => u.id === id);
    if (!user || user.id === admin.id) return;
    user.role = role;
    user.verified = verified;
    logAdminAction(db, admin, "access updated", `User: ${user.email}`, `Role ${role}${verified ? " · verified" : ""}`);
  });
  revalidatePath("/admin/users");
  redirect("/admin/users");
}

/* --------------------------- roles & permissions --------------------------- */

export async function saveRoleAction(formData: FormData) {
  const admin = await getCurrentUser();
  if (!admin || admin.role !== "admin") redirect("/admin?denied=roles");

  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  const description = String(formData.get("description") ?? "").trim().slice(0, 200);
  const requested = formData.getAll("areas").map(String);
  const areas = ALL_AREAS.filter((area) => requested.includes(area));
  if (!name) redirect("/admin/roles?error=name");

  mutateDb((db) => {
    const roles = resolveRoles(db.roles);
    if (id) {
      const role = roles.find((row) => row.id === id);
      if (!role) return;
      role.name = name;
      role.description = description;
      if (id === "admin") role.areas = [...ALL_AREAS];
      else if (id === "user") role.areas = [];
      else role.areas = areas;
      db.roles = roles;
      logAdminAction(db, admin, "role updated", `Role: ${name}`, `${role.areas.length} sections`);
      return;
    }

    const base = `role_${slugify(name) || "custom"}`;
    let roleId = base;
    let i = 2;
    while (roles.some((row) => row.id === roleId)) roleId = `${base}_${i++}`;
    roles.push({
      id: roleId,
      name,
      description,
      areas,
      createdAt: new Date().toISOString(),
    });
    db.roles = roles;
    logAdminAction(db, admin, "role created", `Role: ${name}`, `${areas.length} sections`);
  });

  revalidatePath("/admin/roles");
  revalidatePath("/admin/users");
  revalidatePath("/admin");
  redirect("/admin/roles?saved=1");
}

export async function deleteRoleAction(formData: FormData) {
  const admin = await getCurrentUser();
  if (!admin || admin.role !== "admin") redirect("/admin?denied=roles");
  const id = String(formData.get("id") ?? "");
  if (!id || ["admin", "editor", "moderator", "user"].includes(id)) {
    redirect("/admin/roles?error=system");
  }

  mutateDb((db) => {
    const role = resolveRoles(db.roles).find((row) => row.id === id);
    if (!role) return;
    db.roles = resolveRoles(db.roles).filter((row) => row.id !== id);
    let moved = 0;
    for (const user of db.users) {
      if (user.role === id) {
        user.role = "user";
        moved += 1;
      }
    }
    logAdminAction(db, admin, "role deleted", `Role: ${role.name}`, `${moved} users moved to User`);
  });

  revalidatePath("/admin/roles");
  revalidatePath("/admin/users");
  revalidatePath("/admin");
  redirect("/admin/roles?saved=1");
}

/* ----------------------------- categories ----------------------------- */

const UNIT_KEYS = ["images", "videos", "words", "audio", "tasks"] as const;

export async function saveCategoryAction(formData: FormData) {
  const admin = await assertAdmin("categories");
  const originalSlug = String(formData.get("originalSlug") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  if (!name) redirect("/admin/categories?error=name");
  const slug = slugifyCategory(String(formData.get("slug") ?? "") || name);
  if (!slug) redirect("/admin/categories?error=name");
  const emoji = String(formData.get("emoji") ?? "✨").slice(0, 4).trim() || "✨";
  const blurb = String(formData.get("blurb") ?? "").trim().slice(0, 160);
  const unitKeyRaw = String(formData.get("unitKey") ?? "tasks");
  const unitKey = (UNIT_KEYS as readonly string[]).includes(unitKeyRaw)
    ? (unitKeyRaw as (typeof UNIT_KEYS)[number])
    : "tasks";
  const unitLabel = String(formData.get("unitLabel") ?? "tasks / month").trim().slice(0, 40) || "tasks / month";
  const defaultQty = Number(formData.get("defaultQty") ?? 50) || 50;

  mutateDb((db) => {
    const list = db.categories && db.categories.length > 0 ? db.categories : [...CATEGORIES];
    const duplicate = list.find((c) => c.slug === slug && c.slug !== originalSlug);
    if (duplicate) return;
    const next = { slug, name, emoji, blurb, unit: { key: unitKey, label: unitLabel, defaultQty } };
    if (originalSlug) {
      const index = list.findIndex((c) => c.slug === originalSlug);
      if (index >= 0) list[index] = next;
      else list.push(next);
      if (originalSlug !== slug) {
        db.ai.forEach((ai) => {
          if (ai.category === originalSlug) ai.category = slug;
        });
      }
      logAdminAction(db, admin, "updated category", `Category: ${name}`, `slug ${slug}`);
    } else {
      list.push(next);
      logAdminAction(db, admin, "created category", `Category: ${name}`, `slug ${slug}`);
    }
    db.categories = list;
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/categories");
  redirect("/admin/categories?saved=1");
}

export async function deleteCategoryAction(formData: FormData) {
  const admin = await assertAdmin("categories");
  const slug = String(formData.get("slug") ?? "").trim();
  if (readDb().ai.some((a) => a.category === slug)) redirect("/admin/categories?error=inuse");
  mutateDb((db) => {
    const inUse = db.ai.filter((a) => a.category === slug).length;
    if (inUse > 0) return;
    const list = db.categories && db.categories.length > 0 ? db.categories : [...CATEGORIES];
    const target = list.find((c) => c.slug === slug);
    db.categories = list.filter((c) => c.slug !== slug);
    if (target) logAdminAction(db, admin, "deleted category", `Category: ${target.name}`, `slug ${slug}`);
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/categories");
  redirect("/admin/categories?saved=1");
}

/* ----------------------- homepage & quiz controls ----------------------- */

export async function saveHomepageAction(formData: FormData) {
  const admin = await assertAdmin("homepage");

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const knownAi = new Set(db.ai.map((a) => a.id));
    const trending = formData
      .getAll("trendingAiIds")
      .map(String)
      .filter((id) => knownAi.has(id))
      .slice(0, 4);
    const compare = formData
      .getAll("compareAiIds")
      .map(String)
      .filter((id) => knownAi.has(id))
      .slice(0, 3);
    const promoPicks = formData
      .getAll("promoPick")
      .map(String)
      .filter((id, index, list) => knownAi.has(id) && list.indexOf(id) === index)
      .slice(0, 3);
    const showPromotions = formData.get("showPromotions") === "on";
    const promoHeading = String(formData.get("promoHeading") ?? "").trim().slice(0, 80);
    const promoSubtitle = String(formData.get("promoSubtitle") ?? "").trim().slice(0, 200);
    const rawPromoPrice = Number(formData.get("promoSpotPrice"));
    const promoRate = inrPerUsd(settings.appearance);
    const promoSpotPrice =
      Number.isFinite(rawPromoPrice) && rawPromoPrice >= 0
        ? inrFromUsd(rawPromoPrice, promoRate)
        : settings.promoSpotPrice;
    const storedBookings = Array.isArray(db.settings?.promoBookings)
      ? normalizePromoBookings(db.settings.promoBookings)
      : legacyPromoBookings(settings.promoAiIds);
    // Old pages may still post promoPick cards; fold them into row bookings so
    // nothing picked before this feature existed disappears.
    const promoBookings = storedBookings.length || !promoPicks.length
      ? storedBookings
      : promoPicks.map((aiId, index) => ({
          id: `prb_legacy_${index + 1}`,
          aiId,
          row: (index + 1) as 1 | 2 | 3,
          slot: 1 as const,
          startsAt: null,
          endsAt: null,
          amount: 0,
          paid: false,
          active: true,
          createdAt: new Date().toISOString(),
        }));
    const champions: Record<string, string> = {};
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("champion_")) continue;
      const id = String(value);
      if (id && knownAi.has(id)) champions[key.slice("champion_".length)] = id;
    }
    const quizQuestions = DEFAULT_SITE_SETTINGS.quizQuestions.map((fallback) => {
      const text = String(formData.get(`quiz_${fallback.id}`) ?? "").trim().slice(0, 140);
      return { id: fallback.id, question: text || fallback.question };
    });

    db.settings = {
      ...settings,
      trendingAiIds: trending,
      compareAiIds: compare,
      showPromotions,
      promoAiIds: [],
      promoSpotPrice,
      promoBookings,
      promoHeading: promoHeading || settings.promoHeading,
      promoSubtitle: promoSubtitle || settings.promoSubtitle,
      championOverrides: champions,
      quizQuestions,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Homepage controls",
      `${trending.length} manual trending · ${compare.length} compare picks · promo shelf ${showPromotions ? "on" : "off"} (${promoBookings.length} bookings, spot ${money(promoSpotPrice, "USD", promoRate)}) · ${Object.keys(champions).length} champions`,
    );
  });
  revalidatePath("/");
  revalidatePath("/compare");
  revalidatePath("/finder");
  redirect("/admin/homepage?saved=1");
}

/** Create or update one Paid AI picks shelf booking (row 1–3, slot 1–3). */
export async function savePromoBookingAction(formData: FormData) {
  const admin = await assertAdmin("homepage");
  const failure = mutateDb((db) => {
    const settings = getSiteSettings(db);
    const knownAi = new Set(db.ai.filter((ai) => !ai.hidden).map((ai) => ai.id));
    const id = String(formData.get("id") ?? "").trim();
    const aiId = String(formData.get("aiId") ?? "").trim();
    const row = Number(formData.get("row"));
    const slot = Number(formData.get("slot"));
    if (![1, 2, 3].includes(row)) return "row";
    if (![1, 2, 3].includes(slot)) return "slot";
    if (!knownAi.has(aiId)) return "ai";
    const amountRaw = String(formData.get("amount") ?? "").trim();
    const amountParsed = Number(amountRaw);
    if (!amountRaw || !Number.isFinite(amountParsed) || amountParsed < 0) return "price";
    const bookingRate = inrPerUsd(settings.appearance);
    const amount = String(formData.get("currency") ?? "USD").toUpperCase() === "USD" ? inrFromUsd(amountParsed, bookingRate) : amountParsed;
    const validDate = (value: string) =>
      /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(new Date(`${value}T00:00:00`).getTime());
    const startsRaw = String(formData.get("startsAt") ?? "").trim();
    const endsRaw = String(formData.get("endsAt") ?? "").trim();
    if (startsRaw && !validDate(startsRaw)) return "date";
    if (endsRaw && !validDate(endsRaw)) return "date";
    if (startsRaw && endsRaw && endsRaw < startsRaw) return "date";
    const startsAt = startsRaw || null;
    const endsAt = endsRaw || null;
    const paid = formData.get("paid") === "on";
    const active = formData.get("active") === "on";
    const current = Array.isArray(db.settings?.promoBookings)
      ? normalizePromoBookings(db.settings.promoBookings)
      : legacyPromoBookings(settings.promoAiIds);
    const existing = id ? current.find((booking) => booking.id === id) : undefined;
    if (id && !existing) return "notfound";
    const now = new Date().toISOString();
    const next: PromoBooking = {
      id: existing?.id ?? uid("prb"),
      aiId,
      row: row as 1 | 2 | 3,
      slot: slot as 1 | 2 | 3,
      startsAt,
      endsAt,
      amount: Math.round(amount),
      paid,
      active,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (active && current.some((booking) => promoBookingConflict(booking, next))) return "conflict";
    const list = existing ? current.map((booking) => (booking.id === next.id ? next : booking)) : [...current, next];
    db.settings = {
      ...settings,
      promoAiIds: [],
      promoBookings: list,
      updatedAt: now,
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      existing ? "updated promo shelf booking" : "created promo shelf booking",
      `${next.aiId} · row ${next.row} slot ${next.slot}`,
      `${money(next.amount, "USD", bookingRate)} · ${paid ? "paid" : "unpaid"} · ${active ? "active" : "paused"}`,
    );
    return "";
  });
  if (failure) redirect(`/admin/homepage?promoError=${failure}#promo-bookings`);
  revalidatePath("/");
  revalidatePath("/admin/homepage");
  redirect(`/admin/homepage?saved=${formData.get("id") ? "booking-updated" : "booking-created"}#promo-bookings`);
}

/** Remove one Paid AI picks shelf booking. */
export async function deletePromoBookingAction(formData: FormData) {
  const admin = await assertAdmin("homepage");
  const id = String(formData.get("id") ?? "").trim();
  const failure = mutateDb((db) => {
    const settings = getSiteSettings(db);
    const current = Array.isArray(db.settings?.promoBookings)
      ? normalizePromoBookings(db.settings.promoBookings)
      : legacyPromoBookings(settings.promoAiIds);
    const target = current.find((booking) => booking.id === id);
    if (!target) return "notfound";
    db.settings = {
      ...settings,
      promoAiIds: [],
      promoBookings: current.filter((booking) => booking.id !== id),
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(db, admin, "deleted promo shelf booking", `${target.aiId} · row ${target.row} slot ${target.slot}`, "Removed from the homepage shelf");
    return "";
  });
  if (failure) redirect(`/admin/homepage?promoError=${failure}#promo-bookings`);
  revalidatePath("/");
  revalidatePath("/admin/homepage");
  redirect("/admin/homepage?saved=booking-deleted#promo-bookings");
}

/* --------------------------- admin password --------------------------- */

export async function changePasswordAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  const current = String(formData.get("currentPassword") ?? "");
  const next = String(formData.get("newPassword") ?? "");
  const confirm = String(formData.get("confirmPassword") ?? "");

  if (next.length < 8) redirect("/admin/settings?error=password-short");
  if (next !== confirm) redirect("/admin/settings?error=password-match");
  if (!(await verifyPassword(current, admin.passwordHash))) redirect("/admin/settings?error=password-current");

  const hash = await hashPassword(next);
  mutateDb((db) => {
    const user = db.users.find((u) => u.id === admin.id);
    if (!user) return;
    user.passwordHash = hash;
    logAdminAction(db, admin, "password changed", `Admin: ${admin.email}`, "Password rotated from the admin panel");
  });
  await flushPendingWrites();
  redirect("/admin/settings?saved=password");
}

/* ==================== 11. notifications & email ==================== */

export async function saveEmailSettingsAction(formData: FormData) {
  const admin = await assertAdmin("notifications");
  const newsletterDay = Number(formData.get("newsletterDay") ?? 1);
  const welcomeSubject = String(formData.get("welcomeSubject") ?? "").trim().slice(0, 140);
  const welcomeBody = String(formData.get("welcomeBody") ?? "").trim().slice(0, 4000);
  const ratingSubject = String(formData.get("ratingSubject") ?? "").trim().slice(0, 140);
  const ratingBody = String(formData.get("ratingBody") ?? "").trim().slice(0, 4000);

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const email = settings.email;
    db.settings = {
      ...settings,
      notificationsAuto: formData.get("notificationsAuto") === "on",
      changelogEnabled: formData.get("changelogEnabled") === "on",
      email: {
        ...email,
        enabled: formData.get("emailEnabled") === "on",
        welcome: formData.get("welcome") === "on",
        ratingThanks: formData.get("ratingThanks") === "on",
        newsletter: formData.get("newsletter") === "on",
        newsletterSubject: String(formData.get("newsletterSubject") ?? "").trim().slice(0, 140) || email.newsletterSubject,
        newsletterBody: String(formData.get("newsletterBody") ?? "").trim().slice(0, 4000) || email.newsletterBody,
        newsletterDay: Number.isInteger(newsletterDay) && newsletterDay >= 0 && newsletterDay <= 6 ? newsletterDay : 1,
        templates: {
          welcome: {
            subject: welcomeSubject || email.templates.welcome.subject,
            body: welcomeBody || email.templates.welcome.body,
          },
          ratingThanks: {
            subject: ratingSubject || email.templates.ratingThanks.subject,
            body: ratingBody || email.templates.ratingThanks.body,
          },
        },
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Notification & email settings",
      `Auto push ${formData.get("notificationsAuto") === "on" ? "on" : "off"} · email ${formData.get("emailEnabled") === "on" ? "on" : "off"}`,
    );
  });
  revalidatePath("/notifications");
  redirect("/admin/notifications?saved=email");
}

export async function broadcastNotificationAction(formData: FormData) {
  const admin = await assertAdmin("notifications");
  const title = String(formData.get("title") ?? "").trim().slice(0, 120);
  const body = String(formData.get("body") ?? "").trim().slice(0, 300);
  const href = String(formData.get("href") ?? "").trim();
  const audience = formData.get("audience") === "staff" ? "staff" : "all";
  if (!title) redirect("/admin/notifications?error=title");

  mutateDb((db) => {
    pushNotification(db, { title, body: body || title, href, kind: "system", audience });
    logAdminAction(db, admin, "sent notification", title, `Audience: ${audience}`);
  });
  revalidatePath("/notifications");
  redirect("/admin/notifications?saved=broadcast");
}

export async function deleteNotificationAction(formData: FormData) {
  const admin = await assertAdmin("notifications");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const target = db.notifications?.find((n) => n.id === id);
    db.notifications = (db.notifications ?? []).filter((n) => n.id !== id);
    if (target) logAdminAction(db, admin, "deleted", `Notification: ${target.title}`, target.kind);
  });
  revalidatePath("/notifications");
  redirect("/admin/notifications?saved=deleted");
}

export async function queueNewsletterAction() {
  const admin = await assertAdmin("notifications");
  const db = readDb();
  const settings = getSiteSettings(db);
  const top = rankedAis(buildView(db)).slice(0, 5);
  if (top.length === 0) redirect("/admin/notifications?error=no-ai");
  const lines = top
    .map(
      (s, i) =>
        `${i + 1}. ${s.ai.name} — ${s.votes > 0 ? `${s.score.toFixed(1)}★ from ${s.votes} votes` : "not rated yet"} (${s.ai.priceType})`,
    )
    .join("\n");
  // The outbox keeps 250 rows, so a single manual send is capped below that.
  const recipients = [
    ...db.users.filter((u) => !u.banned).map((u) => ({ email: u.email, name: u.name })),
    ...activeSubscribers(db).map((s) => ({ email: s.email, name: s.name || "there" })),
  ]
    .filter((row, index, all) => all.findIndex((other) => other.email.toLowerCase() === row.email.toLowerCase()) === index)
    .slice(0, 240);

  mutateDb((d) => {
    const current = getSiteSettings(d);
    for (const user of recipients) {
      queueEmail(d, current.email, {
        to: user.email,
        kind: "newsletter",
        subject: renderTemplate(current.email.newsletterSubject, { site: current.siteName, name: user.name }),
        body: renderTemplate(current.email.newsletterBody, {
          site: current.siteName,
          name: user.name,
          top5: lines,
        }),
      });
    }
    d.settings = {
      ...current,
      email: { ...current.email, lastNewsletterAt: new Date().toISOString() },
    };
    logAdminAction(d, admin, "queued newsletter", "Top 5 AI email", `${recipients.length} recipients queued`);
  });
  redirect(`/admin/notifications?saved=newsletter&queued=${recipients.length}`);
}

export async function deliverOutboxAction() {
  const admin = await assertAdmin("notifications");
  if (!mailerConfigured()) redirect("/admin/notifications?saved=queued-only");
  const queued = (readDb().emailOutbox ?? []).filter((m) => m.status === "queued").slice(0, 20);
  if (queued.length === 0) redirect("/admin/notifications?saved=empty");

  const results = await deliverEmails(queued);
  let sent = 0;
  mutateDb((db) => {
    for (const result of results) {
      const row = db.emailOutbox?.find((m) => m.id === result.id);
      if (!row) continue;
      if (result.ok) {
        row.status = "sent";
        row.sentAt = new Date().toISOString();
        sent += 1;
      } else {
        row.status = "failed";
        row.error = (result.error ?? "Delivery failed").slice(0, 220);
      }
    }
    logAdminAction(db, admin, "email delivery", "Outbox", `${sent}/${results.length} delivered`);
  });
  redirect(`/admin/notifications?saved=delivered&sent=${sent}`);
}

export async function queueTestEmailAction(formData: FormData) {
  const admin = await assertAdmin("notifications");
  const to = String(formData.get("to") ?? admin.email).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) redirect("/admin/notifications?error=email");
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    queueEmail(db, settings.email, {
      to,
      kind: "test",
      subject: `${settings.siteName} test email`,
      body: `This is a test email from the ${settings.siteName} admin panel.\n\nIf you can read this, your email provider is working.`,
    });
    logAdminAction(db, admin, "queued test email", to, "Email delivery test");
  });
  redirect("/admin/notifications?saved=test");
}

export async function deleteEmailAction(formData: FormData) {
  const admin = await assertAdmin("notifications");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    db.emailOutbox = (db.emailOutbox ?? []).filter((m) => m.id !== id);
    logAdminAction(db, admin, "deleted", "Email outbox message", id);
  });
  redirect("/admin/notifications?saved=deleted");
}

/* ======================= 12. AI search control ======================= */

export async function saveAiSearchAction(formData: FormData) {
  const admin = await assertAdmin("search");
  const providerRaw = String(formData.get("provider") ?? "gemini");
  const provider: AiSearchProvider =
    providerRaw === "groq" || providerRaw === "deepseek" ? providerRaw : "gemini";
  const apiKeyInput = String(formData.get("apiKey") ?? "").trim();
  const dailyLimit = Number(formData.get("dailyLimit") ?? 1000);
  const perMinuteLimit = Number(formData.get("perMinuteLimit") ?? 10);
  const cacheHours = Number(formData.get("cacheHours") ?? 24);

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const current = settings.aiSearch;
    const providerChanged = current.provider !== provider;
    db.settings = {
      ...settings,
      aiSearch: {
        ...current,
        enabled: formData.get("enabled") === "on",
        provider,
        model: String(formData.get("model") ?? "").trim().slice(0, 80),
        // Never send the previous provider's key to a different API.
        apiKey: apiKeyInput || (providerChanged ? "" : current.apiKey),
        dailyLimit: Number.isFinite(dailyLimit) ? Math.min(100000, Math.max(1, Math.floor(dailyLimit))) : 1000,
        perMinuteLimit: Number.isFinite(perMinuteLimit)
          ? Math.min(200, Math.max(1, Math.floor(perMinuteLimit)))
          : 10,
        cacheEnabled: formData.get("cacheEnabled") === "on",
        cacheHours: Number.isFinite(cacheHours) ? Math.min(720, Math.max(1, Math.floor(cacheHours))) : 24,
        prompt: String(formData.get("prompt") ?? "").trim().slice(0, 4000) || AI_SEARCH_PROMPT,
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "AI search settings",
      `Provider ${provider} · limit ${dailyLimit}/day · cache ${cacheHours}h`,
    );
  });
  revalidatePath("/search");
  redirect("/admin/search-ai?saved=1");
}

export async function testAiSearchAction() {
  const admin = await assertAdmin("search");
  const db = readDb();
  const settings = getSiteSettings(db).aiSearch;
  if (!providerHasKey(settings)) {
    mutateDb((d) => {
      const current = getSiteSettings(d);
      d.settings = {
        ...current,
        aiSearch: { ...current.aiSearch, lastError: "No API key configured.", lastCheckedAt: new Date().toISOString() },
      };
      logAdminAction(db, admin, "tested", "AI search provider", "Missing API key");
    });
    redirect("/admin/search-ai?tested=missing");
  }

  const result = await classifyWithProvider("which is the best AI for making videos", db, settings);
  mutateDb((d) => {
    const current = getSiteSettings(d);
    d.settings = {
      ...current,
      aiSearch: {
        ...current.aiSearch,
        lastError: result.error,
        lastCheckedAt: new Date().toISOString(),
      },
    };
    logAdminAction(
      db,
      admin,
      "tested",
      "AI search provider",
      result.intent ? `OK · category ${result.intent.category ?? "keyword"}` : result.error ?? "failed",
    );
  });
  redirect(`/admin/search-ai?tested=${result.intent ? "ok" : "failed"}`);
}

export async function clearSearchCacheAction(formData: FormData) {
  const admin = await assertAdmin("search");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const before = db.searchCache?.length ?? 0;
    db.searchCache = id ? (db.searchCache ?? []).filter((row) => row.normalized !== id) : [];
    logAdminAction(db, admin, "cleared", "AI search cache", `${before - (db.searchCache?.length ?? 0)} entries removed`);
  });
  redirect("/admin/search-ai?saved=cache");
}

export async function setSearchReportStatusAction(formData: FormData) {
  const admin = await assertAdmin("search");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "reviewed");
  if (status !== "open" && status !== "reviewed" && status !== "dismissed") redirect("/admin/search-ai");
  mutateDb((db) => {
    const report = db.searchAiReports?.find((row) => row.id === id);
    if (!report) return;
    report.status = status;
    logAdminAction(db, admin, `search report ${status}`, report.query, report.aiName);
  });
  redirect("/admin/search-ai?saved=report");
}

/** Public: a visitor says the AI search suggested the wrong tool. */
export async function reportAiSearchAction(formData: FormData) {
  const user = await getCurrentUser();
  const query = String(formData.get("query") ?? "").trim().slice(0, 200);
  const aiName = String(formData.get("aiName") ?? "").trim().slice(0, 80);
  const aiId = String(formData.get("aiId") ?? "").trim() || null;
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300);
  const back = `/search?q=${encodeURIComponent(query)}`;
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);
  if (!reason) redirect(`${back}&reported=empty`);

  mutateDb((db) => {
    if (!Array.isArray(db.searchAiReports)) db.searchAiReports = [];
    db.searchAiReports.unshift({
      id: uid("sr"),
      query,
      aiId,
      aiName: aiName || "Not a match",
      reason,
      userId: user.id,
      createdAt: new Date().toISOString(),
      status: "open",
    });
    db.searchAiReports = db.searchAiReports.slice(0, 200);
  });
  redirect(`${back}&reported=1`);
}

/* =========================== 13. media =========================== */

export async function saveMediaAction(formData: FormData) {
  const admin = await assertAdmin("media");
  const url = String(formData.get("dataUrl") ?? "").trim();
  const name = String(formData.get("name") ?? "image").trim().slice(0, 80) || "image";
  const mime = String(formData.get("mime") ?? "image/jpeg").slice(0, 60);
  const bytes = Number(formData.get("bytes") ?? 0);
  const width = Number(formData.get("width") ?? 0) || undefined;
  const height = Number(formData.get("height") ?? 0) || undefined;

  if (!url.startsWith("data:image/") && !url.startsWith("/") && !/^https:\/\//.test(url)) {
    redirect("/admin/media?error=file");
  }
  if (url.length > 900000) redirect("/admin/media?error=large");

  mutateDb((db) => {
    if (!Array.isArray(db.media)) db.media = [];
    if (db.media.length >= 80) return;
    db.media.unshift({
      id: uid("media"),
      name,
      url,
      mime,
      bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : Math.round(url.length * 0.75),
      width,
      height,
      createdAt: new Date().toISOString(),
      uploadedBy: admin.name,
    });
    logAdminAction(db, admin, "uploaded", `Media: ${name}`, `${Math.round(url.length / 1024)} KB stored`);
  });
  redirect("/admin/media?saved=1");
}

export async function deleteMediaAction(formData: FormData) {
  const admin = await assertAdmin("media");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const item = db.media?.find((m) => m.id === id);
    db.media = (db.media ?? []).filter((m) => m.id !== id);
    if (item) logAdminAction(db, admin, "deleted", `Media: ${item.name}`, item.mime);
  });
  redirect("/admin/media?saved=deleted");
}

/* ======================== 14. pages, menu, socials ======================== */

export async function savePageAction(formData: FormData) {
  const admin = await assertAdmin("pages");
  const slug = String(formData.get("slug") ?? "");
  if (!(PAGE_SLUGS as readonly string[]).includes(slug)) redirect("/admin/pages?error=slug");
  const title = String(formData.get("title") ?? "").trim().slice(0, 90);
  if (!title) redirect(`/admin/pages?slug=${slug}&error=title`);
  const subtitle = String(formData.get("subtitle") ?? "").trim().slice(0, 220);
  const body = String(formData.get("body") ?? "").slice(0, 20000).trim();
  const seoDescription = String(formData.get("seoDescription") ?? "").trim().slice(0, 170);

  mutateDb((db) => {
    const page = {
      slug,
      title,
      subtitle,
      body,
      seoDescription,
      published: formData.get("published") === "on",
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    if (!Array.isArray(db.pages)) db.pages = [];
    const index = db.pages.findIndex((row) => row.slug === slug);
    if (index >= 0) db.pages[index] = page;
    else db.pages.push(page);
    logAdminAction(db, admin, "updated", `Page: ${title}`, `/${slug} · ${page.published ? "published" : "draft"}`);
  });
  revalidatePath(`/${slug}`);
  redirect(`/admin/pages?slug=${slug}&saved=1`);
}

export async function saveMenuAction(formData: FormData) {
  const admin = await assertAdmin("pages");
  const ids = formData.getAll("menuId").map(String);
  const labels = formData.getAll("menuLabel").map(String);
  const hrefs = formData.getAll("menuHref").map(String);
  const locations = formData.getAll("menuLocation").map(String);
  const visibleIndexes = new Set(formData.getAll("menuVisible").map(String));

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const items = labels
      .map((label, index) => {
        const href = (hrefs[index] ?? "").trim();
        const clean = label.trim().slice(0, 40);
        if (!clean || !href.startsWith("/")) return null;
        return {
          id: ids[index] || uid("menu"),
          label: clean,
          href: href.slice(0, 160),
          location: locations[index] === "footer" ? ("footer" as const) : ("header" as const),
          visible: visibleIndexes.has(String(index)),
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .slice(0, 24);
    db.settings = { ...settings, menu: items, updatedAt: new Date().toISOString(), updatedBy: admin.name };
    logAdminAction(db, admin, "updated", "Menu links", `${items.length} links`);
  });
  revalidatePath("/");
  redirect("/admin/pages?saved=menu");
}

export async function saveSocialsAction(formData: FormData) {
  const admin = await assertAdmin("pages");
  const labels = formData.getAll("socialLabel").map(String);
  const hrefs = formData.getAll("socialHref").map(String);
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const socials = labels
      .map((label, index) => {
        const href = (hrefs[index] ?? "").trim();
        const clean = label.trim().slice(0, 24);
        if (!clean || !/^https?:\/\//.test(href)) return null;
        return { id: uid("social"), label: clean, href: href.slice(0, 200) };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .slice(0, 8);
    db.settings = { ...settings, socials, updatedAt: new Date().toISOString(), updatedBy: admin.name };
    logAdminAction(db, admin, "updated", "Social links", `${socials.length} links`);
  });
  revalidatePath("/");
  redirect("/admin/pages?saved=socials");
}

/* ======================== 15. bulk upload ======================== */

function normalizePriceType(value: string): PriceType | null {
  const raw = value.trim().toLowerCase();
  if (raw === "free" || raw === "paid" || raw === "freemium") return raw;
  return null;
}

export async function bulkUploadAction(formData: FormData) {
  const admin = await assertAdmin("bulk");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) redirect("/admin/bulk?error=file");
  if (file.size > 3_000_000) redirect("/admin/bulk?error=large");

  const rows = parseCsv(await file.text());
  if (rows.length < 2) redirect("/admin/bulk?error=empty");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const index = (name: string) => header.indexOf(name);
  const cell = (row: string[], name: string) => {
    const at = index(name);
    return at >= 0 ? (row[at] ?? "").trim() : "";
  };
  const number = (row: string[], name: string) => {
    const value = Number(cell(row, name).replace(/[^0-9.]/g, ""));
    return Number.isFinite(value) ? value : 0;
  };

  let created = 0;
  let skipped = 0;
  mutateDb((db) => {
    const categories = getCategories(db);
    const names = new Set(db.ai.map((ai) => ai.name.trim().toLowerCase()));
    const taken = new Set(db.ai.map((ai) => ai.slug));
    for (const row of rows.slice(1)) {
      const name = cell(row, "name");
      if (!name) {
        skipped += 1;
        continue;
      }
      if (names.has(name.toLowerCase())) {
        skipped += 1;
        continue;
      }
      const rawCategory = cell(row, "category").toLowerCase();
      const category =
        categories.find((c) => c.slug === rawCategory || c.name.toLowerCase() === rawCategory) ?? categories[0];
      const priceType = normalizePriceType(cell(row, "price_type") || cell(row, "pricetype") || "freemium") ?? "freemium";
      const slug = uniqueSlug(slugify(cell(row, "slug") || name), [...taken]);
      taken.add(slug);
      names.add(name.toLowerCase());
      const today = new Date().toISOString().slice(0, 10);
      const id = `ai_${slug}`;
      const website = cell(row, "website") || cell(row, "website_url");
      const ai = {
        id,
        name: name.slice(0, 80),
        slug,
        logo: normalizeAiLogo(cell(row, "logo")) || "🤖",
        color: /^#[0-9a-f]{6}$/i.test(cell(row, "color")) ? cell(row, "color") : "#4F46E5",
        website: /^https?:\/\//.test(website) ? website : "",
        category: category.slug,
        priceType,
        description: cell(row, "description").slice(0, 600),
        bestFor: (cell(row, "best_for") || cell(row, "bestfor"))
          .split(/[;,]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 6),
        pros: [],
        cons: [],
        freeAlternativeId: null,
        sponsored: false,
        boost: 0,
        planPrice: number(row, "plan_price"),
        planPriceInr: number(row, "plan_price_inr"),
        unitCost: 0,
        visits: 0,
        createdAt: new Date().toISOString(),
        hidden: false,
      };
      db.ai.push(ai);
      db.models.push({
        id: uid("mdl"),
        aiId: id,
        name: `${ai.name} Standard`,
        slug: "standard",
        description: "Main plan imported from the bulk upload.",
        launchDate: today,
        bestFor: `${category.name} tasks`,
        priceType,
      });
      created += 1;
    }
    logAdminAction(
      db,
      admin,
      "bulk uploaded",
      `AI catalogue`,
      `${created} created · ${skipped} skipped (blank or duplicate)`,
    );
  });
  revalidatePath("/");
  revalidatePath("/admin/ai");
  redirect(`/admin/bulk?saved=upload&created=${created}&skipped=${skipped}`);
}

export async function bulkEditAction(formData: FormData) {
  const admin = await assertAdmin("bulk");
  const category = String(formData.get("category") ?? "all");
  const priceTypeRaw = String(formData.get("priceType") ?? "");
  const priceType = priceTypeRaw ? normalizePriceType(priceTypeRaw) : null;
  const planPriceInrRaw = String(formData.get("planPriceInr") ?? "").trim();
  const planPriceRaw = String(formData.get("planPrice") ?? "").trim();
  const boostRaw = String(formData.get("boost") ?? "").trim();
  if (!priceType && !planPriceInrRaw && !planPriceRaw && !boostRaw) redirect("/admin/bulk?error=nothing");

  let changed = 0;
  mutateDb((db) => {
    for (const ai of db.ai) {
      if (category !== "all" && ai.category !== category) continue;
      if (priceType) ai.priceType = priceType;
      if (planPriceInrRaw) ai.planPriceInr = Number(planPriceInrRaw.replace(/[^0-9.]/g, "")) || 0;
      if (planPriceRaw) ai.planPrice = Number(planPriceRaw.replace(/[^0-9.]/g, "")) || 0;
      if (boostRaw) ai.boost = Math.min(1, Math.max(0, Number(boostRaw) || 0));
      changed += 1;
    }
    logAdminAction(
      db,
      admin,
      "bulk edited",
      category === "all" ? "All AI" : `Category: ${category}`,
      `${changed} tools updated`,
    );
  });
  revalidatePath("/");
  redirect(`/admin/bulk?saved=edit&count=${changed}`);
}

export async function bulkDeleteAction(formData: FormData) {
  const admin = await assertAdmin("bulk");
  const category = String(formData.get("category") ?? "all");
  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") redirect("/admin/bulk?error=confirm");

  let removed = 0;
  mutateDb((db) => {
    const targets = db.ai.filter((ai) => category === "all" || ai.category === category);
    const ids = new Set(targets.map((ai) => ai.id));
    const modelIds = new Set(db.models.filter((m) => ids.has(m.aiId)).map((m) => m.id));
    db.ai = db.ai.filter((ai) => !ids.has(ai.id));
    db.models = db.models.filter((m) => !ids.has(m.aiId));
    db.ratings = db.ratings.filter(
      (r) => !ids.has(r.aiId ?? "") && (!r.modelId || !modelIds.has(r.modelId)),
    );
    db.prompts = db.prompts.filter((p) => !ids.has(p.aiId));
    db.bookmarks = db.bookmarks.filter((b) => !ids.has(b.aiId));
    db.follows = db.follows.filter((f) => !ids.has(f.aiId));
    db.priceAlerts = (db.priceAlerts ?? []).filter((row) => !ids.has(row.aiId));
    db.priceHistory = (db.priceHistory ?? []).filter((row) => !ids.has(row.aiId));
    db.claimRequests = (db.claimRequests ?? []).filter((row) => !ids.has(row.aiId));
    db.toolSubmissions = (db.toolSubmissions ?? []).filter((row) => !row.aiId || !ids.has(row.aiId));
    db.reviewReplies = (db.reviewReplies ?? []).filter((row) => !ids.has(row.aiId));
    db.aiVisits = (db.aiVisits ?? []).filter((row) => !ids.has(row.aiId));
    removed = targets.length;
    logAdminAction(
      db,
      admin,
      "bulk deleted",
      category === "all" ? "All AI" : `Category: ${category}`,
      `${removed} tools and their ratings removed`,
    );
  });
  revalidatePath("/");
  redirect(`/admin/bulk?saved=delete&count=${removed}`);
}

/* ======================= 16. gamification ======================= */

export async function saveGamificationAction(formData: FormData) {
  const admin = await assertAdmin("gamification");
  const int = (key: string, fallback: number, min: number, max: number) => {
    const value = Number(formData.get(key) ?? fallback);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
  };
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      gamification: {
        ...settings.gamification,
        enabled: formData.get("enabled") === "on",
        pointsPerRating: int("pointsPerRating", 10, 0, 1000),
        pointsPerReview: int("pointsPerReview", 20, 0, 1000),
        badgeTopReviewer: int("badgeTopReviewer", 100, 0, 100000),
        badgeExpert: int("badgeExpert", 300, 0, 100000),
        newUserDays: int("newUserDays", 7, 0, 365),
        topContributorsEnabled: formData.get("topContributorsEnabled") === "on",
        monthlyReset: formData.get("monthlyReset") === "on",
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(db, admin, "updated", "Gamification", `Rating ${formData.get("pointsPerRating")} pts · review ${formData.get("pointsPerReview")} pts`);
  });
  revalidatePath("/contributors");
  redirect("/admin/gamification?saved=1");
}

export async function resetLeaderboardAction() {
  const admin = await assertAdmin("gamification");
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const at = new Date().toISOString();
    db.settings = { ...settings, gamification: { ...settings.gamification, lastResetAt: at } };
    logAdminAction(db, admin, "reset leaderboard", "Top contributors", `Season restarted ${at.slice(0, 10)}`);
  });
  revalidatePath("/contributors");
  redirect("/admin/gamification?saved=reset");
}

/* ======================= 17. spam & security ======================= */

export async function saveSecurityAction(formData: FormData) {
  const admin = await assertAdmin("security");
  const blocked = normalizeIpList([String(formData.get("blockedIps") ?? "")]);
  const words = normalizeWordList([String(formData.get("badWords") ?? "")]);
  const threshold = Number(formData.get("ipRatingThreshold") ?? 100);
  const badWordAction = formData.get("badWordAction") === "hide" ? "hide" : "pending";
  // Google credentials live in settings because the owner manages them from this page.
  // A blank secret field keeps the stored one, so the value is never rendered back.
  const googleClientId = String(formData.get("googleClientId") ?? "").trim().slice(0, 300);
  const googleSecretInput = String(formData.get("googleClientSecret") ?? "").trim().slice(0, 300);
  const clearGoogleSecret = formData.get("clearGoogleSecret") === "on";
  // Email login can be paused, but the login page warns before anyone locks themselves out.
  const emailLogin = formData.get("emailLogin") === "on";

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const googleClientSecret = clearGoogleSecret
      ? ""
      : googleSecretInput || settings.security.googleClientSecret;
    // Google sign-in only stays on with both halves of the OAuth client present.
    const googleLogin = formData.get("googleLogin") === "on" && Boolean(googleClientId) && Boolean(googleClientSecret);
    db.settings = {
      ...settings,
      security: {
        ...settings.security,
        ipBlockEnabled: formData.get("ipBlockEnabled") === "on",
        ipRatingThreshold: Number.isFinite(threshold) ? Math.min(10000, Math.max(1, Math.floor(threshold))) : 100,
        blockedIps: blocked,
        badWords: words,
        badWordAction,
        googleLogin,
        googleClientId,
        googleClientSecret,
        emailLogin,
        magicLink: formData.get("magicLink") === "on",
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Spam & security",
      `${blocked.length} blocked IPs · ${words.length} bad words · bad word action ${badWordAction} · Google sign-in ${googleLogin ? "on" : "off"}`,
    );
  });
  redirect("/admin/security?saved=1");
}

export async function unblockIpAction(formData: FormData) {
  const admin = await assertAdmin("security");
  const ip = String(formData.get("ip") ?? "");
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      security: { ...settings.security, blockedIps: settings.security.blockedIps.filter((row) => row !== ip) },
    };
    logAdminAction(db, admin, "unblocked", `IP ${ip}`, "Removed from the block list");
  });
  redirect("/admin/security?saved=1");
}

export async function blockIpAction(formData: FormData) {
  const admin = await assertAdmin("security");
  const [ip] = normalizeIpList([String(formData.get("ip") ?? "")]);
  if (!ip) redirect("/admin/security?error=ip");
  mutateDb((db) => {
    const settings = getSiteSettings(db);
    const blockedIps = [...new Set([...settings.security.blockedIps, ip])].slice(0, 200);
    db.settings = { ...settings, security: { ...settings.security, blockedIps } };
    logAdminAction(db, admin, "blocked", `IP ${ip}`, "Added to the block list");
  });
  redirect("/admin/security?saved=1");
}

export async function setLogoMediaAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const item = db.media?.find((row) => row.id === id);
    if (!item) return;
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      appearance: { ...settings.appearance, logoImage: item.url },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(db, admin, "updated", "Site logo", `Media: ${item.name}`);
  });
  revalidatePath("/");
  redirect("/admin/appearance?saved=logo");
}

/* ================= 19. backup, restore & changelog ================= */

export async function restoreBackupAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  if (String(formData.get("confirm") ?? "").trim() !== "RESTORE") redirect("/admin/export?error=confirm");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) redirect("/admin/export?error=file");
  if (file.size > 8_000_000) redirect("/admin/export?error=large");

  let parsed: Partial<DB>;
  try {
    parsed = JSON.parse(await file.text()) as Partial<DB>;
  } catch {
    redirect("/admin/export?error=parse");
  }
  if (!Array.isArray(parsed.ai) || !Array.isArray(parsed.ratings) || !Array.isArray(parsed.users)) {
    redirect("/admin/export?error=shape");
  }

  let counts = { ai: 0, ratings: 0, users: 0 };
  mutateDb((db) => {
    const currentAdmin = db.users.find((user) => user.id === admin.id) ?? admin;
    const backupAdmin = parsed.users!.find(
      (user) => user.id === currentAdmin.id || user.email.toLowerCase() === currentAdmin.email.toLowerCase(),
    );
    const users: import("@/lib/types").User[] = parsed.users!.map((user) => {
      const existing = db.users.find(
        (row) => row.id === user.id || row.email.toLowerCase() === user.email.toLowerCase(),
      );
      if (backupAdmin && user.id === backupAdmin.id) {
        return { ...user, role: "admin" as const, banned: false, passwordHash: currentAdmin.passwordHash };
      }
      // Backups never contain password hashes, so keep the live hash for known accounts.
      return { ...user, passwordHash: user.passwordHash ?? existing?.passwordHash };
    });
    if (!users.some((user) => user.id === currentAdmin.id)) users.push(currentAdmin);

    db.version = parsed.version ?? 1;
    db.ai = parsed.ai!;
    db.models = parsed.models ?? [];
    db.ratings = parsed.ratings!;
    db.posts = parsed.posts ?? [];
    db.prompts = parsed.prompts ?? [];
    db.bookmarks = parsed.bookmarks ?? [];
    db.follows = parsed.follows ?? [];
    db.users = users;
    db.rateEvents = parsed.rateEvents ?? [];
    db.authEvents = parsed.authEvents ?? [];
    db.settings = getSiteSettings(parsed as DB);
    db.categories = parsed.categories;
    db.searchLogs = parsed.searchLogs ?? [];
    db.notifications = parsed.notifications ?? [];
    db.emailOutbox = parsed.emailOutbox ?? [];
    db.searchCache = parsed.searchCache ?? [];
    db.searchAiReports = parsed.searchAiReports ?? [];
    db.searchRequests = parsed.searchRequests ?? [];
    db.media = parsed.media ?? [];
    db.pages = parsed.pages ?? [];
    db.traffic = parsed.traffic ?? [];
    db.feedback = parsed.feedback ?? [];
    db.pointEvents = parsed.pointEvents ?? [];
    db.changelog = parsed.changelog ?? [];
    db.adminLog = parsed.adminLog ?? [];
    db.appPricing = parsed.appPricing ?? {};
    db.priceHistory = parsed.priceHistory ?? [];
    db.priceAlerts = parsed.priceAlerts ?? [];
    db.subscribers = parsed.subscribers ?? [];
    db.claimRequests = parsed.claimRequests ?? [];
    db.reviewReplies = parsed.reviewReplies ?? [];
    db.aiVisits = parsed.aiVisits ?? [];
    db.toolSubmissions = parsed.toolSubmissions ?? [];
    db.pricingReports = parsed.pricingReports ?? [];
    counts = { ai: db.ai.length, ratings: db.ratings.length, users: db.users.length };
    logAdminAction(
      db,
      currentAdmin,
      "restored",
      "Database backup",
      `${counts.ai} AI · ${counts.ratings} ratings · ${counts.users} users restored`,
    );
  });
  await flushPendingWrites();
  revalidatePath("/");
  redirect(`/admin/export?restored=${counts.ai}`);
}

export async function saveChangelogAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  const id = String(formData.get("id") ?? "");
  const version = String(formData.get("version") ?? "").trim().slice(0, 24);
  const title = String(formData.get("title") ?? "").trim().slice(0, 120);
  const body = String(formData.get("body") ?? "").trim().slice(0, 3000);
  if (!title) redirect("/admin/export?error=changelog");
  mutateDb((db) => {
    if (!Array.isArray(db.changelog)) db.changelog = [];
    const payload = {
      version: version || "update",
      title,
      body,
      published: formData.get("published") === "on",
    };
    const index = id ? db.changelog.findIndex((row) => row.id === id) : -1;
    if (index >= 0) db.changelog[index] = { ...db.changelog[index], ...payload };
    else db.changelog.unshift({ id: uid("cl"), at: new Date().toISOString(), ...payload });
    db.changelog = db.changelog.slice(0, 60);
    logAdminAction(db, admin, "updated", `Changelog: ${title}`, payload.version);
  });
  revalidatePath("/changelog");
  redirect("/admin/export?saved=changelog");
}

export async function deleteChangelogAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const row = db.changelog?.find((entry) => entry.id === id);
    db.changelog = (db.changelog ?? []).filter((entry) => entry.id !== id);
    if (row) logAdminAction(db, admin, "deleted", `Changelog: ${row.title}`, row.version);
  });
  revalidatePath("/changelog");
  redirect("/admin/export?saved=changelog");
}

/* ========================= 20. appearance ========================= */

export async function saveAppearanceAction(formData: FormData) {
  const admin = await assertAdmin("settings");
  // Site prices are fixed to US dollars; the field is no longer editable.
  const currency = "USD" as const;
  const theme = String(formData.get("theme") ?? "light") === "dark" ? "dark" : "light";
  const accentRaw = String(formData.get("accent") ?? "indigo");
  const accent = (["indigo", "cyan", "emerald", "rose", "amber"] as const).includes(
    accentRaw as "indigo" | "cyan" | "emerald" | "rose" | "amber",
  )
    ? (accentRaw as "indigo" | "cyan" | "emerald" | "rose" | "amber")
    : "indigo";
  const logoImage = String(formData.get("logoImage") ?? "").trim();
  const festiveLogo = String(formData.get("festiveLogo") ?? "").trim();
  const rateInput = Number(formData.get("usdRate"));
  const usdRate = Number.isFinite(rateInput) && rateInput >= 1 && rateInput <= 1000 ? Math.round(rateInput * 100) / 100 : null;
  const validUrl = (value: string) =>
    !value || value.startsWith("/") || value.startsWith("data:image/") || /^https:\/\//.test(value);
  if (!validUrl(logoImage) || !validUrl(festiveLogo)) redirect("/admin/appearance?error=logo");

  mutateDb((db) => {
    const settings = getSiteSettings(db);
    db.settings = {
      ...settings,
      appearance: {
        ...settings.appearance,
        currency,
        theme,
        accent,
        logoImage: logoImage.slice(0, 900000),
        festiveLogo: festiveLogo.slice(0, 900000),
        festiveLogoUntil: String(formData.get("festiveLogoUntil") ?? "").trim() || null,
        usdRate: usdRate ?? settings.appearance.usdRate,
      },
      updatedAt: new Date().toISOString(),
      updatedBy: admin.name,
    };
    logAdminAction(
      db,
      admin,
      "updated",
      "Appearance",
      `${currency} · ${theme} theme · ${accent} accent · ${usdRate ?? settings.appearance.usdRate} local per $1${logoImage ? " · custom logo" : ""}`,
    );
  });
  await flushPendingWrites();
  revalidatePath("/");
  redirect("/admin/appearance?saved=1");
}

/* ========================== 21. feedback ========================== */

export async function submitFeedbackAction(formData: FormData) {
  const kindRaw = String(formData.get("kind") ?? "contact");
  const kind: FeedbackKind = kindRaw === "feature" || kindRaw === "bug" ? kindRaw : "contact";
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 140);
  const message = String(formData.get("message") ?? "").trim().slice(0, 2000);
  const page = String(formData.get("page") ?? "").trim().slice(0, 200);
  const screenshot = String(formData.get("screenshot") ?? "").trim().slice(0, 500);
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || message.length < 5) {
    redirect(`/contact?error=fields&type=${kind}`);
  }
  if (screenshot && !/^https?:\/\//.test(screenshot) && !screenshot.startsWith("/")) {
    redirect(`/contact?error=screenshot&type=${kind}`);
  }

  const user = await getCurrentUser();
  mutateDb((db) => {
    if (!Array.isArray(db.feedback)) db.feedback = [];
    db.feedback.unshift({
      id: uid("fb"),
      kind,
      name,
      email,
      message,
      page: page.startsWith("/") ? page : "",
      screenshot: screenshot || undefined,
      userId: user?.id ?? null,
      status: "new",
      createdAt: new Date().toISOString(),
    });
    db.feedback = db.feedback.slice(0, 300);
  });
  redirect(`/contact?sent=${kind}`);
}

export async function setFeedbackStatusAction(formData: FormData) {
  const admin = await assertAdmin("feedback");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "new");
  if (!["new", "approved", "rejected", "done"].includes(status)) redirect("/admin/feedback");
  mutateDb((db) => {
    const row = db.feedback?.find((item) => item.id === id);
    if (!row) return;
    row.status = status as "new" | "approved" | "rejected" | "done";
    logAdminAction(db, admin, `feedback ${status}`, `${row.kind}: ${row.name}`, row.message.slice(0, 80));
  });
  redirect("/admin/feedback?saved=1");
}

export async function deleteFeedbackAction(formData: FormData) {
  const admin = await assertAdmin("feedback");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const row = db.feedback?.find((item) => item.id === id);
    db.feedback = (db.feedback ?? []).filter((item) => item.id !== id);
    if (row) logAdminAction(db, admin, "deleted", `Feedback: ${row.name}`, row.kind);
  });
  redirect("/admin/feedback?saved=1");
}

/* ======================= pricing reports ======================= */

/** Public: report a wrong subscription plan or API/model price. */
export async function submitPricingReportAction(formData: FormData) {
  const typeRaw = String(formData.get("targetType") ?? "");
  const targetType = typeRaw === "model" || typeRaw === "app" ? typeRaw : "ai";
  const targetId = String(formData.get("targetId") ?? "").slice(0, 120);
  const targetName = String(formData.get("targetName") ?? "").slice(0, 120);
  const backRaw = String(formData.get("back") ?? "/");
  const back =
    backRaw.startsWith("/") && !backRaw.startsWith("//") ? backRaw.split(/[?#]/)[0] || "/" : "/";
  const message = String(formData.get("message") ?? "").trim().slice(0, 500);

  if (!targetId || message.length < 5) redirect(`${back}?pricingReport=short#pricing`);

  const user = await getCurrentUser();
  const ip = await requestIp();
  mutateDb((db) => {
    if (!Array.isArray(db.pricingReports)) db.pricingReports = [];
    const duplicate = db.pricingReports.some(
      (row) =>
        row.ip === ip &&
        row.targetType === targetType &&
        row.targetId === targetId &&
        row.message === message &&
        Date.now() - +new Date(row.createdAt) < 10 * 60 * 1000,
    );
    if (!duplicate) {
      db.pricingReports.unshift({
        id: uid("prc"),
        targetType,
        targetId,
        targetName: targetName || targetId,
        message,
        userId: user?.id ?? null,
        userName: user?.name ?? "Guest visitor",
        email: user?.email ?? "",
        ip,
        status: "open",
        createdAt: new Date().toISOString(),
      });
      db.pricingReports = db.pricingReports.slice(0, 400);
    }
  });
  revalidatePath("/admin/pricing");
  redirect(`${back}?pricingReport=sent#pricing`);
}

export async function setPricingReportStatusAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "open");
  if (!["open", "fixed", "dismissed"].includes(status)) redirect("/admin/pricing");
  mutateDb((db) => {
    const row = db.pricingReports?.find((item) => item.id === id);
    if (!row) return;
    row.status = status as "open" | "fixed" | "dismissed";
    row.resolvedAt = status === "open" ? null : new Date().toISOString();
    logAdminAction(db, admin, `pricing report ${status}`, row.targetName, row.message.slice(0, 80));
  });
  revalidatePath("/admin/pricing");
  redirect("/admin/pricing?saved=1");
}

export async function deletePricingReportAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const row = db.pricingReports?.find((item) => item.id === id);
    db.pricingReports = (db.pricingReports ?? []).filter((item) => item.id !== id);
    if (row) logAdminAction(db, admin, "pricing report deleted", row.targetName, row.message.slice(0, 60));
  });
  redirect("/admin/pricing?saved=1");
}

/* ===================== public notification inbox ===================== */

export async function markNotificationsReadAction() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/notifications");
  mutateDb((db) => {
    for (const notification of db.notifications ?? []) {
      if (notification.audience === "staff" && user.role === "user") continue;
      const readBy = notification.readBy ?? [];
      if (!readBy.includes(user.id)) {
        notification.readBy = [...readBy, user.id].slice(-500);
      }
    }
  });
  revalidatePath("/notifications");
  redirect("/notifications");
}

/* ==================== community: tool submissions ==================== */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmail(value: string) {
  return EMAIL_RE.test(value.trim()) && value.trim().length <= 160;
}

/** Accepts "example.com" or a full URL and returns a canonical https URL. */
function normalizeUrl(value: string) {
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

/** Emails everyone watching this tool when an admin changes its price. */
function notifyPriceWatchers(db: DB, ai: { id: string; name: string; slug: string; planPrice: number }, previousPrice: number) {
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

export async function submitToolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Please sign in to submit an AI tool." };
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const website = normalizeUrl(String(formData.get("website") ?? ""));
  const category = String(formData.get("category") ?? "").trim();
  const priceTypeRaw = String(formData.get("priceType") ?? "freemium");
  const priceType: PriceType = priceTypeRaw === "free" || priceTypeRaw === "paid" ? priceTypeRaw : "freemium";
  const planPrice = Math.min(10000, Math.max(0, Number(formData.get("planPrice") ?? 0) || 0));
  const description = String(formData.get("description") ?? "").trim().slice(0, 900);
  const logo = normalizeAiLogo(String(formData.get("logo") ?? "")) || "🤖";
  const submitterName = user.name || user.email;
  const submitterEmail = user.email;

  if (name.length < 2) return { ok: false, error: "Please enter the tool name." };
  if (!website) return { ok: false, error: "Please enter a valid website, for example example.com." };
  if (description.length < 20) return { ok: false, error: "Please describe the tool in at least 20 characters." };

  const db = readDb();
  const categories = getCategories(db);
  if (!categories.some((row) => row.slug === category)) return { ok: false, error: "Please choose a category." };
  const duplicate = (db.toolSubmissions ?? []).find(
    (row) => row.status === "pending" && row.name.toLowerCase() === name.toLowerCase(),
  );
  if (duplicate) {
    return { ok: true, message: "This tool is already waiting for admin approval. Thanks for the nudge!" };
  }

  mutateDb((draft) => {
    if (!Array.isArray(draft.toolSubmissions)) draft.toolSubmissions = [];
    draft.toolSubmissions.unshift({
      id: uid("sub"),
      name,
      logo,
      website,
      category,
      priceType,
      planPrice,
      description,
      submitterName,
      submitterEmail,
      userId: user.id,
      status: "pending",
      note: "",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
    });
    pushNotification(draft, {
      title: `New tool submitted: ${name}`,
      body: `${submitterName} suggested ${name}. It goes live only after admin approval. Review it in Submissions.`,
      href: "/admin/submissions",
      kind: "system",
      audience: "staff",
    });
  });
  revalidatePath("/admin/submissions");
  return {
    ok: true,
    message: "Thanks! Your tool is waiting for admin approval — it goes live only after an admin approves it.",
  };
}

export async function reviewToolSubmissionAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "reject");
  let slugOut = "";

  mutateDb((db) => {
    const row = (db.toolSubmissions ?? []).find((item) => item.id === id);
    if (!row || row.status !== "pending") return;
    row.reviewedAt = new Date().toISOString();
    row.reviewedBy = admin.name;
    if (decision !== "approve") {
      row.status = "rejected";
      logAdminAction(db, admin, "rejected submission", row.name, row.submitterEmail);
      return;
    }

    const settings = getSiteSettings(db);
    const slug = uniqueSlug(slugify(row.name), db.ai.map((a) => a.slug));
    const aiId = `ai_${slug}`;
    const category = getCategories(db).find((c) => c.slug === row.category);
    const created: DB["ai"][number] = {
      id: aiId,
      name: row.name,
      slug,
      logo: normalizeAiLogo(row.logo ?? "") || "✦",
      color: "#4F46E5",
      website: row.website,
      category: row.category,
      priceType: row.priceType,
      description: row.description,
      bestFor: [category?.name ?? "General tasks"],
      pros: ["Suggested by the community and checked by the editors", "Clear pricing published on the official site"],
      cons: ["New listing — only a few user ratings so far", "Confirm current limits on the official site"],
      freeAlternativeId: null,
      sponsored: false,
      boost: 0,
      planPrice: row.planPrice,
      planPriceInr: Math.round(row.planPrice * (settings.appearance.usdRate || 88)),
      unitCost: 0,
      visits: 0,
      createdAt: new Date().toISOString(),
      plans: [],
      platforms: ["web"],
    };
    db.ai.push(created);
    db.models.push({
      id: `md_${slug}_core`,
      aiId,
      name: `${row.name} Core`,
      slug: "core",
      description: row.description.slice(0, 320),
      launchDate: new Date().toISOString().slice(0, 10),
      bestFor: category?.name ?? "General tasks",
      priceType: row.priceType,
    });
    row.status = "approved";
    row.aiId = aiId;
    slugOut = slug;
    recordPriceSnapshot(db, created);
    if (settings.notificationsAuto) {
      pushNotification(db, {
        title: `New AI added: ${row.name}`,
        body: `${row.name} is now listed under ${category?.name ?? row.category}. Rate it and help the ranking.`,
        href: `/ai/${slug}`,
        kind: "ai",
        auto: true,
      });
    }
    logAdminAction(db, admin, "approved submission", `AI: ${row.name}`, `Suggested by ${row.submitterEmail}`);
  });

  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/admin/submissions");
  if (slugOut) revalidatePath(`/ai/${slugOut}`);
  redirect(`/admin/submissions?saved=${decision === "approve" ? "approved" : "rejected"}`);
}

/* ==================== catalogue contributions ==================== */

/** Signed-in users send plans, models, pricing and apps here; nothing goes public before review. */
export async function submitContributionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Please sign in to send this to the editors." };

  const type = contributionType(String(formData.get("type") ?? ""));
  if (!type || type === "ai") return { ok: false, error: "Choose what you want to add." };

  const db = readDb();
  const aiId = String(formData.get("aiId") ?? "");
  const ai = aiId ? db.ai.find((row) => row.id === aiId) : undefined;
  if ((type === "plan" || type === "model" || type === "pricing") && !ai) {
    return { ok: false, error: "This listing was not found. Open the page again and retry." };
  }

  const note = String(formData.get("note") ?? "").trim().slice(0, 900);
  if (note.length < 8) {
    return { ok: false, error: "Add a short note so an editor can check it without researching everything." };
  }

  let title = String(formData.get("title") ?? "").trim().slice(0, 80);
  if (type === "pricing" && ai) title = `${ai.name} pricing`;
  if (title.length < 2) {
    return { ok: false, error: type === "plan" ? "Enter the plan name." : "Enter the name." };
  }

  const website = normalizeUrl(String(formData.get("website") ?? ""));
  const sourceUrl = normalizeUrl(String(formData.get("sourceUrl") ?? ""));
  const priceRaw = String(formData.get("priceMonthly") ?? "").trim();
  const priceMonthly = Math.min(1000000, Math.max(0, Number(priceRaw) || 0));
  const priceYearlyRaw = String(formData.get("priceYearly") ?? "").trim();
  const priceInrRaw = String(formData.get("priceInr") ?? "").trim();
  const priceTypeRaw = String(formData.get("priceType") ?? "freemium");
  const priceType: PriceType = priceTypeRaw === "free" || priceTypeRaw === "paid" ? priceTypeRaw : "freemium";

  let category = String(formData.get("category") ?? "").trim();
  let appKind: "mobile" | "desktop" = "mobile";
  let group = "";
  let platforms: string[] = [];

  if (type === "pricing" && !priceRaw) {
    return { ok: false, error: "Enter the current starting price in USD per month (0 for free)." };
  }

  if (type === "app") {
    appKind = String(formData.get("appKind") ?? "") === "desktop" ? "desktop" : "mobile";
    if (!website) return { ok: false, error: "Enter the official website, for example example.com." };
    const categories = getCategories(db);
    if (!categories.some((row) => row.slug === category)) return { ok: false, error: "Please choose a category." };
    const groups = appKind === "mobile" ? MOBILE_GROUPS : DESKTOP_GROUPS;
    group = groups.some((row) => row.key === String(formData.get("group") ?? ""))
      ? String(formData.get("group"))
      : groups[0]?.key ?? "utility";
    platforms =
      appKind === "mobile"
        ? ["Android", "iOS"]
        : ["Windows", "macOS", "Linux"];
  } else {
    category = ai?.category ?? category;
  }

  const duplicate = (db.contributions ?? []).find(
    (row) =>
      row.status === "pending" &&
      row.type === type &&
      row.userId === user.id &&
      (row.aiId ?? "") === (ai?.id ?? "") &&
      row.title.toLowerCase() === title.toLowerCase(),
  );
  if (duplicate) {
    return { ok: true, message: "You already sent this one — it is still waiting for an editor." };
  }

  mutateDb((draft) => {
    if (!Array.isArray(draft.contributions)) draft.contributions = [];
    draft.contributions.unshift({
      id: uid("req"),
      type,
      status: "pending",
      aiId: ai?.id ?? null,
      aiName: ai?.name,
      title,
      website: website || undefined,
      category: category || undefined,
      appKind: type === "app" ? appKind : undefined,
      group: type === "app" ? group : undefined,
      platforms: type === "app" ? platforms : undefined,
      priceType: type === "model" || type === "app" ? priceType : undefined,
      priceMonthly: type === "plan" || type === "pricing" ? priceMonthly : undefined,
      priceYearly: type === "plan" ? (priceYearlyRaw ? Math.max(0, Number(priceYearlyRaw) || 0) : null) : undefined,
      priceInr: type === "plan" || type === "pricing" ? (priceInrRaw ? Math.max(0, Number(priceInrRaw) || 0) : null) : undefined,
      note,
      sourceUrl: sourceUrl || undefined,
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      reviewNote: "",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
    });
    pushNotification(draft, {
      title: `${CONTRIBUTION_LABEL[type]} suggested: ${title}`,
      body: `${user.name} sent a ${CONTRIBUTION_LABEL[type].toLowerCase()}${ai ? ` for ${ai.name}` : ""}. Review it in Submissions.`,
      href: "/admin/submissions",
      kind: "system",
      audience: "staff",
    });
  });
  revalidatePath("/admin/submissions");
  if (ai) revalidatePath(`/ai/${ai.slug}`);
  return { ok: true, message: "Sent to the editors. It stays private until an admin approves it." };
}

/** Admin decision on a contribution; approving writes straight into the live catalogue. */
export async function reviewContributionAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "reject");
  const reviewNote = String(formData.get("reviewNote") ?? "").trim().slice(0, 300);
  const backRaw = String(formData.get("back") ?? "/admin/submissions");
  const back = backRaw.startsWith("/admin") ? backRaw : "/admin/submissions";
  let touchedSlug = "";

  mutateDb((db) => {
    const row = (db.contributions ?? []).find((item) => item.id === id);
    if (!row || row.status !== "pending") return;
    row.reviewedAt = new Date().toISOString();
    row.reviewedBy = admin.name;
    row.reviewNote = reviewNote;

    if (decision !== "approve") {
      row.status = "rejected";
      logAdminAction(db, admin, "rejected contribution", `${CONTRIBUTION_LABEL[row.type]}: ${row.title}`, row.userEmail);
      return;
    }

    const ai = row.aiId ? db.ai.find((item) => item.id === row.aiId) : undefined;
    if ((row.type === "plan" || row.type === "model" || row.type === "pricing") && !ai) {
      row.status = "rejected";
      row.reviewNote = reviewNote || "The listing no longer exists.";
      return;
    }

    if (row.type === "plan" && ai) {
      if (!Array.isArray(ai.plans)) ai.plans = [];
      ai.plans.push({
        id: uid("plan"),
        name: row.title,
        priceMonthly: row.priceMonthly ?? 0,
        priceYearly: row.priceYearly ?? null,
        priceInr: row.priceInr ?? null,
        note: row.note,
      });
      row.resultId = ai.slug;
      touchedSlug = ai.slug;
    } else if (row.type === "model" && ai) {
      const taken = db.models.filter((model) => model.aiId === ai.id).map((model) => model.slug);
      const slug = uniqueSlug(slugify(row.title), taken);
      db.models.push({
        id: uid("mdl"),
        aiId: ai.id,
        name: row.title,
        slug,
        description: row.note.slice(0, 320),
        launchDate: row.createdAt.slice(0, 10),
        bestFor: row.note.slice(0, 60),
        priceType: row.priceType ?? ai.priceType,
      });
      row.resultId = slug;
      touchedSlug = ai.slug;
    } else if (row.type === "pricing" && ai) {
      const beforePrice = Number(ai.planPrice) || 0;
      ai.planPrice = row.priceMonthly ?? 0;
      ai.planPriceInr =
        row.priceInr ?? Math.round(ai.planPrice * (getSiteSettings(db).appearance.usdRate || 88));
      if (recordPriceSnapshot(db, ai)) notifyPriceWatchers(db, ai, beforePrice);
      row.resultId = ai.slug;
      touchedSlug = ai.slug;
    } else if (row.type === "app") {
      if (!Array.isArray(db.customApps)) db.customApps = [];
      const taken = allApps(db.customApps).map((entry) => entry.slug);
      const slug = uniqueSlug(slugify(row.title), taken);
      const kind = row.appKind === "desktop" ? "desktop" : "mobile";
      const entry: AppEntry = {
        name: row.title,
        slug,
        group: row.group || "utility",
        price: row.priceType ?? "freemium",
        website: row.website ?? "",
        note: row.note.slice(0, 200),
        platforms: row.platforms?.length
          ? row.platforms
          : kind === "mobile"
            ? ["Android", "iOS"]
            : ["Windows", "macOS", "Linux"],
        kind,
        color: "#4F46E5",
        emoji: kind === "mobile" ? "📱" : "💻",
      };
      db.customApps.push(entry);
      row.resultId = slug;
    }

    row.status = "approved";
    logAdminAction(db, admin, "approved contribution", `${CONTRIBUTION_LABEL[row.type]}: ${row.title}`, `Sent by ${row.userEmail}`);
  });

  await flushPendingWrites();
  revalidatePath("/admin/submissions");
  revalidatePath("/");
  revalidatePath("/admin/apps");
  if (touchedSlug) revalidatePath(`/ai/${touchedSlug}`);
  redirect(`${back}?saved=contribution-${decision === "approve" ? "approved" : "rejected"}`);
}

/* ==================== community: vendor claims ==================== */

export async function claimListingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const aiId = String(formData.get("aiId") ?? "");
  const vendorName = String(formData.get("vendorName") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const message = String(formData.get("message") ?? "").trim().slice(0, 500);

  if (vendorName.length < 2) return { ok: false, error: "Please enter your name or company." };
  if (!isEmail(email)) return { ok: false, error: "Please enter a valid work email." };

  const db = readDb();
  const ai = db.ai.find((row) => row.id === aiId);
  if (!ai) return { ok: false, error: "This listing no longer exists." };
  if (ai.claim) return { ok: false, error: "This listing is already claimed. Contact us if the claim is wrong." };
  const pending = (db.claimRequests ?? []).find(
    (row) => row.aiId === aiId && row.status === "pending" && row.email.toLowerCase() === email.toLowerCase(),
  );
  if (pending) return { ok: true, message: "Your claim is already in review. We will email you once it is approved." };

  mutateDb((draft) => {
    if (!Array.isArray(draft.claimRequests)) draft.claimRequests = [];
    draft.claimRequests.unshift({
      id: uid("clm"),
      aiId,
      aiName: ai.name,
      vendorName,
      email,
      message,
      status: "pending",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
    });
    pushNotification(draft, {
      title: `Listing claim: ${ai.name}`,
      body: `${vendorName} (${email}) wants to claim this listing.`,
      href: "/admin/submissions",
      kind: "system",
      audience: "staff",
    });
  });
  revalidatePath("/admin/submissions");
  return { ok: true, message: "Claim submitted. Once approved you can reply to reviews from this page." };
}

export async function reviewClaimAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "reject");

  mutateDb((db) => {
    const row = (db.claimRequests ?? []).find((item) => item.id === id);
    if (!row || row.status !== "pending") return;
    row.reviewedAt = new Date().toISOString();
    row.reviewedBy = admin.name;
    const ai = db.ai.find((item) => item.id === row.aiId);
    if (decision !== "approve" || !ai || ai.claim) {
      row.status = "rejected";
      logAdminAction(db, admin, "rejected claim", row.aiName, row.email);
      return;
    }
    row.status = "approved";
    ai.claim = { vendorName: row.vendorName, email: row.email, at: new Date().toISOString() };
    for (const other of db.claimRequests ?? []) {
      if (other.aiId === row.aiId && other.id !== row.id && other.status === "pending") other.status = "rejected";
    }
    logAdminAction(db, admin, "approved claim", `AI: ${row.aiName}`, row.vendorName);
  });
  await flushPendingWrites();
  revalidatePath("/admin/submissions");
  redirect(`/admin/submissions?saved=${decision === "approve" ? "claimed" : "claim-rejected"}`);
}

export async function replyToReviewAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // The owner session has its own cookie (scoped to /owner), so a reply typed in
  // the owner dashboard never carries the site-user cookie and vice versa.
  const [user, owner] = await Promise.all([getCurrentUser(), getCurrentOwner()]);
  if (!user && !owner) return { ok: false, error: "Please log in to reply." };
  const ratingId = String(formData.get("ratingId") ?? "");
  const body = String(formData.get("body") ?? "").trim().slice(0, 600);
  if (body.length < 10) return { ok: false, error: "Please write at least 10 characters." };

  const db = readDb();
  const rating = db.ratings.find((row) => row.id === ratingId);
  if (!rating) return { ok: false, error: "That review no longer exists." };
  const model = db.models.find((row) => row.id === rating.modelId);
  const ai = model
    ? db.ai.find((row) => row.id === model.aiId)
    : rating.aiId
      ? db.ai.find((row) => row.id === rating.aiId)
      : null;
  if (!ai) return { ok: false, error: "That review no longer exists." };

  const isVendor = Boolean(
    user && ai.claim && ai.claim.email.toLowerCase() === user.email.toLowerCase(),
  );
  const isListingOwner = Boolean(owner && ownsAi(db, owner.id, ai.id));
  const isModerator = Boolean(user && canAccess(user.role, "ratings", resolveRoles(db.roles)));
  if (!isVendor && !isListingOwner && !isModerator) {
    return {
      ok: false,
      error: "Only the AI owner, verified vendor or a GiggleNode moderator can reply here.",
    };
  }

  const author = isVendor
    ? { name: ai.claim!.vendorName, email: user!.email }
    : isListingOwner
      ? { name: `${owner!.displayName} · Owner`, email: owner!.email }
      : { name: `${user!.name} · GiggleNode`, email: user!.email };

  mutateDb((draft) => {
    if (!Array.isArray(draft.reviewReplies)) draft.reviewReplies = [];
    draft.reviewReplies.push({
      id: uid("rep"),
      ratingId,
      aiId: ai.id,
      vendorName: author.name,
      email: author.email,
      body,
      createdAt: new Date().toISOString(),
    });
  });
  await flushPendingWrites();
  revalidatePath(`/ai/${ai.slug}`);
  revalidatePath(`/owner/ai/${ai.id}`);
  return {
    ok: true,
    message:
      isModerator && !isVendor && !isListingOwner
        ? "Moderator reply published."
        : "Your reply is published under the review.",
  };
}

/* ==================== price alerts & newsletter ==================== */

export async function togglePriceAlertAction(formData: FormData) {
  const user = await getCurrentUser();
  const aiId = String(formData.get("aiId") ?? "");
  const back = String(formData.get("back") ?? "/");
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  mutateDb((db) => {
    if (!Array.isArray(db.priceAlerts)) db.priceAlerts = [];
    const index = db.priceAlerts.findIndex((row) => row.userId === user.id && row.aiId === aiId);
    if (index >= 0) db.priceAlerts.splice(index, 1);
    else db.priceAlerts.push({ id: uid("pal"), userId: user.id, aiId, createdAt: new Date().toISOString(), lastNotifiedAt: null });
  });
  await flushPendingWrites();
  revalidatePath(back);
  redirect(back);
}

export type NewsletterState = ActionState & { confirmUrl?: string };

export async function subscribeNewsletterAction(
  _prev: NewsletterState,
  formData: FormData,
): Promise<NewsletterState> {
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const source = String(formData.get("source") ?? "footer").slice(0, 40);
  if (!isEmail(email)) return { ok: false, error: "Please enter a valid email address." };

  const db = readDb();
  const existing = (db.subscribers ?? []).find((row) => row.email.toLowerCase() === email.toLowerCase());
  if (existing?.confirmed && !existing.unsubscribedAt) {
    return { ok: true, message: "You are already subscribed to the weekly Top 5." };
  }

  const token = existing?.token ?? crypto.randomUUID().replaceAll("-", "");
  const user = await getCurrentUser();
  mutateDb((draft) => {
    if (!Array.isArray(draft.subscribers)) draft.subscribers = [];
    const row = draft.subscribers.find((item) => item.email.toLowerCase() === email.toLowerCase());
    if (row) {
      row.token = token;
      row.unsubscribedAt = null;
      row.confirmed = false;
    } else {
      draft.subscribers.unshift({
        id: uid("sub"),
        email,
        name: user?.name ?? "",
        token,
        confirmed: false,
        createdAt: new Date().toISOString(),
        confirmedAt: null,
        source,
        unsubscribedAt: null,
      });
    }
    const settings = getSiteSettings(draft);
    if (settings.email.enabled) {
      queueEmail(draft, settings.email, {
        to: email,
        kind: "newsletter",
        subject: `Confirm your {{site}} newsletter`,
        body: `Hi there,\n\nConfirm your subscription to the {{site}} weekly Top 5 AI email:\n{{site}}/newsletter/confirm?token=${token}\n\nIf you did not ask for this, ignore this email.\n\n— The {{site}} team`,
      });
    }
  });

  await flushPendingWrites();
  revalidatePath("/admin/submissions");
  return {
    ok: true,
    message: "Almost done — confirm your email to start receiving the weekly Top 5.",
    confirmUrl: `/newsletter/confirm?token=${token}`,
  };
}

export async function confirmNewsletterAction(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  const db = readDb();
  const row = (db.subscribers ?? []).find((item) => item.token === token);
  if (!row) redirect("/newsletter/confirm?error=missing");
  mutateDb((draft) => {
    const target = (draft.subscribers ?? []).find((item) => item.token === token);
    if (!target) return;
    target.confirmed = true;
    target.confirmedAt = new Date().toISOString();
    target.unsubscribedAt = null;
  });
  // The redirect may be served by another isolate, so make sure the write landed first.
  await flushPendingWrites();
  revalidatePath("/admin/submissions");
  redirect(`/newsletter/confirm?token=${encodeURIComponent(token)}&done=1`);
}

export async function unsubscribeNewsletterAction(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  const db = readDb();
  const row = (db.subscribers ?? []).find((item) => item.token === token);
  if (!row) redirect("/newsletter/unsubscribe?error=missing");
  mutateDb((draft) => {
    const target = (draft.subscribers ?? []).find((item) => item.token === token);
    if (!target) return;
    target.unsubscribedAt = new Date().toISOString();
  });
  await flushPendingWrites();
  revalidatePath("/admin/submissions");
  redirect(`/newsletter/unsubscribe?token=${encodeURIComponent(token)}&done=1`);
}

export async function deleteSubscriberAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const row = (db.subscribers ?? []).find((item) => item.id === id);
    db.subscribers = (db.subscribers ?? []).filter((item) => item.id !== id);
    if (row) logAdminAction(db, admin, "removed subscriber", row.email, "Newsletter list");
  });
  revalidatePath("/admin/submissions");
  redirect("/admin/submissions?saved=subscriber-removed");
}

/* ==================== prompt reports & library edits ==================== */

const PROMPT_REPORT_REASONS = [
  "Harmful or unsafe instructions",
  "Spam or advertising",
  "Hateful or abusive content",
  "Broken or useless prompt",
  "Copied from somewhere else",
];

/** Signed-in members report a library prompt; an admin reviews every report. */
export async function reportPromptAction(formData: FormData) {
  const user = await getCurrentUser();
  const back = String(formData.get("back") ?? "/prompts");
  const safeBack = back.startsWith("/") ? back : "/prompts";
  const backWith = (value: string) => `${safeBack}${safeBack.includes("?") ? "&" : "?"}reported=${value}`;
  if (!user) redirect(`/login?next=${encodeURIComponent(safeBack)}`);

  const promptId = String(formData.get("promptId") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 120);
  const note = String(formData.get("note") ?? "").trim().slice(0, 500);
  const db = readDb();
  const prompt = (db.prompts ?? []).find((row) => row.id === promptId);
  if (!prompt) redirect(backWith("missing"));
  if (!PROMPT_REPORT_REASONS.includes(reason)) redirect(backWith("reason"));

  mutateDb((draft) => {
    if (!Array.isArray(draft.promptReports)) draft.promptReports = [];
    const duplicate = draft.promptReports.find(
      (row) => row.promptId === promptId && row.userId === user.id && row.status === "open",
    );
    if (duplicate) return;
    draft.promptReports.unshift({
      id: uid("prr"),
      promptId,
      userId: user.id,
      userName: user.name,
      reason,
      note,
      status: "open",
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      reviewedBy: null,
    });
    pushNotification(draft, {
      title: "Prompt reported",
      body: `${user.name} reported “${prompt.title}”: ${reason}.`,
      href: "/admin/prompts?filter=reports",
      kind: "system",
      audience: "staff",
    });
  });
  revalidatePath("/admin/prompts");
  redirect(backWith("1"));
}

/**
 * Admin decision on a prompt report: keep the prompt (resolved), dismiss the
 * report, or delete the prompt and close every report on it.
 */
export async function reviewPromptReportAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const id = String(formData.get("id") ?? "");
  const intent = String(formData.get("intent") ?? "");
  const promptId = String(formData.get("promptId") ?? "");
  const back = adminBack(formData, "/admin/prompts?filter=reports");

  mutateDb((db) => {
    const report = (db.promptReports ?? []).find((row) => row.id === id);
    const prompt = (db.prompts ?? []).find((row) => row.id === (report?.promptId ?? promptId));
    if (intent === "delete" && prompt) {
      db.prompts = db.prompts.filter((row) => row.id !== prompt.id);
      for (const row of db.promptReports ?? []) {
        if (row.promptId === prompt.id) {
          row.status = "resolved";
          row.reviewedAt = new Date().toISOString();
          row.reviewedBy = admin.name;
        }
      }
      logAdminAction(db, admin, "deleted", `Prompt: ${prompt.title}`, "Removed after a member report");
      return;
    }
    if (!report) return;
    report.status = intent === "dismiss" ? "dismissed" : "resolved";
    report.reviewedAt = new Date().toISOString();
    report.reviewedBy = admin.name;
    logAdminAction(
      db,
      admin,
      intent === "dismiss" ? "dismissed prompt report" : "kept prompt",
      `Prompt: ${prompt?.title ?? report.promptId}`,
      report.reason,
    );
  });
  revalidatePath("/prompts");
  revalidatePath("/admin/prompts");
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=report`);
}

/* ================== default community rooms (admin) ================== */

/** Rename, describe or hide the implicit default room of any AI. */
export async function saveDefaultCommunityRoomAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const aiId = String(formData.get("aiId") ?? "");
  const title = String(formData.get("title") ?? "").trim().slice(0, 60);
  const description = String(formData.get("description") ?? "").trim().slice(0, 240);
  const hidden = formData.get("hidden") === "on";

  mutateDb((db) => {
    const isUniversal = aiId === UNIVERSAL_AI_ID;
    const ai = db.ai.find((row) => row.id === aiId);
    if (!ai && !isUniversal) return;
    if (!db.communityDefaultRooms) db.communityDefaultRooms = {};
    db.communityDefaultRooms[aiId] = { title, description, hidden };
    logAdminAction(
      db,
      admin,
      "updated default room",
      isUniversal ? "Everyone community" : `${ai!.name} community`,
      `${hidden ? "hidden" : "live"}${title ? ` · ${title}` : ""}`,
    );
  });
  revalidatePath("/community");
  revalidatePath("/admin/community");
  redirect("/admin/community?saved=default");
}

/** Clear every message in one AI's default room without deleting the room. */
export async function clearCommunityRoomMessagesAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const aiId = String(formData.get("aiId") ?? "");
  mutateDb((db) => {
    const isUniversal = aiId === UNIVERSAL_AI_ID;
    const ai = db.ai.find((row) => row.id === aiId);
    if (!ai && !isUniversal) return;
    const before = (db.communityMessages ?? []).length;
    db.communityMessages = (db.communityMessages ?? []).filter((message) => {
      if (isUniversal) return !(message.aiId === UNIVERSAL_AI_ID && message.roomId === UNIVERSAL_ROOM_ID);
      return !(message.aiId === aiId && (message.roomId ?? null) === null);
    });
    const removed = before - (db.communityMessages ?? []).length;
    logAdminAction(
      db,
      admin,
      "cleared room",
      isUniversal ? "Everyone community" : `${ai!.name} community`,
      `${removed} messages removed`,
    );
  });
  revalidatePath("/community");
  revalidatePath("/admin/community");
  redirect("/admin/community?saved=cleared");
}

/** Hide or publish every default community (all AI rooms plus Everyone) at once. */
export async function setAllDefaultCommunityRoomsAction(formData: FormData) {
  const admin = await assertAdmin("catalogue");
  const hidden = String(formData.get("state") ?? "") === "hide";
  let changed = 0;

  mutateDb((db) => {
    if (!db.communityDefaultRooms) db.communityDefaultRooms = {};
    const overrides = db.communityDefaultRooms;
    const setHidden = (id: string) => {
      const current = overrides[id] ?? {};
      if (Boolean(current.hidden) !== hidden) changed += 1;
      overrides[id] = { ...current, hidden };
    };
    for (const ai of db.ai) setHidden(ai.id);
    setHidden(UNIVERSAL_AI_ID);
    logAdminAction(
      db,
      admin,
      hidden ? "all communities hidden" : "all communities published",
      "Community-wide control",
      `${changed} default room${changed === 1 ? "" : "s"} changed`,
    );
  });

  revalidatePath("/community");
  revalidatePath("/admin/community");
  redirect(`/admin/community?saved=${hidden ? "hidden-all" : "published-all"}`);
}

/* ============================== polls ============================== */

/** Create or update a poll. AI/app polls link an option to a listing by name. */
export async function savePollAction(formData: FormData) {
  const admin = await assertAdmin("homepage");
  const id = String(formData.get("id") ?? "");
  const question = String(formData.get("question") ?? "").trim().slice(0, 140);
  const description = String(formData.get("description") ?? "").trim().slice(0, 240);
  const kindRaw = String(formData.get("kind") ?? "custom");
  const kind: Poll["kind"] = kindRaw === "ai" || kindRaw === "app" ? kindRaw : "custom";
  const status: Poll["status"] = String(formData.get("status") ?? "open") === "closed" ? "closed" : "open";
  const featured = formData.get("featured") === "on";
  const closesRaw = String(formData.get("closesAt") ?? "").trim();
  const closesAt = closesRaw && !Number.isNaN(new Date(closesRaw).getTime()) ? new Date(closesRaw).toISOString() : null;
  const lines = String(formData.get("options") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 8);

  if (question.length < 5) redirect("/admin/polls?error=question");
  if (lines.length < 2) redirect("/admin/polls?error=options");

  let problem = "";
  mutateDb((db) => {
    const existing = id ? (db.polls ?? []).find((row) => row.id === id) : undefined;
    const aiByName = new Map(db.ai.map((ai) => [ai.name.toLowerCase(), ai]));
    const aiBySlug = new Map(db.ai.map((ai) => [ai.slug.toLowerCase(), ai]));
    const options: PollOption[] = [];
    const seenLabels = new Set<string>();
    for (const line of lines) {
      const key = line.toLowerCase();
      if (seenLabels.has(key)) continue;
      seenLabels.add(key);
      const ai = kind === "ai" ? aiByName.get(key) ?? aiBySlug.get(key) : undefined;
      const label = ai ? ai.name : line;
      // Keep the previous option id so existing votes stay counted after an edit.
      const previous = existing?.options.find((option) => option.label === label);
      options.push({ id: previous?.id ?? uid("po"), label, aiId: ai?.id ?? null });
    }
    if (options.length < 2) {
      problem = "options";
      return;
    }
    if (!Array.isArray(db.polls)) db.polls = [];
    if (existing) {
      existing.question = question;
      existing.description = description;
      existing.kind = kind;
      existing.options = options;
      existing.status = status;
      existing.featured = featured;
      existing.closesAt = closesAt;
      logAdminAction(db, admin, "updated poll", question, `${options.length} options · ${status}`);
      return;
    }
    db.polls.unshift({
      id: uid("poll"),
      question,
      description,
      kind,
      options,
      status,
      featured,
      closesAt,
      createdAt: new Date().toISOString(),
      createdBy: admin.name,
    });
    logAdminAction(db, admin, "created poll", question, `${options.length} options`);
  });

  if (problem) redirect("/admin/polls?error=options");
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/polls");
  revalidatePath("/admin/polls");
  redirect("/admin/polls?saved=1");
}

export async function deletePollAction(formData: FormData) {
  const admin = await assertAdmin("homepage");
  const id = String(formData.get("id") ?? "");
  mutateDb((db) => {
    const poll = (db.polls ?? []).find((row) => row.id === id);
    db.polls = (db.polls ?? []).filter((row) => row.id !== id);
    db.pollVotes = (db.pollVotes ?? []).filter((row) => row.pollId !== id);
    if (poll) logAdminAction(db, admin, "deleted poll", poll.question, "Votes removed with it");
  });
  await flushPendingWrites();
  revalidatePath("/");
  revalidatePath("/polls");
  revalidatePath("/admin/polls");
  redirect("/admin/polls?saved=deleted");
}

/**
 * One vote per signed-in member, and one vote per network for guests. Guests
 * never need an account; the hashed IP enforces the limit server-side.
 */
export async function votePollAction(formData: FormData) {
  const back = String(formData.get("back") ?? "/polls");
  const safeBack = back.startsWith("/") ? back : "/polls";
  const [user, store, ip] = await Promise.all([getCurrentUser(), cookies(), requestIp()]);
  const ipHash = await hashIp(ip);
  const existingDevice = store.get(POLL_DEVICE_COOKIE)?.value ?? "";
  const deviceId = existingDevice || crypto.randomUUID();
  const deviceHash = await hashIp(deviceId);

  const pollId = String(formData.get("pollId") ?? "");
  const optionId = String(formData.get("optionId") ?? "");
  const db = readDb();
  const poll = (db.polls ?? []).find((row) => row.id === pollId);
  if (!poll || !pollIsOpen(poll) || !poll.options.some((option) => option.id === optionId)) {
    redirect(safeBack);
  }
  const already = (db.pollVotes ?? []).some((vote) => {
    if (vote.pollId !== pollId) return false;
    if (user && vote.userId === user.id) return true;
    if (vote.deviceHash && vote.deviceHash === deviceHash) return true;
    // Legacy guest rows from before the device cookie used the hashed IP.
    if (!vote.deviceHash && !vote.userId && vote.ipHash && vote.ipHash === ipHash) return true;
    return false;
  });
  if (already) redirect(safeBack);

  mutateDb((draft) => {
    if (!Array.isArray(draft.pollVotes)) draft.pollVotes = [];
    draft.pollVotes.push({
      id: uid("pv"),
      pollId,
      optionId,
      userId: user?.id ?? null,
      ipHash,
      deviceHash,
      createdAt: new Date().toISOString(),
    });
  });

  await flushPendingWrites();
  // Every voter gets a stable device cookie; guests also get the pick cookie.
  if (!existingDevice) {
    store.set(POLL_DEVICE_COOKIE, deviceId, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365 * 2,
      httpOnly: true,
      sameSite: "lax",
    });
  }
  if (!user) {
    const votes = parseGuestVotes(store.get(POLL_VOTE_COOKIE)?.value);
    votes[pollId] = optionId;
    store.set(POLL_VOTE_COOKIE, serializeGuestVotes(votes), {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
  }

  revalidatePath("/");
  revalidatePath("/polls");
  revalidatePath("/admin/polls");
  redirect(safeBack);
}
