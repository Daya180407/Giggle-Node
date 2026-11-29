import AdTrackerView from "@/components/AdTrackerView";
import type { ServedAd } from "@/lib/adfill";

/**
 * One ad surface, rendered from a fill-chain decision.
 *
 * The chain (lib/adserve.ts) decides `ad`; this component only renders it. When
 * `ad` is null the house ad shows, and when that is empty the surface collapses —
 * there is no third-party network fallback and no reserved empty box.
 */
export default function AdSurface({
  ad,
  houseText = "",
  houseHref = "",
  variant = "banner",
}: {
  ad?: ServedAd | null;
  houseText?: string;
  houseHref?: string;
  variant?: "banner" | "sidebar" | "inline";
}) {
  if (ad) {
    return (
      <aside
        aria-label="Sponsored"
        className={`relative overflow-hidden rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50/80 to-white ${
          variant === "sidebar" ? "p-3" : "px-3 py-2.5"
        }`}
      >
        <AdTrackerView kind={ad.kind} id={ad.id} surface={ad.surface} />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-amber-800">
            Sponsored
          </span>
          {ad.logo ? <span aria-hidden>{ad.logo}</span> : null}
          <span className="text-[10.5px] font-medium text-slate-500">{ad.label}</span>
        </div>
        <p className={`mt-1 font-bold text-ink ${variant === "banner" ? "text-sm" : "text-[13px]"}`}>{ad.headline}</p>
        {ad.body ? (
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-600">{ad.body}</p>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <a
            href={ad.clickUrl}
            target="_blank"
            rel="nofollow sponsored noopener noreferrer"
            className="text-[11.5px] font-semibold text-brand hover:underline"
          >
            {ad.cta} ↗
          </a>
          <span className="text-[10px] text-slate-400">Paid placement · not a ranking</span>
        </div>
      </aside>
    );
  }

  if (!houseText) return null;

  return (
    <aside
      aria-label="Advertisement"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 overflow-hidden rounded-xl border border-line bg-white/70 px-3 py-2"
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
