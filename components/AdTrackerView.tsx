"use client";

import { useEffect, useRef } from "react";

/**
 * Impression beacon for first-party inventory.
 *
 * Rules (agreed in the feature list):
 * - A view counts only while the ad is at least half visible on screen.
 * - The timer pauses when the tab is hidden, when the ad scrolls off screen,
 *   and while the pointer rests on the ad (hover).
 * - One view per ad per page load: a per-load id goes into the dedupe key, so
 *   a reload counts fresh but the same page load never double counts.
 */

// One id per full page load (module scope survives component re-mounts).
const PAGE_LOAD_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// Keys already sent in this page load, so a re-mounted tracker sends nothing.
const SENT_KEYS = new Set<string>();

/** Same User-Agent rule the server uses for serving and click tracking. */
export function visitorDevice(): "mobile" | "desktop" {
  if (typeof navigator === "undefined") return "desktop";
  return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? "mobile" : "desktop";
}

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

  useEffect(() => {
    if (!enabled) return;
    const element = ref.current;
    if (!element) return;
    const dedupeKey = `pl_${PAGE_LOAD_ID}_${surface ?? "any"}_${kind}_${id}`;
    if (SENT_KEYS.has(dedupeKey)) return;

    // Observe and hover-track the whole ad box around the marker. The marker
    // itself is hidden (display:none), so observing it would never intersect.
    const host = (element.closest("aside") as HTMLElement | null) ?? element.parentElement ?? element;

    let visible = false;
    let hovered = false;
    let remaining = 1000;
    let done = false;

    const send = () => {
      if (done) return;
      done = true;
      SENT_KEYS.add(dedupeKey);
      void fetch("/api/ads/view", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, surface, dedupeKey, device: visitorDevice() }),
        keepalive: true,
      }).catch(() => {});
    };

    const timer = window.setInterval(() => {
      if (done) return;
      if (!visible || hovered || document.hidden) return;
      remaining -= 200;
      if (remaining <= 0) {
        window.clearInterval(timer);
        send();
      }
    }, 200);

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "undefined") {
      visible = true;
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          visible = entries.some((entry) => entry.isIntersecting);
        },
        { threshold: 0.5 },
      );
      observer.observe(host);
    }

    const onEnter = () => {
      hovered = true;
    };
    const onLeave = () => {
      hovered = false;
    };
    host.addEventListener("pointerenter", onEnter);
    host.addEventListener("pointerleave", onLeave);

    return () => {
      window.clearInterval(timer);
      observer?.disconnect();
      host.removeEventListener("pointerenter", onEnter);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, [kind, id, surface, enabled]);

  return <span ref={ref} aria-hidden data-ad-view={id} className="hidden" />;
}
