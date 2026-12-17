import type { SeoSettings } from "./types";

/**
 * The tracking ids that are actually configured, so no empty tag or script is
 * injected. Kept import-free so the client component that loads the tags does
 * not pull in the server-side settings/store modules.
 */
export function analyticsIds(seo: SeoSettings): {
  gtm: string;
  ga4: string;
  pixel: string;
  clarity: string;
} {
  const gtm = seo.gtmId.trim().toUpperCase();
  return {
    gtm,
    // A direct gtag on top of a GTM container would double-count every page view,
    // so GA4 is loaded directly only when no container is configured.
    ga4: gtm ? "" : seo.ga4Id.trim().toUpperCase(),
    pixel: seo.metaPixelId.trim(),
    clarity: seo.clarityId.trim(),
  };
}
