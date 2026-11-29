import type { NextConfig } from "next";
import { siteAllowedOrigins } from "./lib/allowed-origins";

const nextConfig: NextConfig = {
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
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
};

export default nextConfig;
