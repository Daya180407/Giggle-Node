// Community domain actions. Called by the server-action wrappers in app/actions.ts.
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { logAdminAction } from "@/lib/admin-log";
import { hasVerifiedUse } from "@/lib/community";
import { addCommunityMember, communityKindAllowed, isCommunityBanned, isCommunityMember, pruneCommunityMessages, REPORT_REASONS, UNIVERSAL_AI_ID, UNIVERSAL_ROOM_ID, UNIVERSAL_ROOM_SLUG } from "@/lib/community-chat";
import { getCurrentUser, requestIp } from "@/lib/auth";
import { criteriaOverall, readCriteria } from "@/lib/criteria";
import { findBadWord, hashIp, isBlockedIp } from "@/lib/guard";
import { pushNotification, queueEmail, renderTemplate } from "@/lib/notify";
import { parseGuestVotes, POLL_DEVICE_COOKIE, POLL_VOTE_COOKIE, pollIsOpen, serializeGuestVotes } from "@/lib/polls";
import { isStaffRole, resolveRoles } from "@/lib/roles";
import { getSiteSettings } from "@/lib/settings";
import { flushPendingWrites, mutateDb, readDb, uid } from "@/lib/store";
import type { CommunityAttachment, CommunityMessageKind, CommunityRoom, Poll, PollOption, RatingStatus } from "@/lib/types";
import { ActionState, EDIT_LOCK_MS, MAX_HELPFUL_VOTES, MAX_RATINGS_PER_DAY, NewsletterState, PROMPT_REPORT_REASONS, adminBack, assertAdmin, isEmail, readCommunityAttachment, slugify, writeCommunityBan } from "./shared";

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

/** Turn the signed-in user's saved list into a public read-only link, or turn sharing off. */
export async function toggleListShareAction(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/my-list");
  const wantEnable = String(formData.get("enable") ?? "") === "on";
  let enabled = false;
  mutateDb((draft) => {
    const row = draft.users.find((item) => item.id === user.id);
    if (!row) return;
    if (wantEnable) {
      if (!row.listShareToken) row.listShareToken = uid("list");
      enabled = true;
    } else {
      delete row.listShareToken;
    }
  });
  await flushPendingWrites();
  revalidatePath("/my-list");
  redirect(enabled ? "/my-list?share=on" : "/my-list?share=off");
}
