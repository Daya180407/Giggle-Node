import type { AppEntry } from "./apps/types";

export type PriceType = "free" | "freemium" | "paid";

/** Category slugs are dynamic now: admins can add their own, so this is a plain string. */
export type CategorySlug = string;

export type Category = {
  slug: string;
  name: string;
  emoji: string;
  blurb: string;
  /** cost calculator unit */
  unit: { key: "images" | "videos" | "words" | "audio" | "tasks"; label: string; defaultQty: number };
};

/** Where the product actually runs — admin sets these ticks per AI. */
export type Platform = "web" | "android" | "pc";

export type Ai = {
  id: string;
  name: string;
  slug: string;
  /** emoji, an image (media-library data URL, /path or https URL) or inline SVG */
  logo: string;
  color: string;
  website: string;
  category: CategorySlug;
  priceType: PriceType;
  description: string;
  bestFor: string[];
  pros: string[];
  cons: string[];
  freeAlternativeId: string | null;
  sponsored: boolean;
  /** manual admin boost, added to the weighted score before sorting */
  boost: number;
  /** subscription plans shown on the public AI and app listings */
  plans?: SubscriptionPlan[];
  planPrice: number;
  /** price shown in rupees (₹) for Indian visitors */
  planPriceInr?: number;
  unitCost: number;
  visits: number;
  createdAt: string;
  /** hidden tools keep their ratings but disappear from the public site */
  hidden?: boolean;
  /** featured tools get a champion badge and priority placement */
  featured?: boolean;
  platforms?: Platform[];
  /** affiliate URL opened by the public Visit button */
  affiliateUrl?: string | null;
  /** sponsorship bookkeeping: amount paid + the day the paid placement ends */
  sponsorAmount?: number | null;
  sponsorUntil?: string | null;
  /** set when an admin approves a vendor claim for this listing */
  claim?: { vendorName: string; email: string; at: string } | null;
  /**
   * Official email domains the admin accepted for owner verification, e.g.
   * ["claude.ai", "anthropic.com"]. Empty means "use the listing website".
   */
  ownerDomains?: string[];
};

export type Model = {
  id: string;
  aiId: string;
  name: string;
  slug: string;
  description: string;
  launchDate: string;
  bestFor: string;
  /**
   * What this model is good at. Models inside one tool can sit in different
   * categories (a chat model for coding, an image model for image work).
   * Empty means "same as the tool's category".
   */
  categories?: CategorySlug[];
  priceType: PriceType;
  /** pinned models stay on top of the model list regardless of score */
  pin?: boolean;
  /** optional editorial rating shown next to the user score */
  editorRating?: number | null;
  /** admin-entered API price; overrides the curated/estimated rate */
  pricing?: ModelPricing | null;
};

/** A public subscription plan, edited by admins for an AI or a catalogue app. */
export type SubscriptionPlan = {
  id: string;
  name: string;
  /** USD per month; 0 means a free plan */
  priceMonthly: number;
  priceYearly: number | null;
  /** optional rupee price; falls back to the USD price converted at the site rate */
  priceInr: number | null;
  /** what the plan includes, limits or credits */
  note: string;
};

/* ---------------------------- sponsored slots ---------------------------- */

export type SponsorTargetType = "ai" | "app";

/** Which screens an ad may show on. Missing on old rows means "all" (both). */
export type AdDevice = "all" | "mobile" | "desktop";

/**
 * Where a paid placement is inserted inside a public list. `top3` is the extra
 * card inside a category's champions podium (after #1); the list slots are the
 * card position after which the sponsored card appears. List slots repeat every
 * fifth row from #5 to #50, so a fully booked list shows an ad after each 5th,
 * 10th, 15th … 50th card (rendered after element 5, 11, 17 … because the ads
 * themselves take a row).
 */
export type SponsorSlotKey =
  | "trending"
  | "top3"
  | "list5"
  | "list10"
  | "list15"
  | "list20"
  | "list25"
  | "list30"
  | "list35"
  | "list40"
  | "list45"
  | "list50";

/** A paid placement: the listing is inserted at `slot` but keeps its real rank. */
export type SponsorPlacement = {
  id: string;
  targetType: SponsorTargetType;
  /** AI id, or app slug for an app / desktop software entry */
  targetId: string;
  targetName: string;
  /** AI slug, or the app catalogue slug */
  targetSlug: string;
  /** AI: "all" or a category slug. App: "mobile" or "desktop". */
  listKey: string;
  slot: SponsorSlotKey;
  /** amount charged for the booking, in the site currency */
  amount: number;
  /** last day the placement is live; null = open-ended */
  until: string | null;
  active: boolean;
  note?: string;
  createdAt: string;
  /** set when an admin closed the booking; a closed booking never serves again */
  cancelledAt?: string | null;
  cancelReason?: string | null;
  refundAmount?: number | null;
  /** first day the card may render (YYYY-MM-DD); null = immediately */
  startsAt?: string | null;
  /** number of days booked, used for delivery analytics */
  days?: number;
  /** self-serve request that created this booking */
  requestId?: string;
  /** advertiser details copied from the request for reports */
  company?: string;
  advertiserEmail?: string;
  /** impressions counted from the public list rows */
  views?: number;
  /** outbound clicks counted on the sponsored row */
  clicks?: number;
  /** public token for the advertiser's own performance report */
  reportToken?: string;
  /** Mobile / Desktop / both (Dono). Missing rows are treated as "all". */
  device?: AdDevice;
  /** the price at the moment the booking was made; later price changes never touch it */
  priceLocked?: number;
  /** device split of the counters, shown in the advertiser report */
  viewsMobile?: number;
  viewsDesktop?: number;
  clicksMobile?: number;
  clicksDesktop?: number;
  /** legacy marker from the removed demo seed; purged on boot */
  demo?: boolean;
};

/**
 * A sponsored card inside the community chat, sold by prepaid wallet budget.
 * Each view and each click has its own locked rate; the card stops when the
 * wallet or the campaign budget runs out.
 */
