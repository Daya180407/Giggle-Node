import { applyCatalogue } from "./catalogue/apply";
import { CATEGORIES } from "./categories";
import { displayMoney, inrPerUsd } from "./currency";
import { backfillCommunity } from "./community";
import { SEED_ACCOUNTS } from "./seed-accounts";
import { localizeContentToEnglish } from "./localize-en";
import { stripFabricatedRatings } from "./real-data";
import { resolveRoles } from "./roles";
import { DEFAULT_SITE_SETTINGS } from "./settings";
import type { DB } from "./types";

const LEGACY_DEMO_USER_IDS = new Set(["u_demo", "demo_member"]);
const LEGACY_DEMO_EMAILS = new Set(["demo@gigglenode.com"]);

/**
 * Old snapshots stored Indian-rupee examples in seeded prompts and audit log
 * details. The UI shows US dollars everywhere, so convert those leftovers once.
 */
function convertLegacyInrText(db: DB): boolean {
  let changed = false;
  const rate = inrPerUsd(db.settings?.appearance?.usdRate);
  const convert = (text: string) =>
    text
      .replace(/₹([\d,]+(?:\.\d+)?)/g, (_, raw: string) =>
        displayMoney(Number(raw.replace(/,/g, "")), "USD", rate),
      )
      // Older audit lines were cut at 240 chars, sometimes leaving a lone symbol
      // or an incomplete last amount like "· After #50: ₹".
      .replace(/\s*·\s*[^·]*:\s*₹\s*$/, "")
      .replace(/\s*[:·]\s*₹\s*$/, "")
      .replace(/₹/g, "$");
  for (const prompt of db.prompts ?? []) {
    if (typeof prompt.promptText === "string" && prompt.promptText.includes("₹")) {
      prompt.promptText = convert(prompt.promptText);
      changed = true;
    }
  }
  for (const entry of db.adminLog ?? []) {
    if (typeof entry.detail === "string" && entry.detail.includes("₹")) {
      entry.detail = convert(entry.detail);
      changed = true;
    }
  }
  return changed;
}

/**
 * Sweeps out everything the removed demo seed left in older data documents:
 * sponsored placements, chat campaigns, the demo chat conversation and member,
 * and the demo accounts with their saved rows. Idempotent, so documents are
 * cleaned on the first boot after the deploy and stay clean afterwards.
 */
function purgeDemoData(db: DB): boolean {
  let changed = false;

  const demoUserIds = new Set(
    db.users
      .filter(
        (user) =>
          LEGACY_DEMO_USER_IDS.has(user.id) ||
          LEGACY_DEMO_EMAILS.has(user.email.toLowerCase()) ||
          user.email.toLowerCase().endsWith("@gigglenode.test"),
      )
      .map((user) => user.id),
  );
  if (demoUserIds.size) {
    db.users = db.users.filter((user) => !demoUserIds.has(user.id));
    changed = true;
  }

  const dropDemoFlagged = <T extends { demo?: boolean }>(rows: T[] | undefined): T[] | undefined => {
    if (!Array.isArray(rows)) return rows;
    const next = rows.filter((row) => !row.demo);
    if (next.length !== rows.length) changed = true;
    return next;
  };

  db.sponsorPlacements = dropDemoFlagged(db.sponsorPlacements);
  db.chatAds = dropDemoFlagged(db.chatAds);

  if (Array.isArray(db.communityMessages)) {
    const next = db.communityMessages.filter(
      (row) => !row.demo && row.userId !== "demo_member" && !demoUserIds.has(row.userId),
    );
    if (next.length !== db.communityMessages.length) {
      db.communityMessages = next;
      changed = true;
    }
  }

  if (Array.isArray(db.communityMembers)) {
    const next = db.communityMembers.filter(
      (row) => row.id !== "cmm_demo" && row.userId !== "demo_member" && !demoUserIds.has(row.userId),
    );
    if (next.length !== db.communityMembers.length) {
      db.communityMembers = next;
      changed = true;
    }
  }

  for (const key of ["ratings", "bookmarks", "follows", "aiVisits", "pointEvents", "priceAlerts"] as const) {
    const rows = db[key] as { userId?: string }[] | undefined;
    if (!Array.isArray(rows)) continue;
    const next = rows.filter((row) => !(row.userId && demoUserIds.has(row.userId)) && row.userId !== "demo_member");
    if (next.length !== rows.length) {
      (db[key] as unknown as { userId?: string }[]) = next;
      changed = true;
    }
  }

  if (Array.isArray(db.helpfulVotes)) {
    const next = db.helpfulVotes.filter(
      (vote) => !(vote.voter && demoUserIds.has(vote.voter)) && vote.voter !== "demo_member",
    );
    if (next.length !== db.helpfulVotes.length) {
      db.helpfulVotes = next;
      changed = true;
    }
  }

  if (Array.isArray(db.notifications)) {
    for (const notification of db.notifications) {
      if (!notification.readBy) continue;
      const next = notification.readBy.filter(
        (id) => !demoUserIds.has(id) && id !== "demo_member",
      );
      if (next.length !== notification.readBy.length) {
        notification.readBy = next;
        changed = true;
      }
    }
  }

  const legacy = db as unknown as Record<string, unknown>;
  for (const key of ["demoAdsSeededAt", "demoAdsVersion"]) {
    if (key in legacy) {
      delete legacy[key];
      changed = true;
    }
  }

  return changed;
}

