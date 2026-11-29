import type { ReactNode } from "react";

/**
 * Every admin setting ships with a short tutorial rendered directly under the
 * control. The three parts are required props, so a setting without an
 * explanation does not compile — that is the whole point of the wrapper.
 */
export type SettingHelpText = {
  /** one line on what the control actually changes */
  what: string;
  /** where the value comes from, in plain steps */
  setup: string;
  /** when an admin should revisit it */
  when: string;
};

export function SettingHelp({ what, setup, when }: SettingHelpText) {
  return (
    <details className="group mt-1 rounded-lg border border-line/80 bg-slate-50/70 px-2.5 py-1.5">
      <summary className="cursor-pointer list-none text-[10.5px] font-semibold text-slate-500">
        <span className="group-open:hidden">What this setting does ▾</span>
        <span className="hidden group-open:inline">What this setting does ▴</span>
      </summary>
      <div className="mt-1.5 space-y-1 text-[10.5px] leading-relaxed text-slate-600">
        <p>
          <span className="font-semibold text-slate-700">What it does: </span>
          {what}
        </p>
        <p>
          <span className="font-semibold text-slate-700">How to set it up: </span>
          {setup}
        </p>
        <p>
          <span className="font-semibold text-slate-700">When to change it: </span>
          {when}
        </p>
      </div>
    </details>
  );
}

/** Label + control + tutorial, used for every field in the payments panel. */
export function AdminSetting({
  id,
  label,
  help,
  hint,
  children,
  className = "",
}: {
  id?: string;
  label: string;
  help: SettingHelpText;
  /** one short line above the tutorial, for things like masked values */
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint ? <div className="mt-1 text-[10.5px] leading-relaxed text-muted">{hint}</div> : null}
      <SettingHelp {...help} />
    </div>
  );
}

/** Checkbox row with the same required tutorial. */
export function AdminToggle({
  name,
  label,
  detail,
  help,
  defaultChecked,
  className = "",
}: {
  name: string;
  label: string;
  detail: string;
  help: SettingHelpText;
  defaultChecked?: boolean;
  className?: string;
}) {
  return (
    <div className={`rounded-xl border border-line bg-slate-50/60 p-3 ${className}`}>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 h-4 w-4 accent-indigo-600" />
        <span>
          <span className="block font-semibold text-ink">{label}</span>
          <span className="text-[11px] leading-relaxed text-muted">{detail}</span>
        </span>
      </label>
      <SettingHelp {...help} />
    </div>
  );
}
