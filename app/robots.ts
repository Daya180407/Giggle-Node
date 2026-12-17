import type { MetadataRoute } from "next";
import { getSiteSettings } from "@/lib/settings";
import { readDb } from "@/lib/store";
import { cleanSiteUrl } from "@/lib/seo";

// The master indexing switch is an admin setting, so robots.txt must follow it
// on the next request instead of being frozen at build time.
export const dynamic = "force-dynamic";

const PRIVATE_PATHS = [
  "/admin",
  "/api",
  "/owner",
  "/profile",
  "/my-list",
  "/list",
  "/notifications",
  "/checkout",
  "/payment",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/newsletter/confirm",
  "/newsletter/unsubscribe",
  "/sponsor/manage",
  "/sponsor/report",
];

export default function robots(): MetadataRoute.Robots {
  const settings = getSiteSettings(readDb());
  const base = cleanSiteUrl(settings.seo.siteUrl);

  if (!settings.seo.indexable) {
    return {
      rules: [{ userAgent: "*", disallow: "/" }],
      sitemap: `${base}/sitemap.xml`,
      host: base,
    };
  }

  return {
    rules: [{ userAgent: "*", allow: "/", disallow: PRIVATE_PATHS }],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
