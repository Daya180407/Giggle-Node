// Ai domain actions. Called by the server-action wrappers in app/actions.ts.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { allApps, APP_ENTRIES, appGroupMeta } from "@/lib/software";
import { DESKTOP_GROUPS, MOBILE_GROUPS } from "@/lib/software";
import type { AppEntry } from "@/lib/apps/types";
import { recordPriceSnapshot } from "@/lib/community";
import { getCurrentUser } from "@/lib/auth";
import { CATEGORIES, getCategories, slugifyCategory } from "@/lib/categories";
import { parseCsv } from "@/lib/csv";
import { inrFromUsd, inrPerUsd } from "@/lib/currency";
import { findBadWord } from "@/lib/guard";
import { pushNotification } from "@/lib/notify";
import { normalizeAiLogo } from "@/lib/logo";
import { money } from "@/lib/sponsors";
import { DEFAULT_SITE_SETTINGS, getSiteSettings } from "@/lib/settings";
import { legacyPromoBookings, normalizePromoBookings } from "@/lib/promo-shelf";
import { flushPendingWrites, mutateDb, readDb, uid } from "@/lib/store";
import type { CategorySlug, Platform, PostStatus, PostType, PriceType } from "@/lib/types";
import { ActionState, MAX_PROMPTS_PER_DAY, UNIT_KEYS, adminBack, assertAdmin, normalizePriceType, normalizeUrl, notifyPriceWatchers, optionalNumber, readPlans, rememberLogoInMedia, slugify, uniqueSlug } from "./shared";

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
