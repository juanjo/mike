# Local Postgres Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up local Postgres + Auth.js + Drizzle, including signup/login/logout and one vertical-slice route (user profile) end-to-end against local Postgres. Production migration of the remaining ~60 backend + 15 frontend call sites is the next plan.

**Architecture:** Postgres in a single Docker container (host port `54322`). Auth.js v5 in the Next.js frontend (Credentials provider, JWT session strategy, httpOnly cookie). Express verifies the same cookie via `next-auth/jwt`'s `decode()` using a shared `AUTH_SECRET`. Frontend → backend traffic is same-origin via a Next.js rewrite (`/api/backend/*` → `http://localhost:3001/*`), so the cookie travels automatically. Drizzle ORM is the new DB client; one `schema.ts` is shared between backend and frontend server code.

**Tech Stack:** Postgres 16 (Docker), Drizzle ORM + drizzle-kit, `postgres` driver, Next.js 16 / React 19, Auth.js v5 (`next-auth@5`) + `@auth/drizzle-adapter`, `bcryptjs`, `cookie-parser`, Express 4.

**Spec:** `docs/superpowers/specs/2026-05-08-local-postgres-design.md`

---

## File Structure (created or modified by this plan)

**Created:**
- `docker-compose.yml` — Postgres service.
- `db/init/01-extensions.sql` — initdb script that creates `pgcrypto`.
- `backend/drizzle.config.ts` — drizzle-kit config.
- `backend/src/db/schema.ts` — single source of truth for the DB schema (shared with frontend).
- `backend/src/db/client.ts` — Drizzle client (replaces `lib/supabase.ts` for DB access).
- `backend/drizzle/` — generated SQL migrations (committed).
- `frontend/src/auth.ts` — Auth.js config.
- `frontend/src/app/api/auth/[...nextauth]/route.ts` — Auth.js handler.
- `frontend/src/app/api/signup/route.ts` — credentials signup endpoint.
- `frontend/src/lib/db.ts` — frontend-side server Drizzle client (re-uses backend schema).

**Modified:**
- `backend/package.json` — add `drizzle-orm`, `drizzle-kit`, `postgres`, `cookie-parser`, `next-auth` (for `decode()`); add `db:generate` / `db:migrate` scripts.
- `backend/src/index.ts` — wire `cookie-parser`.
- `backend/src/middleware/auth.ts` — replace Supabase JWT verify with Auth.js cookie decode.
- `backend/src/routes/user.ts` — vertical slice: rewrite user-profile GET/PUT to use Drizzle.
- `frontend/package.json` — add `next-auth@5`, `@auth/drizzle-adapter`, `bcryptjs`, `drizzle-orm`, `postgres`.
- `frontend/next.config.ts` — add `/api/backend/*` rewrite.
- `frontend/src/app/layout.tsx` — wrap children in `<SessionProvider>`.
- `frontend/src/app/lib/mikeApi.ts` — drop `getAuthHeader()`, use relative URL + `credentials: "include"`.
- `frontend/src/app/login/page.tsx` — call `signIn("credentials", …)` instead of `supabase.auth.signInWithPassword`.
- `frontend/src/app/signup/page.tsx` — POST to `/api/signup` then `signIn`.
- `frontend/src/contexts/AuthContext.tsx` — re-implement on top of `useSession()`.
- `.env.example` — add `DATABASE_URL`, `AUTH_SECRET`; remove the four `SUPABASE_*` vars (deprecated comment for now — actual removal in Plan 2).

