"use client";

import { useEffect, useRef } from "react";

/**
 * Impression beacon for first-party inventory.
 *
 * It fires once, after the element has been at least half visible for a second,
 * so a card below the fold is not counted before anyone could have seen it. The
 * request carries a dedupe key for the current hour: two renders of the same
 * campaign on the same surface in the same hour count once, and the server drops
 * a repeated key as well.
 */
export default function AdTrackerView({
  kind,
  id,
  surface,
  enabled = true,
}: {
  kind: "chat" | "placement";
  id: string;
  /** the surface the ad was served on, part of the dedupe key */
  surface?: string;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (!enabled || sent.current) return;
    const element = ref.current;
    if (!element) return;

    const hour = Math.floor(Date.now() / 3_600_000);
    const dedupeKey = surface ? `imp_${surface}_${kind}_${id}_${hour}` : undefined;
    const storageKey = `gn-ad-view-${surface ?? "any"}-${kind}-${id}`;
    if (dedupeKey) {
      try {
        if (window.sessionStorage.getItem(storageKey) === dedupeKey) return;
      } catch {
        // Private mode without storage: the server dedupe still protects the count.
      }
    }

    let timer = 0;
    const send = () => {
      if (sent.current) return;
      sent.current = true;
      if (dedupeKey) {
        try {
          window.sessionStorage.setItem(storageKey, dedupeKey);
        } catch {
          // ignore
        }
      }
      void fetch("/api/ads/view", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, surface, dedupeKey }),
        keepalive: true,
      }).catch(() => {});
    };

    if (typeof IntersectionObserver === "undefined") {
      send();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        if (visible && !timer) {
          timer = window.setTimeout(() => {
            send();
            observer.disconnect();
          }, 1000);
        } else if (!visible && timer) {
          window.clearTimeout(timer);
          timer = 0;
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [kind, id, surface, enabled]);

  return <span ref={ref} aria-hidden data-ad-view={id} className="hidden" />;
}
