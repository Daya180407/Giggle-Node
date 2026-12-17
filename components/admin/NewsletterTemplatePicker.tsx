"use client";

import { useState } from "react";

const TEMPLATES = [
  {
    key: "top5",
    label: "Top 5 weekly",
    subject: "Top 5 AI this week on {{site}}",
    body: "Hi {{name}},\n\nHere are the five highest-ranked AI tools on {{site}} right now:\n\n{{top5}}\n\nEvery rank is built from real user ratings — no payment can buy a place.\n\n— The {{site}} team",
  },
  {
    key: "new-tools",
    label: "New tools roundup",
    subject: "New AI tools added on {{site}}",
    body: "Hi {{name}},\n\nFresh tools just landed on {{site}}. Here are the five worth a look:\n\n{{top5}}\n\nRatings come from real users. Try one and tell us what you think.\n\n— The {{site}} team",
  },
  {
    key: "community",
    label: "Community favourites",
    subject: "What the community is rating on {{site}}",
    body: "Hi {{name}},\n\nThese five tools are getting the most attention from {{site}} users this week:\n\n{{top5}}\n\nOpen a tool, compare it with alternatives, and leave an honest rating.\n\n— The {{site}} team",
  },
  {
    key: "upgrade",
    label: "Free vs paid reminder",
    subject: "Find a free AI alternative on {{site}}",
    body: "Hi {{name}},\n\nNot sure which AI tool is worth paying for? Start with the free tiers on {{site}}:\n\n{{top5}}\n\nCheck the free-plan column before you subscribe to anything.\n\n— The {{site}} team",
  },
];

export default function NewsletterTemplatePicker() {
  const [selected, setSelected] = useState("");

  function apply(key: string) {
    setSelected(key);
    const template = TEMPLATES.find((item) => item.key === key);
    if (!template) return;
    const subject = document.getElementById("newsletterSubject") as HTMLInputElement | null;
    const body = document.getElementById("newsletterBody") as HTMLTextAreaElement | null;
    if (subject) subject.value = template.subject;
    if (body) body.value = template.body;
    subject?.dispatchEvent(new Event("input", { bubbles: true }));
    body?.dispatchEvent(new Event("input", { bubbles: true }));
  }

  return (
    <div className="mt-3">
      <label className="label" htmlFor="newsletterTemplate">
        Start from a digest template
      </label>
      <select
        id="newsletterTemplate"
        value={selected}
        onChange={(event) => apply(event.target.value)}
        className="field !py-2 text-xs"
      >
        <option value="">Choose a template…</option>
        {TEMPLATES.map((template) => (
          <option key={template.key} value={template.key}>
            {template.label}
          </option>
        ))}
      </select>
      <p className="mt-1 text-[11px] text-muted">Choosing a template fills the subject and body below. Save the form to keep it.</p>
    </div>
  );
}
