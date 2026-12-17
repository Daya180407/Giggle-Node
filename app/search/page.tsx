import Link from "next/link";
import type { Metadata } from "next";
import AiCard from "@/components/AiCard";
import AiSearchResults from "@/components/AiSearchResults";
import PostCard from "@/components/PostCard";
import RecentSearches from "@/components/RecentSearches";
import { PriceBadge, Stars } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { categoryName, getCategories } from "@/lib/categories";
import { buildView, searchAll, trendingAis } from "@/lib/rank";
import { readDb } from "@/lib/store";
import { requestDb } from "@/lib/request-db";
import type { Platform } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Search AI Tools, Models & Guides",
  description: "Search by tool name, category or task — GiggleNode takes you straight to the right AI.",
  alternates: { canonical: "/search" },
  robots: { index: false, follow: true },
};

const SUGGESTIONS = ["chatgpt", "video", "coding", "free", "youtube", "thumbnail", "music", "writing"];
const PLATFORMS: { value: string; label: string }[] = [
  { value: "web", label: "Web" },
  { value: "android", label: "Android" },
  { value: "pc", label: "PC / Desktop" },
];

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    category?: string;
    platform?: string;
    price?: string;
    minRating?: string;
    sort?: string;
    reported?: string;
    sent?: string;
  }>;
}) {
  const {
    q = "",
    category = "",
    platform = "",
    price = "",
    minRating = "",
    sort = "",
    reported,
  } = await searchParams;
  await requestDb();
  const [db, user] = await Promise.all([readDb(), getCurrentUser()]);
  const view = buildView(db);
  const results = searchAll(view, q);
  const saved = new Set(user ? db.bookmarks.filter((b) => b.userId === user.id).map((b) => b.aiId) : []);
  const categories = getCategories(db);
  const phrase = q.trim();
  const hasFilters = Boolean(category || platform || price || minRating || sort);
  const active = Boolean(phrase || hasFilters);

  let ais = phrase ? [...results.ais] : [...view.aiStats.values()].filter((s) => !s.ai.hidden);
  if (category) ais = ais.filter((s) => s.ai.category === category);
  if (platform) {
    ais = ais.filter((s) => (s.ai.platforms ?? ["web"]).includes(platform as Platform));
  }
  if (price === "free") ais = ais.filter((s) => s.ai.priceType !== "paid");
  if (price === "paid") ais = ais.filter((s) => s.ai.priceType === "paid");
  if (minRating) {
    const min = Number(minRating);
    if (Number.isFinite(min) && min > 0) ais = ais.filter((s) => s.votes > 0 && s.score >= min);
  }
  if (sort === "rating") ais.sort((a, b) => b.score - a.score || b.votes - a.votes);
  else if (sort === "votes") ais.sort((a, b) => b.votes - a.votes || b.score - a.score);
  else if (sort === "price") ais.sort((a, b) => a.ai.planPrice - b.ai.planPrice || b.score - a.score);
  else if (sort === "name") ais.sort((a, b) => a.ai.name.localeCompare(b.ai.name));

  const models = phrase
    ? results.models.filter((m) => {
        if (category && m.ai.category !== category) return false;
        if (price === "free" && m.model.priceType === "paid") return false;
        if (price === "paid" && m.model.priceType !== "paid") return false;
        if (minRating && !(m.votes > 0 && m.score >= Number(minRating))) return false;
        return true;
      })
    : [];
  const posts = phrase ? results.posts : [];

  const query = new URLSearchParams();
  if (phrase) query.set("q", phrase);
  if (category) query.set("category", category);
  if (platform) query.set("platform", platform);
  if (price) query.set("price", price);
  if (minRating) query.set("minRating", minRating);
  if (sort) query.set("sort", sort);
  const queryString = query.toString();
  const backHref = queryString ? `/search?${queryString}` : "/search";
  const resetHref = phrase ? `/search?q=${encodeURIComponent(phrase)}` : "/search";

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <span className="eyebrow">Search</span>
      <h1 className="display mt-1.5 text-3xl text-ink sm:text-4xl">
        {phrase ? `Results for “${phrase}”` : hasFilters ? "Filtered AI tools" : "Find your next AI tool"}
      </h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
        Search by tool, model, category or task — for example “free coding” or “AI for YouTube thumbnails”. Add filters
        for price, platform and rating.
      </p>

      {reported ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          {reported === "empty"
            ? "Add a short reason so the team can review the answer."
            : "Thanks — the team will review this AI search answer."}
        </div>
      ) : null}

      <form action="/search" className="search-shell mt-5 max-w-2xl" role="search">
        <div className="search-inner">
          <span className="hidden text-slate-400 sm:block" aria-hidden>
            <svg width="19" height="19" viewBox="0 0 20 20" fill="none">
              <circle cx="8.5" cy="8.5" r="5.5" stroke="currentColor" strokeWidth="1.6" />
              <path d="M13 13l4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <input
            name="q"
            defaultValue={q}
            type="search"
            placeholder="Search AI tools, models or tasks…"
            className="search-input"
            aria-label="Search"
          />
          <button className="btn btn-primary shrink-0 !rounded-full !px-4">Search</button>
        </div>
        {category ? <input type="hidden" name="category" value={category} /> : null}
        {platform ? <input type="hidden" name="platform" value={platform} /> : null}
        {price ? <input type="hidden" name="price" value={price} /> : null}
        {minRating ? <input type="hidden" name="minRating" value={minRating} /> : null}
        {sort ? <input type="hidden" name="sort" value={sort} /> : null}
      </form>

      <RecentSearches query={q} />

      <form action="/search" className="card mt-4 grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto_auto]">
        {phrase ? <input type="hidden" name="q" value={phrase} /> : null}
        <select name="category" defaultValue={category} className="field !py-2 text-xs" aria-label="Category">
          <option value="">All categories</option>
          {categories.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.emoji} {item.name}
            </option>
          ))}
        </select>
        <select name="platform" defaultValue={platform} className="field !py-2 text-xs" aria-label="Platform">
          <option value="">Any platform</option>
          {PLATFORMS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <select name="price" defaultValue={price} className="field !py-2 text-xs" aria-label="Price">
          <option value="">Any pricing</option>
          <option value="free">Free tier available</option>
          <option value="paid">Paid only</option>
        </select>
        <select name="minRating" defaultValue={minRating} className="field !py-2 text-xs" aria-label="Minimum rating">
          <option value="">Any rating</option>
          <option value="3">3★ and above</option>
          <option value="4">4★ and above</option>
          <option value="4.5">4.5★ and above</option>
        </select>
        <select name="sort" defaultValue={sort} className="field !py-2 text-xs" aria-label="Sort results">
          <option value="">Best match</option>
          <option value="rating">Highest rated</option>
          <option value="votes">Most votes</option>
          <option value="price">Lowest price</option>
          <option value="name">Name A–Z</option>
        </select>
        <button className="btn btn-primary !py-2 text-xs">Apply filters</button>
        {hasFilters ? (
          <Link href={resetHref} className="btn btn-ghost !py-2 text-xs">
            Reset
          </Link>
        ) : null}
      </form>

      {phrase ? <AiSearchResults query={q} /> : null}

      {!active ? (
        <div className="mt-8 space-y-8">
          <div>
            <h2 className="text-sm font-bold text-slate-500">Popular searches</h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <Link
                  key={s}
                  href={`/search?q=${encodeURIComponent(s)}`}
                  className="chip border border-line bg-white text-slate-600 transition hover:border-indigo-200 hover:text-brand"
                >
                  {s}
                </Link>
              ))}
            </div>
          </div>
          <div>
            <h2 className="display mb-3 text-xl text-ink">Trending AI</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {trendingAis(view, 4).map((s) => (
                <AiCard key={s.ai.id} stat={s} saved={saved.has(s.ai.id)} back="/search" />
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {ais.length || models.length || posts.length ? null : (
            <div className="card p-8 text-center">
              <p className="text-sm text-muted">No results match these words and filters.</p>
              <Link href={resetHref} className="btn btn-primary mt-4">
                Clear filters
              </Link>
            </div>
          )}
          {ais.length ? (
            <section>
              <h2 className="display mb-3 text-xl text-ink">
                AI tools <span className="text-slate-400">({ais.length})</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {ais.map((s) => (
                  <AiCard key={s.ai.id} stat={s} saved={saved.has(s.ai.id)} back={backHref} />
                ))}
              </div>
            </section>
          ) : null}

          {models.length ? (
            <section>
              <h2 className="display mb-3 text-xl text-ink">
                Models <span className="text-slate-400">({models.length})</span>
              </h2>
              <div className="card divide-y divide-line overflow-hidden">
                {models.map((m) => (
                  <Link
                    key={m.model.id}
                    href={`/ai/${m.ai.slug}/${m.model.slug}`}
                    className="flex items-center gap-3 p-3 transition hover:bg-slate-50/80 sm:p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-ink">{m.model.name}</p>
                      <p className="truncate text-xs text-muted">
                        {m.ai.name} · {categoryName(m.ai.category)} · {m.model.bestFor}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Stars value={m.score} size={15} />
                      <span className="text-xs font-semibold">{m.score.toFixed(1)}</span>
                    </div>
                    <span className="hidden sm:block">
                      <PriceBadge price={m.model.priceType} />
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {posts.length ? (
            <section>
              <h2 className="display mb-3 text-xl text-ink">
                Guides <span className="text-slate-400">({posts.length})</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {posts.map((p) => (
                  <PostCard key={p.id} post={p} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
