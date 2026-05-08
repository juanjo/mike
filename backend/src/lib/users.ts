import { db } from "../db/client";
import { users } from "../db/schema";

/**
 * Returns every user (id + email + name). Replacement for Supabase's
 * auth.admin.listUsers() — used by sharing/collaboration features that
 * need to resolve emails to user IDs.
 */
export async function listAllUsers(): Promise<{ id: string; email: string; name: string | null }[]> {
  return db.select({ id: users.id, email: users.email, name: users.name }).from(users);
}

/**
 * Convenience: Map<email-lowercased, userId> built from listAllUsers.
 */
export async function emailToUserIdMap(): Promise<Map<string, string>> {
  const all = await listAllUsers();
  const map = new Map<string, string>();
  for (const u of all) {
    if (u.email) map.set(u.email.toLowerCase(), u.id);
  }
  return map;
}