export type ChatAd = {
  id: string;
  /** advertiser or campaign name, shown in the admin table */
  name: string;
  advertiserEmail: string;
  targetType: SponsorTargetType;
  /** AI id or app slug */
  targetId: string;
  targetName: string;
  targetSlug: string;
  headline: string;
  body: string;
  ctaLabel: string;
  /** where the CTA goes; must be http(s) */
  url: string;
  /** price per 1000 impressions, saved in rupees */
  cpm: number;
  /** impressions bought; the campaign stops when viewsServed reaches this */
  viewsPurchased: number;
  viewsServed: number;
  clicks: number;
  /** optional calendar cap alongside the view budget */
  until: string | null;
  /** first day the campaign may serve (YYYY-MM-DD); null = immediately */
  startsAt?: string | null;
  /** rotation share in chat, 1–10; a heavier campaign appears more often */
  weight?: number;
  active: boolean;
  /** set when an admin closed the campaign; a closed campaign never serves again */
  cancelledAt?: string | null;
  cancelReason?: string | null;
  refundAmount?: number | null;
  /** public, unguessable token for the advertiser's performance report */
  reportToken: string;
  createdAt: string;
  createdBy: string;
  /** self-serve request that created this campaign */
  requestId?: string;
  /** advertiser company copied from the request for reports */
  company?: string;
  /** locked rate per 1000 views (rupees), set at booking time */
  viewRate?: number;
  /** locked rate per click (rupees), set at booking time */
  clickRate?: number;
  /** prepaid budget for this campaign (rupees); spending stops at this cap */
  budget?: number;
  /** money already spent on views and clicks (rupees) */
  spent?: number;
  /** optional per-day spend cap (rupees); 0 or missing = no cap */
  dailyCap?: number;
  /** spend per day, keyed YYYY-MM-DD */
  spentByDay?: Record<string, number>;
  /** Mobile / Desktop / both (Dono). Missing rows are treated as "all". */
  device?: AdDevice;
  /** set when the wallet or budget runs out; a restart is a new booking at the new rate */
  expiredAt?: string | null;
  /** set once the 20% low-balance alert was sent for this campaign */
  lowBalanceNotifiedAt?: string | null;
  /** device split of the counters, shown in the advertiser report */
  viewsMobile?: number;
  viewsDesktop?: number;
  clicksMobile?: number;
  clicksDesktop?: number;
  /** legacy marker from the removed demo seed; purged on boot */
  demo?: boolean;
};

/** Prepaid virtual wallet (Ad Credits) for one advertiser email. Never real money. */
export type AdWallet = {
  id: string;
  email: string;
  name: string;
  /** available Ad Credits in rupees (virtual) */
  balance: number;
  createdAt: string;
  updatedAt: string;
};

/** Every wallet credit and spend, newest first, for the advertiser and admin ledger. */
export type AdWalletEntry = {
  id: string;
  email: string;
  /** positive = credit, negative = spend */
  amount: number;
  type: "credit" | "spend" | "refund" | "adjustment";
  note: string;
  adId?: string;
  paymentId?: string;
  at: string;
};

/** A member's report on a community message, reviewed by an admin. */
export type CommunityReport = {
  id: string;
  messageId: string;
  /** snapshots so the report still reads after the message is deleted */
  messageBody: string;
  messageUserId: string;
  messageUserName: string;
  aiId: string;
  roomId?: string | null;
  reporterId: string;
  reporterName: string;
  reason: "spam" | "abuse" | "scam" | "other";
  note: string;
  status: "open" | "resolved";
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  action: "deleted" | "banned" | "dismissed" | "";
};

/**
 * An admin ban. `all` blocks every community, `ai` blocks every room of one AI,
 * `room` blocks that single room only. A ban can be permanent or time-limited.
 */
export type CommunityBanScope = "room" | "ai" | "all";

export type CommunityBan = {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  scope: CommunityBanScope;
  /** null for a site-wide ban */
  aiId: string | null;
  /** null for the AI's default room, or when the ban covers the whole AI */
  roomId?: string | null;
  reason: string;
  bannedBy: string;
  createdAt: string;
  /** null = permanent */
  until: string | null;
  active: boolean;
};

/** An advertiser request submitted through the public /sponsor form. */
export type SponsorRequest = {
  id: string;
  company: string;
  contactName: string;
  email: string;
  website: string;
  targetType: SponsorTargetType;
  targetId: string;
  targetName: string;
  targetSlug: string;
  listKey: string;
  slot: SponsorSlotKey;
  /** price quoted by the site when the request was made */
  price: number;
  message: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  note?: string;
  /**
   * Self-serve product. `placement` is a sponsored row inside a list;
   * `chat` is a community chat card bought by views. Old rows have no kind and
   * are treated as placements.
   */
  kind?: "placement" | "chat";
  /** unguessable token for the advertiser's own manage / analytics page */
  manageToken?: string;
  /** chat creative, set by the advertiser in the self-serve form */
  headline?: string;
  body?: string;
  ctaLabel?: string;
  url?: string;
  /** chat campaign: views bought and the server-set CPM in rupees (legacy display) */
  viewsPurchased?: number;
  cpm?: number;
  /** chat campaign: prepaid budget (rupees) and the locked rates at booking time */
  budget?: number;
  viewRate?: number;
  clickRate?: number;
  dailyCap?: number;
  /** when this request adds funds to an existing chat campaign */
  topUpAdId?: string;
  /** Mobile / Desktop / both (Dono) */
  device?: AdDevice;
  /** first day the booking should render (YYYY-MM-DD) */
  startsAt?: string | null;
  /** list placement length; chat campaigns use `until` as an optional day cap */
  days?: number;
  until?: string | null;
  weight?: number;
  /** booking rows created from this request */
  placementId?: string | null;
  chatAdId?: string | null;
  /** paid online through Razorpay (manual requests stay unpaid until an admin confirms) */
  paymentStatus?: "unpaid" | "paid";
  paymentId?: string;
  paidAt?: string;
};

