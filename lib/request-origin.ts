import { headers } from "next/headers";
import { publicHostFor } from "./allowed-origins";

/**
 * Absolute origin of the current request, as the visitor sees it.
 *
 * `request.url` inside a route handler is the address the proxy forwarded to
 * (`http://localhost:3000/...`), so an absolute `Location` built from it sends a
 * real browser to the proxy's internal host. Middleware restores the public host
 * on the request; read it back here instead of trusting `request.url`.
 */
export async function requestPublicOrigin(): Promise<string> {
  const headerList = await headers();
  const dev = process.env.NODE_ENV !== "production";
  const proto = headerList.get("x-forwarded-proto")?.split(",")[0]?.trim() || (dev ? "http" : "https");
  const forwardedHost = headerList.get("x-forwarded-host") ?? headerList.get("host");
  const host =
    dev && forwardedHost
      ? forwardedHost
      : publicHostFor(headerList.get("origin"), forwardedHost);
  return `${proto}://${host ?? "gigglenode.com"}`;
}
