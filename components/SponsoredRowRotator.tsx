"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import AdTrackerView from "@/components/AdTrackerView";
import { AiLogo, PriceBadge, SponsoredTag, Stars } from "@/components/ui";
import { formatVotes } from "@/lib/format";
import { RATED_MIN_VOTES, type AiStat } from "@/lib/rank";
import type { SponsorPlacement } from "@/lib/types";

const MEDALS = ["medal-1", "medal-2", "medal-3"];

/**
 * One paid row in a ranking list. Up to 3 bookings share the slot, so the single
 * row keeps a fixed height and swaps its content every few seconds (plain swap,
 * no sliding). The label shows "Sponsored 1/3" so the visitor can tell which
 * ad of the slot is showing. The row keeps the promoted tool's real rank.
 */
export default function SponsoredRowRotator({
  ads,
  rank,
  rotationSeconds = 5,
}: {
  ads: { id: string; item: AiStat; placement: SponsorPlacement }[];
  rank: number;
  rotationSeconds?: number;
}) {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (ads.length <= 1) return;
    const seconds = Math.min(30, Math.max(1, Math.round(Number(rotationSeconds) || 5)));
    const timer = window.setInterval(() => {
      if (hovered || document.hidden) return;
      setIndex((value) => (value + 1) % ads.length);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [ads.length, hovered, rotationSeconds]);

  const current = ads[index % ads.length];
  if (!current) return null;
  const s = current.item;
  const i = rank - 1;
  const placement = current.placement;

  return (
    <div
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="rank-row rank-row-v2 flex min-h-[78px] items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/40 px-1 py-3 sm:gap-3 sm:px-2"
    >
      <div key={`${current.id}:${index}`} className="flex min-h-[52px] w-full items-center gap-2.5 sm:gap-3">
        <AdTrackerView kind="placement" id={current.id} />
        <span
          className={`medal h-8 w-8 shrink-0 ${s.votes >= RATED_MIN_VOTES ? (MEDALS[i] ?? "medal-plain") : "medal-plain"}`}
          title={`Real rank #${rank}`}
        >
          #{rank}
        </span>
        <AiLogo slug={s.ai.slug} logo={s.ai.logo} color={s.ai.color} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link href={`/ai/${s.ai.slug}`} className="truncate font-semibold text-ink transition hover:text-brand">
              {s.ai.name}
            </Link>
            <SponsoredTag />
            <span className="chip bg-amber-100 text-[9.5px] font-semibold text-amber-800">
              Sponsored {index + 1}/{ads.length}
            </span>
          </div>
          <p className="truncate text-xs text-muted">{s.ai.bestFor.join(" · ")}</p>
          <p className="mt-0.5 text-[10.5px] font-medium text-amber-700">
            Sponsored placement · real rank #{rank} in this list
            {placement.device && placement.device !== "all" ? ` · ${placement.device === "mobile" ? "Mobile" : "Desktop"} only` : ""}
          </p>
        </div>
        <div className="hidden w-28 shrink-0 sm:block">
          {s.votes > 0 ? (
            <>
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-ink">{s.score.toFixed(1)}</span>
                <span className="text-muted">{formatVotes(s.votes)}</span>
              </div>
              <div className="score-bar mt-1.5">
                <span style={{ width: `${Math.max(6, Math.min(100, (s.score / 5) * 100))}%` }} />
              </div>
            </>
          ) : (
            <span className="text-[11px] font-semibold text-slate-500">New</span>
          )}
        </div>
        <div className="hidden md:block">
          <PriceBadge price={s.ai.priceType} />
        </div>
        <a
          href={`/api/ads/click?k=placement&id=${encodeURIComponent(current.id)}`}
          target="_blank"
          rel="nofollow noopener noreferrer sponsored"
          aria-label={`Visit ${s.ai.name}`}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-white text-slate-500 transition hover:border-indigo-200 hover:bg-brand-soft hover:text-brand"
        >
          <svg width="13" height="13" viewBox="0 0 20 20" fill="none" aria-hidden>
            <path d="M7 13l6-6M8 7h5v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </a>
      </div>
    </div>
  );
}