/* ------------------------------- payments ------------------------------- */

export type PaymentProvider = "razorpay" | "cashfree" | "manual";

export type PaymentStatus = "created" | "paid" | "failed" | "cancelled" | "refunded";

/** Online gateways that can settle a card / UPI / wallet payment. */
export type OnlineGateway = "razorpay" | "cashfree";

/**
 * One refund attempt on a payment. A payment carries at most one of these, so a
 * campaign can never be refunded twice: `processed` closes the record for good
 * and every later attempt is refused before the gateway is called.
 */
export type PaymentRefund = {
  status: "none" | "pending" | "processed" | "failed";
  amount: number;
  currency: "INR" | "USD";
  /** gateway idempotency key, reused on a retry so the gateway refuses a duplicate */
  key: string;
  provider: PaymentProvider;
  /** gateway refund id once the gateway accepted it */
  refId?: string | null;
  reason?: string;
  requestedBy?: string;
  at: string;
  settledAt?: string | null;
  error?: string | null;
};

/** Why an admin closed a paid campaign, with the pro-rata refund that followed. */
export type AdCancellation = {
  id: string;
  campaignId: string;
  campaignKind: "chat" | "placement";
  requestId?: string | null;
  paymentId?: string | null;
  company: string;
  reasonCode: "policy" | "advertiser" | "technical" | "payment" | "other";
  reason: string;
  cancelledBy: string;
  at: string;
  /** views delivered for a chat campaign, whole days used for a placement */
  deliveredUnits: number;
  totalUnits: number;
  deliveredValue: number;
  refundAmount: number;
  refundStatus: PaymentRefund["status"];
  refundRefId?: string | null;
  emailSentAt?: string | null;
};

/**
 * Cashfree controls owned by the admin panel. The app id and secret are read on
 * the server only; the checkout page receives the public mode, never a secret.
 */
export type CashfreeSettings = {
  enabled: boolean;
  mode: "sandbox" | "production";
  appId: string;
  /** server-side only, never rendered back */
  secretKey: string;
  /** verifies webhook deliveries; server-side only */
  webhookSecret: string;
  upi: boolean;
  cards: boolean;
  netbanking: boolean;
  wallets: boolean;
  internationalCards: boolean;
  autoCapture: boolean;
  orderExpiryMinutes: number;
  refundMode: "auto" | "approval";
  absorbFee: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
};

/**
 * Payment controls owned by the admin panel. Razorpay keys are stored here and
 * only ever read on the server: the checkout page receives the public key id,
 * never the secret or the webhook secret.
 */
export type PaymentSettings = {
  /** Razorpay online checkout (UPI + cards) is live */
  razorpayEnabled: boolean;
  /** manual invoice / bank transfer flow is offered to advertisers */
  manualEnabled: boolean;
  razorpayKeyId: string;
  /** server-side only, never rendered back */
  razorpayKeySecret: string;
  /** verifies webhook deliveries; server-side only */
  razorpayWebhookSecret: string;
  /** UPI is offered to Indian visitors only; cards stay available everywhere */
  upiIndiaOnly: boolean;
  /** create the sponsored placement as soon as Razorpay confirms the money */
  autoBookPaid: boolean;
  /** manual transfer details shown on the checkout page */
  manualUpiId: string;
  manualUpiName: string;
  manualBank: string;
  manualNote: string;
  /** Cashfree is the second online gateway, configured entirely from the admin panel */
  cashfree: CashfreeSettings;
  currency: "INR" | "USD";
  lastCheckedAt: string | null;
  lastError: string | null;
};

/** One payable order: an advertiser booking a sponsored placement. */
export type Payment = {
  id: string;
  /** short human reference shown on the slip, e.g. GN-000123 */
  reference: string;
  provider: PaymentProvider;
  purpose: "sponsor";
  /** the sponsorship request this order belongs to */
  sponsorRequestId: string;
  description: string;
  amount: number;
  currency: "INR" | "USD";
  customerName: string;
  customerEmail: string;
  /** ISO-2 country detected from the request headers ("" when unknown) */
  customerCountry: string;
  /** chosen instrument; null while the order is still open */
  method: "upi" | "card" | "manual" | null;
  status: PaymentStatus;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  /** order id returned by Cashfree for this payment */
  cashfreeOrderId?: string | null;
  cashfreePaymentId?: string | null;
  /** which online gateway this order was finally paid on */
  gateway?: OnlineGateway | null;
  /** at most one refund per payment; `processed` is final */
  refund?: PaymentRefund | null;
  /** set only after the signature was verified server-side */
  verifiedAt: string | null;
  failureReason: string | null;
  /** payment slip mail queue status */
  slipEmailedAt: string | null;
  createdAt: string;
  paidAt: string | null;
  updatedAt: string;
};

/** Admin override for a model's API price; replaces the curated/estimated rate. */
export type ModelPricing = {
  available: boolean;
  input: number | null;
  output: number | null;
  unit: string;
  contextWindow: number | null;
  note: string;
  source: string;
};

/** Per-app pricing set from the admin panel. */
export type AppPricing = {
  plans: SubscriptionPlan[];
  /** free-text line such as "From $2.50 / 1M tokens" */
  apiFrom: string;
  apiNote: string;
};

export type PricingReport = {
  id: string;
  targetType: "ai" | "model" | "app";
  targetId: string;
  targetName: string;
  message: string;
  userId: string | null;
  userName: string;
  email: string;
  ip?: string;
  status: "open" | "fixed" | "dismissed";
  createdAt: string;
  resolvedAt?: string | null;
};

/** One blind A/B pick from the public arena. */
export type ArenaVote = {
  id: string;
  aId: string;
  bId: string;
  winnerId: string;
  at: string;
};

/** A quick "was this helpful?" answer. Separate from the 1–5 star rating. */
export type HelpfulVote = {
  id: string;
  aiId: string;
  /** null for the whole AI listing; set for one model inside it. */
  modelId: string | null;
  helpful: boolean;
  /** one vote per signed-in user, or per IP for a visitor without an account. */
  voter: string;
  at: string;
};

