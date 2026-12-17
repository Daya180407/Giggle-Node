"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

export type TargetOption = { value: string; label: string };

/**
 * Searchable listing picker for ad bookings. The list can hold hundreds of AI
 * tools, so a plain select is hard to use. A search box filters by name or
 * category; when nothing matches, the visitor gets a direct link to request
 * the missing tool.
 */
export default function SearchableTargetPicker({
  options,
  value,
  onChange,
  inputId,
  label,
  placeholder = "Search AI tools by name or category…",
  requestKind = "ai",
}: {
  options: TargetOption[];
  value: string;
  onChange: (next: string) => void;
  inputId: string;
  label: string;
  placeholder?: string;
  requestKind?: "ai" | "app";
}) {
  const [query, setQuery] = useState("");
  const selected = options.find((option) => option.value === value) ?? null;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options.slice(0, 80);
    return options.filter((option) => option.label.toLowerCase().includes(needle)).slice(0, 80);
  }, [options, query]);
  const trimmed = query.trim();
  const addHref = `/submit?${new URLSearchParams({
    ...(trimmed ? { name: trimmed } : {}),
    kind: requestKind,
  }).toString()}`;

  return (
    <div>
      <label className="label" htmlFor={`${inputId}-search`}>
        {label}
      </label>
      <input type="hidden" name="target" value={value} />
      <div className="mb-1 rounded-lg border border-line bg-slate-50/70 px-2.5 py-1.5 text-[11px] text-slate-600">
        <span className="font-semibold uppercase tracking-wide text-slate-400">Selected: </span>
        <span className="font-semibold text-ink">{selected?.label ?? "None yet"}</span>
      </div>
      <input
        id={`${inputId}-search`}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="field !py-1.5 text-xs"
      />
      <div className="mt-1.5 max-h-44 space-y-1 overflow-y-auto rounded-xl border border-line bg-white p-1.5" role="listbox" aria-label={label}>
        {filtered.length ? (
          filtered.map((option) => {
            const active = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => onChange(option.value)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
                  active
                    ? "bg-brand-soft font-semibold text-brand"
                    : "text-slate-600 hover:bg-slate-50 hover:text-ink"
                }`}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {active ? <span className="shrink-0 text-[10px] font-bold">✓</span> : null}
              </button>
            );
          })
        ) : (
          <div className="rounded-lg border border-dashed border-line bg-slate-50/70 px-3 py-3 text-center">
            <p className="text-[11.5px] font-medium text-slate-600">
              {trimmed ? `No listing found for “${trimmed}”.` : "No listings available yet."}
            </p>
            <Link href={addHref} className="mt-1.5 inline-block text-[11.5px] font-semibold text-brand hover:underline">
              + Request to add {requestKind === "ai" ? "this AI" : "this tool"}
            </Link>
            <p className="mt-0.5 text-[10px] text-muted">Sign in to submit it for admin approval.</p>
          </div>
        )}
      </div>
      {trimmed && filtered.length ? (
        <p className="mt-1 text-[10px] text-muted">
          {filtered.length} match{filtered.length === 1 ? "" : "es"} for “{trimmed}”. Not listed?{" "}
          <Link href={addHref} className="font-semibold text-brand hover:underline">
            Request to add it
          </Link>
        </p>
      ) : null}
    </div>
  );
}
