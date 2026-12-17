import Link from "next/link";
import { cookies, headers } from "next/headers";
import AdSurface from "@/components/AdSurface";
import { serveAds } from "@/lib/adfill";
import { deviceFromUserAgent } from "@/lib/ads";
import AdTrackerView from "@/components/AdTrackerView";
import AiCard from "@/components/AiCard";
import AnimatedStats, { type HomeStat } from "@/components/AnimatedStats";
import AppShowcase, { type AppShowcaseItem } from "@/components/AppShowcase";
import ChampionPodium, { type ChampionCategory, type ChampionRow } from "@/components/ChampionPodium";
import FeatureRotator from "@/components/FeatureRotator";
import HeroSearch from "@/components/HeroSearch";
import PaidPromo, { type PromoItem } from "@/components/PaidPromo";
import PollCard from "@/components/PollCard";
import {
  deviceVoted,
  myPollVote,
  parseGuestVotes,
  POLL_DEVICE_COOKIE,
  POLL_VOTE_COOKIE,
  pollResults,
  trendingPolls,
} from "@/lib/polls";
import { formatMoney } from "@/lib/analytics";
import PostCard from "@/components/PostCard";
import RankTabs, { type RankRow, type RankTab } from "@/components/RankTabs";
import { SectionHead } from "@/components/ui";
import { movers } from "@/lib/insight";
import { canonicalBase } from "@/lib/seo";
import { USE_CASES } from "@/lib/usecases";
import { getCurrentUser } from "@/lib/auth";
import { hashIp } from "@/lib/guard";
import { categoryName, getCategories } from "@/lib/categories";
import { communityTotals } from "@/lib/community-chat";
import { getSiteSettings } from "@/lib/settings";
import { appPricingFor, formatPlanPrice } from "@/lib/plans";
import { promoRowGroups } from "@/lib/promo-shelf";
import { activeSponsorPlacements, isAiSponsored, placementsFor, slotMeta } from "@/lib/sponsors";
import { allApps, DESKTOP_GROUPS, MOBILE_GROUPS } from "@/lib/software";
import {
  buildView,
  championFor,
  publishedPosts,
  rankedAis,
  risingAis,
  trendingAis,
  type AiStat,
} from "@/lib/rank";
import { requestDb } from "@/lib/request-db";

export const dynamic = "force-dynamic";

