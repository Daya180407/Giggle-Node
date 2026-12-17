"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AiLogo, PriceBadge, Stars } from "@/components/ui";
import { formatVotes } from "@/lib/format";
import type { PriceType } from "@/lib/types";

export type FinderOption = {
  slug: string;
  name: string;
  logo: string;
  color: string;
  category: string;
  priceType: PriceType;
  planPrice: number;
  score: number;
  votes: number;
  bestFor: string;
  website: string;
  platforms?: string[];
};

const WORK = [
  { key: "video", label: "Video", emoji: "🎬" },
  { key: "image", label: "Photo / Image", emoji: "🖼️" },
  { key: "coding", label: "Coding", emoji: "⌨️" },
  { key: "writing", label: "Writing", emoji: "✍️" },
  { key: "music", label: "Music", emoji: "🎵" },
];

const BUDGET = [
  { key: "free", label: "Free", note: "I only want a free tier" },
  { key: "10", label: "Under $10 / month", note: "A small monthly budget" },
  { key: "25", label: "Under $25 / month", note: "A serious creator budget" },
  { key: "any", label: "No limit", note: "Best quality is what matters" },
];

const LEVEL = [
  { key: "beginner", label: "Beginner", emoji: "🌱" },
  { key: "intermediate", label: "Intermediate", emoji: "🚀" },
  { key: "pro", label: "Pro", emoji: "🎯" },
];

const PLATFORM_OPTIONS = [
  { key: "all", label: "Any platform" },
  { key: "web", label: "Web" },
  { key: "android", label: "Android" },
  { key: "pc", label: "PC / Desktop" },
];

