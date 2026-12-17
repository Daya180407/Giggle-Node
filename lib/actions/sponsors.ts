// Sponsors domain actions. Called by the server-action wrappers in app/actions.ts.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { allApps } from "@/lib/software";
import { CHAT_AD_MAX_BUDGET, CHAT_AD_MIN_VIEWS, chatAdClickRate, chatAdCpm, chatAdMinBudget, chatAdRates, chatAdTerms, creditWallet, isChatAdLive, normalizeDevice, roundAdMoney, walletBalance } from "@/lib/ads";
import { displayCurrency, inrFromUsd, inrPerUsd } from "@/lib/currency";
import { pushNotification } from "@/lib/notify";
import { bookRequestForPayment, completePayment, openPaymentForRequest, requestCountry, sponsorPaymentDescription } from "@/lib/payment-flow";
import { cashfreeConfigured, DEFAULT_CASHFREE_SETTINGS, DEFAULT_PAYMENT_SETTINGS, onlinePaymentsEnabled, razorpayConfigured } from "@/lib/payments";
import { checkCashfreeKeys, sendCashfreeTestWebhook } from "@/lib/cashfree";
import { cancelCampaign, markRefundSettled, releaseOrRetryRefund } from "@/lib/refunds";
import { checkRazorpayKeys } from "@/lib/razorpay";
import { bookingEndDate, firstFreeSlot, money, slotConflicts, slotMeta, slotSeatInfo, SPONSOR_SLOTS, SPONSOR_SLOT_KEYS, sponsorEnded, sponsorManagePath, sponsorQuote, sponsorTerm, sponsorTermQuote } from "@/lib/sponsors";
import { getSiteSettings } from "@/lib/settings";
import { legacyPromoBookings, normalizePromoBookings, promoBookingConflict } from "@/lib/promo-shelf";
import { flushPendingWrites, mutateDb, readDb, refreshDb, uid } from "@/lib/store";
import type { PromoBooking, SponsorSlotKey } from "@/lib/types";
import { ActionState, SPONSOR_MAX_DAYS, SPONSOR_SLOT_KEY_SET, assertAdmin, banDaysUntil, invalidSponsorSlot, isEmail, normalizeUrl, sponsorAmount, sponsorDevice, sponsorStartDay, sponsoredListKey, sponsoredTarget } from "./shared";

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

export async function markRefundSettledAction(formData: FormData) {
  const admin = await assertAdmin("payments");
  const id = String(formData.get("id") ?? "");
  await refreshDb(0);
  const result = await markRefundSettled(id, admin);
  revalidatePath("/admin/payments");
  if (!result.ok) redirect("/admin/payments?error=refunded");
  redirect("/admin/payments?saved=refund");
}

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
