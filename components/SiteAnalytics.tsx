"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { analyticsIds } from "@/lib/seo-tags";
import type { SeoSettings } from "@/lib/types";

declare global {
  interface Window {
    dataLayer?: Record<string, unknown>[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
  }
}

/** Admin and owner screens are staff-only, so they are never sent to analytics. */
function isPrivateArea(pathname: string): boolean {
  return pathname.startsWith("/admin") || pathname.startsWith("/owner");
}

/**
 * Loads every analytics tag the admin configured and keeps page views accurate
 * on client-side navigation.
 *
 * The first page view is counted by each tag itself (GA4 config, the GTM
 * container, Meta's PageView, Clarity's own session start). After that, a
 * Next.js route change does not reload the page, so this component pushes a
 * `page_view` event into the data layer — a GA4 tag inside GTM can listen for
 * it with a Custom Event trigger named `page_view`.
 */
export default function SiteAnalytics({ seo }: { seo: SeoSettings }) {
  const pathname = usePathname();
  const firstView = useRef(true);
  const { gtm, ga4, pixel, clarity } = analyticsIds(seo);
  const blocked = isPrivateArea(pathname);

  useEffect(() => {
    if (blocked) return;
    if (!gtm && !ga4 && !pixel) return;
    // The tag snippets below already counted the first load.
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    const page = {
      page_path: `${window.location.pathname}${window.location.search}`,
      page_location: window.location.href,
      page_title: document.title,
      page_referrer: document.referrer,
    };
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: "page_view", ...page });
    if (pixel && typeof window.fbq === "function") window.fbq("track", "PageView");
  }, [pathname, blocked, gtm, ga4, pixel]);

  if (blocked) return null;

  return (
    <>
      {gtm ? (
        <>
          <Script id="gn-gtm" strategy="afterInteractive">
            {`(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtm}');`}
          </Script>
          <noscript>
            <iframe
              src={`https://www.googletagmanager.com/ns.html?id=${gtm}`}
              height="0"
              width="0"
              style={{ display: "none", visibility: "hidden" }}
              title="Google Tag Manager"
            />
          </noscript>
        </>
      ) : null}

      {ga4 ? (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${ga4}`}
            strategy="afterInteractive"
          />
          <Script id="gn-ga4" strategy="afterInteractive">
            {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;gtag('js',new Date());gtag('config','${ga4}');`}
          </Script>
        </>
      ) : null}

      {pixel ? (
        <>
          <Script id="gn-meta-pixel" strategy="afterInteractive">
            {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixel}');fbq('track','PageView');`}
          </Script>
          <noscript>
            {/* eslint-disable-next-line @next/next/no-img-element -- hidden Meta Pixel fallback must work without JavaScript */}
            <img
              height="1"
              width="1"
              style={{ display: "none" }}
              alt=""
              src={`https://www.facebook.com/tr?id=${pixel}&ev=PageView&noscript=1`}
            />
          </noscript>
        </>
      ) : null}

      {clarity ? (
        <Script id="gn-clarity" strategy="afterInteractive">
          {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${clarity}");`}
        </Script>
      ) : null}
    </>
  );
}
