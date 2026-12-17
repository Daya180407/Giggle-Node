import { DEFAULT_CASHFREE_SETTINGS, DEFAULT_PAYMENT_SETTINGS } from "./payments";
import { DEFAULT_PROMO_SPOT_PRICE, legacyPromoBookings, normalizePromoBookings } from "./promo-shelf";
import type { DB, SeoSettings, SiteSettings } from "./types";

export const AI_SEARCH_PROMPT =
  'You are GiggleNode search assistant. User query: {{query}}. Return ONLY JSON: {"category": "Writing|Coding|Image|Video|Voice|Music|Design|Productivity|Business|Education|Other", "budget": "free|freemium|paid|any", "use_case": "short text"}. Do NOT invent any AI name. Only return category.';

export const DEFAULT_SEO_SETTINGS: SeoSettings = {
  siteUrl: "https://gigglenode.com",
  defaultTitle: "GiggleNode — Find the Best AI Tools, Rated by Real Users",
  defaultDescription:
    "Discover the best AI tools for every job. Real user ratings, model-level detail, honest comparisons, paid-plan picks and expert guides — plus AI mobile apps and desktop software.",
  keywords: [
    "AI tools",
    "best AI tools 2026",
    "AI tools directory",
    "AI ranking",
    "AI comparison",
    "AI reviews",
    "AI models",
    "free AI tools",
    "AI apps",
    "AI desktop software",
    "GiggleNode",
  ],
  ogImage: "/og.png",
  twitterHandle: "@gigglenode",
  indexable: true,
  googleVerification: "",
  bingVerification: "",
  gtmId: "",
  ga4Id: "",
  metaPixelId: "",
  clarityId: "",
};

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  announcementEnabled: false,
  announcementText: "New: 91 mobile apps and 95 desktop tools are now rated on GiggleNode.",
  announcementHref: "/#apps",
  siteName: "GiggleNode",
  logoEmoji: "🤖",
  language: "en",
  heroTitle: "Find the AI that",
  heroHighlight: "actually fits",
  heroSuffix: "your work.",
  heroSubtitle:
    "Video, images, code or writing — compare models, read honest reviews from verified users and choose with confidence. Independent rankings, with paid placements always labelled.",
  allowSignups: true,
  allowRatings: true,
  showPromotions: true,
  promoAiIds: [],
  promoSpotPrice: DEFAULT_PROMO_SPOT_PRICE,
  promoBookings: [],
  promoHeading: "Paid AI picks worth upgrading to",
  promoSubtitle:
    "Tools with real paid plans, promoted by their makers. Placement is labelled and never changes the leaderboard score.",
  requireReviewApproval: false,
  hiddenAppSlugs: [],
  trendingAiIds: [],
  championOverrides: {},
  compareAiIds: [],
  quizQuestions: [
    { id: "work", question: "What do you want the AI to do?" },
    { id: "budget", question: "What is your monthly budget?" },
    { id: "level", question: "How experienced are you with AI tools?" },
  ],
  adSurfaces: { homeTop: true, aiSidebar: true, blogInline: true },
  adHouseText: "",
  adHouseHref: "/sponsor",
  supportEmail: "hello@gigglenode.com",
  notificationsAuto: true,
  community: {
    enabled: true,
    retentionDays: 30,
    allowText: true,
    allowImages: true,
    allowVoice: true,
    allowFiles: true,
    maxMessageLength: 600,
    maxPerHour: 30,
    adsEnabled: true,
    adEvery: 20,
    houseAdText: "Advertise here — reach people comparing AI tools.",
    houseAdHref: "/contact",
  },
  email: {
    enabled: false,
    welcome: true,
    ratingThanks: true,
    newsletter: true,
    newsletterSubject: "Top 5 AI this week on {{site}}",
    newsletterBody:
      "Hi {{name}},\n\nHere are the five highest-ranked AI tools on {{site}} right now:\n\n{{top5}}\n\nEvery rank is built from real user ratings — no payment can buy a place.\n\n— The {{site}} team",
    newsletterDay: 1,
    lastNewsletterAt: null,
    templates: {
      welcome: {
        subject: "Welcome to {{site}}, {{name}}",
        body: "Hi {{name}},\n\nYour {{site}} account is ready. Rate the AI tools you actually use — one honest rating helps every creator pick better.\n\nStart with the live rankings: {{site}}/category/all\n\n— The {{site}} team",
      },
      ratingThanks: {
        subject: "Thanks for rating on {{site}}",
        body: "Hi {{name}},\n\nThanks for rating {{ai}}. Your vote is now part of the weighted ranking.\n\nLeave a written review next time to help other users even more.\n\n— The {{site}} team",
      },
    },
  },
  aiSearch: {
    enabled: true,
    provider: "gemini",
    model: "",
    apiKey: "",
    dailyLimit: 1000,
    perMinuteLimit: 10,
    cacheEnabled: true,
    cacheHours: 24,
    prompt: AI_SEARCH_PROMPT,
    lastError: null,
    lastCheckedAt: null,
  },
  gamification: {
    enabled: true,
    pointsPerRating: 10,
    pointsPerReview: 20,
    badgeTopReviewer: 100,
    badgeExpert: 300,
    newUserDays: 7,
    topContributorsEnabled: true,
    monthlyReset: false,
    lastResetAt: null,
  },
  security: {
    ipBlockEnabled: false,
    ipRatingThreshold: 100,
    blockedIps: [],
    badWords: [],
    badWordAction: "pending",
    googleLogin: false,
    googleClientId: "",
    googleClientSecret: "",
    emailLogin: true,
    magicLink: true,
  },
  appearance: {
    currency: "USD",
    theme: "light",
    accent: "indigo",
    logoImage: "",
    festiveLogo: "",
    festiveLogoUntil: null,
    usdRate: 92,
  },
  seo: DEFAULT_SEO_SETTINGS,
  payments: DEFAULT_PAYMENT_SETTINGS,
  sponsorsEnabled: true,
  // New list placements start closed; the admin switch on /admin/sponsors reopens them.
  slotBookingOpen: false,
  // Chat campaigns have their own booking switch, separate from list placements.
  chatAdsBookingOpen: true,
  // Up to 3 bookings share one slot; each ad stays 5 seconds before the next swap.
  adSeatsPerSlot: 3,
  adRotationSeconds: 5,
  adClickGuard: true,
  socials: [],
  menu: [],
  changelogEnabled: true,
  updatedAt: null,
  updatedBy: null,
};