export default function FinderQuiz({
  options,
  questionText,
  workOptions = WORK,
}: {
  options: FinderOption[];
  questionText?: Record<string, string>;
  workOptions?: { key: string; label: string; emoji?: string }[];
}) {
  const [step, setStep] = useState(0);
  const [work, setWork] = useState<string | null>(null);
  const [budget, setBudget] = useState<string | null>(null);
  const [level, setLevel] = useState<string | null>(null);
  const [minRating, setMinRating] = useState("any");
  const [platform, setPlatform] = useState("all");
  const [freeOnly, setFreeOnly] = useState(false);

  const results = useMemo(() => {
    if (!work || !budget || !level) return [];
    const inCategory = options.filter((o) => o.category === work);
    const pool = inCategory.length ? inCategory : options;
    const affordable = (o: FinderOption) => {
      if (budget === "free") return o.priceType !== "paid" || o.planPrice === 0;
      if (budget === "10") return o.planPrice <= 10;
      if (budget === "25") return o.planPrice <= 25;
      return true;
    };
    let filtered = pool.filter(affordable);
    if (filtered.length < 3) filtered = pool;
    filtered = filtered.filter((o) => {
      if (minRating !== "any" && !(o.votes > 0 && o.score >= Number(minRating))) return false;
      if (platform !== "all" && !(o.platforms ?? ["web"]).includes(platform)) return false;
      if (freeOnly && o.priceType === "paid" && o.planPrice > 0) return false;
      return true;
    });
    const bonus = (o: FinderOption) =>
      (level === "beginner" && (o.priceType === "free" || o.priceType === "freemium") ? 0.15 : 0) +
      (level === "pro" && o.votes > 60 ? 0.1 : 0);
    return [...filtered]
      .sort((a, b) => b.score + bonus(b) - (a.score + bonus(a)) || b.votes - a.votes)
      .slice(0, 3);
  }, [options, work, budget, level, minRating, platform, freeOnly]);

  const total = 3;
  const answered = [work, budget, level].filter(Boolean).length;
  const done = Boolean(work && budget && level);

  function reset() {
    setStep(0);
    setWork(null);
    setBudget(null);
    setLevel(null);
    setMinRating("any");
    setPlatform("all");
    setFreeOnly(false);
  }

  const questions = [
    {
      title: questionText?.work ?? "What do you need to get done?",
      options: workOptions,
      value: work,
      onPick: (k: string) => {
        setWork(k);
        setStep(1);
      },
    },
    {
      title: questionText?.budget ?? "What is your monthly budget?",
      options: BUDGET,
      value: budget,
      onPick: (k: string) => {
        setBudget(k);
        setStep(2);
      },
    },
    {
      title: questionText?.level ?? "How experienced are you with AI tools?",
      options: LEVEL,
      value: level,
      onPick: (k: string) => {
        setLevel(k);
        setStep(3);
      },
    },
  ];

  if (done) {
    const searchParams = new URLSearchParams();
    if (work) searchParams.set("category", work);
    if (budget === "free") searchParams.set("price", "free");
    if (minRating !== "any") searchParams.set("minRating", minRating);
    if (platform !== "all") searchParams.set("platform", platform);
    searchParams.set("sort", "rating");
    return (
      <div>
        <div className="card p-5 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="eyebrow">Your matches</span>
              <h2 className="display mt-1 text-xl text-ink sm:text-2xl">Three AI tools worth trying</h2>
              <p className="mt-1 text-xs text-muted">
                {workOptions.find((w) => w.key === work)?.label} · {BUDGET.find((b) => b.key === budget)?.label} ·{" "}
                {LEVEL.find((l) => l.key === level)?.label}
              </p>
            </div>
            <button onClick={reset} className="btn btn-ghost !py-2 text-xs">
              ↻ Start over
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-2 rounded-xl border border-line bg-slate-50/60 p-3">
            <div>
              <label className="label" htmlFor="finder-rating">
                Minimum rating
              </label>
              <select
                id="finder-rating"
                value={minRating}
                onChange={(event) => setMinRating(event.target.value)}
                className="field !py-2 text-xs"
              >
                <option value="any">Any rating</option>
                <option value="4">4★ and above</option>
                <option value="4.5">4.5★ and above</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="finder-platform">
                Platform
              </label>
              <select
                id="finder-platform"
                value={platform}
                onChange={(event) => setPlatform(event.target.value)}
                className="field !py-2 text-xs"
              >
                {PLATFORM_OPTIONS.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 pb-2 text-xs font-semibold text-slate-600">
              <input
                type="checkbox"
                checked={freeOnly}
                onChange={(event) => setFreeOnly(event.target.checked)}
                className="h-4 w-4 accent-indigo-600"
              />
              Free plan only
            </label>
          </div>

          {results.length ? (
            <ol className="mt-5 divide-y divide-line">
              {results.map((row, i) => (
                <li
                  key={row.slug}
                  className="anim-rise py-3.5 sm:py-4"
                  style={{ animationDelay: `${i * 80}ms` }}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <span
                      className={`medal h-8 w-8 ${
                        i === 0 ? "medal-1" : i === 1 ? "medal-2" : "medal-3"
                      }`}
                    >
                      {i + 1}
                    </span>
                    <AiLogo slug={row.slug} logo={row.logo} color={row.color} size={46} />
                    <div className="min-w-0 flex-1">
                      <Link href={`/ai/${row.slug}`} className="font-semibold text-ink hover:text-brand">
                        {row.name}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <Stars value={row.score} size={15} />
                        <span className="text-xs font-semibold">{row.score.toFixed(1)}</span>
                        <span className="text-xs text-muted">({formatVotes(row.votes)} votes)</span>
                        <PriceBadge price={row.priceType} />
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">{row.bestFor}</p>
                    </div>
                    <a
                      href={`/go/${row.slug}`}
                      target="_blank"
                      rel="nofollow noopener noreferrer sponsored"
                      className="btn btn-primary !py-1.5 text-xs"
                    >
                      Visit
                    </a>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="mt-5 rounded-xl border border-dashed border-line px-4 py-6 text-center">
              <p className="text-sm text-muted">No tools match these extra filters. Try a lower rating or another platform.</p>
              <button
                type="button"
                onClick={() => {
                  setMinRating("any");
                  setPlatform("all");
                  setFreeOnly(false);
                }}
                className="btn btn-ghost mt-3 !py-1.5 text-xs"
              >
                Clear match filters
              </button>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <Link href={`/search?${searchParams.toString()}`} className="text-xs font-semibold text-brand hover:underline">
              See all matching tools in search →
            </Link>
          </div>
        </div>
        <p className="mt-3 text-center text-xs text-muted">
          Results are calculated from the live ranking — as ratings change, so do the suggestions.
        </p>
      </div>
    );
  }

  const q = questions[step];
  return (
    <div className="card p-5 sm:p-7">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>
          Question {Math.min(step + 1, total)} of {total}
        </span>
        <span>{answered} answered</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-500 transition-all duration-500"
          style={{ width: `${(step / total) * 100}%` }}
        />
      </div>

      <h2 className="display mt-6 text-xl text-ink sm:text-2xl">{q.title}</h2>
      <div className={`mt-5 grid gap-2 ${step === 1 ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3"}`}>
        {q.options.map((opt) => (
          <button
            key={opt.key}
            onClick={() => q.onPick(opt.key)}
            className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition ${
              q.value === opt.key
                ? "border-brand bg-brand-soft shadow-sm"
                : "border-line bg-white hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-sm"
            }`}
          >
            {"emoji" in opt ? (
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-50 text-lg">{opt.emoji}</span>
            ) : null}
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink">{opt.label}</span>
              {"note" in opt ? <span className="block text-xs text-muted">{opt.note}</span> : null}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-6 flex items-center justify-between">
        <button onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0} className="btn btn-ghost disabled:opacity-40">
          ← Back
        </button>
        <span className="text-xs text-muted">Takes about 30 seconds</span>
      </div>
    </div>
  );
}