**Untouched (reserved for Plan 2):**
- All other routes/* and lib/* files in backend (still use the old `db.from(...)` shape against `lib/supabase.ts` — they will be **broken at runtime** until Plan 2; only the user-profile route is migrated as the vertical slice).
- All other `supabase.from(...)` callers in frontend.
- `backend/src/lib/supabase.ts` and the three frontend Supabase libs (deleted in Plan 2 cleanup).
- `backend/migrations/000_one_shot_schema.sql` (deprecation header added in Plan 2 cleanup).
- Supabase npm packages (uninstalled in Plan 2 cleanup).

> **Branch note:** A feature branch `feat/local-mike` already exists with the design spec committed. Continue on this branch.

---

## Task 1: Postgres in Docker

**Files:**
- Create: `docker-compose.yml`
- Create: `db/init/01-extensions.sql`

- [ ] **Step 1: Write `docker-compose.yml`**

```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: mike-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-mike}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-mike}
      POSTGRES_DB: ${POSTGRES_DB:-mike}
    ports:
      - "54322:5432"
    volumes:
      - mike_pg_data:/var/lib/postgresql/data
      - ./db/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-mike} -d ${POSTGRES_DB:-mike}"]
      interval: 5s
      timeout: 5s
      retries: 10

volumes:
  mike_pg_data:
```

- [ ] **Step 2: Write `db/init/01-extensions.sql`**

```sql
-- Runs once on first container boot (when the data dir is empty).
create extension if not exists "pgcrypto";
```

- [ ] **Step 3: Bring the container up and verify**

Run:
```bash
docker compose up -d
docker compose ps
docker compose exec postgres pg_isready -U mike -d mike
psql "postgresql://mike:mike@localhost:54322/mike" -c "select extname from pg_extension;"
```

Expected: `pg_isready` prints `accepting connections`; `psql` lists `pgcrypto` (along with `plpgsql`).

- [ ] **Step 4: Commit**

```bash
git add docker-compose.yml db/init/01-extensions.sql
git commit -m "feat(infra): add Postgres docker-compose with pgcrypto extension"
```

---

## Task 2: Backend Drizzle install + skeleton client

**Files:**
- Modify: `backend/package.json`
- Create: `backend/drizzle.config.ts`
- Create: `backend/src/db/client.ts`
- Create: `backend/src/db/schema.ts` (placeholder — populated in Task 3)

- [ ] **Step 1: Install deps**

Run:
```bash
cd backend
npm install drizzle-orm postgres
npm install -D drizzle-kit
```

Expected: lockfile updates, no errors.

- [ ] **Step 2: Add scripts to `backend/package.json`**

In the `"scripts"` block, add:

```json
"db:generate": "drizzle-kit generate",
"db:migrate": "drizzle-kit migrate",
"db:pull": "drizzle-kit pull",
"db:studio": "drizzle-kit studio"
```

- [ ] **Step 3: Write `backend/drizzle.config.ts`**

```ts
import "dotenv/config";
import type { Config } from "drizzle-kit";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required (set it in .env or the shell env).");
}

export default {
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
  strict: true,
  verbose: true,
} satisfies Config;
```

- [ ] **Step 4: Write `backend/src/db/client.ts`**

```ts
import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required.");
}

// Single shared connection pool. `max: 1` is fine for dev; raise in prod.
const queryClient = postgres(connectionString, { max: 10 });

export const db = drizzle(queryClient, { schema, logger: false });
export type DB = typeof db;
```

- [ ] **Step 5: Write a placeholder `backend/src/db/schema.ts`**

```ts
// Populated in Task 3. Empty exports so `client.ts` compiles in isolation.
export {};
```

- [ ] **Step 6: Type-check and commit**

Run:
```bash
cd backend
npx tsc --noEmit
```

Expected: no errors.

```bash
git add backend/package.json backend/package-lock.json backend/drizzle.config.ts backend/src/db/client.ts backend/src/db/schema.ts
git commit -m "feat(backend): add Drizzle ORM scaffolding (client + drizzle-kit config)"
```

---

## Task 3: Drizzle schema (one source of truth, hand-edited from `pull`)

**Files:**
- Modify: `backend/src/db/schema.ts`

This task generates a Drizzle schema from the existing one-shot SQL, then hand-edits the auth deltas. We do NOT trust `drizzle-kit pull` to produce the final schema verbatim — we use it as a starting point.

- [ ] **Step 1: Apply the legacy schema once into the running container, skipping the auth-table FK**

The legacy SQL references `auth.users` (Supabase-only schema) which doesn't exist in our plain Postgres. Apply it but skip the offending lines:

Run:
```bash
# Create a temp copy with auth-only lines stripped, then apply it.
sed -e 's/ references auth\.users(id) on delete cascade//' \
    -e '/on auth\.users/d' \
    -e '/auth\.uid/d' \
    -e '/enable row level security/d' \
    -e '/^drop policy/d' \
    -e '/^create policy/Q' \
    backend/migrations/000_one_shot_schema.sql > /tmp/mike-bootstrap.sql

# That `Q` quits sed at the first `create policy` line — confirm by tail-checking:
tail -5 /tmp/mike-bootstrap.sql

psql "postgresql://mike:mike@localhost:54322/mike" -f /tmp/mike-bootstrap.sql
```

Expected: psql applies without error. The `auth.users` FK is gone, RLS lines are gone, the file ends cleanly before the policies section.

> If the strip leaves any policy/trigger artifacts, manually edit `/tmp/mike-bootstrap.sql` and re-apply. The goal is *only* to get the table shapes into Postgres so `drizzle-kit pull` can introspect them.

- [ ] **Step 2: Run `drizzle-kit pull`**

Run:
```bash
cd backend
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike npm run db:pull
```

Expected: `drizzle/schema.ts` and `drizzle/relations.ts` appear under `backend/drizzle/`.

- [ ] **Step 3: Move the introspected schema into `src/db/schema.ts` and apply auth deltas**

Replace `backend/src/db/schema.ts` with the content from `backend/drizzle/schema.ts`, then add at the **top of the file** (after imports):

```ts
import { pgTable, uuid, text, timestamp, integer, primaryKey, index, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Auth tables — replace Supabase's `auth.users` and Auth.js adapter tables
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", { withTimezone: true, mode: "date" }),
  passwordHash: text("password_hash"),
  name: text("name"),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// Auth.js adapter tables (Drizzle adapter shape, JWT strategy → no `sessions` table)
export const accounts = pgTable(
  "accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refreshToken: text("refresh_token"),
    accessToken: text("access_token"),
    expiresAt: integer("expires_at"),
    tokenType: text("token_type"),
    scope: text("scope"),
    idToken: text("id_token"),
    sessionState: text("session_state"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.provider, t.providerAccountId] }),
  }),
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.identifier, t.token] }),
  }),
);
```

Then **edit the introspected `userProfiles` table**: change its `userId` column to reference `users.id` (the new `public.users` table). Example:

```ts
export const userProfiles = pgTable("user_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  // …other columns from the introspected file unchanged…
});
```

Delete the auto-generated `backend/drizzle/schema.ts` and `backend/drizzle/relations.ts` — `src/db/schema.ts` is now the single source of truth.

- [ ] **Step 4: Wipe the bootstrap DB and regenerate from Drizzle**

```bash
docker compose down -v   # wipes the volume — only safe because we just bootstrapped
docker compose up -d
# wait for healthy
until docker compose exec postgres pg_isready -U mike -d mike >/dev/null 2>&1; do sleep 1; done

cd backend
npm run db:generate -- --name=initial
npm run db:migrate
```

Expected: `backend/drizzle/0000_initial.sql` is created and applied. `psql` shows the new tables including `users`, `accounts`, `verification_tokens`, `user_profiles` (with FK to `users.id`), `projects`, `documents`, etc.

Verify:
```bash
psql "postgresql://mike:mike@localhost:54322/mike" -c "\d user_profiles"
psql "postgresql://mike:mike@localhost:54322/mike" -c "\dt"
```

Expected: `\d user_profiles` shows FK `user_profiles_user_id_users_id_fk` referencing `users(id)`. No RLS, no triggers.

- [ ] **Step 5: Commit**

```bash
git add backend/src/db/schema.ts backend/drizzle/
git commit -m "feat(backend): Drizzle schema + initial migration (replaces Supabase auth schema)"
```

---

## Task 4: Frontend — install Auth.js + Drizzle, wire signup/login

**Files:**
- Modify: `frontend/package.json`
- Create: `frontend/src/lib/db.ts`
- Create: `frontend/src/auth.ts`
- Create: `frontend/src/app/api/auth/[...nextauth]/route.ts`
- Create: `frontend/src/app/api/signup/route.ts`
- Modify: `frontend/src/app/layout.tsx`
- Modify: `frontend/src/app/login/page.tsx`
- Modify: `frontend/src/app/signup/page.tsx`
- Modify: `frontend/src/contexts/AuthContext.tsx`

- [ ] **Step 1: Install deps**

Run:
```bash
cd frontend
npm install next-auth@^5.0.0 @auth/drizzle-adapter bcryptjs drizzle-orm postgres
npm install -D @types/bcryptjs
```

Expected: lockfile updates, no errors.

- [ ] **Step 2: Generate `AUTH_SECRET` and add to env**

Run:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Copy the output. Add to `.env` files (frontend `.env.local`, backend `.env`):
```
AUTH_SECRET=<paste>
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike
```

Append the same two vars to `.env.example` with placeholder values.

- [ ] **Step 3: Write `frontend/src/lib/db.ts` (server-only Drizzle client that reuses backend schema)**

```ts
import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
// Re-use the backend schema as the single source of truth.
// Both packages have `drizzle-orm` and `postgres` installed; the schema file
// is plain TS with no Node-only imports, so importing across packages is fine.
import * as schema from "../../../backend/src/db/schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required (frontend server context).");
}

const queryClient = postgres(connectionString, { max: 5 });
export const db = drizzle(queryClient, { schema });
export { schema };
```

> If the cross-package import causes TS issues, the fallback is to copy `schema.ts` into `frontend/src/lib/schema.ts` and add a tiny script that fails CI if the two files diverge. Default to the cross-package import; only switch on TS errors that can't be resolved by adding a path entry to `frontend/tsconfig.json`'s `paths`.

- [ ] **Step 4: Write `frontend/src/auth.ts`**

```ts
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: DrizzleAdapter(db, {
    usersTable: schema.users,
    accountsTable: schema.accounts,
    verificationTokensTable: schema.verificationTokens,
  }),
  session: { strategy: "jwt" },
  secret: process.env.AUTH_SECRET,
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = String(credentials?.email ?? "").toLowerCase().trim();
        const password = String(credentials?.password ?? "");
        if (!email || !password) return null;

        const [user] = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);

        if (!user || !user.passwordHash) return null;
        const ok = await bcrypt.compare(password, user.passwordHash);
        if (!ok) return null;

        return { id: user.id, email: user.email, name: user.name ?? undefined };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) token.sub = user.id;
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.sub) (session.user as { id?: string }).id = token.sub;
      return session;
    },
  },
  pages: {
    signIn: "/login",
  },
});
```

- [ ] **Step 5: Write `frontend/src/app/api/auth/[...nextauth]/route.ts`**

```ts
export { GET, POST } from "@/auth-handlers";
```

And create `frontend/src/auth-handlers.ts`:
```ts
import { handlers } from "@/auth";
export const { GET, POST } = handlers;
```

(This indirection keeps the route file minimal and lets server components import `auth` from `@/auth` without pulling in route handlers.)

- [ ] **Step 6: Write `frontend/src/app/api/signup/route.ts`**

```ts
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export async function POST(req: Request) {
  let body: { email?: string; password?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ detail: "Invalid JSON body" }, { status: 400 });
  }

  const email = String(body.email ?? "").toLowerCase().trim();
  const password = String(body.password ?? "");
  const name = body.name ? String(body.name) : null;

  if (!email || !password) {
    return NextResponse.json({ detail: "Email and password are required" }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ detail: "Password must be at least 8 characters" }, { status: 400 });
  }

  const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).limit(1);
  if (existing.length) {
    return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  // Create user + user_profile in one transaction (replaces the on_auth_user_created trigger).
  const userId = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(schema.users)
      .values({ email, passwordHash, name })
      .returning({ id: schema.users.id });
    await tx.insert(schema.userProfiles).values({ userId: u.id });
    return u.id;
  });

  return NextResponse.json({ id: userId, email }, { status: 201 });
}
```

- [ ] **Step 7: Wrap layout in `<SessionProvider>`**

In `frontend/src/app/layout.tsx`, find the `<body>...</body>` block and wrap its children with `<SessionProvider>` from `next-auth/react`. The provider must be a client component, so create a tiny wrapper:

Create `frontend/src/components/auth-providers.tsx`:
```tsx
"use client";
import { SessionProvider } from "next-auth/react";
import type { ReactNode } from "react";

export function AuthProviders({ children }: { children: ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>;
}
```

Then in `frontend/src/app/layout.tsx`, import and use it. Show the change as:

```tsx
// before:
<body className={...}>
  {children}
</body>

// after:
<body className={...}>
  <AuthProviders>{children}</AuthProviders>
</body>
```

with `import { AuthProviders } from "@/components/auth-providers";` added near the other imports.

- [ ] **Step 8: Rewrite `frontend/src/contexts/AuthContext.tsx` on top of `useSession`**

Replace the whole file with:

```tsx
"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useSession, signOut as nextSignOut } from "next-auth/react";

interface AuthContextValue {
  user: { id: string; email: string; name?: string | null } | null;
  loading: boolean;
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
    loading: status === "loading",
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
```

If existing call sites use additional fields from the old context, add them here as needed — but `useSession` already covers user/loading/signOut, which were the only public methods in the original.

> **Caution:** the original `AuthContext` may have been wrapping `<SessionProvider>`-equivalent state. Read the existing file once before replacing to confirm no other public API was exposed (e.g. `signIn`, `signUp`). If so, add equivalents that delegate to `next-auth/react`'s `signIn` and a fetch to `/api/signup`.

- [ ] **Step 9: Rewrite `frontend/src/app/login/page.tsx`**

Replace the body of the login submit handler. The existing handler (line ~31) does:

```ts
const { data, error } = await supabase.auth.signInWithPassword({ email, password });
```

Replace with:

```ts
import { signIn } from "next-auth/react";

// inside the submit handler:
const result = await signIn("credentials", {
  email,
  password,
  redirect: false,
});

if (result?.error) {
  setError("Invalid email or password.");
  return;
}
if (result?.ok) {
  router.push("/"); // or whatever the post-login target is
}
```

Remove the `import { supabase } from "@/lib/supabase"` line at the top — Plan 2 deletes that file, but the import becomes unused now.

- [ ] **Step 10: Rewrite `frontend/src/app/signup/page.tsx`**

The existing handler (line ~51) does:

```ts
const { data, error } = await supabase.auth.signUp({ email, password });
```

Replace with:

```ts
import { signIn } from "next-auth/react";

// inside the submit handler:
const res = await fetch("/api/signup", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
});
if (!res.ok) {
  const { detail } = await res.json().catch(() => ({ detail: "Signup failed" }));
  setError(detail);
  return;
}
// auto-login after signup:
const signInResult = await signIn("credentials", { email, password, redirect: false });
if (signInResult?.ok) router.push("/");
```

Remove the `import { supabase } from "@/lib/supabase"` line.

- [ ] **Step 11: Manual end-to-end smoke test**

Run:
```bash
# Terminal 1
docker compose up -d

# Terminal 2 — frontend
cd frontend && npm run dev

# Terminal 3 — backend
cd backend && npm run dev
```

Then in a browser:
1. Visit `http://localhost:3000/signup`. Sign up as `test@example.com` / `password123`.
2. Confirm you are redirected and a session cookie `authjs.session-token` exists in DevTools → Application → Cookies.
3. Verify in Postgres: `psql ... -c "select id, email from users; select user_id from user_profiles;"` — both rows present.
4. Sign out (call `signOut` from anywhere wired up, or DevTools-delete the cookie).
5. Visit `/login`, sign in with the same credentials. Confirm the cookie returns.

> **Note:** the backend will not yet accept this cookie (Task 5 wires that up). Authenticated API calls will still 401 — that's expected.

- [ ] **Step 12: Commit**

```bash
git add frontend/package.json frontend/package-lock.json \
        frontend/src/lib/db.ts frontend/src/auth.ts frontend/src/auth-handlers.ts \
        frontend/src/app/api/auth/\[...nextauth\]/route.ts \
        frontend/src/app/api/signup/route.ts \
        frontend/src/app/layout.tsx frontend/src/components/auth-providers.tsx \
        frontend/src/contexts/AuthContext.tsx \
        frontend/src/app/login/page.tsx frontend/src/app/signup/page.tsx \
        .env.example
git commit -m "feat(frontend): wire Auth.js + Drizzle (signup, login, session provider)"
```

---

## Task 5: Backend cookie verify + Next.js rewrite + mikeApi switch

**Files:**
- Modify: `backend/package.json`
- Modify: `backend/src/index.ts`
- Modify: `backend/src/middleware/auth.ts`
- Modify: `frontend/next.config.ts`
- Modify: `frontend/src/app/lib/mikeApi.ts`

- [ ] **Step 1: Install backend deps**

Run:
```bash
cd backend
npm install cookie-parser next-auth@^5.0.0
npm install -D @types/cookie-parser
```

> `next-auth` is installed on the backend solely for `next-auth/jwt`'s `decode()`. We do not import the rest of the framework.

- [ ] **Step 2: Wire `cookie-parser` in `backend/src/index.ts`**

Add near the top with the other imports:
```ts
import cookieParser from "cookie-parser";
```

Then in the `app.use(...)` chain, before the route mounts, add:
```ts
app.use(cookieParser());
```

- [ ] **Step 3: Rewrite `backend/src/middleware/auth.ts`**

Replace the entire file with:

```ts
import { Request, Response, NextFunction } from "express";
import { decode } from "next-auth/jwt";

const COOKIE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
];

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    res.status(500).json({ detail: "Server auth is not configured (AUTH_SECRET missing)" });
    return;
  }

  let token: string | undefined;
  for (const name of COOKIE_NAMES) {
    if (req.cookies?.[name]) {
      token = req.cookies[name];
      break;
    }
  }
  if (!token) {
    res.status(401).json({ detail: "Missing session cookie" });
    return;
  }

  let payload: Awaited<ReturnType<typeof decode>>;
  try {
    payload = await decode({ token, secret, salt: COOKIE_NAMES[0] });
  } catch {
    res.status(401).json({ detail: "Invalid session" });
    return;
  }

  if (!payload?.sub) {
    res.status(401).json({ detail: "Session has no subject" });
    return;
  }

  res.locals.userId = payload.sub;
  res.locals.userEmail = (payload.email as string | undefined)?.toLowerCase() ?? "";
  next();
}
```

> **Salt note:** Auth.js v5's `decode()` requires a `salt` parameter that matches the cookie name. We set it to `authjs.session-token` (matching the dev cookie). For prod with `__Secure-authjs.session-token`, you'd swap salts — handle this if/when prod is configured.

- [ ] **Step 4: Add the same-origin rewrite in `frontend/next.config.ts`**

Replace the `rewrites()` block to include the new mapping. Show the full updated function:

```ts
async rewrites() {
  const backendUrl = process.env.BACKEND_INTERNAL_URL ?? "http://localhost:3001";
  return [
    {
      source: "/sitemap.xml",
      destination: "/api/sitemap/sitemap.xml",
    },
    {
      source: "/sitemap_:slug.xml",
      destination: "/api/sitemap/sitemap_:slug.xml",
    },
    {
      source: "/api/backend/:path*",
      destination: `${backendUrl}/:path*`,
    },
  ];
},
```

Add to `.env.example` (frontend section, with comment):
```
# Where the Express backend runs. Default is fine for local dev.
BACKEND_INTERNAL_URL=http://localhost:3001
```

- [ ] **Step 5: Rewrite `frontend/src/app/lib/mikeApi.ts`**

Two changes only — leave every export's body alone.

(a) Drop the Supabase import + `getAuthHeader` function. Replace lines ~5 (`import { supabase } from "@/lib/supabase";`) and ~37–46 (the `getAuthHeader` function) with nothing.

(b) Update `API_BASE` and `apiRequest`. Replace the existing constant + function with:

```ts
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "/api/backend";

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const { headers: initHeaders, ...restInit } = init ?? {};
  const response = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    credentials: "include",
    ...restInit,
    headers: {
      Accept: "application/json",
      ...(initHeaders as Record<string, string> | undefined),
    },
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || `API error: ${response.status}`);
  }

  if (response.status === 204 || response.headers.get("content-length") === "0") {
    return undefined as T;
  }

  return (await response.json()) as T;
}
```

`credentials: "include"` is technically redundant for same-origin fetches but is explicit and harmless. The default `API_BASE` is now relative (`/api/backend`) so requests go through the Next.js rewrite by default; the `NEXT_PUBLIC_API_BASE_URL` env var still works as an override.

- [ ] **Step 6: Type-check**

Run:
```bash
cd backend && npx tsc --noEmit
cd ../frontend && npx tsc --noEmit
```

Expected: zero new errors. (Other files that still import from `@/lib/supabase` will still type-check because Plan 2 hasn't deleted that file yet.)

- [ ] **Step 7: Commit**

```bash
git add backend/package.json backend/package-lock.json \
        backend/src/index.ts backend/src/middleware/auth.ts \
        frontend/next.config.ts frontend/src/app/lib/mikeApi.ts \
        .env.example
git commit -m "feat: cookie-based auth bridge between Auth.js and Express"
```

---

## Task 6: Vertical slice — migrate `routes/user.ts` to Drizzle, prove end-to-end

**Files:**
- Read: `backend/src/routes/user.ts` (to capture current behaviour before rewriting)
- Modify: `backend/src/routes/user.ts`

This task migrates the user-profile route as proof that the whole stack works end-to-end against local Postgres. All other routes/lib files remain on supabase-js until Plan 2.

- [ ] **Step 1: Read the existing route**

Run:
```bash
cat backend/src/routes/user.ts
```

Capture the GET (and any PUT/PATCH) endpoint contracts: paths, request shape, response shape. The rewrite must preserve them exactly so frontend code is unaffected.

- [ ] **Step 2: Rewrite the route on top of Drizzle**

Replace `db.from("user_profiles").select(...)` patterns with Drizzle equivalents. Pattern:

```ts
import { Router } from "express";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { userProfiles, users } from "@/db/schema";
import { requireAuth } from "@/middleware/auth";

export const userRouter = Router();

userRouter.get("/me", requireAuth, async (_req, res) => {
  const userId = res.locals.userId as string;

  const [profile] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  if (!profile) {
    res.status(404).json({ detail: "Profile not found" });
    return;
  }

  res.json({
    user_id: profile.userId,
    display_name: profile.displayName,
    organisation: profile.organisation,
    tier: profile.tier,
    message_credits_used: profile.messageCreditsUsed,
    credits_reset_date: profile.creditsResetDate,
    tabular_model: profile.tabularModel,
    claude_api_key: profile.claudeApiKey,
    gemini_api_key: profile.geminiApiKey,
    created_at: profile.createdAt,
    updated_at: profile.updatedAt,
  });
});

// If the existing file has a PUT handler, port it the same way:
userRouter.put("/me", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const updates: Partial<typeof userProfiles.$inferInsert> = {};
  // map allowed fields from req.body, e.g.:
  if (typeof req.body.display_name === "string") updates.displayName = req.body.display_name;
  if (typeof req.body.organisation === "string") updates.organisation = req.body.organisation;
  if (typeof req.body.tabular_model === "string") updates.tabularModel = req.body.tabular_model;
  if (typeof req.body.claude_api_key === "string") updates.claudeApiKey = req.body.claude_api_key;
  if (typeof req.body.gemini_api_key === "string") updates.geminiApiKey = req.body.gemini_api_key;

  updates.updatedAt = new Date();

  const [updated] = await db
    .update(userProfiles)
    .set(updates)
    .where(eq(userProfiles.userId, userId))
    .returning();

  if (!updated) {
    res.status(404).json({ detail: "Profile not found" });
    return;
  }

  res.json({ ok: true });
});
```

> Adjust the JSON response shape to **exactly match what the existing route returned** so the frontend doesn't see a contract change. Include only the columns the existing handler returned.

- [ ] **Step 3: Type-check**

Run:
```bash
cd backend && npx tsc --noEmit
```

Expected: zero errors in `routes/user.ts`. Other files may still have TS errors due to the Plan 2 work being pending — those should be unchanged from before this task.

- [ ] **Step 4: End-to-end smoke test**

Restart both dev servers if they're running.

1. Open `http://localhost:3000` and log in (or sign up if you haven't).
2. From DevTools console:

```js
fetch("/api/backend/user/me", { credentials: "include" }).then(r => r.json()).then(console.log)
```

Expected: HTTP 200 with the user-profile JSON. The cookie path went: browser → Next.js rewrite → Express → `cookie-parser` → `requireAuth` → Drizzle → Postgres → JSON back.

If anything fails, debug in this order:
- 401? → Inspect `req.cookies` in `requireAuth` (add a `console.log` temporarily). Verify the cookie name matches.
- 500 with "AUTH_SECRET missing"? → `.env` for the backend isn't being loaded. Confirm `import "dotenv/config"` is at the top of `backend/src/index.ts`.
- 500 from Drizzle? → Confirm `DATABASE_URL` is set in the backend's env and the migrations have been applied.
- 200 but wrong shape? → Map columns explicitly in the response, don't rely on `.* `.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/user.ts
git commit -m "feat(backend): migrate user-profile route to Drizzle (vertical slice)"
```

---

## Task 7: Update memories + handoff to Plan 2

**Files:**
- Modify: `.serena/memories/tech_stack.md`
- Modify: `.serena/memories/project_overview.md`

- [ ] **Step 1: Update `.serena/memories/tech_stack.md`**

Replace the Supabase-related lines with:
- Backend: `Auth/DB:` → `DB: Drizzle ORM + postgres-js. Auth: `next-auth/jwt` decode for session cookies.`
- Frontend: `Auth:` → `Auth: Auth.js v5 (next-auth@5) with Drizzle adapter, JWT sessions, httpOnly cookie.`

Add a new bullet under both packages: `DATABASE_URL` is the canonical DB env var; `AUTH_SECRET` is shared between frontend and backend.

- [ ] **Step 2: Update `.serena/memories/project_overview.md`**

In "Required external services":
- Replace `Supabase (Auth + Postgres)` with `Postgres (run via `docker compose up -d`, on `localhost:54322`)`.
- Add a note: `Auth lives in the Next.js frontend via Auth.js (Credentials provider). Express verifies the same cookie via `next-auth/jwt`'s `decode()`.`

In "Local dev URLs", add: `- Postgres: `postgresql://mike:mike@localhost:54322/mike` (Docker).`

- [ ] **Step 3: Commit**

```bash
git add .serena/memories/tech_stack.md .serena/memories/project_overview.md
git commit -m "docs(serena): update memories for local-Postgres + Auth.js stack"
```

- [ ] **Step 4: Verify the foundation is end-to-end green**

Final manual checklist:
1. `docker compose ps` → `mike-postgres` healthy.
2. `cd backend && npm run dev` starts cleanly.
3. `cd frontend && npm run dev` starts cleanly.
4. Browser flow: signup → redirected → cookie present → `/api/backend/user/me` returns the profile JSON.
5. Logout → cookie cleared → `/api/backend/user/me` returns 401.

If all 5 pass: Plan 1 is complete. Plan 2 (`docs/superpowers/plans/<NEXT-DATE>-local-postgres-migration.md`) covers rewriting the remaining backend `db.from(...)` call sites + frontend supabase callers + Supabase package cleanup. Ask the operator to invoke writing-plans for Plan 2 when ready.

---

## Self-review notes

- **Spec coverage:** Sections 1, 2, 3, parts of 4 (the user-profile vertical slice), and parts of 5 (steps 1–4 + memory updates) are covered. Sections 4 (the bulk of call-site rewrites) and 5 (steps 5–8: cleanup, package uninstalls, README) are explicitly deferred to Plan 2.
- **Placeholder scan:** No `TBD` / `TODO` / `implement later` / "add appropriate" patterns. Every code step has actual code. The cross-package import in Task 4 step 3 is flagged with a fallback if it fails.
- **Type consistency:** `db`, `schema.users`, `schema.userProfiles`, `requireAuth`, `res.locals.userId`, the `authjs.session-token` cookie name, `AUTH_SECRET`, `DATABASE_URL` are used consistently across tasks.
- **Out of scope (deliberate):** Production deployment topology (same-origin reverse proxy vs `SameSite=None` + CORS) — flagged in spec risks. Plan 2 will add a deployment note.
