import type { NextConfig } from "next";
import { siteAllowedOrigins } from "./lib/allowed-origins";

/**
 * Baseline browser hardening. Analytics tags are admin-configurable (GTM, GA4,
 * Meta Pixel, Clarity) and checkout runs on the payment gateway, so the policy
 * allows https origins for scripts/frames instead of pinning one vendor — it
 * still blocks `object`/`embed`, `base` hijacking, foreign framing and
 * javascript:/data: scripts. `frame-ancestors` keeps Freebuff previews working
 * (they embed the site in an iframe) while refusing every other site.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self' https://*.freebuff.site",
  "form-action 'self' https:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https:",
  "media-src 'self' blob: https:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  // Stops the browser guessing a different type than the server declared.
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Full URLs are kept same-origin; other sites only get the origin name.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
  // Keeps a popup (OAuth) able to talk back without sharing a browsing context.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  // Keep the Cloudflare adapter out of the Vercel/Node server bundle. It is only
  // imported lazily when a Worker context or R2 binding is actually present.
  serverExternalPackages: ["@opennextjs/cloudflare"],
  // Media uploads and JSON restores arrive through server actions.
  experimental: {
    serverActions: {
      bodySizeLimit: "12mb",
      // A proxy that forwards to an internal address but keeps the public host in
      // `Origin` looks cross-site to Next. These are the hosts we trust for that
      // mismatch: the site's own domains plus whatever the deployment declares in
      // SITE_ALLOWED_ORIGINS / NEXT_PUBLIC_SITE_URL / APP_ORIGIN /
      // NEXT_DEV_ALLOWED_ORIGIN. Everything else is still rejected.
      allowedOrigins: siteAllowedOrigins(),
    },
  },
  // Allows the cloud preview host to load dev assets in this workspace. The
  // hostname changes between preview sessions, so pass the current one in
  // NEXT_DEV_ALLOWED_ORIGIN when starting `next dev` in the cloud.
  allowedDevOrigins: [
    ...(process.env.NEXT_DEV_ALLOWED_ORIGIN ? [process.env.NEXT_DEV_ALLOWED_ORIGIN] : []),
  ],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          ...securityHeaders,
          // Only meaningful over HTTPS; added for deployed builds, skipped in dev.
          ...(process.env.NODE_ENV === "production"
            ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
            : []),
        ],
      },
      // Private areas: keep staff and customer pages out of search results even
      // if a link to them is ever shared.
      ...["/admin/:path*", "/owner/:path*", "/checkout/:path*", "/sponsor/manage/:path*"].map(
        (source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }),
      ),
    ];
  },
};

export default nextConfig;
