import { NextResponse, type NextRequest } from "next/server";
import {
  actionOriginAllowed,
  isInternalHost,
  isServerActionRequest,
  originHost,
  publicHostFor,
} from "./lib/allowed-origins";

/**
 * Rejects a Server Action POST that comes from a foreign site with a clear 403.
 *
 * Next's own guard runs later and answers with a 500 for fetch actions, which is
 * noisy for a request that is simply not ours. The real check is shared with
 * `next.config.ts` (`experimental.serverActions.allowedOrigins`), so a proxy
 * that forwards to an internal host while keeping the public host in `Origin`
 * keeps working, and anything else is refused before any action code runs.
 *
 * The same proxy hop loses the public host for everything it forwards. Next
 * builds `redirect()` Locations, canonical URLs and the links inside
 * verification/reset email from `x-forwarded-host`, so an edge that forwards to
 * `localhost:3000` would send a real browser to `https://localhost:3000/...`.
 * When the forwarded host is internal, put the site's own public host back on
 * the request; a genuinely public forwarded host is left untouched.
 */
export function middleware(request: NextRequest) {
  const origin = request.headers.get("origin");
  const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");

  if (isServerActionRequest(request.method, request.headers) && origin) {
    if (!actionOriginAllowed(origin, forwardedHost)) {
      return new NextResponse("Blocked cross-origin Server Action request.", {
        status: 403,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
  }

  // Local development: requests on localhost/127.0.0.1 must keep their host.
  // Rewriting them to the production domain makes Next reject Server Actions
  // and send redirects (verification links, login) to the live site.
  const forwarded = originHost(forwardedHost);
  if (
    forwarded &&
    isInternalHost(forwarded) &&
    (process.env.NODE_ENV !== "production" || originHost(origin) === forwarded)
  ) {
    return NextResponse.next();
  }

  const publicHost = publicHostFor(origin, forwardedHost);
  if (publicHost && originHost(forwardedHost) !== publicHost) {
    const headers = new Headers(request.headers);
    headers.set("x-forwarded-host", publicHost);
    headers.set("host", publicHost);
    return NextResponse.next({ request: { headers } });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
