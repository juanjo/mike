# Architecture

## Stack

- **Frontend:** Next.js 16 (App Router), React 19, Tailwind v4. Auth.js v5 (`next-auth@5`) provides Credentials login; the session is a JWT inside an httpOnly cookie (`authjs.session-token`).
- **Backend:** Express 4, TypeScript, `tsx watch` in dev. Drizzle ORM (`drizzle-orm` over `postgres-js`).
- **Database:** Postgres 16 (Docker, host port `54322`).
- **Storage:** S3-compatible. MinIO via Docker locally; Cloudflare R2 in production. Same `backend/src/lib/storage.ts` code path in both — see [ADR-0002](../adr/0002-minio-for-local-s3-storage.md).
- **LLMs:** Anthropic, Google GenAI, OpenRouter.

## Authenticated request flow

```
Browser
  │
  │ fetch("/api/backend/<path>", { credentials: "include" })
  ▼
Next.js (port 3000)
  │
  │ rewrite: /api/backend/:path*  →  http://localhost:3001/:path*
  ▼
Express (port 3001)
  │
  │ cookie-parser reads `authjs.session-token`
  │ requireAuth middleware: next-auth/jwt decode (shared AUTH_SECRET)
  │ res.locals.userId = payload.sub
  ▼
route handler
  │
  │ Drizzle query
  ▼
Postgres
```

The cookie travels because the browser sees frontend and backend as **same-origin** (both `localhost:3000` from its perspective). The Next.js rewrite is the proxy.

In production, frontend and backend MUST share an origin (reverse proxy or single deployment). If they don't, switch to `SameSite=None; Secure` cookies plus `Access-Control-Allow-Credentials` CORS — see `docs/deferred.md`.

## Where things live

### Backend (`backend/src/`)

| Path | Responsibility |
|------|----------------|
| `index.ts` | Express bootstrap — wires `cors`, `cookie-parser`, route mounts |
| `middleware/auth.ts` | Auth.js cookie verification (`next-auth/jwt` decode) |
| `db/client.ts` | Drizzle client singleton (postgres-js driver) |
| `db/schema.ts` | **Single source of truth for the DB schema** |
| `routes/<resource>.ts` | One Express router per resource (projects, chat, documents, workflows, tabular, user, downloads, projectChat) |
| `lib/access.ts` | Authorization helpers (project / doc / review access checks) |
| `lib/users.ts` | User-listing helper (replaces Supabase `auth.admin.listUsers`) |
| `lib/storage.ts` | S3-compatible client + key/path helpers + signed-URL generation |
| `lib/chatTools.ts` | Assistant tool implementations |
| `lib/documentVersions.ts` | DOCX/PDF version lifecycle |
| `lib/llm/` | LLM provider dispatcher (Anthropic, Gemini) |
| `drizzle/` | Generated SQL migrations + meta |
| `migrations/000_one_shot_schema.sql` | **Deprecated** historical Supabase schema |

### Frontend (`frontend/src/`)

| Path | Responsibility |
|------|----------------|
| `auth.ts` | Auth.js v5 config (Credentials provider + DrizzleAdapter, JWT strategy) |
| `auth-handlers.ts` | Re-exports `GET, POST` from `@/auth` |
| `app/api/auth/[...nextauth]/route.ts` | Auth.js HTTP handler |
| `app/api/signup/route.ts` | Email/password signup endpoint |
| `app/lib/mikeApi.ts` | Frontend HTTP client (relative `/api/backend` URL + `credentials: "include"`) |
| `lib/db.ts` | Server-only Drizzle client (used by signup, Auth.js) |
| `lib/schema.ts` | Mirror of `backend/src/db/schema.ts` |
| `lib/auth.ts` | Thin Auth.js helper (delegates to `auth()` from `@/auth`) |
| `components/auth-providers.tsx` | Wraps `<SessionProvider>` + `<AuthProvider>` |
| `contexts/AuthContext.tsx` | Domain auth context layered on `useSession()` |
| `contexts/UserProfileContext.tsx` | User-profile state, calls backend `GET`/`PATCH /user/me` |

## Wire-shape contract

Backend route handlers return **snake_case** keys (preserved from the Supabase era). Drizzle returns camelCase JS properties; routes use explicit mapper helpers (`projectToWire`, `docToWire`, `chatToWire`, `tabularReviewToWire`, etc.) to translate before sending.

**Don't introduce camelCase responses without coordinating frontend changes.** Components and `mikeApi.ts` types expect snake_case.

## Auth model

- `users` (our table; replaces Supabase's `auth.users`) holds id, email, password hash, name.
- `accounts` and `verification_tokens` exist for the Auth.js adapter contract; unused today (Credentials-only, no OAuth, no email verification yet).
- `user_profiles` references `users(id)` with `ON DELETE CASCADE`.
- Sessions are JWTs (no `sessions` table). The JWT is encrypted (JWE) and stored as an httpOnly cookie. `AUTH_SECRET` is the shared symmetric key.
- `requireAuth` decodes the cookie via `next-auth/jwt`'s `decode()` and sets `res.locals.userId = payload.sub`.

## Production posture (deferred)

Several items in `docs/deferred.md` must be addressed before deploying to a non-dev environment — most importantly, the production cookie-name salt handling, the same-origin requirement (or CORS alternative), and generic 500 error responses.