export type RatingStatus = "pending" | "approved" | "rejected";

/** The five areas every rating is scored on. */
export type RatingCriterion = "ease" | "quality" | "speed" | "reliability" | "value";

/** Per-area 1–5 scores; a rating's overall `stars` is their average. */
export type RatingCriteria = Record<RatingCriterion, number>;

export type Rating = {
  id: string;
  userId: string;
  /** the rated model; null when this row is an AI-level (overall) rating */
  modelId: string | null;
  /** set for an AI-level rating so overall votes stay attached to the tool */
  aiId?: string | null;
  stars: number;
  /** per-area scores behind `stars`; missing on ratings made before this existed */
  criteria?: RatingCriteria | null;
  /** short "what worked" line shown under the review */
  pros?: string | null;
  /** short "what did not work" line shown under the review */
  cons?: string | null;
  review: string | null;
  createdAt: string;
  updatedAt: string;
  lastEditedAt: string | null;
  /** review moderation state; missing means approved (legacy rows) */
  status?: RatingStatus;
  /** how many visitors reported this review */
  reports?: number;
  /** the reviewer opened this tool from GiggleNode before rating it */
  verified?: boolean;
};

/* --------------------------- community & growth --------------------------- */

/** A public submission of a new AI tool, held for admin review. */
export type ToolSubmission = {
  id: string;
  name: string;
  /** uploaded logo (emoji, image data URL or SVG); falls back to ✦ for old rows */
  logo?: string;
  website: string;
  category: CategorySlug;
  priceType: PriceType;
  planPrice: number;
  description: string;
  submitterName: string;
  submitterEmail: string;
  userId: string | null;
  status: "pending" | "approved" | "rejected";
  note: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  /** catalogue id created when the submission was approved */
  aiId?: string | null;
};

/** Starting-plan price recorded whenever an admin changes it. */
export type PriceSnapshot = {
  id: string;
  aiId: string;
  planPrice: number;
  planPriceInr: number;
  at: string;
};

/** A signed-in user asking to be told when a tool's price changes. */
export type PriceAlert = {
  id: string;
  userId: string;
  aiId: string;
  createdAt: string;
  lastNotifiedAt: string | null;
};

/** Public newsletter subscriber, confirmed through a single-use token link. */
export type NewsletterSubscriber = {
  id: string;
  email: string;
  name: string;
  token: string;
  confirmed: boolean;
  createdAt: string;
  confirmedAt: string | null;
  source: string;
  unsubscribedAt: string | null;
};

/** Vendor request to take ownership of a listing. */
export type ClaimRequest = {
  id: string;
  aiId: string;
  aiName: string;
  vendorName: string;
  email: string;
  message: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
};

/** Public reply from the claimed vendor under a user review. */
export type ReviewReply = {
  id: string;
  ratingId: string;
  aiId: string;
  vendorName: string;
  email: string;
  body: string;
  createdAt: string;
};

/* ------------------------------- AI owners ------------------------------- */

/**
 * A separate login for the team that runs an AI. Deliberately not a `User`:
 * owners have no site role, no admin access and their own session cookie.
 * The account is created by an admin only after a domain-email proof.
 */
export type OwnerAccount = {
  id: string;
  /** admin-set login name, unique, lowercase */
  username: string;
  displayName: string;
  /** official company address the proof mail came from */
  email: string;
  passwordHash: string;
  /** short text shown when no picture is uploaded (initials) */
  initials: string;
  /** R2 object key; the public URL is /api/owner/avatar/<id>?v=<avatarVersion> */
  avatarKey?: string | null;
  avatarVersion?: number;
  /** owner must pick a new password before using the dashboard */
  mustChangePassword?: boolean;
  status: "active" | "banned";
  /** live = edits apply at once; review = edits wait for admin approval */
  tier: "live" | "review";
  /** bumped on ban / password reset so old sessions stop working */
  sessionVersion: number;
  verifiedAt: string | null;
  verifiedFrom: string | null;
  bannedAt?: string | null;
  lastLoginAt?: string | null;
  notes?: string;
  createdAt: string;
  createdBy: string;
};

/** Which AI listings an owner login may edit. One row per granted listing. */
export type AiOwner = {
  id: string;
  ownerId: string;
  aiId: string;
  grantedAt: string;
  grantedBy: string;
};

/** A company asking for ownership; admin verifies the proof mail, then creates the login. */
export type OwnerRequest = {
  id: string;
  aiId: string;
  aiName: string;
  applicantName: string;
  company: string;
  email: string;
  /** email domain that must appear as the sender of the proof mail */
  expectedDomain: string;
  /** short code the applicant emails to the site inbox */
  proofCode: string;
  message: string;
  status: "pending" | "verified" | "rejected";
  /** exact sender the admin saw in the inbox */
  proofFromEmail?: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  ownerId?: string | null;
  note?: string;
};

/** What an owner is allowed to change on their own listing. */
export type OwnerChangeKind = "plans" | "price" | "model" | "post";
export type OwnerChangeStatus = "pending" | "applied" | "reverted" | "rejected" | "deleted";

/**
 * Audit row for every owner edit. `before`/`after` hold the complete entity
 * snapshot, so an admin revert restores the exact previous state and nothing
 * is lost when an owner is banned or an account is deleted.
 */
export type OwnerChange = {
  id: string;
  ownerId: string;
  ownerName: string;
  aiId: string;
  aiName: string;
  kind: OwnerChangeKind;
  /** ai id, model id or post id the change touches */
  targetId: string;
  title: string;
  summary: string;
  before: unknown;
  after: unknown;
  status: OwnerChangeStatus;
  /** set when the owner supplied a pricing source link */
  sourceUrl?: string;
  createdAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  note?: string;
  /** soft delete: the row stays for the audit trail */
  deletedAt?: string | null;
};

/** One outbound click from a signed-in user — the basis of a verified rating. */
export type AiVisit = { userId: string; aiId: string; at: string };