function toRows(stats: AiStat[]): RankRow[] {
  return stats.map((s, i) => ({
    rank: i + 1,
    id: s.ai.id,
    slug: s.ai.slug,
    name: s.ai.name,
    logo: s.ai.logo,
    color: s.ai.color,
    score: s.score,
    votes: s.votes,
    priceType: s.ai.priceType,
    trend: s.trend,
    sponsored: isAiSponsored(s.ai),
    website: s.ai.website,
    bestFor: s.ai.bestFor.slice(0, 2).join(" · "),
  }));
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ pricingReport?: string }>;
}) {
  const { pricingReport } = await searchParams;
  const db = await requestDb();
  const [user, cookieStore, headerList] = await Promise.all([getCurrentUser(), cookies(), headers()]);
  const settings = getSiteSettings(db);
  const sponsoring = settings.sponsorsEnabled;
  const screen = deviceFromUserAgent(headerList.get("user-agent"));
  // Eligible paid campaigns in rotation; with no booking the slot stays hidden.
  // One master switch hides every paid ad and the paid shelf at once.
  const homeAds = sponsoring ? await serveAds(db, "home-top", { device: screen }) : [];
  // Guests vote once per device; the pick cookie only remembers their option.
  const guestCookieVotes = user ? {} : parseGuestVotes(cookieStore.get(POLL_VOTE_COOKIE)?.value);
  const deviceRaw = cookieStore.get(POLL_DEVICE_COOKIE)?.value;
  const deviceHash = deviceRaw ? await hashIp(deviceRaw) : null;
  const view = buildView(db);
  const saved = new Set(user ? db.bookmarks.filter((b) => b.userId === user.id).map((b) => b.aiId) : []);
  const categories = getCategories(db);
  const communityStats = communityTotals(db);
  const posts = [...publishedPosts(db)]
    .sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)))
    .slice(0, 6);
  const trending = trendingAis(view, 4, settings.trendingAiIds);
  const nowMs = Date.now(); // eslint-disable-line react-hooks/purity -- server component reads the clock once per request
  // The trending grid also carries one paid card, placed right after #1.
  const trendingPlacement = sponsoring ? placementsFor(db, "ai", "trending", nowMs, screen)[0] : undefined;
  const trendingSponsorStat = trendingPlacement ? view.aiStats.get(trendingPlacement.targetId) : undefined;
  const trendingRows = trending.map((s, i) => ({
    stat: s,
    badge: `#${i + 1} Trending`,
    sponsored: false,
    sponsorId: undefined as string | undefined,
  }));
  if (trendingSponsorStat && trendingPlacement) {
    trendingRows.splice(1, 0, {
      stat: trendingSponsorStat,
      badge: "Sponsored placement",
      sponsored: true,
      sponsorId: trendingPlacement.id,
    });
  }
  const rising = risingAis(view, 4);
  const momentum = movers(view, 4);
  const leaders = rankedAis(view).slice(0, 3);
  // Trending polls: pinned first, otherwise the newest open ones.
  const homePolls = trendingPolls(db, 3).map((poll) => ({
    poll,
    result: pollResults(db, poll),
    myOptionId: user ? (myPollVote(db, poll.id, user.id)?.optionId ?? null) : (guestCookieVotes[poll.id] ?? null),
    ipVoted: deviceVoted(db, poll.id, deviceHash),
  }));

  const bySlug = new Map([...view.aiStats.values()].map((s) => [s.ai.slug, s]));
  const sponsorRows = sponsoring ? activeSponsorPlacements(db, nowMs, screen) : [];

  // Paid shelf: up to 3 rows, each with up to 3 live bookings rotating one at a
  // time. No automatic/demo fill — no live booking means the section is hidden.
  const promoPool = new Map([...view.aiStats.values()].map((s) => [s.ai.id, s]));
  const promoRows: PromoItem[][] = promoRowGroups(settings.promoBookings, nowMs)
    .map((group) =>
      group.bookings.flatMap((booking) => {
        const stat = promoPool.get(booking.aiId);
        if (!stat || stat.ai.hidden) return [];
        return [
          {
            slug: stat.ai.slug,
            name: stat.ai.name,
            logo: stat.ai.logo,
            color: stat.ai.color,
            score: stat.score,
            votes: stat.votes,
            price: stat.ai.priceType,
            planPrice: stat.ai.planPrice,
            priceLabel: formatMoney(stat.ai, settings.appearance),
            category: categoryName(stat.ai.category),
            bestFor: stat.ai.bestFor.join(" · "),
            website: stat.ai.website,
          },
        ];
      }),
    )
    .filter((row) => row.length > 0);

  const hiddenApps = new Set(settings.hiddenAppSlugs ?? []);
  const appItems = allApps(db.customApps)
    .filter((entry) => !hiddenApps.has(entry.slug))
    .map((entry): AppShowcaseItem => {
    const found = entry.aiSlug ? bySlug.get(entry.aiSlug) : undefined;
    const stat = found && !found.ai.hidden ? found : undefined;
    const pricing = appPricingFor(db, entry, stat?.ai);
    return {
      slug: entry.slug,
      name: entry.name,
      group: entry.group,
      logo: stat?.ai.logo ?? entry.emoji,
      color: stat?.ai.color ?? entry.color,
      score: stat?.score,
      price: stat?.ai.priceType ?? entry.price,
      platforms: entry.platforms,
      note: entry.note,
      href: stat ? `/ai/${stat.ai.slug}` : entry.affiliateUrl ?? entry.website,
      external: !stat,
      affiliate: Boolean(!stat && entry.affiliateUrl),
      iconSrc: stat ? `/logos/${stat.ai.slug}.png` : `/app-icons/${entry.slug}.png`,
      kind: entry.kind,
      plans: pricing.plans.map((plan) => ({
        name: plan.name,
        price: formatPlanPrice(plan, settings.appearance),
        note: plan.note,
      })),
      apiNote: [pricing.apiFrom, pricing.apiNote].filter(Boolean).join(" · ") || null,
    };
  });
  const mobileApps = appItems.filter((item) => item.kind === "mobile");
  const desktopApps = appItems.filter((item) => item.kind === "desktop");
  const sponsoredApps = sponsorRows
    .filter((placement) => placement.targetType === "app" && placement.slot !== "top3")
    .flatMap((placement) => {
      const item = appItems.find(
        (entry) => entry.slug === placement.targetId && entry.kind === placement.listKey,
      );
      const slot = slotMeta(placement.slot);
      return item && slot ? [{ position: slot.position, placement, item }] : [];
    });

  const tabs: RankTab[] = [
    { slug: "all", label: "All", rows: toRows(rankedAis(view).slice(0, 5)) },
    ...categories.map((c) => ({
      slug: c.slug,
      label: c.name,
      rows: toRows(rankedAis(view, c.slug).slice(0, 5)),
    })),
  ];

  const champions: ChampionCategory[] = categories
    .map((category) => {
      const ranked = rankedAis(view, category.slug);
      const rows: ChampionRow[] = championFor(view, category.slug, settings.championOverrides)
        .slice(0, 3)
        .map((s, i) => ({
          rank: i + 1,
          slug: s.ai.slug,
          name: s.ai.name,
          logo: s.ai.logo,
          color: s.ai.color,
          score: s.score,
          votes: s.votes,
          priceType: s.ai.priceType,
          bestFor: s.ai.bestFor.slice(0, 2).join(" · "),
        }));
      // Paid card in this category's champions list: the top-three podium booking
      // when there is one, otherwise any live placement booked for the category,
      // so the section never hides a paid ad that is running on that list.
      const categoryAds = sponsorRows.filter(
        (row) => row.targetType === "ai" && row.listKey === category.slug && row.slot !== "trending",
      );
      const top3 = categoryAds.find((row) => row.slot === "top3") ?? categoryAds[0];
      const sponsoredStat = top3 ? ranked.find((s) => s.ai.id === top3.targetId) : undefined;
      if (sponsoredStat) {
        rows.splice(1, 0, {
          rank: ranked.findIndex((s) => s.ai.id === sponsoredStat.ai.id) + 1,
          slug: sponsoredStat.ai.slug,
          name: sponsoredStat.ai.name,
          logo: sponsoredStat.ai.logo,
          color: sponsoredStat.ai.color,
          score: sponsoredStat.score,
          votes: sponsoredStat.votes,
          priceType: sponsoredStat.ai.priceType,
          bestFor: sponsoredStat.ai.bestFor.slice(0, 2).join(" · "),
          sponsored: true,
          sponsorId: top3.id,
          sponsorSlot: top3.slot,
        });
      }
      return { slug: category.slug, label: category.name, emoji: category.emoji, rows };
    })
    .filter((category) => category.rows.filter((row) => !row.sponsored).length >= 3);

  const stats: HomeStat[] = [
    {
      label: "AI tools",
      value: db.ai.filter((ai) => !ai.hidden).length,
      icon: "tools",
      gradient: "#4f46e5",
      hint: "Every major category",
    },
    { label: "Models compared", value: db.models.length, icon: "models", gradient: "#7c3aed", hint: "Rated one by one" },
    {
      label: "Real ratings",
      value: db.ratings.filter((r) => r.status !== "pending" && r.status !== "rejected").length,
      icon: "ratings",
      gradient: "#0891b2",
      hint: "From signed-in users",
    },
    { label: "Expert guides", value: publishedPosts(db).length, icon: "guides", gradient: "#059669", hint: "No hype, just tests" },
  ];

  const categoryCounts = new Map<string, number>();
  for (const ai of db.ai) {
    if (ai.hidden) continue;
    categoryCounts.set(ai.category, (categoryCounts.get(ai.category) ?? 0) + 1);
  }

  const site = canonicalBase(db);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "GiggleNode top-rated AI tools",
    itemListElement: rankedAis(view)
      .slice(0, 10)
      .map((s, i) => ({
        "@type": "ListItem",
        position: i + 1,
        item: {
          "@type": "SoftwareApplication",
          name: s.ai.name,
          applicationCategory: `${s.ai.category}Application`,
          url: `${site}/ai/${s.ai.slug}`,
          image: `${site}/logos/${s.ai.slug}.png`,
          // Only tools with real votes carry a rating in structured data.
          ...(s.votes > 0
            ? {
                aggregateRating: {
                  "@type": "AggregateRating",
                  ratingValue: Number(s.score.toFixed(1)),
                  ratingCount: s.votes,
                  bestRating: 5,
                },
              }
            : {}),
        },
      })),
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      {pricingReport === "sent" ? (
        <div className="mx-auto mt-3 max-w-7xl px-3 sm:px-5">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
            Pricing report sent. It will appear in the admin panel for review and the price will be checked and fixed.
          </div>
        </div>
      ) : null}
      {pricingReport === "short" ? (
        <div className="mx-auto mt-3 max-w-7xl px-3 sm:px-5">
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-800">
            Please enter at least 5 characters for the report.
          </div>
        </div>
      ) : null}

      {/* Hero */}
      <section className="relative pt-3 sm:pt-5">
        <div className="lab-hero">
          <div className="lab-grid" aria-hidden />
          <div className="hero-blobs absolute inset-0" aria-hidden>
            <span className="hero-blob-1" />
            <span className="hero-blob-2" />
            <span className="hero-blob-3" />
          </div>

          <div className="relative mx-auto max-w-7xl px-4 pb-4 pt-8 sm:px-8 sm:pb-8 sm:pt-12 lg:px-10 lg:pt-14">
            <div className="mx-auto max-w-4xl text-center">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="anim-rise chip border border-white/10 bg-white/[0.06] text-slate-300 backdrop-blur">
                  <span className="live-dot" aria-hidden /> Independent directory · updated live
                </span>
                <span className="anim-rise chip border border-white/10 bg-white/[0.03] text-slate-400">
                  No paid ranking
                </span>
              </div>

              <h1 className="anim-rise delay-1 mt-7">
                <span className="sr-only">GiggleNode — </span>
                <span className="display block text-[clamp(2.45rem,6.4vw,4.65rem)] leading-[1.02] tracking-[-0.045em] text-white">
                  {settings.heroTitle} <span className="hero-gradient">{settings.heroHighlight}</span> {settings.heroSuffix}
                </span>
              </h1>

              <div className="anim-rise delay-2">
                <FeatureRotator />
              </div>

              <p className="anim-rise delay-3 mx-auto mt-4 max-w-2xl text-[14px] leading-relaxed text-slate-400 sm:text-[15px]">
                {settings.heroSubtitle ||
                  "Video, images, code or writing — compare models, read honest reviews from verified users and choose with confidence."}
              </p>

              <div className="anim-rise delay-3">
                <HeroSearch />
              </div>

            </div>

            <AnimatedStats stats={stats} />

            <div className="anim-fade delay-4 mx-auto mt-6">
              <div className="flex flex-wrap items-center justify-center gap-2 pb-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Top rated now</span>
                {leaders.map((s, i) => (
                  <Link
                    key={s.ai.id}
                    href={`/ai/${s.ai.slug}`}
                    className="chip border border-white/10 bg-white/[0.05] text-slate-300 transition hover:-translate-y-0.5 hover:border-violet-400/60 hover:text-white"
                  >
                    <span className="text-slate-500">#{i + 1}</span> {s.ai.name}
                    <span className="font-bold text-amber-300">{s.votes > 0 ? `★ ${s.score.toFixed(1)}` : "New"}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pick a board: arena, task rankings, value */}
      <section className="board-deck surface-band mt-5 bg-white sm:mt-7">
        <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-7">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="eyebrow">Three ways in</p>
              <h2 className="display mt-1.5 text-[21px] leading-tight text-ink sm:text-[26px]">
                Start with a vote, a task or a budget
              </h2>
              <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-muted">
                The leaderboard is one view. These boards answer what it cannot: which tool wins with the names
                hidden, which one suits your exact job, and what each rating point actually costs.
              </p>
            </div>
            <Link href="/ranking" className="btn btn-ghost shrink-0 self-start !py-2 text-xs sm:self-auto">
              All boards →
            </Link>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              {
                href: "/arena",
                cls: "board-card-arena",
                icon: "⚔️",
                title: "Blind arena",
                body: "Two tools, names hidden. Pick the one you would actually use, then see who won.",
                meta: "Community picks",
              },
              {
                href: "/ranking",
                cls: "board-card-rank",
                icon: "🎯",
                title: "Ranked by task",
                body: `${USE_CASES.length} boards for real jobs — blog posts, code review, thumbnails, research.`,
                meta: "Task-first",
              },
              {
                href: "/value",
                cls: "board-card-value",
                icon: "💸",
                title: "Best value",
                body: "Live score divided by the cheapest plan, with genuinely free tools kept separate.",
                meta: "Score per dollar",
              },
            ].map((card, i) => (
              <Link key={card.href} href={card.href} className={`board-card group bg-white ${card.cls}`}>
                <span className="board-rail" aria-hidden />
                <span className="flex items-start justify-between gap-2">
                  <span className="board-icon" aria-hidden>
                    {card.icon}
                  </span>
                  <span className="board-index" aria-hidden>
                    {String(i + 1).padStart(2, "0")}
                  </span>
                </span>
                <span className="mt-3 block text-[15px] font-bold text-ink">{card.title}</span>
                <span className="mt-1 block flex-1 text-[12.5px] leading-relaxed text-slate-500">{card.body}</span>
                <span className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2.5">
                  <span className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-slate-400">{card.meta}</span>
                  <span className="text-xs font-semibold text-brand transition group-hover:translate-x-0.5" aria-hidden>
                    →
                  </span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Community entry point */}
      <section className="mx-auto mt-4 max-w-7xl px-4 sm:mt-5 sm:px-6">
        <Link
          href="/community"
          className="card card-hover flex flex-col gap-3 border-emerald-100 bg-gradient-to-r from-emerald-50/80 via-white to-teal-50/60 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
        >
          <span className="flex items-center gap-3">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#075e54] text-2xl shadow-md shadow-emerald-900/25">
              💬
            </span>
            <span className="min-w-0">
              <span className="eyebrow">Community</span>
              <span className="mt-1 block text-base font-bold text-ink">Talk to other AI users</span>
              <span className="mt-0.5 block text-sm leading-relaxed text-muted">
                {communityStats.members.toLocaleString("en-IN")} members ·{" "}
                {communityStats.messages.toLocaleString("en-IN")} messages · a free room for every AI tool.
              </span>
            </span>
          </span>
          <span className="btn btn-primary shrink-0">Open community →</span>
        </Link>
      </section>

      {sponsoring && settings.adSurfaces.homeTop && homeAds.length > 0 ? (
        <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6">
          <AdSurface ads={homeAds} rotationSeconds={settings.adRotationSeconds} />
        </div>
      ) : null}

      <div className="mx-auto max-w-7xl px-4 pt-12 sm:px-6 sm:pt-14">
        {/* Category champions */}
        <section id="champions">
          <SectionHead
            eyebrow="Top 3 by category"
            title="Category champions"
            subtitle="The three highest-rated AI tools in every category, ranked from real user votes and recency."
            action={
              <span className="chip border border-line bg-white text-slate-500">
                <span className="live-dot" aria-hidden /> Live scores
              </span>
            }
          />
          <div className="pt-1">
            <ChampionPodium categories={champions} />
          </div>
        </section>

        {/* Community polls: the three trending ones, with a link to /polls */}
        {homePolls.length ? (
          <section id="polls" className="mt-8">
            <SectionHead
              eyebrow="Community polls"
              title="You decide"
              subtitle="Quick AI-vs-AI polls and simple questions. Vote without an account — one vote per device."
              action={
                <Link href="/polls" className="btn btn-ghost !py-2 text-xs">
                  See all polls →
                </Link>
              }
            />
            <div className="grid gap-3 pt-1 sm:grid-cols-3">
              {homePolls.map(({ poll, result, myOptionId, ipVoted }) => (
                <PollCard
                  key={poll.id}
                  poll={poll}
                  result={result}
                  myOptionId={myOptionId}
                  ipVoted={ipVoted}
                  open
                  signedIn={Boolean(user)}
                  back="/"
                  compact
                />
              ))}
            </div>
          </section>
        ) : null}
      </div>

      {/* Overall ranking — a full-bleed band, so the section has no side margins */}
      <section id="ranking" className="surface-band mt-8 bg-white sm:mt-10">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
          <SectionHead
            eyebrow="Leaderboard"
            title="Top AI ranking"
            subtitle="A weighted score keeps low-vote tools honest: a 5.0 from 3 votes never outranks a 4.7 from 500."
            action={
              <Link href="/category/all" className="text-sm font-semibold text-brand transition hover:text-brand-dark">
                Full leaderboard →
              </Link>
            }
          />
          <RankTabs tabs={tabs} />
        </div>
      </section>

      {/* Paid promotions */}
      {sponsoring && settings.showPromotions && promoRows.length ? (
        <section id="promotions" className="pt-10 lg:pt-12">
          <PaidPromo
            rows={promoRows}
            heading={settings.promoHeading}
            subtitle={settings.promoSubtitle}
            rotationSeconds={settings.adRotationSeconds}
          />
        </section>
      ) : null}

      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="space-y-10 pt-10 lg:space-y-12 lg:pt-12">

        {/* Trending */}
        <section>
          <SectionHead
            eyebrow="This week"
            title="Trending AI tools"
            subtitle="The tools with the most visits and fresh ratings over the last seven days."
            action={
              <Link href="/category/all" className="btn btn-ghost !py-2 text-xs">
                Explore all AI
              </Link>
            }
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {trendingRows.map((row) => (
              <div key={row.sponsorId ?? row.stat.ai.id} className="relative">
                {row.sponsorId ? <AdTrackerView kind="placement" id={row.sponsorId} /> : null}
                <AiCard
                  stat={row.stat}
                  saved={saved.has(row.stat.ai.id)}
                  badge={row.badge}
                  sponsored={row.sponsored}
                />
              </div>
            ))}
          </div>
        </section>

        {/* Momentum + fresh arrivals, one shelf */}
        {momentum.length || rising.length ? (
          <section>
            <SectionHead
              eyebrow="This week"
              title="Movers & new arrivals"
              subtitle="Real ratings from the last seven days, plus recently launched tools earning strong scores without a big vote count yet."
              action={
                <Link href="/ranking" className="text-sm font-semibold text-brand transition hover:text-brand-dark">
                  All boards →
                </Link>
              }
            />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {momentum.map((row) => (
                <AiCard
                  key={row.stat.ai.id}
                  stat={row.stat}
                  saved={saved.has(row.stat.ai.id)}
                  badge={row.votes7 > 0 ? `${row.votes7} new this week` : "recent drift"}
                />
              ))}
              {rising.map((s) => (
                <AiCard key={s.ai.id} stat={s} saved={saved.has(s.ai.id)} badge="New & rising" />
              ))}
            </div>
          </section>
        ) : null}

        {/* Mobile & desktop */}
        <section id="apps">
          <SectionHead
            eyebrow="Anywhere you work"
            title="AI apps & desktop software"
            subtitle={`${mobileApps.length} mobile apps and ${desktopApps.length} desktop tools, grouped by job — with official icons and pricing.`}
            action={
              <Link href="/category/all" className="text-sm font-semibold text-brand transition hover:text-brand-dark">
                Browse all AI →
              </Link>
            }
          />
          <AppShowcase
            mobile={mobileApps}
            desktop={desktopApps}
            mobileGroups={MOBILE_GROUPS}
            desktopGroups={DESKTOP_GROUPS}
            sponsored={sponsoredApps}
            rotationSeconds={settings.adRotationSeconds}
          />
        </section>

        {/* Guides */}
        <section>
          <SectionHead
            eyebrow="Editorial"
            title="Latest guides & comparisons"
            subtitle="Practical walkthroughs, honest comparisons and the top lists worth your time."
            action={
              <Link href="/blog" className="btn btn-ghost !py-2 text-xs">
                All guides
              </Link>
            }
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {posts.map((post) => (
              <PostCard key={post.id} post={post} />
            ))}
          </div>
        </section>

        </div>
      </div>

      {/* Finder CTA */}
      <section className="relative pt-10 lg:pt-12">
          <div className="dark-panel relative overflow-hidden rounded-none p-6 sm:p-10">
            <div className="aurora opacity-40" aria-hidden />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="max-w-xl">
                <span className="chip border border-white/15 bg-white/10 text-cyan-200">AI Finder</span>
                <h2 className="display mt-3 text-2xl leading-tight text-white sm:text-3xl">
                  Not sure where to start?
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">
                  Answer three quick questions about your task, budget and experience level. You will get the three
                  best tools for you — with live ratings attached.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link href="/finder" className="btn bg-white text-ink hover:bg-slate-100">
                  Take the 30-second quiz →
                </Link>
                <Link
                  href="/compare"
                  className="btn border border-white/20 bg-white/5 text-white hover:bg-white/10"
                >
                  Compare tools
                </Link>
              </div>
            </div>
          </div>
        </section>

      <div className="mx-auto max-w-7xl px-4 pb-3 pt-5 sm:px-6">
        {/* Categories */}
        <section>
          <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="eyebrow">Browse</p>
              <h2 className="display mt-0.5 text-lg text-ink sm:text-xl">Browse by category</h2>
            </div>
            <Link href="/category/all" className="text-xs font-semibold text-brand hover:underline">
              All AI categories →
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
            {categories.map((c) => (
              <Link
                key={c.slug}
                href={`/category/${c.slug}`}
                className="card card-hover group flex items-center gap-2 rounded-xl px-2.5 py-2"
              >
                <span
                  aria-hidden
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-slate-50 text-sm"
                >
                  {c.emoji}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-ink group-hover:text-brand">{c.name}</span>
                  <span className="block text-[10px] text-muted">{categoryCounts.get(c.slug) ?? 0} tools</span>
                </span>
                <span
                  aria-hidden
                  className="text-[11px] text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand"
                >
                  →
                </span>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
