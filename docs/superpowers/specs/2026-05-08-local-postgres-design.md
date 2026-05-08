# Local Postgres + Auth.js — Design

**Date:** 2026-05-08
**Status:** Approved (design phase)
**Goal:** Replace Supabase (Auth + Postgres) with a self-contained local stack: Postgres in Docker + Auth.js v5 + Drizzle ORM.

## Goal

Make the Mike project runnable end-to-end against a local Postgres container, with no dependency on Supabase cloud or self-hosted Supabase services. Production also moves to this stack — single code path, no dual mode.

## Non-goals

- OAuth providers, magic links, password reset, email verification (Auth.js can add later; out of scope here).
- Migrating any existing production Supabase data (handled separately if/when needed).
- Changing object storage (S3/R2) or email (Resend) — both remain as-is.
- Replacing PostgREST functionality on the frontend with a different architecture; the 16 frontend `supabase.*` call sites move to Next.js server actions backed by the same Drizzle schema, preserving the topology.

## Architecture

- **Postgres** runs in a single Docker container, persisted via a named volume. The only piece of new infrastructure.
- **Auth** lives in the Next.js frontend via Auth.js v5 (Credentials provider, JWT session strategy).
- **Express backend** verifies the same JWT using a shared `AUTH_SECRET` — no auth library on the backend, just JWT decode via `next-auth/jwt`'s `decode()`. Stateless. **The wire contract between frontend and backend changes from `Authorization: Bearer <token>` to a same-origin httpOnly cookie:** Auth.js v5 encrypts its JWT inside an httpOnly cookie (`authjs.session-token`), which the browser cannot read. Express reads the same cookie directly. Same-origin is achieved via a Next.js rewrite from `/api/backend/*` → Express, so the cookie is sent automatically with every call from `mikeApi.ts`.
- **DB access** moves to Drizzle ORM. A single `schema.ts` is the source of truth, exported by the backend and re-imported by frontend server code.
- **File storage (S3/R2)** and **email (Resend)** are unchanged — they were never Supabase.
- The legacy `backend/migrations/000_one_shot_schema.sql` becomes a frozen reference; Drizzle migrations are the new source of truth.

### What disappears

- `@supabase/supabase-js`, `@supabase/auth-helpers-nextjs`, `@supabase/auth-js` (uninstalled from both packages).
- `auth.users`, `auth.uid()`, the 2 RLS policies on `user_profiles`, the `on_auth_user_created` trigger, the `handle_new_user()` function.
- `backend/src/lib/supabase.ts`, `backend/src/middleware/auth.ts` (rewritten as JWT verify).
- `frontend/src/lib/supabase.ts`, `frontend/src/lib/supabase-server.ts`, `frontend/src/lib/auth.ts`.

## Components

### 1. Postgres + Docker compose

A new `docker-compose.yml` at the repo root with a single Postgres service:

