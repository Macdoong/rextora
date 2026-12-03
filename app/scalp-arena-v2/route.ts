import { resolveRequestUser } from "@/src/lib/rextora/auth/requireUser";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  // Route handlers do not run the root layout's session gate.
  const signedIn = Boolean(resolveRequestUser(request));
  const destination = signedIn ? `/scalp-arena${new URL(request.url).search}` : "/login";
  return new Response(null, {
    status: signedIn ? 308 : 307,
    headers: { Location: destination, "Cache-Control": "private, no-store" },
  });
}