/**
 * Drops settings left over from the removed AdSense integration.
 *
 * An older document still carries `adsEnabled`, the ad slot ids and the community
 * slot overrides. Nothing reads them any more; removing them on read means a
 * stale export or a re-save cannot bring the third-party tags back.
 */
function withoutLegacyAdSettings(value: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...value };
  for (const key of ["adsEnabled", "adsClientId", "adsTopSlot", "adsSidebarSlot", "adsArticleSlot"]) {
    delete copy[key];
  }
  if (copy.community && typeof copy.community === "object") {
    const community = { ...(copy.community as Record<string, unknown>) };
    delete community.adTopSlot;
    delete community.adInlineSlot;
    copy.community = community;
  }
  return copy;
}

/** Arrays are merged so a saved settings object cannot drop a newer control group. */
export function getSiteSettings(db: DB): SiteSettings {
  const saved = withoutLegacyAdSettings(
    (db.settings ?? {}) as unknown as Record<string, unknown>,
  ) as Partial<SiteSettings>;
  const email = saved.email ?? DEFAULT_SITE_SETTINGS.email;
  const templates = email.templates ?? DEFAULT_SITE_SETTINGS.email.templates;
  return {
    ...DEFAULT_SITE_SETTINGS,
    ...saved,
    trendingAiIds: saved.trendingAiIds ?? [],
    promoAiIds: saved.promoAiIds ?? [],
    promoSpotPrice: (() => {
      const value = Number(saved.promoSpotPrice);
      return Number.isFinite(value) && value >= 0 ? Math.round(value) : DEFAULT_PROMO_SPOT_PRICE;
    })(),
    promoBookings: Array.isArray(saved.promoBookings)
      ? normalizePromoBookings(saved.promoBookings)
      : legacyPromoBookings(saved.promoAiIds ?? []),
    promoHeading: saved.promoHeading || DEFAULT_SITE_SETTINGS.promoHeading,
    promoSubtitle: saved.promoSubtitle || DEFAULT_SITE_SETTINGS.promoSubtitle,
    championOverrides: saved.championOverrides ?? {},
    compareAiIds: saved.compareAiIds ?? [],
    socials: Array.isArray(saved.socials) ? saved.socials : [],
    menu: Array.isArray(saved.menu) ? saved.menu : [],
    email: {
      ...DEFAULT_SITE_SETTINGS.email,
      ...email,
      templates: {
        welcome: { ...DEFAULT_SITE_SETTINGS.email.templates.welcome, ...(templates.welcome ?? {}) },
        ratingThanks: { ...DEFAULT_SITE_SETTINGS.email.templates.ratingThanks, ...(templates.ratingThanks ?? {}) },
      },
    },
    aiSearch: { ...DEFAULT_SITE_SETTINGS.aiSearch, ...(saved.aiSearch ?? {}) },
    gamification: { ...DEFAULT_SITE_SETTINGS.gamification, ...(saved.gamification ?? {}) },
    security: {
      ...DEFAULT_SITE_SETTINGS.security,
      ...(saved.security ?? {}),
      blockedIps: saved.security?.blockedIps ?? [],
      badWords: saved.security?.badWords ?? [],
    },
    appearance: {
      ...DEFAULT_SITE_SETTINGS.appearance,
      ...(saved.appearance ?? {}),
      // Site prices are locked to US dollars. Older documents may still carry
      // INR; reading them as dollars keeps every page on the converted format.
      currency: "USD",
    },
    seo: {
      ...DEFAULT_SEO_SETTINGS,
      ...(saved.seo ?? {}),
      keywords: Array.isArray(saved.seo?.keywords) ? saved.seo.keywords : DEFAULT_SEO_SETTINGS.keywords,
    },
    adSurfaces: { ...DEFAULT_SITE_SETTINGS.adSurfaces, ...(saved.adSurfaces ?? {}) },
    payments: {
      ...DEFAULT_PAYMENT_SETTINGS,
      ...(saved.payments ?? {}),
      // Nested so a stored document written before Cashfree existed still gets
      // every new switch instead of an undefined object.
      cashfree: { ...DEFAULT_CASHFREE_SETTINGS, ...(saved.payments?.cashfree ?? {}) },
    },
    community: { ...DEFAULT_SITE_SETTINGS.community, ...(saved.community ?? {}) },
    quizQuestions: DEFAULT_SITE_SETTINGS.quizQuestions.map(
      (q) => saved.quizQuestions?.find((saved) => saved.id === q.id) ?? q,
    ),
    slotBookingOpen: saved.slotBookingOpen ?? DEFAULT_SITE_SETTINGS.slotBookingOpen,
    chatAdsBookingOpen: saved.chatAdsBookingOpen ?? DEFAULT_SITE_SETTINGS.chatAdsBookingOpen,
    adSeatsPerSlot: Math.min(3, Math.max(1, Math.round(Number(saved.adSeatsPerSlot) || DEFAULT_SITE_SETTINGS.adSeatsPerSlot))),
    adRotationSeconds: Math.min(30, Math.max(1, Math.round(Number(saved.adRotationSeconds) || DEFAULT_SITE_SETTINGS.adRotationSeconds))),
    adClickGuard: saved.adClickGuard ?? DEFAULT_SITE_SETTINGS.adClickGuard,
  };
}
