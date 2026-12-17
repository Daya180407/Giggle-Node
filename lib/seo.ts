import { getSiteSettings } from "./settings";
import type { DB, SeoSettings } from "./types";

/**
 * SEO helpers shared by metadata, sitemap, robots, the RSS feed and JSON-LD.
 *
 * The canonical origin lives in Site settings → SEO & Analytics, so moving to a
 * new domain is one field, not a code change spread over a dozen files.
 */

export const FALLBACK_SITE_URL = "https://gigglenode.com";

/** A stored URL is only used when it is a plain http(s) origin; anything else falls back. */
export function cleanSiteUrl(value: string | null | undefined): string {
  const raw = (value ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(raw)) return FALLBACK_SITE_URL;
  return raw;
}

/** Canonical origin for the current document. */
export function canonicalBase(db: DB): string {
  return cleanSiteUrl(getSiteSettings(db).seo.siteUrl);
}

/** Turns a path or relative asset into a fully qualified URL on the canonical origin. */
export function absoluteUrl(db: DB, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = canonicalBase(db);
  return `${base}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** Social share image resolved against the canonical origin. */
export function shareImageUrl(db: DB, seo?: SeoSettings): string {
  const image = seo?.ogImage?.trim() || "/og.png";
  return absoluteUrl(db, image);
}

