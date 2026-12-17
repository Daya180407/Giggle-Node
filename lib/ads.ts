import { allApps } from "./software";
import type { AdDevice, AdWalletEntry, Ai, ChatAd, DB, SponsorPlacement } from "./types";

/**
 * Sponsored chat cards.
 *
 * A chat campaign is sold per thousand impressions (CPM) with a fixed number of
 * bought views — 10,000 views at a ₹200 CPM costs ₹2,000. Once that many views
 * have actually been served the card switches itself off, even if the admin
 * never touches it again. An optional day cap (`until`) can end a campaign
 * earlier, and the admin can pause one at any time.
 *
 * The same counters (views + clicks) are kept on list placements, so the
 * advertiser report looks the same for both products: chat cards are bought by
 * views, list rows by days.
 */

export const DEFAULT_CHAT_CPM = 200;
/** Price per click (rupees) when the admin has not set one. */
export const DEFAULT_CHAT_CLICK_RATE = 5;
/** Smallest prepaid budget (rupees) a chat campaign may start with. */
export const DEFAULT_CHAT_MIN_BUDGET = 500;
/** Share of the budget left when the low-balance alert goes out. */
export const CHAT_LOW_BALANCE_PERCENT = 20;
export const CHAT_AD_MIN_VIEWS = 100;
export const CHAT_AD_MAX_VIEWS = 5_000_000;
export const CHAT_AD_MAX_BUDGET = 100_000_000;

/** Admin-set default price per 1000 chat views. */
export function chatAdCpm(db: DB): number {
  const saved = Number(db.chatAdCpm);
  return Number.isFinite(saved) && saved >= 0 ? Math.round(saved) : DEFAULT_CHAT_CPM;
}

/** Admin-set price per chat click (rupees). */
export function chatAdClickRate(db: DB): number {
  const saved = Number(db.chatAdClickRate);
  return Number.isFinite(saved) && saved >= 0 ? Math.round(saved) : DEFAULT_CHAT_CLICK_RATE;
}

/** Admin-set smallest chat budget (rupees). */
export function chatAdMinBudget(db: DB): number {
  const saved = Number(db.chatAdMinBudget);
  return Number.isFinite(saved) && saved > 0 ? Math.round(saved) : DEFAULT_CHAT_MIN_BUDGET;
}

/** Optional per-day spend cap (rupees) for a chat campaign; 0 = no cap. */
export function chatAdDailyCap(db: DB): number {
  const saved = Number(db.chatAdDailyCap);
  return Number.isFinite(saved) && saved > 0 ? Math.round(saved) : 0;
}

/** Every chat rate an admin can change, in one object for forms and actions. */
export function chatAdRates(db: DB): { viewRate: number; clickRate: number; minBudget: number; dailyCap: number } {
  return {
    viewRate: chatAdCpm(db),
    clickRate: chatAdClickRate(db),
    minBudget: chatAdMinBudget(db),
    dailyCap: chatAdDailyCap(db),
  };
}

/** Normalises any stored device value; missing or unknown rows mean "both". */
export function normalizeDevice(value: unknown): AdDevice {
  return value === "mobile" || value === "desktop" ? value : "all";
}

/** True when an ad booked for `target` may show on `screen`. */
export function deviceMatches(target: AdDevice | undefined | null, screen: "mobile" | "desktop" | null): boolean {
  const wanted = normalizeDevice(target);
  if (wanted === "all") return true;
  if (!screen) return true;
  return wanted === screen;
}

/** Screen type from a request User-Agent (server-side device targeting). */
export function deviceFromUserAgent(userAgent: string | null | undefined): "mobile" | "desktop" {
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent ?? "") ? "mobile" : "desktop";
}

/** Rounds ad money to 4 decimals so a fraction of a paisa never grows into a bug. */
export function roundAdMoney(value: number): number {
  return Math.round((Number(value) || 0) * 10000) / 10000;
}

export type ChatAdTerms = {
  viewRate: number;
  clickRate: number;
  /** total prepaid budget for this campaign */
  budget: number;
  spent: number;
  remaining: number;
  /** cost of one view / one click in rupees */
  viewCost: number;
  clickCost: number;
};

