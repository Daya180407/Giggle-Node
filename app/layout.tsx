import type { Metadata } from "next";
import type { ReactNode } from "react";
import type { CSSProperties } from "react";
import "./globals.css";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import SiteAnalytics from "@/components/SiteAnalytics";
import TrafficBeacon from "@/components/TrafficBeacon";
import { accentVars } from "@/lib/analytics";
import { cleanSiteUrl, shareImageUrl } from "@/lib/seo";
import { getSiteSettings } from "@/lib/settings";
import { requestDb } from "@/lib/request-db";
import type { SiteSettings } from "@/lib/types";

/** Brand, search-engine and social defaults, all editable from Admin → SEO & Analytics. */
export async function generateMetadata(): Promise<Metadata> {
  const db = await requestDb();
  const settings = getSiteSettings(db);
  const seo = settings.seo;
  const siteName = settings.siteName || "GiggleNode";
  const SITE_URL = cleanSiteUrl(seo.siteUrl);
  const TITLE = seo.defaultTitle || `${siteName} — Find the Best AI Tools, Rated by Real Users`;
  const DESCRIPTION = seo.defaultDescription;
  const OG_IMAGE = shareImageUrl(db, seo);

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: TITLE,
      template: `%s | ${siteName}`,
    },
    description: DESCRIPTION,
    keywords: seo.keywords.filter(Boolean),
    applicationName: siteName,
    authors: [{ name: `${siteName} Editorial`, url: `${SITE_URL}/about` }],
    creator: siteName,
    publisher: siteName,
    category: "technology",
    alternates: { canonical: "/", languages: { "en-US": "/" } },
    openGraph: {
      title: TITLE,
      description: "Real user ratings and model-level detail, so you pick the right AI the first time.",
      url: SITE_URL,
      siteName,
      type: "website",
      locale: "en_US",
      images: [
        {
          url: OG_IMAGE,
          width: 1200,
          height: 630,
          alt: `${siteName} — find the AI that actually fits your work`,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: TITLE,
      description: "Real user ratings, model-level comparisons and expert guides for the best AI tools.",
      images: [OG_IMAGE],
      ...(seo.twitterHandle ? { creator: seo.twitterHandle, site: seo.twitterHandle } : {}),
    },
    icons: {
      icon: [
        { url: "/icon.png", sizes: "64x64", type: "image/png" },
        { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      ],
      apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
      shortcut: "/favicon-32.png",
    },
    manifest: "/manifest.webmanifest",
    robots: seo.indexable
      ? {
          index: true,
          follow: true,
          googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 },
        }
      : { index: false, follow: false },
    verification: {
      ...(seo.googleVerification ? { google: seo.googleVerification } : {}),
      ...(seo.bingVerification ? { other: { "msvalidate.01": seo.bingVerification } } : {}),
    },
  };
}

function structuredData(settings: SiteSettings) {
  const seo = settings.seo;
  const SITE_URL = cleanSiteUrl(seo.siteUrl);
  const siteName = settings.siteName || "GiggleNode";
  const sameAs = (settings.socials ?? []).map((social) => social.href).filter(Boolean);

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: siteName,
        url: SITE_URL,
        logo: { "@type": "ImageObject", url: `${SITE_URL}/brand/logo.png`, width: 1024, height: 1024 },
        description:
          seo.defaultDescription ||
          "Independent AI tools directory with weighted rankings built from real user ratings.",
        ...(sameAs.length ? { sameAs } : {}),
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: SITE_URL,
        name: siteName,
        publisher: { "@id": `${SITE_URL}/#organization` },
        inLanguage: settings.language === "hi" ? "hi-IN" : "en-US",
        potentialAction: {
          "@type": "SearchAction",
          target: { "@type": "EntryPoint", urlTemplate: `${SITE_URL}/search?q={search_term_string}` },
          "query-input": "required name=search_term_string",
        },
      },
    ],
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Pull the latest snapshot before pages render, so admin changes and public
  // submissions are visible on every warm serverless instance immediately.
  const db = await requestDb();
  const settings = getSiteSettings(db);

  return (
    <html
      lang={settings.language === "hi" ? "hi" : "en"}
      data-theme={settings.appearance.theme}
      style={accentVars(settings.appearance) as CSSProperties}
    >
      <body>
        <TrafficBeacon />
        {/* Google Tag Manager, GA4, Meta Pixel and Clarity load only when the admin
            saved their ids. No third-party ad network is hardcoded anywhere. */}
        <SiteAnalytics seo={settings.seo} />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData(settings)) }}
        />
        {settings.announcementEnabled && settings.announcementText ? (
          <div className="relative z-50 bg-[#07070d] px-4 py-2 text-center text-[11px] font-medium text-slate-300 sm:text-xs">
            <span className="live-dot mr-2 align-middle" aria-hidden />
            {settings.announcementText}
            {settings.announcementHref ? (
              <a href={settings.announcementHref} className="ml-2 font-semibold text-cyan-300 hover:text-white">
                Learn more →
              </a>
            ) : null}
          </div>
        ) : null}
        <SiteHeader />
        <main className="min-h-[60vh]">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