/**
 * A catalogue addition sent by a signed-in user. Nothing here is public until an
 * admin approves it: plans, models, pricing, new AI listings and new apps all
 * land in the same review queue.
 */
export type ContributionType = "plan" | "model" | "pricing" | "ai" | "app";
export type ContributionStatus = "pending" | "approved" | "rejected";

export type Contribution = {
  id: string;
  type: ContributionType;
  status: ContributionStatus;
  /** existing AI the request belongs to; empty for a new AI or a new app */
  aiId?: string | null;
  aiName?: string;
  title: string;
  website?: string;
  category?: CategorySlug;
  /** app requests only */
  appKind?: "mobile" | "desktop";
  group?: string;
  platforms?: string[];
  priceType?: PriceType;
  /** plan price, or the new starting price for a pricing correction */
  priceMonthly?: number;
  priceYearly?: number | null;
  priceInr?: number | null;
  /** plan limits, model description or the correction details */
  note: string;
  sourceUrl?: string;
  userId: string | null;
  userName: string;
  userEmail: string;
  /** admin feedback for the submitter, also used for rejections */
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  /** slug or id created when the request was approved */
  resultId?: string | null;
};

export type PostStatus = "draft" | "published" | "scheduled";
export type PostType = "news" | "comparison" | "top10" | "tutorial";

export type Post = {
  id: string;
  title: string;
  slug: string;
  coverImage: string;
  coverEmoji: string;
  excerpt: string;
  content: string;
  type: PostType;
  relatedAiIds: string[];
  status: PostStatus;
  author: string;
  sponsored: boolean;
  createdAt: string;
  updatedAt: string;
  /** pinned on the homepage hero row */
  featured?: boolean;
  /** publish automatically at this date/time when status is "scheduled" */
  scheduledAt?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  /** times the post page was opened (tracked by the public beacon) */
  views?: number;
  /** a complete HTML + CSS file uploaded by an admin; rendered instead of content */
  html?: string | null;
  /** owner-authored draft: which owner account wrote it */
  ownerId?: string | null;
  ownerName?: string;
};

export type Prompt = {
  id: string;
  aiId: string;
  title: string;
  promptText: string;
  /** signed-in user who added it; empty for prompts written by the site team */
  submittedBy?: string | null;
  /** name shown as the contributor for community prompts */
  submittedByName?: string;
  /** editorial prompts carry a verified tick; community ones stay unverified */
  verified?: boolean;
  createdAt?: string;
};

/** A member report on a prompt they consider harmful, spammy or broken. */
export type PromptReport = {
  id: string;
  promptId: string;
  userId: string;
  userName: string;
  /** short reason picked in the public form */
  reason: string;
  note?: string;
  status: "open" | "resolved" | "dismissed";
  createdAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
};

export type CommunityMessageKind = "text" | "image" | "voice" | "file";

export type CommunityAttachment = {
  name: string;
  mime: string;
  /** decoded byte size, re-checked on the server before the row is saved */
  size: number;
  /** data URL kept inside the JSON document, like the media library rows */
  dataUrl: string;
};

/**
 * An admin-created room inside an AI's community. The AI's default room is
 * implicit (no row) and lives at /community/<ai-slug>; extra rooms get their own
 * globally unique slug and their messages carry roomId.
 */
export type CommunityRoom = {
  id: string;
  aiId: string;
  slug: string;
  title: string;
  description: string;
  createdAt: string;
  createdBy: string;
  /** hidden rooms disappear from the public index and 404 */
  hidden?: boolean;
};

/** A user who joined a community room; posting needs this row (or a past message). */
export type CommunityMember = {
  id: string;
  userId: string;
  aiId: string;
  /** null/absent = the AI's default room */
  roomId?: string | null;
  joinedAt: string;
};

/** One message in an AI's community room. Expired rows are removed on the next visit. */
export type CommunityMessage = {
  id: string;
  aiId: string;
  /** null/absent = the AI's default room */
  roomId?: string | null;
  userId: string;
  userName: string;
  avatar: string;
  body: string;
  kind: CommunityMessageKind;
  attachment: CommunityAttachment | null;
  createdAt: string;
  /** legacy marker from the removed demo seed; purged on boot */
  demo?: boolean;
  /** the site's own profile (GiggleNode team): shows the golden verified tick */
  official?: boolean;
};

/** Admin controls for the per-AI community rooms. */
export type CommunitySettings = {
  enabled: boolean;
  /** messages older than this many days are deleted automatically */
  retentionDays: number;
  allowText: boolean;
  allowImages: boolean;
  allowVoice: boolean;
  allowFiles: boolean;
  maxMessageLength: number;
  maxPerHour: number;
  /** manual, non-popup ads above the composer and between messages */
  adsEnabled: boolean;
  /** an inline ad is shown after this many messages */
  adEvery: number;
  /** house ad shown when the fill chain has no paid campaign for this surface */
  houseAdText: string;
  houseAdHref: string;
};

export type Bookmark = { id: string; userId: string; aiId: string; createdAt: string };
export type Follow = { id: string; userId: string; aiId: string; createdAt: string };

/** Roles are data now: built-in ids plus any custom role an admin creates. */
export type UserRole = string;

export type AdminArea =
  | "posts"
  | "categories"
  | "ratings"
  | "catalogue"
  | "sponsors"
  | "homepage"
  | "users"
  | "pages"
  | "media"
  | "bulk"
  | "gamification"
  | "feedback"
  | "analytics"
  | "notifications"
  | "search"
  | "security"
  | "settings"
  | "owners"
  | "payments";

export type RoleDefinition = {
  id: string;
  name: string;
  description: string;
  /** admin sections this role may open and use */
  areas: AdminArea[];
  /** built-in roles cannot be deleted; admin/user permissions are fixed */
  system?: boolean;
  createdAt?: string;
};