/**
 * Backfills fields introduced after the first data snapshot (older R2 documents)
 * and gives the seeded admin account a password hash exactly once.
 * Deliberately synchronous work only: this runs during Worker startup.
 */
export async function migrateDb(db: DB): Promise<boolean> {
  let changed = false;

  if (!Array.isArray(db.authEvents)) {
    db.authEvents = [];
    changed = true;
  }

  if (!Array.isArray(db.adminLog)) {
    db.adminLog = [];
    changed = true;
  }

  if (!Array.isArray(db.categories) || db.categories.length === 0) {
    db.categories = CATEGORIES;
    changed = true;
  }

  if (!Array.isArray(db.searchLogs)) {
    db.searchLogs = [];
    changed = true;
  }

  // Earlier catalogue migrations appended seed prompts more than once. Keep
  // one row per prompt id so React lists and admin editors stay duplicate-free.
  if (Array.isArray(db.prompts) && db.prompts.length) {
    const seenPromptIds = new Set<string>();
    const uniquePrompts = db.prompts.filter((prompt) => {
      if (!prompt?.id || seenPromptIds.has(prompt.id)) return false;
      seenPromptIds.add(prompt.id);
      return true;
    });
    if (uniquePrompts.length !== db.prompts.length) {
      db.prompts = uniquePrompts;
      changed = true;
    }
  }

  const collections = [
    "notifications",
    "emailOutbox",
    "searchCache",
    "searchAiReports",
    "searchRequests",
    "media",
    "pages",
    "traffic",
    "feedback",
    "pointEvents",
    "changelog",
    "pricingReports",
    "toolSubmissions",
    "priceHistory",
    "priceAlerts",
    "subscribers",
    "claimRequests",
    "reviewReplies",
    "aiVisits",
    "arenaVotes",
    "ownerAccounts",
    "aiOwners",
    "ownerRequests",
    "ownerChanges",
    "sponsorPlacements",
    "sponsorRequests",
    "chatAds",
    "communityReports",
    "communityBans",
    "promptReports",
    "pollVotes",
  ] as const;
  for (const key of collections) {
    if (!Array.isArray(db[key])) {
      (db as unknown as Record<string, unknown>)[key] = [];
      changed = true;
    }
  }

  if (!db.appPricing || typeof db.appPricing !== "object" || Array.isArray(db.appPricing)) {
    db.appPricing = {};
    changed = true;
  }

  // First boot with polls: three starter polls so the homepage section is never
  // empty. Deleting them later does not bring them back.
  if (!Array.isArray(db.polls)) {
    const aiId = (name: string) => db.ai.find((row) => row.name.toLowerCase() === name.toLowerCase())?.id ?? null;
    const now = new Date().toISOString();
    db.polls = [
      {
        id: "poll_starter_tool",
        question: "Which AI do you open first for real work?",
        description: "The one you actually use, not the one with the best demo.",
        kind: "ai",
        options: ["ChatGPT", "Claude", "Gemini", "Perplexity"].map((name, index) => ({
          id: `po_starter_tool_${index}`,
          label: name,
          aiId: aiId(name),
        })),
        status: "open",
        featured: true,
        closesAt: null,
        createdAt: now,
        createdBy: "GiggleNode Team",
      },
      {
        id: "poll_starter_use",
        question: "What do you mostly use AI for?",
        description: "Pick the one that takes most of your AI time.",
        kind: "custom",
        options: ["Writing", "Coding", "Images", "Research", "Video"].map((label, index) => ({
          id: `po_starter_use_${index}`,
          label,
          aiId: null,
        })),
        status: "open",
        featured: false,
        closesAt: null,
        createdAt: now,
        createdBy: "GiggleNode Team",
      },
      {
        id: "poll_starter_free",
        question: "Is a free AI plan enough for your work?",
        description: "Honest answers help other readers choose a plan.",
        kind: "custom",
        options: ["Yes, fully enough", "Mostly, with limits", "No, I pay for one"].map((label, index) => ({
          id: `po_starter_free_${index}`,
          label,
          aiId: null,
        })),
        status: "open",
        featured: false,
        closesAt: null,
        createdAt: now,
        createdBy: "GiggleNode Team",
      },
    ];
    changed = true;
  }

  const rolesBefore = JSON.stringify(db.roles ?? null);
  db.roles = resolveRoles(db.roles);
  if (JSON.stringify(db.roles) !== rolesBefore) changed = true;

  const settingsBefore = JSON.stringify(db.settings ?? null);
  db.settings = { ...DEFAULT_SITE_SETTINGS, ...(db.settings ?? {}) };
  // The old built-in default was 8; ads now sit after every 20 messages.
  if (db.settings.community && db.settings.community.adEvery === 8) {
    db.settings = { ...db.settings, community: { ...db.settings.community, adEvery: 20 } };
  }
  if (JSON.stringify(db.settings) !== settingsBefore) changed = true;

  // Earlier documents carry the old brand spelling in the seeded admin mailbox and site name.
  for (const user of db.users) {
    if (user.email.toLowerCase() === "admin@giglenode.com") {
      user.email = "admin@gigglenode.com";
      changed = true;
    }
    // The site account is branded as Giggle Node and wears the site logo.
    if (user.id === "u_admin" && user.name === "GiggleNode Admin") {
      user.name = "Giggle Node";
      changed = true;
    }
    if (user.id === "u_admin" && !user.avatarUrl) {
      user.avatarUrl = "/brand/logo-256.webp";
      changed = true;
    }
  }
  if (db.settings.siteName === "GigleNode") {
    db.settings = { ...db.settings, siteName: "GiggleNode" };
    changed = true;
  }

  for (const account of SEED_ACCOUNTS) {
    const user = db.users.find((u) => u.email.toLowerCase() === account.email);
    if (!user) continue;
    // 150k-iteration hashes were written by an early build and cannot be verified on Workers.
    const legacyUnsupported = user.passwordHash?.startsWith("pbkdf2$150000$");
    if (!user.passwordHash || legacyUnsupported) {
      user.passwordHash = account.passwordHash;
      changed = true;
    }
  }

  // A fresh site keeps no shared demo login and no QA test accounts. This is
  // idempotent: once removed, nothing matches on later boots.
  const testAccount = (email: string) =>
    email.toLowerCase() === "demo@gigglenode.com" || email.toLowerCase().endsWith("@gigglenode.test");
  const removable = db.users.filter((user) => testAccount(user.email));
  if (removable.length) {
    const ids = new Set(removable.map((user) => user.id));
    db.users = db.users.filter((user) => !ids.has(user.id));
    db.ratings = db.ratings.filter((rating) => !ids.has(rating.userId));
    db.bookmarks = db.bookmarks.filter((bookmark) => !ids.has(bookmark.userId));
    db.follows = db.follows.filter((follow) => !ids.has(follow.userId));
    changed = true;
  }

  // Retire the old virtual-demo settings block so every document is clean.
  if (db.settings && "demo" in (db.settings as unknown as Record<string, unknown>)) {
    delete (db.settings as unknown as Record<string, unknown>).demo;
    changed = true;
  }

  if (applyCatalogue(db)) changed = true;
  if (convertLegacyInrText(db)) changed = true;
  if (localizeContentToEnglish(db)) changed = true;
  if (backfillCommunity(db)) changed = true;
  // Last, so catalogue/ledger migrations cannot reintroduce generated reviews.
  if (stripFabricatedRatings(db)) changed = true;
  if (purgeDemoData(db)) changed = true;

  return changed;
}
