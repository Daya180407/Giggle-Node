// Settings domain actions. Called by the server-action wrappers in app/actions.ts.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { activeSubscribers } from "@/lib/community";
import { getCurrentUser } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { normalizeIpList, normalizeWordList } from "@/lib/guard";
import { deliverEmails, mailerConfigured } from "@/lib/mailer";
import { pushNotification, queueEmail, renderTemplate } from "@/lib/notify";
import { PAGE_SLUGS } from "@/lib/pages";
import { ALL_AREAS, resolveRoles } from "@/lib/roles";
import { AI_SEARCH_PROMPT, getSiteSettings } from "@/lib/settings";
import { classifyWithProvider, providerHasKey } from "@/lib/ai-search";
import { flushPendingWrites, mutateDb, readDb, uid } from "@/lib/store";
import { buildView, rankedAis } from "@/lib/rank";
import type { AiSearchProvider, DB, RatingStatus, User, UserRole } from "@/lib/types";
import { adminBack, assertAdmin, ratingTarget, slugify } from "./shared";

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
