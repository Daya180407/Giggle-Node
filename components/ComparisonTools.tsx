"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";

const KEY = "gn_saved_comparisons_v1";
const EVENT = "gn-saved-comparisons";

type SavedComparison = { slugs: string[]; title: string; at: string };

function readSaved(): SavedComparison[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedComparison =>
          Boolean(item) &&
          typeof item === "object" &&
          Array.isArray((item as SavedComparison).slugs) &&
          (item as SavedComparison).slugs.every((slug) => typeof slug === "string"),
      )
      .slice(0, 8);
  } catch {
    return [];
  }
}

function writeSaved(items: SavedComparison[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(items.slice(0, 8)));
    window.dispatchEvent(new Event(EVENT));
  } catch {
    // Storage unavailable: comparison still works through its URL.
  }
}

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(EVENT, callback);
  };
}

function getSnapshot() {
  try {
    return window.localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function SaveComparisonButton({ slugs, title }: { slugs: string[]; title: string }) {
  const raw = useSyncExternalStore(subscribe, getSnapshot, () => "");
  const [copied, setCopied] = useState(false);
  const saved = useMemo(() => JSON.parse(raw || "[]") as SavedComparison[], [raw]);
  const key = slugs.join("-vs-");
  const isSaved = saved.some((item) => item.slugs.join("-vs-") === key);

  function toggleSave() {
    const current = readSaved();
    const exists = current.some((item) => item.slugs.join("-vs-") === key);
    if (exists) {
      writeSaved(current.filter((item) => item.slugs.join("-vs-") !== key));
    } else {
      writeSaved([{ slugs, title, at: new Date().toISOString() }, ...current]);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <button type="button" onClick={toggleSave} className="btn btn-ghost text-xs">
        {isSaved ? "★ Saved" : "☆ Save comparison"}
      </button>
      <button type="button" onClick={copyLink} className="btn btn-ghost text-xs">
        {copied ? "✓ Link copied" : "Copy link"}
      </button>
    </>
  );
}

export function SavedComparisons() {
  const raw = useSyncExternalStore(subscribe, getSnapshot, () => "");
  const items = useMemo(() => {
    if (!raw) return [] as SavedComparison[];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as SavedComparison[]) : [];
    } catch {
      return [] as SavedComparison[];
    }
  }, [raw]);

  if (!items.length) {
    return (
      <div className="mt-6">
        <h2 className="text-sm font-bold text-slate-500">Saved comparisons</h2>
        <p className="mt-2 rounded-xl border border-dashed border-line px-4 py-3 text-xs text-muted">
          Save a comparison from its page and it will appear here for quick access.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-500">Saved comparisons</h2>
        <button
          type="button"
          className="text-[11px] text-muted hover:text-rose-600"
          onClick={() => writeSaved([])}
        >
          Clear all
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {items.map((item) => (
          <span key={item.slugs.join("-vs-")} className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-2 py-1 text-xs">
            <Link href={`/compare/${item.slugs.join("-vs-")}`} className="font-medium text-slate-700 hover:text-brand">
              {item.title || item.slugs.join(" vs ")}
            </Link>
            <button
              type="button"
              aria-label={`Remove ${item.title || item.slugs.join(" vs ")}`}
              className="text-slate-400 hover:text-rose-600"
              onClick={() => {
                const current = readSaved();
                writeSaved(current.filter((row) => row.slugs.join("-vs-") !== item.slugs.join("-vs-")));
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
