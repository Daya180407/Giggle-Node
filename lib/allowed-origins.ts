/**
 * Hosts that may legitimately POST a Server Action to this app.
 *
 * Next.js compares the `Origin` header of a Server Action request with the
 * request host (`x-forwarded-host` when present). A reverse proxy that forwards
 * to an internal address while keeping the public host in `Origin` therefore
 * looks like a cross-site request and Next aborts it with
 * "Invalid Server Actions request".
 *
 * The list below is the trusted gap: the site's own public hosts, plus any host
 * a deployment tells us about through the environment. It never falls back to
 * "accept everything", so a genuinely foreign origin stays rejected.
 *
 * Pure string handling only: this module is imported by `next.config.ts` (Node,
 * at build time) and by `middleware.ts` (edge runtime, per request).
 */

export type EnvLike = Record<string, string | undefined>;

/** Turns "https://Example.com/path" or "example.com" into "example.com" (host[:port], lowercase). */
export function originHost(value: string | null | undefined): string | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

/** Same shape as Next's own origin matcher: exact host, or a `*`/`**` subdomain pattern. */
export function hostMatches(host: string, pattern: string): boolean {
  const value = host.toLowerCase();
  const rule = pattern.toLowerCase();
  if (value === rule) return true;
  const valueParts = value.split(".");
  const ruleParts = rule.split(".");
  if (ruleParts.length === 1) return false; // never let "*" alone match a whole host
  while (ruleParts.length) {
    const part = ruleParts.pop();
    const candidate = valueParts.pop();
    if (part === "**") return ruleParts.length === 0 && candidate !== undefined;
    if (part === "*") {
      if (!candidate) return false;
      continue;
    }
    if (!candidate || part !== candidate) return false;
  }
  return valueParts.length === 0;
}

/** Hosts the deployment itself declares, most specific first. */
export function envAllowedOrigins(env: EnvLike = process.env): string[] {
  const fromEnv = [
    originHost(env.NEXT_PUBLIC_SITE_URL),
    originHost(env.APP_ORIGIN),
    originHost(env.NEXT_DEV_ALLOWED_ORIGIN),
    ...(env.SITE_ALLOWED_ORIGINS ?? "").split(",").map(originHost),
  ].filter((value): value is string => Boolean(value));
  return [...new Set(fromEnv)];
}

/** The committed allowlist: the site's own hosts plus environment-provided ones. */
export function siteAllowedOrigins(env: EnvLike = process.env): string[] {
  return [...new Set([...envAllowedOrigins(env), "gigglenode.com", "www.gigglenode.com"])];
}

/**
 * True when a Server Action may run for this `Origin` and request host.
 * A request without an Origin is left to Next's own warning path, and a request
 * whose Origin matches its host is the normal same-origin case.
 */
export function actionOriginAllowed(
  origin: string | null | undefined,
  requestHost: string | null | undefined,
  env: EnvLike = process.env,
): boolean {
  if (!origin) return true;
  if (origin === "null") return false;
  const host = originHost(origin);
  if (!host) return false;
  const sameHost = originHost(requestHost);
  if (sameHost && host === sameHost) return true;
  return siteAllowedOrigins(env).some((pattern) => hostMatches(host, pattern));
}

/**
 * Hosts a proxy uses for its own hop: loopback, private ranges, bare service
 * names. A request that arrives with one of these in `x-forwarded-host` has lost
 * the public host, so absolute URLs built from it (`redirect()`, canonical URLs,
 * links inside email) would point at the proxy's internal address.
 */
export function isInternalHost(host: string | null | undefined): boolean {
  if (!host) return true;
  const value = host.toLowerCase().replace(/:\d+$/, "");
  if (value === "localhost" || value === "0.0.0.0" || value === "::1" || value === "[::1]") return true;
  if (value.endsWith(".local") || value.endsWith(".internal") || value.endsWith(".localhost")) return true;
  if (/^10\./.test(value) || /^192\.168\./.test(value) || /^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true;
  return !value.includes(".");
}

/**
 * The public host this request should be treated as. `Origin` (already checked
 * against the allowlist) wins, then a forwarded host that is genuinely public,
 * then the first configured site host. Returns null when nothing trustworthy is
 * available, so the request is left alone.
 */
export function publicHostFor(
  origin: string | null | undefined,
  forwardedHost: string | null | undefined,
  env: EnvLike = process.env,
): string | null {
  const forwarded = originHost(forwardedHost);
  if (forwarded && !isInternalHost(forwarded)) return forwarded;
  const fromOrigin = originHost(origin);
  if (fromOrigin && !isInternalHost(fromOrigin)) return fromOrigin;
  return (
    envAllowedOrigins(env).find((host) => !isInternalHost(host)) ??
    siteAllowedOrigins(env).find((host) => !isInternalHost(host)) ??
    null
  );
}

type HeaderReader = { get(name: string): string | null };

/** Mirrors Next's own detection: a POST that carries an action id or a form-encoded action body. */
export function isServerActionRequest(method: string, headers: HeaderReader): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const actionId = headers.get("next-action") ?? headers.get("x-action-id");
  if (actionId) return true;
  const contentType = headers.get("content-type") ?? "";
  return contentType.toLowerCase().startsWith("multipart/form-data");
}
