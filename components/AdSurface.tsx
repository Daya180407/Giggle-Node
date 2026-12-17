"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import AdTrackerView from "@/components/AdTrackerView";
import type { ServedAd } from "@/lib/adfill";

/**
 * One ad surface, rendered from a fill-chain decision.
 *
 * - Up to 3 bookings share a slot; the surface swaps to the next ad every
 *   `rotationSeconds` (plain swap, no slide animation). One ad stays static.
 * - Mobile / Desktop / both: the client checks the screen width and drops ads
 *   booked for the other screen. With no match the house ad shows.
 * - The rotation pauses on hover and while the tab is hidden.
 * - When no ad is eligible the house ad shows; with no house text the surface
 *   collapses. There is no third-party ad network in this app.
 */
export default function AdSurface({
  ad,
  ads,
  houseText = "",
  houseHref = "",
  variant = "banner",
  rotationSeconds = 5,
}: {
  ad?: ServedAd | null;
  ads?: ServedAd[];
  houseText?: string;
  houseHref?: string;
  variant?: "banner" | "sidebar" | "inline";
  rotationSeconds?: number;
}) {
  const allAds = useMemo(() => {
    const list = ads && ads.length ? ads : ad ? [ad] : [];
    // Unique by kind + id so a repeated rotation entry never shows twice.
    const seen = new Set<string>();
    return list.filter((row) => {
      const key = `${row.kind}:${row.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [ads, ad]);

  const [device, setDevice] = useState<"mobile" | "desktop" | null>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const hoverRef = useRef(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setDevice(media.matches ? "mobile" : "desktop");
    sync();
    media.addEventListener("change", sync);
    const onVisibility = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      media.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const matched = useMemo(() => {
    if (!device) return allAds;
    return allAds.filter((row) => {
      const wanted = row.device ?? "all";
      return wanted === "all" || wanted === device;
    });
  }, [allAds, device]);

  useEffect(() => {
    setIndex(0);
  }, [matched.length, device]);

  useEffect(() => {
    if (matched.length <= 1 || paused) return;
    const seconds = Math.min(30, Math.max(1, Math.round(Number(rotationSeconds) || 5)));
    const timer = window.setInterval(() => {
      if (hoverRef.current || document.hidden) return;
      setIndex((value) => (value + 1) % matched.length);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [matched.length, paused, rotationSeconds]);

  const current = matched.length ? matched[index % matched.length] : null;

  if (current) {
    const minHeight = variant === "sidebar" ? "min-h-[128px]" : variant === "banner" ? "min-h-[88px]" : "min-h-[64px]";
    return (
      <aside
        aria-label="Sponsored"
        onPointerEnter={() => {
          hoverRef.current = true;
        }}
        onPointerLeave={() => {
          hoverRef.current = false;
        }}
        className={`relative flex ${minHeight} flex-col justify-center overflow-hidden rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50/80 to-white ${
          variant === "sidebar" ? "p-3" : "px-3 py-2.5"
        }`}
      >
        <div key={`${current.kind}:${current.id}:${index}`}>
          <AdTrackerView kind={current.kind} id={current.id} surface={current.surface} />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-amber-800">
              Sponsored
            </span>
            {current.logo ? <span aria-hidden>{current.logo}</span> : null}
            <span className="text-[10.5px] font-medium text-slate-500">{current.label}</span>
            {matched.length > 1 ? (
              <span className="ml-auto text-[9.5px] font-semibold text-amber-700">
                Ad {index + 1}/{matched.length}
              </span>
            ) : null}
          </div>
          <p className={`mt-1 font-bold text-ink ${variant === "banner" ? "text-sm" : "text-[13px]"}`}>{current.headline}</p>
          {current.body ? (
            <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-slate-600">{current.body}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <a
              href={current.clickUrl}
              target="_blank"
              rel="nofollow sponsored noopener noreferrer"
              className="text-[11.5px] font-semibold text-brand hover:underline"
            >
              {current.cta} ↗
            </a>
            <span className="text-[10px] text-slate-400">Paid placement · not a ranking</span>
          </div>
        </div>
      </aside>
    );
  }

  if (!houseText) return null;

  return (
    <aside
      aria-label="Advertisement"
      className={`flex ${variant === "sidebar" ? "min-h-[128px]" : variant === "banner" ? "min-h-[64px]" : "min-h-[44px]"} flex-wrap items-center gap-x-2 gap-y-1 overflow-hidden rounded-xl border border-line bg-white/70 px-3 py-2`}
    >
      <span className="text-[10.5px] font-semibold uppercase tracking-[0.18em] text-slate-400">Sponsored</span>
      {houseHref ? (
        <a
          href={houseHref}
          rel="nofollow sponsored noopener"
          className="text-[13px] font-semibold text-slate-600 transition hover:text-brand"
        >
          {houseText} →
        </a>
      ) : (
        <span className="text-[13px] font-semibold text-slate-600">{houseText}</span>
      )}
    </aside>
  );
}