export type User = {
  id: string;
  name: string;
  email: string;
  avatar: string;
  /** optional picture shown instead of the initial (the site account uses the brand logo) */
  avatarUrl?: string | null;
  role: UserRole;
  createdAt: string;
  isSeed?: boolean;
  banned?: boolean;
  /** trusted reviewer badge */
  verified?: boolean;
  passwordHash?: string;
  /** Google account id ("sub") once the user signed in with Google */
  googleId?: string;
  resetTokenHash?: string;
  resetTokenExpiresAt?: string;
  /** false = signed up but the email link was never opened; missing = verified (legacy accounts) */
  emailVerified?: boolean;
  verifyTokenHash?: string;
  verifyTokenExpiresAt?: string;
  /** single-use magic-link login token (hashed) */
  loginTokenHash?: string;
  loginTokenExpiresAt?: string;
  /** optional public token for sharing the saved AI shortlist (/list/<token>) */
  listShareToken?: string | null;
};

export type RateEvent = { ip: string; at: string };
export type AuthEvent = {
  ip: string;
  at: string;
  kind:
    | "login"
    | "password-failed"
    | "magic"
    | "reset"
    | "signup"
    | "verify"
    | "owner-login"
    | "owner-claim";
  /** login name or email the attempt was aimed at, for per-account throttling */
  who?: string;
};

export type QuizQuestion = { id: "work" | "budget" | "level"; question: string };

export type SearchLog = { q: string; count: number; lastAt: string };

/* -------------------------- notifications & email -------------------------- */

export type PushNotification = {
  id: string;
  title: string;
  body: string;
  href: string;
  kind: "system" | "ai" | "post" | "rating";
  audience: "all" | "staff";
  createdAt: string;
  /** user ids that already opened it */
  readBy?: string[];
  auto?: boolean;
};

export type EmailTemplate = { subject: string; body: string };

export type EmailSettings = {
  enabled: boolean;
  welcome: boolean;
  ratingThanks: boolean;
  newsletter: boolean;
  newsletterSubject: string;
  /** supports {{top5}} and {{site}} placeholders */
  newsletterBody: string;
  /** 0 = Sunday … 6 = Saturday */
  newsletterDay: number;
  lastNewsletterAt: string | null;
  templates: { welcome: EmailTemplate; ratingThanks: EmailTemplate };
};

export type EmailMessage = {
  id: string;
  to: string;
  subject: string;
  body: string;
  kind:
    | "welcome"
    | "rating-thanks"
    | "newsletter"
    | "verify"
    | "magic-link"
    | "reset"
    | "payment-slip"
    | "ad-cancelled"
    | "budget-alert"
    | "test";
  createdAt: string;
  status: "queued" | "sent" | "failed";
  error?: string;
  sentAt?: string;
};

/* -------------------------------- ai search ------------------------------- */

export type AiSearchProvider = "gemini" | "groq" | "deepseek";

export type AiSearchSettings = {
  enabled: boolean;
  provider: AiSearchProvider;
  /** optional model override; the provider default is used when empty */
  model: string;
  /** stored server-side only, never sent to the browser unmasked */
  apiKey: string;
  dailyLimit: number;
  perMinuteLimit: number;
  cacheEnabled: boolean;
  cacheHours: number;
  prompt: string;
  lastError?: string | null;
  lastCheckedAt?: string | null;
};

export type SearchCacheEntry = {
  normalized: string;
  query: string;
  category: string;
  budget: "free" | "freemium" | "paid" | "any";
  useCase: string;
  mainId: string | null;
  otherIds: string[];
  freeId: string | null;
  source: "llm" | "fallback" | "cache";
  hits: number;
  createdAt: string;
  updatedAt: string;
};

export type SearchAiReport = {
  id: string;
  query: string;
  aiId: string | null;
  aiName: string;
  reason: string;
  userId: string | null;
  createdAt: string;
  status: "open" | "reviewed" | "dismissed";
};

export type SearchRequest = {
  q: string;
  /** sha256 of ip + salt, so raw IPs are not stored for search */
  ipHash: string;
  at: string;
  cached: boolean;
  source: "cache" | "llm" | "fallback" | "limit";
};

/* --------------------------------- media ---------------------------------- */

export type MediaItem = {
  id: string;
  name: string;
  /** data URL or public /path */
  url: string;
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  createdAt: string;
  uploadedBy: string;
};

/* ------------------------------ pages & menu ------------------------------ */

export type CustomPage = {
  slug: string;
  title: string;
  subtitle: string;
  body: string;
  seoDescription: string;
  published: boolean;
  updatedAt: string;
  updatedBy: string;
};

export type MenuItem = {
  id: string;
  label: string;
  href: string;
  location: "header" | "footer";
  visible: boolean;
};

export type SocialLink = { id: string; label: string; href: string };

/* ------------------------------- gamification ------------------------------ */

export type GamificationSettings = {
  enabled: boolean;
  pointsPerRating: number;
  pointsPerReview: number;
  badgeTopReviewer: number;
  badgeExpert: number;
  newUserDays: number;
  topContributorsEnabled: boolean;
  monthlyReset: boolean;
  lastResetAt: string | null;
};

export type PointEvent = { id: string; userId: string; points: number; reason: string; at: string };

/* ---------------------------- spam & security ----------------------------- */

export type SecuritySettings = {
  ipBlockEnabled: boolean;
  /** ratings allowed per IP per 24h before the IP is treated as spam */
  ipRatingThreshold: number;
  blockedIps: string[];
  badWords: string[];
  /** hide the review, or hold the whole rating for moderation */
  badWordAction: "hide" | "pending";
  googleLogin: boolean;
  /** OAuth 2.0 client ID from Google Cloud Console; public, sent to Google */
  googleClientId: string;
  /** OAuth 2.0 client secret; server-side only, never rendered back to a page */
  googleClientSecret: string;
  emailLogin: boolean;
  /** passwordless email login handled entirely on our own server */
  magicLink: boolean;
};

/* -------------------------------- analytics ------------------------------- */

export type TrafficSource = { source: string; count: number; lastAt: string };

