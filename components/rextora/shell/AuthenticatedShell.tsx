"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { AuthSessionProvider } from "@/components/rextora/auth/AuthSessionProvider";
import { GlobalShell } from "@/components/rextora/shell/GlobalShell";
import type { PublicRextoraUser } from "@/src/lib/rextora/auth/authTypes";

function isScalpArenaPath(pathname: string): boolean {
  return pathname === "/scalp-arena" || pathname.startsWith("/scalp-arena/") || pathname === "/scalp-arena-v2" || pathname.startsWith("/scalp-arena-v2/");
}

/**
 * The root layout stays mounted across client navigations, so the shell
 * choice has to follow the current pathname on the client. A server-only
 * branch would keep the first screen's providers after the user leaves it.
 */
export function AuthenticatedShell({
  user,
  children,
}: {
  user: PublicRextoraUser;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  if (pathname === "/" || isScalpArenaPath(pathname)) {
    return <AuthSessionProvider user={user}>{children}</AuthSessionProvider>;
  }
  return <GlobalShell user={user}>{children}</GlobalShell>;
}
