import type { ReactNode } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthenticatedShell } from "@/components/rextora/shell/AuthenticatedShell";
import { AUTH_SESSION_COOKIE } from "@/src/lib/rextora/auth/authTypes";
import { resolveSessionToken, resolveSessionTokenReadOnly } from "@/src/lib/rextora/auth/sessionStore";

function resolveTimedSession(token: string | undefined, readOnly = false) {
  const start = performance.now();
  const user = readOnly
    ? resolveSessionTokenReadOnly(token ?? null)
    : resolveSessionToken(token ?? null);
  return { user, ms: performance.now() - start };
}

export async function AppShellGate({ children }: { children: ReactNode }) {
  const headerList = await headers();
  const pathname = headerList.get("x-rextora-pathname") ?? "";
  if (pathname === "/") return <>{children}</>;
  const isLogin = pathname === "/login" || pathname.startsWith("/login/");
  const isResultsPath = pathname === "/results" || pathname.startsWith("/results/");

  const jar = await cookies();
  const { user, ms: authMs } = resolveTimedSession(
    jar.get(AUTH_SESSION_COOKIE)?.value,
    isResultsPath,
  );

  if (isLogin) {
    if (user) redirect("/ai-desk");
    return <>{children}</>;
  }

  if (!user) {
    redirect("/login");
  }

  return <AuthenticatedShell user={user}>
    {headerList.get("x-rextora-storage-trace") === "1" && (user.role === "ceo" || user.role === "admin") &&
      <span hidden data-rextora-shell-auth-ms={authMs.toFixed(2)} />}
    {children}
  </AuthenticatedShell>;
}