/* -------------------------------- feedback -------------------------------- */

export type FeedbackKind = "contact" | "feature" | "bug";

export type FeedbackItem = {
  id: string;
  kind: FeedbackKind;
  name: string;
  email: string;
  message: string;
  page?: string;
  screenshot?: string;
  userId?: string | null;
  status: "new" | "approved" | "rejected" | "done";
  createdAt: string;
};

/* ------------------------ appearance & changelog -------------------------- */

export type AppearanceSettings = {
  currency: "INR" | "USD";
  theme: "light" | "dark";
  accent: "indigo" | "cyan" | "emerald" | "rose" | "amber";
  /** uploaded media URL used instead of the default brand mark */
  logoImage: string;
  /** temporary festival logo; wins until festiveLogoUntil */
  festiveLogo: string;
  festiveLogoUntil: string | null;
  /** used when the site currency is USD */
  usdRate: number;
};

/** Poll answers: an AI pick, an app pick or a plain text option. */
export type PollOption = {
  id: string;
  label: string;
  /** set for an AI-vs-AI poll so the result can link to the listing */
  aiId?: string | null;
};

export type Poll = {
  id: string;
  question: string;
  description: string;
  /** "ai" compares tools, "app" compares apps, "custom" is any question */
  kind: "ai" | "app" | "custom";
  options: PollOption[];
  status: "open" | "closed";
  /** pinned on the homepage; trending polls are the most recent open ones */
  featured: boolean;
  /** optional closing date; a past date behaves like status "closed" */
  closesAt?: string | null;
  createdAt: string;
  createdBy: string;
};

export type PollVote = {
  id: string;
  pollId: string;
  optionId: string;
  /** null for a guest vote; one vote per device is enforced by deviceHash */
  userId: string | null;
  /** hashed IP of the voter (legacy fallback for old guest rows) */
  ipHash?: string | null;
  /** hashed stable device cookie: one vote per device per poll */
  deviceHash?: string | null;
  createdAt: string;
};

export type ChangelogEntry = {
  id: string;
  version: string;
  title: string;
  body: string;
  at: string;
  published: boolean;
};

export type SeoSettings = {
  /** canonical https origin without a trailing slash, used by every canonical and share link */
  siteUrl: string;
  /** browser title for the homepage and the fallback for every page */
  defaultTitle: string;
  /** site-wide meta description shown when a page does not write its own */
  defaultDescription: string;
  keywords: string[];
  /** social share image: a site path or an https URL */
  ogImage: string;
  twitterHandle: string;
  /** master switch: off asks every crawler not to index the site */
  indexable: boolean;
  /** Google Search Console HTML-tag token */
  googleVerification: string;
  /** Bing Webmaster msvalidate.01 token */
  bingVerification: string;
  /** Google Tag Manager container, GTM-XXXXXXX */
  gtmId: string;
  /** GA4 measurement id, loaded directly only when no GTM container is set */
  ga4Id: string;
  /** Meta (Facebook/Instagram) Pixel id */
  metaPixelId: string;
  /** Microsoft Clarity project id for heatmaps and recordings */
  clarityId: string;
};

/** Paid AI picks shelf: one booking placed in a row (1–3) and rotating slot (1–3). */
export type PromoBooking = {
  id: string;
  aiId: string;
  /** homepage row 1–3 */
  row: 1 | 2 | 3;
  /** rotating position inside the row 1–3 */
  slot: 1 | 2 | 3;
  /** first day the booking may show (YYYY-MM-DD); null = open-ended */
  startsAt: string | null;
  /** last day the booking may show (YYYY-MM-DD); null = open-ended */
  endsAt: string | null;
  /** price locked on the booking, in rupees */
  amount: number;
  /** payment status tracked by the admin */
  paid: boolean;
  /** off hides the booking without deleting it */
  active: boolean;
  createdAt: string;
  updatedAt?: string;
};

