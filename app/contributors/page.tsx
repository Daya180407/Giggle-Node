import type { Metadata } from "next";
import Link from "next/link";
import UserAvatar from "@/components/UserAvatar";
import { getCurrentUser } from "@/lib/auth";
import { badgesFor, pointBoard } from "@/lib/gamification";
import { getSiteSettings } from "@/lib/settings";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Top Contributors",
  description: "The users earning the most points for helpful ratings and reviews on GiggleNode.",
  alternates: { canonical: "/contributors" },
};

const MEDALS = ["🥇", "🥈", "🥉"];

export default async function ContributorsPage() {
  const [db, user] = await Promise.all([readDb(), getCurrentUser()]);
  const settings = getSiteSettings(db).gamification;
  const board = settings.topContributorsEnabled ? pointBoard(db, 10) : [];
  const myBadges = user ? badgesFor(db, user, 0) : [];
  const viewerIsAdmin = user?.role === "admin";

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <header className="page-hero">
        <span className="chip chip-brand">Community</span>
        <h1 className="display mt-3 text-3xl text-ink sm:text-4xl">Top contributors</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
          Earn {settings.pointsPerRating} points for a rating and {settings.pointsPerReview} for a written review.
          Badges: Top Reviewer at {settings.badgeTopReviewer} points, Expert at {settings.badgeExpert}.
          {settings.monthlyReset ? " The leaderboard resets every season." : ""}
        </p>
      </header>

      <section className="card mt-4 border-indigo-100 bg-indigo-50/40 p-4">
        <h2 className="text-sm font-bold text-ink">What are points for?</h2>
        <ul className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-slate-700">
          <li>• Points are a simple thank-you for helpful ratings and reviews.</li>
          <li>• They unlock badges (Top Reviewer, Expert) shown on your profile.</li>
          <li>• They decide your place on this leaderboard.</li>
          <li>• They are not money — you cannot cash, trade or spend them.</li>
        </ul>
      </section>

      {!settings.topContributorsEnabled ? (
        <div className="card mt-5 p-6 text-sm text-slate-600">
          The public leaderboard is currently turned off by the administrator. Ratings still count normally.
        </div>
      ) : (
        <div className="card mt-5 divide-y divide-line overflow-hidden">
          {board.map((row, i) => {
            const isMe = user?.id === row.user.id;
            return (
              <div
                key={row.user.id}
                className={`flex items-center gap-3 p-3.5 sm:p-4 ${isMe ? "bg-brand-soft/50" : ""}`}
              >
                <span className="w-8 text-center text-lg">
                  {MEDALS[i] ?? <span className="text-sm font-bold text-slate-400">{i + 1}</span>}
                </span>
                <UserAvatar user={row.user} size={36} className="ring-1 ring-white" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1 truncate text-sm font-semibold text-ink">
                    {viewerIsAdmin && !isMe ? (
                      <Link
                        href={`/admin/users/${row.user.id}`}
                        className="hover:text-brand hover:underline"
                        title={`Open ${row.user.name}'s profile`}
                      >
                        {row.user.name}
                      </Link>
                    ) : (
                      row.user.name
                    )}
                    {isMe ? <span className="chip bg-white text-brand">You</span> : null}
                    {row.badges.slice(0, 2).map((badge) => (
                      <span key={badge} className="chip bg-indigo-50 text-indigo-700">
                        {badge}
                      </span>
                    ))}
                  </p>
                  <p className="text-xs text-muted">
                    {row.ratings} ratings · {row.reviews} reviews
                  </p>
                </div>
                <span className="text-right">
                  <span className="display block text-sm text-ink">{row.points}</span>
                  <span className="text-[10px] uppercase tracking-wide text-muted">points</span>
                </span>
              </div>
            );
          })}
          {board.length === 0 ? <p className="p-8 text-center text-sm text-muted">No contributions yet.</p> : null}
        </div>
      )}

      {user && myBadges.length ? (
        <p className="mt-3 text-xs text-muted">Your badges: {myBadges.join(", ")}.</p>
      ) : null}

      <p className="mt-4 text-xs leading-relaxed text-muted">
        Points come from genuine ratings only. Fake votes are limited by mandatory login, one rating per user per model
        and a 24-hour edit lock. Rejected reviews do not earn points.
      </p>
    </div>
  );
}
