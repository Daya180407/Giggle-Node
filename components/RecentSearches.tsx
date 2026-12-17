"use client";

import Link from "next/link";
import { useEffect, useMemo, useSyncExternalStore } from "react";

const KEY = "gn_recent_searches_v1";
const EVENT = "gn-recent-searches";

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

export default function RecentSearches({ query }: { query: string }) {
  const raw = useSyncExternalStore(subscribe, getSnapshot, () => "");

  useEffect(() => {
    const value = query.trim();
    if (value.length < 2) return;
    try {
      const current = JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as unknown;
      const list = Array.isArray(current) ? current.filter((item): item is string => typeof item === "string") : [];
      const next = [value, ...list.filter((item) => item.toLowerCase() !== value.toLowerCase())].slice(0, 6);
      if (JSON.stringify(next) !== JSON.stringify(list)) {
        window.localStorage.setItem(KEY, JSON.stringify(next));
        window.dispatchEvent(new Event(EVENT));
      }
    } catch {
      // Private mode or broken storage: history is only a convenience.
    }
  }, [query]);

  const items = useMemo(() => {
    if (!raw) return [] as string[];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 6) : [];
    } catch {
      return [] as string[];
    }
  }, [raw]);

  if (!items.length) return null;

  function clear() {
    try {
      window.localStorage.removeItem(KEY);
      window.dispatchEvent(new Event(EVENT));
    } catch {
      // ignore
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="font-semibold text-slate-500">Recent searches:</span>
      {items.map((item) => (
        <Link
          key={item}
          href={`/search?q=${encodeURIComponent(item)}`}
          className="chip border border-line bg-white text-slate-600 transition hover:border-indigo-200 hover:text-brand"
        >
          {item}
        </Link>
      ))}
      <button type="button" onClick={clear} className="ml-1 text-[11px] text-muted hover:text-brand">
        Clear
      </button>
    </div>
  );
}
