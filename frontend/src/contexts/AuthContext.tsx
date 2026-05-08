"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useSession, signIn as nextSignIn, signOut as nextSignOut } from "next-auth/react";

interface User {
  id: string;
  email: string;
  name?: string | null;
}

interface AuthContextValue {
  user: User | null;
  isAuthenticated: boolean;
  authLoading: boolean;
  signIn: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signUp: (email: string, password: string, name?: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { data: session, status } = useSession();

  const value = useMemo<AuthContextValue>(() => ({
    user: session?.user
      ? {
          id: (session.user as { id?: string }).id ?? "",
          email: session.user.email ?? "",
          name: session.user.name ?? null,
        }
      : null,
    isAuthenticated: !!session?.user,
    authLoading: status === "loading",
    signIn: async (email, password) => {
      const r = await nextSignIn("credentials", { email, password, redirect: false });
      return { ok: Boolean(r?.ok), error: r?.error ?? undefined };
    },
    signUp: async (email, password, name) => {
      const res = await fetch("/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, ...(name ? { name } : {}) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ detail: "Signup failed" }));
        return { ok: false, error: body.detail };
      }
      const r = await nextSignIn("credentials", { email, password, redirect: false });
      return { ok: Boolean(r?.ok), error: r?.error ?? undefined };
    },
    signOut: async () => {
      await nextSignOut({ redirect: false });
    },
  }), [session, status]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