/** Locked rates, budget and spend of one chat campaign. Old rows get a safe fallback. */
export function chatAdTerms(
  ad: Pick<ChatAd, "cpm" | "viewsPurchased" | "viewsServed" | "viewRate" | "clickRate" | "budget" | "spent">,
): ChatAdTerms {
  const viewRate = Number.isFinite(Number(ad.viewRate)) ? Number(ad.viewRate) : Number.isFinite(Number(ad.cpm)) ? Number(ad.cpm) : 0;
  const clickRate = Number.isFinite(Number(ad.clickRate)) ? Number(ad.clickRate) : 0;
  const legacyBudget = chatAdPrice(viewRate, Math.max(0, Number(ad.viewsPurchased) || 0));
  const budget = Number.isFinite(Number(ad.budget)) ? Math.max(0, Number(ad.budget)) : legacyBudget;
  const legacySpent = Math.ceil((Math.max(0, Number(ad.viewsServed) || 0) / 1000) * viewRate);
  const spent = Number.isFinite(Number(ad.spent)) ? Math.max(0, Number(ad.spent)) : legacySpent;
  return {
    viewRate,
    clickRate,
    budget: roundAdMoney(budget),
    spent: roundAdMoney(spent),
    remaining: roundAdMoney(Math.max(0, budget - spent)),
    viewCost: roundAdMoney(viewRate / 1000),
    clickCost: roundAdMoney(clickRate),
  };
}

/** Advertiser wallet balance (Ad Credits in rupees); a missing wallet has 0. */
export function walletBalance(db: DB, email: string): number {
  const wallet = (db.adWallets ?? []).find((row) => row.email.toLowerCase() === email.toLowerCase());
  return wallet ? Math.max(0, roundAdMoney(wallet.balance)) : 0;
}

/** Creates the wallet row when the advertiser has none yet. */
export function ensureWallet(db: DB, email: string, name = ""): AdWalletEntryOwner {
  if (!Array.isArray(db.adWallets)) db.adWallets = [];
  let wallet = db.adWallets.find((row) => row.email.toLowerCase() === email.toLowerCase());
  if (!wallet) {
    const at = new Date().toISOString();
    wallet = {
      id: `wal_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      email,
      name: name || email,
      balance: 0,
      createdAt: at,
      updatedAt: at,
    };
    db.adWallets.unshift(wallet);
  } else if (name && (!wallet.name || wallet.name === wallet.email)) {
    wallet.name = name;
  }
  return wallet;
}

type AdWalletEntryOwner = NonNullable<DB["adWallets"]>[number];

/** Adds Ad Credits to a wallet and writes a ledger row. */
export function creditWallet(
  db: DB,
  email: string,
  name: string,
  amount: number,
  note: string,
  extra: { adId?: string; paymentId?: string; type?: AdWalletEntry["type"] } = {},
): void {
  if (!email || !(amount > 0)) return;
  const wallet = ensureWallet(db, email, name);
  const at = new Date().toISOString();
  wallet.balance = roundAdMoney(wallet.balance + amount);
  wallet.updatedAt = at;
  if (!Array.isArray(db.adWalletLedger)) db.adWalletLedger = [];
  db.adWalletLedger.unshift({
    id: `led_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    email: wallet.email,
    amount: roundAdMoney(amount),
    type: extra.type ?? "credit",
    note: note.slice(0, 160),
    adId: extra.adId,
    paymentId: extra.paymentId,
    at,
  });
  db.adWalletLedger = db.adWalletLedger.slice(0, 1000);
}

