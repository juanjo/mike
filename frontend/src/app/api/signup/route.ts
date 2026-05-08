import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export async function POST(req: Request) {
  let body: { email?: string; password?: string; name?: string; organisation?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ detail: "Invalid JSON body" }, { status: 400 });
  }

  const email = String(body.email ?? "").toLowerCase().trim();
  const password = String(body.password ?? "");
  const name = body.name ? String(body.name).trim() || null : null;
  const organisation = body.organisation ? String(body.organisation).trim() || null : null;

  if (!email || !password) {
    return NextResponse.json({ detail: "Email and password are required" }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ detail: "Password must be at least 8 characters" }, { status: 400 });
  }
  if (password.length > 72) {
    return NextResponse.json({ detail: "Password must be at most 72 characters" }, { status: 400 });
  }

  const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
  if (existing.length) {
    return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    const userId = await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(schema.users)
        .values({ email, passwordHash, name: name || null })
        .returning({ id: schema.users.id });
      await tx.insert(schema.userProfiles).values({
        userId: u.id,
        displayName: name || null,
        organisation: organisation || null,
      });
      return u.id;
    });

    return NextResponse.json({ id: userId, email }, { status: 201 });
  } catch (err: unknown) {
    // Race: another concurrent signup inserted the same email between the pre-check and now.
    const e = err as { code?: string; constraint_name?: string };
    if (e?.code === "23505") {
      return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
    }
    throw err;
  }
}
