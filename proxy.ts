import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const SESSION_COOKIE = "rextora_session";

export function isPublicPath(pathname: string): boolean {
  if (pathname === "/") return true;
  if (pathname === "/login" || pathname.startsWith("/login/")) return true;
  if (pathname === "/healthz") return true;
  if (pathname.startsWith("/api/rextora/auth/")) return true;
  if (pathname.startsWith("/_next")) return true;
  if (pathname === "/favicon.ico" || pathname === "/robots.txt") return true;
  if (pathname.startsWith("/brand/") || pathname.startsWith("/icons/")) return true;
  if (pathname === "/icon.svg" || pathname === "/icon.png" || pathname === "/apple-icon.png") return true;
  if (pathname === "/manifest.webmanifest") return true;
  return false;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-rextora-pathname", pathname);
  // Only the explicit local Results diagnostic may request shell timing.
  requestHeaders.delete("x-rextora-storage-trace");
  if (pathname === "/results" && request.nextUrl.searchParams.get("storageTrace") === "1" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(request.nextUrl.hostname)) {
    requestHeaders.set("x-rextora-storage-trace", "1");
  }

  if (isPublicPath(pathname) || pathname.startsWith("/api/")) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  if (!hasSession) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", pathname);
    return NextResponse.redirect(login);
  }

  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|manifest.webmanifest|brand/|icons/).*)",
  ],
};
