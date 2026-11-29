import { NextResponse, type NextRequest } from "next/server";
import { actionOriginAllowed, isServerActionRequest } from "./lib/allowed-origins";

/**
 * Rejects a Server Action POST that comes from a foreign site with a clear 403.
 *
 * Next's own guard runs later and answers with a 500 for fetch actions, which is
 * noisy for a request that is simply not ours. The real check is shared with
 * `next.config.ts` (`experimental.serverActions.allowedOrigins`), so a proxy
 * that forwards to an internal host while keeping the public host in `Origin`
 * keeps working, and anything else is refused before any action code runs.
 */
export function middleware(request: NextRequest) {
  if (!isServerActionRequest(request.method, request.headers)) return NextResponse.next();

  const origin = request.headers.get("origin");
  if (!origin) return NextResponse.next();

  const requestHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (actionOriginAllowed(origin, requestHost)) return NextResponse.next();

  return new NextResponse("Blocked cross-origin Server Action request.", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