export type SiteSettings = {
  announcementEnabled: boolean;
  announcementText: string;
  announcementHref: string;
  siteName: string;
  logoEmoji: string;
  language: "en" | "hi";
  heroTitle: string;
  heroHighlight: string;
  heroSuffix: string;
  heroSubtitle: string;
  allowSignups: boolean;
  allowRatings: boolean;
  showPromotions: boolean;
  /** legacy admin-picked tools for the old Paid AI picks cards; migrated into promoBookings */
  promoAiIds: string[];
  /** default price of one Paid AI picks shelf spot, in rupees */
  promoSpotPrice: number;
  /** paid bookings shown on the homepage shelf (3 rows × up to 3 rotating bookings) */
  promoBookings: PromoBooking[];
  promoHeading: string;
  promoSubtitle: string;
  /** new reviews wait for moderator approval before they are public */
  requireReviewApproval: boolean;
  hiddenAppSlugs: string[];
  /** manual homepage trending order (AI ids); empty = automatic */
  trendingAiIds: string[];
  /** manual #1 per category (category slug -> AI id); overrides the formula */
  championOverrides: Record<string, string>;
  /** default tools shown on /compare */
  compareAiIds: string[];
  quizQuestions: QuizQuestion[];
  /** which page surfaces may carry a paid or house ad; off collapses the surface */
  adSurfaces: { homeTop: boolean; aiSidebar: boolean; blogInline: boolean };
  /** house ad shown when the fill chain has no paid campaign for a surface */
  adHouseText: string;
  adHouseHref: string;
  supportEmail: string;
  /** push an in-app notification when a new AI or published post goes live */
  notificationsAuto: boolean;
  community: CommunitySettings;
  email: EmailSettings;
  aiSearch: AiSearchSettings;
  gamification: GamificationSettings;
  security: SecuritySettings;
  appearance: AppearanceSettings;
  /** search-engine, social-preview and analytics-tag controls */
  seo: SeoSettings;
  /** Razorpay / manual payment controls */
  payments: PaymentSettings;
  /** master switch for every paid placement and sponsored chat card */
  sponsorsEnabled: boolean;
  /**
   * true = /sponsor accepts new self-serve list placements. Off closes the
   * booking form only: live placements keep serving.
   */
  slotBookingOpen: boolean;
  /** true = /sponsor accepts new chat campaigns. Independent of slotBookingOpen. */
  chatAdsBookingOpen: boolean;
  /** how many bookings may share one slot at the same time (1–3, default 3) */
  adSeatsPerSlot: number;
  /** seconds each ad stays before the next one swaps in (1–30, default 5) */
  adRotationSeconds: number;
  /** count one click per visitor per ad per day, and skip clicks on your own ad */
  adClickGuard: boolean;
  socials: SocialLink[];
  menu: MenuItem[];
  changelogEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type AdminLogEntry = {
  id: string;
  userId: string;
  userName: string;
  action: string;
  target: string;
  detail: string;
  at: string;
};

export type DB = {
  version: number;
  ai: Ai[];
  models: Model[];
  ratings: Rating[];
  posts: Post[];
  prompts: Prompt[];
  bookmarks: Bookmark[];
  follows: Follow[];
  users: User[];
  rateEvents: RateEvent[];
  authEvents: AuthEvent[];
  settings: SiteSettings;
  adminLog: AdminLogEntry[];
  contentLocale?: "en";
  /** admin-managed categories; missing means the built-in list */
  categories?: Category[];
  /** aggregated public search terms */
  searchLogs?: SearchLog[];
  /** last time an admin forced a full ranking recalculation */
  lastRankRecalc?: string | null;
  notifications?: PushNotification[];
  emailOutbox?: EmailMessage[];
  searchCache?: SearchCacheEntry[];
  searchAiReports?: SearchAiReport[];
  searchRequests?: SearchRequest[];
  media?: MediaItem[];
  pages?: CustomPage[];
  traffic?: TrafficSource[];
  feedback?: FeedbackItem[];
  pointEvents?: PointEvent[];
  changelog?: ChangelogEntry[];
  /** app slug -> admin-entered plans and API price note */
  appPricing?: Record<string, AppPricing>;
  /** public reports about wrong plan or API pricing */
  pricingReports?: PricingReport[];
  /** community submissions waiting for (or already through) moderation */
  toolSubmissions?: ToolSubmission[];
  /** starting-plan price snapshots used for the price-drop badge and history */
  priceHistory?: PriceSnapshot[];
  priceAlerts?: PriceAlert[];
  subscribers?: NewsletterSubscriber[];
  claimRequests?: ClaimRequest[];
  reviewReplies?: ReviewReply[];
  /** outbound clicks by signed-in users, used to verify a rating */
  aiVisits?: AiVisit[];
  /** catalogue additions waiting for (or already through) admin review */
  contributions?: Contribution[];
  /** apps and desktop software approved from user requests */
  customApps?: AppEntry[];
  /** paid placements inserted inside public AI and app lists */
  sponsorPlacements?: SponsorPlacement[];
  /** advertiser requests submitted through /sponsor */
  sponsorRequests?: SponsorRequest[];
  /** admin-set price per sponsored slot; missing keys fall back to defaults */
  sponsorPrices?: Partial<Record<SponsorSlotKey, number>>;
  /** category top-3 price per category slug; falls back to the top3 slot price */
  sponsorCategoryPrices?: Record<string, number>;
  /** admin-managed polls shown on the homepage and /polls */
  polls?: Poll[];
  /** one vote per member per poll */
  pollVotes?: PollVote[];
  /** admin-managed roles and their permissions */
  roles?: RoleDefinition[];
  /** admin-created extra community rooms; default AI rooms need no row */
  communityRooms?: CommunityRoom[];
  /** admin overrides for an AI's default room, keyed by AI id */
  communityDefaultRooms?: Record<string, { title?: string; description?: string; hidden?: boolean }>;
  /** member complaints about library prompts, reviewed by an admin */
  promptReports?: PromptReport[];
  /** per-AI community messages, pruned to the admin retention window */
  communityMessages?: CommunityMessage[];
  /** room memberships; a signed-in user must join before posting */
  communityMembers?: CommunityMember[];
  /** member reports on community messages, handled in the moderation queue */
  communityReports?: CommunityReport[];
  /** admin bans, scoped to one room, one AI or every community */
  communityBans?: CommunityBan[];
  /** sponsored chat cards, sold per 1000 impressions and stopped at the bought view count */
  chatAds?: ChatAd[];
  /** default CPM (price per 1000 chat impressions) used by the admin form */
  chatAdCpm?: number;
  /** chat ads: price per click (rupees) */
  chatAdClickRate?: number;
  /** chat ads: smallest budget a campaign may start with (rupees) */
  chatAdMinBudget?: number;
  /** chat ads: optional per-day spend cap (rupees); 0 = off */
  chatAdDailyCap?: number;
  /** prepaid Ad Credits wallets, keyed by advertiser email */
  adWallets?: AdWallet[];
  /** wallet credit / spend ledger */
  adWalletLedger?: AdWalletEntry[];
  /** click guard dedupe: `${kind}:${id}:${visitor}:${day}` -> day */
  adClickLog?: Record<string, string>;
  /** blind arena picks, the basis of the community win-rate table */
  arenaVotes?: ArenaVote[];
  /** anonymous yes/no "was this helpful?" signals, not part of the ranking */
  helpfulVotes?: HelpfulVote[];
  /** owner logins, kept apart from site users */
  ownerAccounts?: OwnerAccount[];
  /** owner -> AI ownership grants */
  aiOwners?: AiOwner[];
  /** ownership requests waiting for a domain-email proof check */
  ownerRequests?: OwnerRequest[];
  /** full audit trail of owner edits with before/after snapshots */
  ownerChanges?: OwnerChange[];
  /** sponsor checkout orders (online + manual) */
  payments?: Payment[];
  /** running counter behind the human-readable payment reference */
  paymentSequence?: number;
  /** every admin cancellation, with the delivered value and the refund that followed */
  adCancellations?: AdCancellation[];
};
