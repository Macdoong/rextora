"use client";

import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { invalidateUserJsonCache } from "@/src/lib/rextora/client/requestCache";
import type { PublicRextoraUser, RextoraPermission } from "@/src/lib/rextora/auth/authTypes";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";

const AuthSessionContext = createContext<PublicRextoraUser | null | undefined>(undefined);

export function AuthSessionProvider({
  user,
  children,
}: {
  user: PublicRextoraUser | null;
  children: ReactNode;
}) {
  const previousUserRef = useRef<string | null>(null);
  useEffect(() => {
    const next = user?.userId ?? null;
    const previous = previousUserRef.current;
    if (previous && previous !== next) invalidateUserJsonCache(previous);
    previousUserRef.current = next;
  }, [user?.userId]);
  return <AuthSessionContext.Provider value={user}>{children}</AuthSessionContext.Provider>;
}

export function useAuth() {
  const user = useContext(AuthSessionContext);
  const ready = user !== undefined;
  const current = user ?? null;
  return {
    user: current,
    role: current?.role ?? null,
    ready,
    can: (permission: RextoraPermission) => {
      if (user === undefined) return true;
      if (!current) return false;
      return roleHasPermission(current.role, permission);
    },
  };
}
