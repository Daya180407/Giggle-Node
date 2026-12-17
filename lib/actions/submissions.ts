// Submissions domain actions. Called by the server-action wrappers in app/actions.ts.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { allApps } from "@/lib/software";
import { CONTRIBUTION_LABEL, contributionType } from "@/lib/contributions";
import { DESKTOP_GROUPS, MOBILE_GROUPS } from "@/lib/software";
import type { AppEntry } from "@/lib/apps/types";
import { recordPriceSnapshot } from "@/lib/community";
import { getCurrentUser, requestIp } from "@/lib/auth";
import { getCurrentOwner } from "@/lib/owner-auth";
import { ownsAi } from "@/lib/owners";
import { getCategories } from "@/lib/categories";
import { pushNotification } from "@/lib/notify";
import { normalizeAiLogo } from "@/lib/logo";
import { canAccess, resolveRoles } from "@/lib/roles";
import { getSiteSettings } from "@/lib/settings";
import { flushPendingWrites, mutateDb, readDb, uid } from "@/lib/store";
import type { DB, FeedbackKind, PriceType } from "@/lib/types";
import { ActionState, assertAdmin, isEmail, normalizeUrl, notifyPriceWatchers, slugify, uniqueSlug } from "./shared";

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
