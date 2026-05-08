# ADR-0001: Replace Supabase with local Postgres + Auth.js + Drizzle

- **Status:** Accepted
- **Date:** 2026-05-08
- **Deciders:** Project owner

## Context

The original Mike codebase used Supabase for two coupled concerns:

1. **Postgres hosting** — schema in `backend/migrations/000_one_shot_schema.sql`, queries via `@supabase/supabase-js` (PostgREST behind the SDK).
2. **Authentication** — `@supabase/auth-js` for browser sessions, `@supabase/auth-helpers-nextjs` for the Next.js integration, Supabase Auth Admin API for server-side user listing.

Two pain points motivated the change:

- **No offline development.** Every code change required a network round-trip to Supabase. Schema changes had to go through the Supabase dashboard or CLI.
- **Vendor coupling for unrelated concerns.** Auth and DB hosting are independent decisions; bundling them through Supabase locked their lifecycles together.

The owner asked to make Mike runnable end-to-end against a local Docker Postgres, replacing Supabase entirely.

## Decision

Replace Supabase with three independent libraries, each chosen on its own merits:

- **Database:** Postgres 16 in a Docker container (`docker-compose.yml`) on host port `54322`.
- **ORM:** Drizzle (`drizzle-orm` + `drizzle-kit`) over the `postgres-js` driver. Single `backend/src/db/schema.ts` is the source of truth, mirrored to `frontend/src/lib/schema.ts` for shared use.
- **Auth:** Auth.js v5 (`next-auth@5`) with the `@auth/drizzle-adapter`. Credentials provider (email + password, bcrypt-hashed). JWT session strategy; the JWT lives in an httpOnly cookie (`authjs.session-token`).
- **Frontend ↔ Backend cookie bridge:** the Express backend reads the same cookie via `cookie-parser` + `next-auth/jwt`'s `decode()`. Same-origin between frontend and backend is achieved via a Next.js rewrite (`/api/backend/:path*` → `http://localhost:3001/:path*`).

## Consequences

**Easier:**

- Local development is fully offline. `docker compose up -d && npm run db:migrate` produces a working DB.
- Drizzle's TypeScript schema gives compile-time safety on column names, types, and FK constraints. Several silent supabase-js bugs would now type-error.
- Auth, storage, and DB are now independent decisions; we can swap any one without touching the others.
- One source of truth (`backend/src/db/schema.ts`) replaces the prior split between `000_one_shot_schema.sql` and ad-hoc Supabase migrations.

**Harder:**

- We own the auth flows. Signup and login were straightforward; password reset, email verification, and OAuth are now deferred items rather than free Supabase features.
- Schema changes require a Drizzle migration AND a copy to the frontend mirror. The `check-schema` npm script verifies they match; CI hookup is deferred.
- The migration touched ~184 backend `db.from(...)` call sites and ~9 frontend Supabase callers. Two plans (foundation + mechanical migration) over ~40 commits to land cleanly.

**New risks:**

- `AUTH_SECRET` mismatch between frontend and backend silently breaks every authenticated request (401). Documented in the troubleshooting runbook.
- Production deployment requires same-origin between frontend and backend, OR `SameSite=None; Secure` cookies plus CORS-with-credentials. Production salt/cookie-name handling is deferred.
- JWT session strategy means individual sessions cannot be revoked server-side until the token expires.

**Reversibility:**

- Choice of ORM (Drizzle) is reversible — small diff to swap to Kysely or postgres.js raw at a later date.
- Choice of auth library (Auth.js) is reversible but more work — the cookie shape and JWT decode path would all change.
- Schema-as-code in TypeScript is essentially a one-way door for the rest of the project; reverting to dashboard-managed schema would lose the type safety.

## Alternatives considered

- **Self-host Supabase locally (`supabase start`).** Keeps every code path identical (same SDK, same RLS) but pulls in ~7 containers (Postgres, GoTrue, PostgREST, Storage, Studio, Realtime, Kong). Heavier infrastructure for the same dev-experience outcome and doesn't address the vendor-coupling concern. Rejected.
- **Plain Postgres but keep Supabase Auth.** Postgres in Docker locally; auth still hits Supabase cloud. Rejected — still requires the network and the SDK lock-in for auth.
- **Lucia / Better Auth / hand-rolled JWT.** Lighter than Auth.js but require more wiring. Rejected — Auth.js v5 is the most popular Next.js auth library in 2026 with the largest documentation surface, and the wire-shape compatibility (cookie + JWT) is well-trodden.
- **Kysely / postgres.js raw / Prisma instead of Drizzle.** Drizzle's chainable API is the closest match to supabase-js's, minimizing the diff size of the migration. Rejected for the same reason — minimize translation effort while keeping type safety.

## References

- Spec: `docs/superpowers/specs/2026-05-08-local-postgres-design.md`
- Plan 1 (foundation): `docs/superpowers/plans/2026-05-08-local-postgres-foundation.md`
- Plan 2 (migration): `docs/superpowers/plans/2026-05-08-local-postgres-migration.md`
- Auth.js v5 docs: <https://authjs.dev/>
- Drizzle ORM docs: <https://orm.drizzle.team/>
