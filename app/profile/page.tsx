import Link from "next/link";
import type { Metadata } from "next";
import BadgeSeal from "@/components/BadgeSeal";
import UserAvatar from "@/components/UserAvatar";
import { AiLogo, Stars } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { buildView, contributorBoard, timeAgo } from "@/lib/rank";
import { resolveRoles, roleAreas, roleLabel } from "@/lib/roles";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My Profile & Ratings",
  robots: { index: false, follow: false },
};

export default async function ProfilePage() {
  const [db, user] = await Promise.all([readDb(), getCurrentUser()]);
  if (!user) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center sm:py-20">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-indigo-50 to-cyan-50 text-2xl ring-1 ring-indigo-100">
          👤
        </div>
        <h1 className="display mt-4 text-2xl text-ink">Log in to view your profile</h1>
        <p className="mt-2 text-sm text-muted">Track your ratings, reviews and saved tools in one place.</p>
        <Link href="/login?next=/profile" className="btn btn-primary mt-5">
          Log in
        </Link>
      </div>
    );
  }

  const view = buildView(db);
  const roles = resolveRoles(db.roles);
  const isStaff = roleAreas(user.role, roles).length > 0;
  const board = contributorBoard(db, 10);
  const rankIndex = board.findIndex((row) => row.user.id === user.id);
  const myRatings = db.ratings
    .filter((r) => r.userId === user.id)
    .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  const bookmarks = db.bookmarks.filter((b) => b.userId === user.id);
  const follows = db.follows.filter((f) => f.userId === user.id);
  const reviews = myRatings.filter((r) => r.review && r.review.trim().length > 0).length;
  const avgGiven = myRatings.length ? myRatings.reduce((s, r) => s + r.stars, 0) / myRatings.length : 0;
  // Owner logins are a separate account type, so match by verified mailbox.
  const ownerAccount = (db.ownerAccounts ?? []).find(
    (row) => row.email.toLowerCase() === user.email.toLowerCase(),
  );
  const ownedAiIds = ownerAccount
    ? (db.aiOwners ?? []).filter((row) => row.ownerId === ownerAccount.id).map((row) => row.aiId)
    : [];
  const ownedListings = ownedAiIds.length;
  const sponsorAiId = ownedAiIds[0] ?? "";
  // Public profiles carry only the marks the account has earned: Elite is the
  // site administrator's own seal, never a role-wide staff badge.
  const earnedBadges = [
    { kind: "verified", earned: Boolean(user.verified) } as const,
    { kind: "top-reviewer", earned: rankIndex >= 0 && rankIndex < 10 } as const,
    { kind: "ai-owner", earned: ownedListings > 0 } as const,
    { kind: "elite", earned: user.role === "admin" } as const,
  ].filter((badge) => badge.earned);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="page-hero flex flex-wrap items-center gap-4">
        <UserAvatar user={user} size={64} rounded="rounded-2xl" className="shadow-lg shadow-indigo-500/25" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="display text-2xl text-ink">{user.name}</h1>
            {earnedBadges.length ? (
              <span className="flex items-center gap-1">
                {earnedBadges.map((badge) => (
                  <BadgeSeal key={badge.kind} kind={badge.kind} size={20} />
                ))}
              </span>
            ) : null}
            {isStaff ? <span className="chip chip-brand">{roleLabel(user.role, roles)}</span> : null}
          </div>
          <p className="truncate text-sm text-slate-600" title={user.email}>
            {user.email}
          </p>
          <p className="text-xs text-muted">Member since {timeAgo(user.createdAt)}</p>
        </div>
        {isStaff ? (
          <Link href="/admin" className="btn btn-primary w-full justify-center sm:ml-auto sm:w-auto">
            Admin dashboard →
          </Link>
        ) : null}
      </div>

      {ownerAccount ? (
        <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50 via-white to-cyan-50 p-4">
          <div className="min-w-0">
            <span className="chip bg-indigo-600 text-white">AI Owner account</span>
            <h2 className="display mt-1.5 text-base text-ink">You are an AI owner — your owner profile is separate</h2>
            <p className="mt-0.5 max-w-xl text-[11.5px] leading-relaxed text-slate-600">
              This is your normal member profile. Manage listings from the dedicated Owner dashboard, and sponsor your
              Tools directly from the ads booking page.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/owner" className="btn btn-ghost !py-2 text-xs">
              Owner dashboard →
            </Link>
            <Link
              href={sponsorAiId ? `/sponsor?ai=${sponsorAiId}#request` : "/sponsor#request"}
              className="btn btn-primary !py-2 text-xs"
            >
              Sponsor your Tools →
            </Link>
          </div>
        </section>
      ) : null}

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Ratings given", value: myRatings.length },
          { label: "Reviews written", value: reviews },
          { label: "Saved tools", value: bookmarks.length },
          { label: "Following", value: follows.length },
        ].map((s) => (
          <div key={s.label} className="card p-4">
            <p className="text-xs text-muted">{s.label}</p>
            <p className="display mt-0.5 text-2xl text-ink">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Member menu: normal accounts get their own links; staff also get the admin shortcut. */}
      <section className="card mt-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">Your menu</h2>
            <p className="text-xs text-muted">
              {isStaff ? "Member pages plus your admin workspace." : "Everything tied to your account, in one place."}
            </p>
          </div>
          <span className="chip bg-slate-100 text-slate-600">{isStaff ? roleLabel(user.role, roles) : "Member"}</span>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(isStaff
            ? [
                { href: "/admin", label: "Admin dashboard", hint: "Manage the site" },
                ...(ownerAccount
                  ? [
                      { href: "/owner", label: "Owner dashboard", hint: "Separate AI owner profile" },
                      {
                        href: sponsorAiId ? `/sponsor?ai=${sponsorAiId}#request` : "/sponsor#request",
                        label: "Sponsor your Tools",
                        hint: "Book an ad for your listing",
                      },
                    ]
                  : []),
                { href: "/my-list", label: "My list", hint: `${bookmarks.length} saved tools` },
                { href: "/notifications", label: "Notifications", hint: "Replies and site updates" },
                { href: "/prompts", label: "Prompt library", hint: "Add and copy prompts" },
                { href: "/community", label: "Community", hint: "Talk to members" },
                { href: "/contributors", label: "Leaderboard", hint: "Points and badges" },
              ]
            : [
                ...(ownerAccount
                  ? [
                      { href: "/owner", label: "Owner dashboard", hint: "Separate AI owner profile" },
                      {
                        href: sponsorAiId ? `/sponsor?ai=${sponsorAiId}#request` : "/sponsor#request",
                        label: "Sponsor your Tools",
                        hint: "Book an ad for your listing",
                      },
                    ]
                  : []),
                { href: "/my-list", label: "My list", hint: `${bookmarks.length} saved tools` },
                { href: "/notifications", label: "Notifications", hint: "Replies and site updates" },
                { href: "/prompts", label: "Prompt library", hint: "Add and copy prompts" },
                { href: "/community", label: "Community", hint: "Talk to members" },
                { href: "/contributors", label: "Leaderboard", hint: "Points and badges" },
                { href: "/polls", label: "Polls", hint: "Vote on AI comparisons" },
              ]
          ).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group flex items-center gap-2.5 rounded-xl border border-line bg-slate-50/70 px-3 py-2.5 transition hover:border-brand/30 hover:bg-white"
            >
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-ink group-hover:text-brand">{item.label}</span>
                <span className="block truncate text-[10.5px] text-muted">{item.hint}</span>
              </span>
              <span aria-hidden className="ml-auto text-slate-300">→</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="display text-xl text-ink">My ratings</h2>
            <p className="mt-1 text-xs text-muted">
              You have given an average of {avgGiven ? avgGiven.toFixed(1) : "0"} ★. Edits are allowed once every 24
              hours.
            </p>
          </div>
          <Link href="/category/all" className="text-sm font-semibold text-brand transition hover:text-brand-dark">
            Rate another tool →
          </Link>
        </div>

        {myRatings.length ? (
          <div className="card mt-3 divide-y divide-line overflow-hidden">
            {myRatings.map((r) => {
              const model = r.modelId ? db.models.find((m) => m.id === r.modelId) : undefined;
              const ai = model
                ? db.ai.find((a) => a.id === model.aiId)
                : r.aiId
                  ? db.ai.find((a) => a.id === r.aiId)
                  : undefined;
              if (!ai) return null;
              // Overall ratings have no model, so they link to the AI page instead.
              const href = model ? `/ai/${ai.slug}/${model.slug}` : `/ai/${ai.slug}`;
              const stat = model ? view.modelStats.get(model.id) : view.aiStats.get(ai.id);
              return (
                <div key={r.id} className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
                  <AiLogo slug={ai.slug} logo={ai.logo} color={ai.color} size={40} rounded="rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <Link href={href} className="text-sm font-semibold text-ink hover:text-brand">
                      {model?.name ?? `${ai.name} — overall`}
                    </Link>
                    <p className="text-xs text-muted">
                      {ai.name} · {timeAgo(r.updatedAt)} · {model ? "model" : "overall"} score{" "}
                      {stat ? stat.score.toFixed(1) : "—"} ★
                    </p>
                    {r.review ? <p className="mt-1 line-clamp-2 text-xs text-slate-600">“{r.review}”</p> : null}
                  </div>
                  <Stars value={r.stars} size={16} />
                  <Link href={href} className="btn btn-ghost !px-2.5 !py-1 text-xs">
                    {r.lastEditedAt ? "Locked" : "Edit"}
                  </Link>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card mt-3 p-8 text-center text-sm text-muted">
            No ratings yet. Open any AI or model page and leave a 1–5 star rating.
          </div>
        )}
      </section>
    </div>
  );
}
