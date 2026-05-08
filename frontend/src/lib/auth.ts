import { auth } from "@/auth";

/**
 * Extract the current user from the Auth.js session (server-side).
 * Returns user info if a valid session exists, null otherwise.
 */
export async function getUserFromRequest(): Promise<{
  email: string;
  id: string;
} | null> {
  const session = await auth();
  if (!session?.user) return null;
  return {
    email: session.user.email ?? "",
    id: (session.user as { id?: string }).id ?? "",
  };
}