- **Image:** `postgres:16-alpine` (matches Supabase's current Postgres major).
- **Port mapping:** `54322:5432` on the host (54322 chosen because the user already runs another Postgres on 5432).
- **Volume:** named volume `mike_pg_data` mounted at `/var/lib/postgresql/data`.
- **Env:** `POSTGRES_USER=mike`, `POSTGRES_PASSWORD=mike`, `POSTGRES_DB=mike` (dev defaults; overridable via `.env`).
- **Healthcheck:** `pg_isready` so dependent scripts can wait on it.
- **Init script:** `db/init/01-extensions.sql` mounted at `/docker-entrypoint-initdb.d/` to create `pgcrypto` on first boot (used by `gen_random_uuid()`).

`.env.example` adds:

```
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike
AUTH_SECRET=<generated>
```

No pgAdmin/Studio in compose. Container count stays at 1.

### 2. Schema changes & Drizzle migrations

**Drizzle setup:**

- New `backend/src/db/schema.ts` — single TypeScript schema, exported and re-imported by frontend server code.
- New `backend/drizzle.config.ts` — points at `DATABASE_URL`, output dir `backend/drizzle/`.
- Bootstrap: apply `000_one_shot_schema.sql` once into the local DB, run `drizzle-kit pull` to generate `schema.ts`, hand-edit for the auth changes below, then `drizzle-kit generate` produces SQL migrations and `drizzle-kit migrate` applies them.

**Schema deltas vs. today:**

1. **New `public.users` table** (replaces `auth.users`):

   ```
   id             uuid primary key default gen_random_uuid()
   email          text unique not null
   email_verified timestamptz
   password_hash  text
   name           text
   image          text
   created_at     timestamptz not null default now()
   updated_at     timestamptz not null default now()
   ```

2. **Auth.js tables** (`accounts`, `verification_tokens`) per the official `@auth/drizzle-adapter`. No `sessions` table — JWT strategy.

3. **`user_profiles.user_id`** — FK changes from `auth.users(id)` → `public.users(id)`.

4. **Drop the 2 RLS policies on `user_profiles`** and `alter table public.user_profiles disable row level security`. The backend already does authz in `lib/access.ts`; the only RLS-protected table was `user_profiles` and its app-side reads/writes always go through the backend with a verified `userId`.

5. **Drop the `on_auth_user_created` trigger and `public.handle_new_user()` function.** The `/api/signup` handler creates the `user_profiles` row in code, in the same transaction as the `users` insert.

6. **Other tables (`projects`, `documents`, etc.) need no schema changes** — they already use `user_id text` and don't reference `auth.users`.

**Legacy file:** `backend/migrations/000_one_shot_schema.sql` gets a header comment marking it deprecated/reference-only; Drizzle migrations supersede it.

### 3. Auth.js + backend JWT bridge

**Frontend (Next.js):**

- Install `next-auth@5`, `@auth/drizzle-adapter`, `bcryptjs`.
- New `frontend/src/auth.ts` configures Auth.js:
  - **Adapter:** Drizzle adapter pointed at the shared schema.
  - **Provider:** `Credentials` only (email + password). On `authorize()`, look up `users` by email, verify with `bcrypt.compare`, return `{ id, email, name }` or `null`.
  - **Session strategy:** `jwt`. `AUTH_SECRET` from env.
  - **Callbacks:** `jwt` puts `user.id` onto the token as `sub`; `session` exposes it as `session.user.id`.
- New `frontend/src/app/api/auth/[...nextauth]/route.ts` — standard Auth.js handler.
- Login page rewritten to call `signIn("credentials", { email, password })`.
- Signup page rewritten to POST to a new `/api/signup` route that hashes the password, inserts `users` + `user_profiles` in one transaction, then calls `signIn` to establish the session.
- `AuthContext.tsx` is replaced by `useSession()` from `next-auth/react`, wrapped in a `<SessionProvider>` in the root layout. Existing call sites get a thin shim hook so they barely change.
- `frontend/src/lib/supabase.ts`, `lib/supabase-server.ts`, `lib/auth.ts` are deleted; their callers move to Drizzle (DB queries) or `auth()` from Auth.js (server-side user lookup).

**Backend (Express) cookie bridge:**

- `backend/src/middleware/auth.ts` is rewritten:
  - Add `cookie-parser` middleware in `index.ts`.
  - Read `req.cookies["authjs.session-token"]` (or `__Secure-authjs.session-token` in production).
  - Decrypt with `decode()` from `next-auth/jwt`, using `AUTH_SECRET`. This avoids re-implementing JWE; we use Auth.js's own decode helper.
  - Set `res.locals.userId = payload.sub`. The downstream contract is unchanged — every existing route handler works without modification.
- `backend/src/lib/supabase.ts` is deleted. New `backend/src/lib/db.ts` exports a Drizzle client built on the `postgres` driver, reading `DATABASE_URL`.

**Frontend → backend wire (changed):**

- A Next.js rewrite in `frontend/next.config.ts` maps `/api/backend/:path*` → `http://localhost:<backendPort>/:path*`. From the browser's perspective, all backend calls are same-origin, so the Auth.js cookie is sent automatically.
- `frontend/src/app/lib/mikeApi.ts` is rewritten:
  - Base URL becomes `/api/backend` (relative).
  - `fetch` calls drop the `Authorization` header builder and add `credentials: "include"` (no-op for same-origin but explicit).
  - The `getAuthHeader()` helper that called `supabase.auth.getSession()` is deleted.
- In production, the same rewrite (or a reverse proxy) keeps frontend and backend on the same origin so the cookie continues to be sent. `cookie-parser` reads the cookie regardless.

**Preserved contracts:**

- `res.locals.userId` for every existing Express route.
- All access-control logic in `lib/access.ts` — only the query syntax inside it changes.

**What changes (and why it's worth it):**

- The `Authorization: Bearer <token>` wire contract is replaced by an httpOnly cookie + same-origin proxy. This is the idiomatic Auth.js pattern, and removes a class of bugs (JWT leakage via JS, manual token refresh logic). `mikeApi.ts` becomes simpler, not more complex.

### 4. Migration of existing query call sites

This is the bulk of the mechanical work.

**Backend (~60+ `db.from(...)` call sites across `lib/access.ts`, `lib/documentVersions.ts`, `lib/chatTools.ts`, and `routes/`):**

- Replace the source of `db`: `createServerSupabase()` → `import { db } from "@/lib/db"` (Drizzle client). Same name, different type.
- Rewrite each call site from supabase-js's chainable API to Drizzle's. Translation table:

  | supabase-js                                              | Drizzle                                                       |
  | -------------------------------------------------------- | ------------------------------------------------------------- |
  | `db.from("t").select("*").eq("col", v)`                  | `db.select().from(t).where(eq(t.col, v))`                     |
  | `db.from("t").insert({...}).select().single()`           | `db.insert(t).values({...}).returning()` then `[0]`           |
  | `db.from("t").update({...}).eq("id", id)`                | `db.update(t).set({...}).where(eq(t.id, id))`                 |
  | `db.from("t").delete().eq("id", id)`                     | `db.delete(t).where(eq(t.id, id))`                            |

- supabase-js returns `{ data, error }`; Drizzle throws on error. Most call sites currently do `if (error) throw …`, which becomes a plain `await`.
- Files done one at a time, each as its own commit. Type errors guide the rewrite.

**Frontend (16 supabase.* call sites):**

- Auth-flavored calls (`supabase.auth.*`) collapse into Auth.js (`signIn`/`signOut`/`useSession`).
- DB-flavored calls (`supabase.from(...)` from the browser) move to Next.js server actions using the same Drizzle client. The page component calls the server action; topology is preserved one-for-one. Where a backend endpoint already covers the case, route through `mikeApi.ts` instead.

### 5. Rollout & cleanup

Each step is independently runnable and committable:

1. **Infra up.** `docker-compose.yml`, `db/init/01-extensions.sql`, `.env.example` updated with `DATABASE_URL` + `AUTH_SECRET`. Verify `docker compose up -d` and `psql` connects on `54322`.
2. **Drizzle bootstrap.** Install `drizzle-orm`, `drizzle-kit`, `postgres`. Apply `000_one_shot_schema.sql` once into the local DB to seed, run `drizzle-kit pull`, hand-edit per Section "Schema deltas" (drop RLS, swap FK, drop trigger, add `users`/`accounts`/`verification_tokens`). Generate the first migration. Verify `drizzle-kit migrate` against an empty DB produces the expected schema.
3. **Auth.js wired up.** `next-auth@5`, `@auth/drizzle-adapter`, `bcryptjs` installed. New `auth.ts`, `[...nextauth]` route, `/api/signup` route. Login/signup pages rewritten. `SessionProvider` in root layout. Smoke test: signup → login → session visible.
4. **Backend cookie verify + same-origin rewrite.** `cookie-parser` installed on backend. `middleware/auth.ts` rewritten to decrypt the Auth.js cookie via `next-auth/jwt`'s `decode()`. Next.js rewrite added for `/api/backend/:path*`. `mikeApi.ts` rewritten to use the relative base URL with `credentials: "include"`. Smoke test: any authenticated GET succeeds end-to-end.
5. **Backend DB rewrite.** New `backend/src/lib/db.ts`. Rewrite call sites in topical chunks: `access.ts` → `documentVersions.ts` → `chatTools.ts` → each `routes/*.ts`. Type-check after each chunk.
6. **Frontend DB rewrite.** Convert the 16 call sites: auth ones to Auth.js (already done in step 3), DB ones to server actions backed by the shared Drizzle schema.
7. **Cleanup.** Uninstall `@supabase/supabase-js`, `@supabase/auth-helpers-nextjs`, `@supabase/auth-js` from both packages. Delete `frontend/src/lib/supabase.ts`, `supabase-server.ts`, `auth.ts`, `backend/src/lib/supabase.ts`. Mark `000_one_shot_schema.sql` deprecated with a header comment.
8. **Docs + memories.** Update `README.md` "Required external services" (Supabase → Postgres in Docker), add `docker compose up` to setup steps, document `AUTH_SECRET` generation. Update `.serena/memories/tech_stack.md` and `project_overview.md`.

**Env vars removed:** `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY`.
**Env vars added:** `DATABASE_URL`, `AUTH_SECRET`.

## Data flow

1. Browser submits credentials to Auth.js (`/api/auth/...`).
2. Auth.js Credentials provider verifies via Drizzle (lookup `users.email`, `bcrypt.compare`).
3. On success, Auth.js sets an httpOnly encrypted JWT cookie (`authjs.session-token`).
4. Browser calls `mikeApi.ts` → relative URL `/api/backend/...` → Next.js rewrites to Express. The Auth.js cookie is sent automatically (same-origin).
5. Express `requireAuth` middleware reads the cookie via `cookie-parser`, decrypts with `next-auth/jwt`'s `decode()` using `AUTH_SECRET`, sets `res.locals.userId = payload.sub`.
6. Route handlers call into `lib/access.ts` and other modules, which now use Drizzle against `DATABASE_URL`.
7. Postgres runs in Docker on `localhost:54322`.

## Error handling

- **Drizzle:** throws on DB errors; existing route handlers' `try/catch` and Express's error middleware handle the rest. The `if (error) throw` shape used with supabase-js disappears.
- **Auth.js:** failures in `authorize()` return `null` → standard Auth.js 401 response. The `/api/signup` route returns 4xx with explicit messages on duplicate email or validation failures.
- **Express JWT verify:** invalid/missing/expired token → 401 with the same `{ detail }` envelope used today, preserving frontend behavior.

## Testing

- Manual smoke test at the end of rollout: signup → login → logout → create a project → upload a doc → run an assistant chat → run a tabular review → run a workflow. All against the local stack with no Supabase env vars set.
- After each backend chunk in step 5, `tsc --noEmit` and a targeted manual run of the affected route(s).
- Drizzle migrations are verified to be idempotent: `drizzle-kit migrate` against an empty DB plus a re-run should produce no diffs.

## Risks & mitigations

- **JWT decode compatibility between Auth.js and Express.** Mitigation: use Auth.js's own `decode()` from `next-auth/jwt` directly on the backend (importing `next-auth/jwt` from a Node-only context is supported), so format details are not re-implemented. `next-auth/jwt` is a small entry point and does not require the rest of Auth.js to run on Express.
- **Cookie not arriving at Express in production.** The same-origin rewrite must be preserved by whatever fronts the prod frontend (e.g. Cloudflare with OpenNext, or a reverse proxy). If frontend and backend are deployed to different hostnames in production, switch to `SameSite=None; Secure` and explicit CORS with `Access-Control-Allow-Credentials`. Flagged here so the deployment topology decision is made deliberately rather than discovered.
- **Big-bang rewrite risk on the 60+ DB call sites.** Mitigation: chunked by file with type-check gates and individual commits; each chunk is independently revertable.
- **Existing production data on Supabase.** Out of scope for this design — flagged for a separate migration plan if/when needed. Local development is unblocked immediately.
