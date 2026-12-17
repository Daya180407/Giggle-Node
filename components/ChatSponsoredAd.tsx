import AdTrackerView from "@/components/AdTrackerView";
import { AiLogo } from "@/components/ui";
import type { ServedAd } from "@/lib/adfill";

/**
 * A paid chat card, shown inline between messages every N posts. It is always
 * labelled "Sponsored" and carries no rank. The CTA goes through the tracked
 * redirect so clicks show up in the advertiser report.
 */
export default function ChatSponsoredAd({ ad }: { ad: ServedAd }) {
  return (
    <aside
      aria-label="Sponsored"
      className="relative min-h-[132px] overflow-hidden rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50/95 to-white p-3 shadow-sm"
    >
      <AdTrackerView kind={ad.kind} id={ad.id} surface={ad.surface} />
      <div className="flex items-start gap-2.5">
        {ad.logo ? (
          <AiLogo slug={ad.slug ?? ad.id} logo={ad.logo} color={ad.color ?? "#4F46E5"} size={38} rounded="rounded-xl" />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.12em] text-amber-800">
              Sponsored
            </span>
            <span className="text-[10.5px] text-[#667781]">{ad.label}</span>
          </div>
          <p className="mt-1 text-[13.5px] font-semibold leading-snug text-[#111b21]">{ad.headline}</p>
          <p className="mt-0.5 text-[12px] leading-snug text-[#54656f]">{ad.body}</p>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <a
          href={ad.clickUrl}
          target="_blank"
          rel="nofollow sponsored noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-full bg-[#00a884] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#008f72]"
        >
          {ad.cta} <span aria-hidden>↗</span>
        </a>
        <span className="text-[10px] text-[#8696a0]">Paid placement · not a ranking</span>
      </div>
    </aside>
  );
}