/** Spends from a wallet when there is enough balance; returns false otherwise. */
export function debitWallet(db: DB, email: string, amount: number, note: string, adId?: string): boolean {
  if (!email || !(amount > 0)) return true;
  const wallet = ensureWallet(db, email);
  if (wallet.balance + 1e-9 < amount) return false;
  const at = new Date().toISOString();
  wallet.balance = roundAdMoney(Math.max(0, wallet.balance - amount));
  wallet.updatedAt = at;
  if (!Array.isArray(db.adWalletLedger)) db.adWalletLedger = [];
  db.adWalletLedger.unshift({
    id: `led_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    email: wallet.email,
    amount: -roundAdMoney(amount),
    type: "spend",
    note: note.slice(0, 160),
    adId,
    at,
  });
  db.adWalletLedger = db.adWalletLedger.slice(0, 1000);
  return true;
}

/** True when today's spend has reached the campaign's optional daily cap. */
export function chatAdDailyCapped(ad: Pick<ChatAd, "dailyCap" | "spentByDay">, now = Date.now()): boolean {
  const cap = Number(ad.dailyCap) || 0;
  if (cap <= 0) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  return roundAdMoney(Number(ad.spentByDay?.[day]) || 0) >= cap - 1e-9;
}

/** Share of the budget still available, 0–1. */
export function chatAdRemainingShare(ad: ChatAd): number {
  const terms = chatAdTerms(ad);
  if (terms.budget <= 0) return 0;
  return Math.max(0, Math.min(1, terms.remaining / terms.budget));
}

/** True when the remaining budget is at or below the 20% alert line. */
export function chatAdLowBalance(ad: ChatAd): boolean {
  const terms = chatAdTerms(ad);
  if (terms.budget <= 0) return false;
  return terms.remaining <= (terms.budget * CHAT_LOW_BALANCE_PERCENT) / 100 + 1e-9;
}

export type ChatAdCharge = { charged: boolean; cost: number; expired: boolean; remaining: number };

/**
 * Charges one view or one click to the campaign budget and the advertiser wallet.
 * The card expires the moment the budget cannot pay for another view.
 */
export function chargeChatAd(
  db: DB,
  ad: ChatAd,
  event: "view" | "click",
  now = new Date(),
): ChatAdCharge {
  const terms = chatAdTerms(ad);
  const before = terms.remaining;
  if (ad.expiredAt) return { charged: false, cost: 0, expired: true, remaining: before };
  if (chatAdDailyCapped(ad, now.getTime())) return { charged: false, cost: 0, expired: false, remaining: before };
  const cost = event === "view" ? terms.viewCost : terms.clickCost;
  if (cost <= 0) {
    // A free event (click rate 0) still counts without charging.
    if (event === "click") ad.clicks = (ad.clicks ?? 0) + 1;
    else ad.viewsServed = (ad.viewsServed ?? 0) + 1;
    return { charged: false, cost: 0, expired: false, remaining: before };
  }
  // Legacy rows (saved before the wallet existed) spend against their own budget only.
  const legacy = !Number.isFinite(Number(ad.budget));
  if (!legacy) {
    const wallet = ensureWallet(db, ad.advertiserEmail, ad.company ?? "");
    if (before + 1e-9 < cost || wallet.balance + 1e-9 < cost) {
      ad.expiredAt = now.toISOString();
      return { charged: false, cost: 0, expired: true, remaining: before };
    }
    const ok = debitWallet(db, ad.advertiserEmail, cost, `${event === "view" ? "View" : "Click"} · ${ad.name}`, ad.id);
    if (!ok) {
      ad.expiredAt = now.toISOString();
      return { charged: false, cost: 0, expired: true, remaining: before };
    }
  } else if (before + 1e-9 < cost) {
    ad.expiredAt = now.toISOString();
    return { charged: false, cost: 0, expired: true, remaining: before };
  }
  ad.spent = roundAdMoney(terms.spent + cost);
  const day = now.toISOString().slice(0, 10);
  if (!ad.spentByDay) ad.spentByDay = {};
  ad.spentByDay[day] = roundAdMoney((Number(ad.spentByDay[day]) || 0) + cost);
  if (event === "view") ad.viewsServed = (ad.viewsServed ?? 0) + 1;
  else ad.clicks = (ad.clicks ?? 0) + 1;
  const remaining = roundAdMoney(Math.max(0, before - cost));
  if (remaining + 1e-9 < terms.viewCost) ad.expiredAt = now.toISOString();
  return { charged: true, cost, expired: Boolean(ad.expiredAt), remaining };
}

/** What a campaign costs for the bought views, rounded up to the whole rupee. */
export function chatAdPrice(cpm: number, views: number): number {
  const safeCpm = Number.isFinite(cpm) && cpm > 0 ? cpm : 0;
  const safeViews = Number.isFinite(views) && views > 0 ? views : 0;
  return Math.ceil((safeViews / 1000) * safeCpm);
}

/** Money already spent on views and clicks (or the legacy view value). */
export function chatAdDeliveredValue(
  ad: Pick<ChatAd, "cpm" | "viewsServed" | "viewsPurchased" | "viewRate" | "clickRate" | "budget" | "spent">,
): number {
  if (Number.isFinite(Number(ad.budget)) || Number.isFinite(Number(ad.spent))) {
    return chatAdTerms(ad).spent;
  }
  return Math.ceil((Math.max(0, ad.viewsServed) / 1000) * Math.max(0, ad.cpm));
}

/** Total budget of the campaign, or the legacy view value. */
export function chatAdBookedValue(
  ad: Pick<ChatAd, "cpm" | "viewsPurchased" | "viewRate" | "budget">,
): number {
  if (Number.isFinite(Number(ad.budget))) return Math.max(0, Number(ad.budget));
  return chatAdPrice(Number(ad.viewRate ?? ad.cpm) || 0, Math.max(0, ad.viewsPurchased));
}

/** Rotation share, clamped to 1–10. Older campaigns default to a single turn. */
export function chatAdWeight(ad: Pick<ChatAd, "weight">): number {
  const weight = Number(ad.weight);
  if (!Number.isFinite(weight)) return 1;
  return Math.min(10, Math.max(1, Math.round(weight)));
}

/** True while the admin scheduled the campaign to start on a future day. */
export function chatAdScheduled(ad: Pick<ChatAd, "startsAt">, now = Date.now()): boolean {
  if (!ad.startsAt) return false;
  const start = new Date(`${ad.startsAt}T00:00:00`).getTime();
  return Number.isFinite(start) ? start > now : false;
}

/** True when the optional calendar cap is in the past (last day inclusive). */
export function chatAdEnded(until: string | null | undefined, now = Date.now()): boolean {
  if (!until) return false;
  const end = new Date(`${until}T23:59:59`).getTime();
  return Number.isFinite(end) ? end < now : false;
}

/** A campaign serves while it is active, funded, inside its dates and under its caps. */
export function isChatAdLive(ad: ChatAd, now = Date.now()): boolean {
  if (ad.cancelledAt || !ad.active || ad.expiredAt) return false;
  if (chatAdScheduled(ad, now)) return false;
  if (chatAdEnded(ad.until, now)) return false;
  if (chatAdDailyCapped(ad, now)) return false;
  const terms = chatAdTerms(ad);
  if (terms.viewRate <= 0) return false;
  // Not enough money left for one more view: the campaign is over.
  if (terms.budget > 0 && terms.remaining + 1e-9 < terms.viewCost) return false;
  // Legacy rows without a rupee budget still respect their bought views.
  if (!Number.isFinite(Number(ad.budget)) && ad.viewsServed >= ad.viewsPurchased) return false;
  return true;
}

export type ChatAdStatus = "Running" | "Scheduled" | "Paused" | "Finished" | "Expired";

export function chatAdStatus(ad: ChatAd, now = Date.now()): ChatAdStatus {
  const terms = chatAdTerms(ad);
  if (ad.cancelledAt || ad.expiredAt || chatAdEnded(ad.until, now)) return "Expired";
  if (terms.budget > 0 && terms.remaining + 1e-9 < terms.viewCost) return "Expired";
  if (!Number.isFinite(Number(ad.budget)) && ad.viewsServed >= ad.viewsPurchased) return "Expired";
  if (chatAdScheduled(ad, now)) return "Scheduled";
  if (!ad.active) return "Paused";
  if (chatAdDailyCapped(ad, now)) return "Paused";
  return "Running";
}

export function liveChatAds(db: DB, now = Date.now()): ChatAd[] {
  return (db.chatAds ?? []).filter((ad) => isChatAdLive(ad, now));
}

/** Views still left in the budget (estimated from the locked view rate). */
export function chatAdViewsLeft(
  ad: Pick<ChatAd, "viewsServed" | "viewsPurchased" | "cpm" | "viewRate" | "clickRate" | "budget" | "spent">,
): number {
  if (Number.isFinite(Number(ad.budget))) {
    const terms = chatAdTerms(ad);
    return terms.viewCost > 0 ? Math.max(0, Math.floor((terms.remaining + 1e-9) / terms.viewCost)) : 0;
  }
  return Math.max(0, ad.viewsPurchased - ad.viewsServed);
}

/** 0–100 spent / delivered percentage for the progress bar. */
export function chatAdProgress(
  ad: Pick<ChatAd, "viewsServed" | "viewsPurchased" | "cpm" | "viewRate" | "clickRate" | "budget" | "spent">,
): number {
  if (Number.isFinite(Number(ad.budget))) {
    const terms = chatAdTerms(ad);
    if (terms.budget <= 0) return 100;
    return Math.min(100, Math.round((terms.spent / terms.budget) * 100));
  }
  if (ad.viewsPurchased <= 0) return 100;
  return Math.min(100, Math.round((ad.viewsServed / ad.viewsPurchased) * 100));
}

export function adCtr(views: number, clicks: number): number {
  return views > 0 ? (clicks / views) * 100 : 0;
}

/**
 * Picks the campaign for one chat slot. Sorting by delivered share first spreads
 * a small budget and a large budget evenly, so one big booking cannot starve
 * another live campaign.
 */
export function chatAdForSlot(ads: ChatAd[], slotIndex: number): ChatAd | null {
  if (ads.length === 0) return null;
  const ordered = [...ads].sort((a, b) => {
    const shareA = a.viewsPurchased > 0 ? a.viewsServed / a.viewsPurchased : 1;
    const shareB = b.viewsPurchased > 0 ? b.viewsServed / b.viewsPurchased : 1;
    return shareA - shareB || +new Date(a.createdAt) - +new Date(b.createdAt);
  });
  // Weighted rotation: a campaign with weight 3 gets three turns in the cycle,
  // so an admin can push a priority booking without stopping the others.
  const cycle: ChatAd[] = [];
  for (const ad of ordered) {
    for (let i = 0; i < chatAdWeight(ad); i += 1) cycle.push(ad);
  }
  return cycle[Math.abs(slotIndex) % cycle.length] ?? null;
}

/** Logo, colour and name for the promoted listing, read fresh from the catalogue. */
export function chatAdCreative(
  db: DB,
  ad: Pick<ChatAd, "targetType" | "targetId" | "targetName" | "targetSlug">,
): { name: string; logo: string; color: string; slug: string } {
  if (ad.targetType === "ai") {
    const ai: Ai | undefined = db.ai.find((row) => row.id === ad.targetId);
    return {
      name: ai?.name ?? ad.targetName,
      logo: ai?.logo ?? "🤖",
      color: ai?.color ?? "#4F46E5",
      slug: ai?.slug ?? ad.targetSlug,
    };
  }
  const app = allApps(db.customApps).find((row) => row.slug === ad.targetId);
  return {
    name: app?.name ?? ad.targetName,
    logo: app?.emoji ?? "📱",
    color: app?.color ?? "#0891b2",
    slug: app?.slug ?? ad.targetSlug,
  };
}

/** CTA destination, preferring the campaign URL and falling back to the listing. */
export function chatAdDestination(db: DB, ad: Pick<ChatAd, "url" | "targetType" | "targetId" | "targetSlug">): string {
  if (/^https?:\/\//i.test(ad.url)) return ad.url;
  if (ad.targetType === "ai") {
    const ai = db.ai.find((row) => row.id === ad.targetId);
    return ai?.website || `/ai/${ai?.slug ?? ad.targetSlug}`;
  }
  const app = allApps(db.customApps).find((row) => row.slug === ad.targetId);
  return app?.affiliateUrl || app?.website || "/#apps";
}

/** Where a sponsored list row sends a click: the tracked /go redirect or the app site. */
export function placementDestination(
  db: DB,
  placement: Pick<SponsorPlacement, "targetType" | "targetId" | "targetSlug">,
): string {
  if (placement.targetType === "ai") return `/go/${placement.targetSlug}`;
  const app = allApps(db.customApps).find((row) => row.slug === placement.targetId);
  return app?.affiliateUrl || app?.website || "/#apps";
}

export function placementCtr(placement: Pick<SponsorPlacement, "views" | "clicks">): number {
  return adCtr(placement.views ?? 0, placement.clicks ?? 0);
}

export function chatAdReportPath(token: string): string {
  return `/sponsor/report/${token}`;
}

export function placementReportPath(placement: Pick<SponsorPlacement, "id" | "reportToken">): string {
  return `/sponsor/report/${placement.reportToken ?? placement.id}`;
}

export type ChatAdsSummary = {
  live: number;
  scheduled: number;
  lowBalance: number;
  total: number;
  viewsServed: number;
  clicks: number;
  ctr: number;
  bookedValue: number;
  deliveredValue: number;
  viewsPurchased: number;
  /** average rupees earned per 1000 delivered views */
  effectiveCpm: number;
};

/** Headline numbers for the admin ads dashboard. */
export function chatAdsSummary(db: DB, now = Date.now()): ChatAdsSummary {
  const ads = db.chatAds ?? [];
  const viewsServed = ads.reduce((sum, ad) => sum + Math.max(0, ad.viewsServed), 0);
  const clicks = ads.reduce((sum, ad) => sum + Math.max(0, ad.clicks), 0);
  const deliveredValue = ads.reduce((sum, ad) => sum + chatAdDeliveredValue(ad), 0);
  return {
    live: ads.filter((ad) => isChatAdLive(ad, now)).length,
    scheduled: ads.filter((ad) => chatAdStatus(ad, now) === "Scheduled").length,
    lowBalance: ads.filter((ad) => isChatAdLive(ad, now) && chatAdLowBalance(ad)).length,
    total: ads.length,
    viewsServed,
    clicks,
    ctr: adCtr(viewsServed, clicks),
    bookedValue: ads.reduce((sum, ad) => sum + chatAdBookedValue(ad), 0),
    deliveredValue,
    viewsPurchased: ads.reduce((sum, ad) => sum + Math.max(0, ad.viewsPurchased), 0),
    effectiveCpm: viewsServed > 0 ? Math.round((deliveredValue / viewsServed) * 1000) : 0,
  };
}

const AD_DAY_MS = 86_400_000;

function daysBetween(fromMs: number, toMs: number): number {
  return Math.max(0, (toMs - fromMs) / AD_DAY_MS);
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Delivery analytics for a view-budgeted chat campaign. The site stores totals
 * rather than per-day rows, so the pace is derived from the campaign start and
 * the views already served — enough to project the finish date honestly.
 */
export type ChatAdAnalytics = {
  status: ChatAdStatus;
  progress: number;
  viewsLeft: number;
  daysRun: number;
  viewsPerDay: number;
  /** projected last delivery day at the current pace; null when nothing has served yet */
  projectedFinish: string | null;
  /** days until the optional calendar cap; null when there is no cap */
  daysLeft: number | null;
  bookedValue: number;
  deliveredValue: number;
  effectiveCpm: number;
  ctr: number;
  lowBalance: boolean;
};

export function chatAdAnalytics(ad: ChatAd, now = Date.now()): ChatAdAnalytics {
  const created = new Date(ad.createdAt).getTime();
  const scheduledStart = ad.startsAt ? new Date(`${ad.startsAt}T00:00:00`).getTime() : NaN;
  const start = Math.min(Number.isFinite(scheduledStart) ? scheduledStart : created, now);
  const daysRun = ad.viewsServed > 0 ? Math.max(1, Math.round(daysBetween(start, now) * 10) / 10) : 0;
  const viewsPerDay = daysRun > 0 ? Math.round(ad.viewsServed / daysRun) : 0;
  const viewsLeft = chatAdViewsLeft(ad);
  const projectedFinish =
    viewsPerDay > 0 ? isoDay(now + (viewsLeft / viewsPerDay) * AD_DAY_MS) : null;
  const end = ad.until ? new Date(`${ad.until}T23:59:59`).getTime() : NaN;
  const daysLeft = Number.isFinite(end) ? Math.max(0, Math.ceil((end - now) / AD_DAY_MS)) : null;
  const deliveredValue = chatAdDeliveredValue(ad);
  return {
    status: chatAdStatus(ad, now),
    progress: chatAdProgress(ad),
    viewsLeft,
    daysRun,
    viewsPerDay,
    projectedFinish,
    daysLeft,
    bookedValue: chatAdBookedValue(ad),
    deliveredValue,
    effectiveCpm: ad.viewsServed > 0 ? Math.round((deliveredValue / ad.viewsServed) * 1000) : 0,
    ctr: adCtr(ad.viewsServed, ad.clicks),
    lowBalance: isChatAdLive(ad, now) && chatAdLowBalance(ad),
  };
}

/** Delivery analytics for a day-priced list placement. */
export type PlacementAnalytics = {
  status: "Scheduled" | "Running" | "Paused" | "Expired";
  days: number;
  daysRun: number;
  daysLeft: number | null;
  views: number;
  clicks: number;
  ctr: number;
  viewsPerDay: number;
  bookedValue: number;
  /** booking amount earned so far, pro-rated over the booked days */
  deliveredValue: number;
  progress: number;
};

export function placementAnalytics(placement: SponsorPlacement, now = Date.now()): PlacementAnalytics {
  const created = new Date(placement.createdAt).getTime();
  const startRaw = placement.startsAt ? new Date(`${placement.startsAt}T00:00:00`).getTime() : created;
  const start = Math.min(Number.isFinite(startRaw) ? startRaw : created, now);
  const end = placement.until ? new Date(`${placement.until}T23:59:59`).getTime() : NaN;
  const days = Math.max(1, Number(placement.days) || (Number.isFinite(end) ? Math.round(daysBetween(start, end)) : 30));
  const daysRun = Math.min(days, Math.max(0, Math.round(daysBetween(start, now))));
  const views = placement.views ?? 0;
  const clicks = placement.clicks ?? 0;
  const status: PlacementAnalytics["status"] = !placement.active
    ? "Paused"
    : placement.startsAt && new Date(`${placement.startsAt}T00:00:00`).getTime() > now
      ? "Scheduled"
      : Number.isFinite(end) && end < now
        ? "Expired"
        : "Running";
  return {
    status,
    days,
    daysRun,
    daysLeft: Number.isFinite(end) ? Math.max(0, Math.ceil((end - now) / AD_DAY_MS)) : null,
    views,
    clicks,
    ctr: adCtr(views, clicks),
    viewsPerDay: daysRun > 0 ? Math.round(views / daysRun) : 0,
    bookedValue: placement.amount ?? 0,
    deliveredValue: Math.round((placement.amount ?? 0) * Math.min(1, daysRun / days)),
    progress: Math.min(100, Math.round((daysRun / days) * 100)),
  };
}

export type PlacementInsight = {
  id: string;
  name: string;
  label: string;
  views: number;
  clicks: number;
  ctr: number;
  live: boolean;
  reportHref: string;
};

/** List-placement insights: same report for day-priced ads. */
export function placementInsights(db: DB, labelFor: (placement: SponsorPlacement) => string): PlacementInsight[] {
  return [...(db.sponsorPlacements ?? [])]
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .map((placement) => ({
      id: placement.id,
      name: placement.targetName,
      label: labelFor(placement),
      views: placement.views ?? 0,
      clicks: placement.clicks ?? 0,
      ctr: placementCtr(placement),
      live: Boolean(placement.active),
      reportHref: placementReportPath(placement),
    }));
}
