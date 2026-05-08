# Local Postgres Migration (Plan 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the Supabase → local-Postgres migration started in Plan 1 by mechanically rewriting every remaining `db.from(...)`-style supabase-js call site (backend + frontend) to Drizzle ORM, then uninstall the Supabase packages and delete the dead Supabase wrappers.

**Architecture:** Same architecture established in Plan 1 (Postgres in Docker on `54322`, Auth.js v5 cookie, Drizzle schema in `backend/src/db/schema.ts` re-exported by `frontend/src/lib/schema.ts`, cookie verified by Express via `next-auth/jwt`'s `decode()`). Plan 2 makes no architectural changes — it applies the same translation pattern used in `routes/user.ts` (Plan 1 vertical slice) to the rest of the code.

**Tech Stack:** Same as Plan 1. No new dependencies introduced.

**Spec:** `docs/superpowers/specs/2026-05-08-local-postgres-design.md`
**Plan 1:** `docs/superpowers/plans/2026-05-08-local-postgres-foundation.md` (must be complete before starting Plan 2)

---

## Translation Reference (used by every backend file task)

Every backend file currently does `const db = createServerSupabase()` (or imports a shared one) and uses supabase-js's PostgREST-style chainable API. The mechanical translation per call site:

| supabase-js                                               | Drizzle                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------- |
| `db.from("t").select("*").eq("col", v).single()`          | `(await db.select().from(t).where(eq(t.col, v)).limit(1))[0]`          |
| `db.from("t").select("col1, col2").eq("a", v)`            | `await db.select({ col1: t.col1, col2: t.col2 }).from(t).where(eq(t.a, v))` |
| `db.from("t").insert({...}).select().single()`            | `(await db.insert(t).values({...}).returning())[0]`                    |
| `db.from("t").upsert({...}, { onConflict: "x" })`         | `await db.insert(t).values({...}).onConflictDoUpdate({ target: t.x, set: {...} })` or `onConflictDoNothing` |
| `db.from("t").update({...}).eq("id", id).select().single()` | `(await db.update(t).set({...}).where(eq(t.id, id)).returning())[0]`   |
| `db.from("t").delete().eq("id", id)`                      | `await db.delete(t).where(eq(t.id, id))`                               |
| `db.from("t").select("*").in("id", ids)`                  | `await db.select().from(t).where(inArray(t.id, ids))`                  |
| `db.from("t").select("*").or("a.eq.x,b.eq.y")`            | `await db.select().from(t).where(or(eq(t.a, "x"), eq(t.b, "y")))`      |
| `db.from("t").select("*, child:children(*)")`             | Drizzle has no PostgREST-style nested select. Either join explicitly with `db.select(...).from(t).leftJoin(children, eq(...))` and reshape, or do two queries and merge. |
| `db.rpc("fn_name", { ... })`                              | Drizzle has no equivalent for RPC. Use raw SQL: `db.execute(sql\`select fn_name(${arg})\`)`. |

**Imports** (append as needed at the top of each migrated file):
```ts
import { db } from "@/db/client";   // or "../db/client" depending on file depth
import { /* tables you use */ } from "@/db/schema";
import { eq, and, or, inArray, ne, gt, lt, gte, lte, isNull, isNotNull, desc, asc, sql } from "drizzle-orm";
```

The path alias `@/*` → `./src/*` works in backend per `tsconfig.json`. Use `@/db/client` and `@/db/schema` consistently.

**Error handling:** supabase-js returns `{ data, error }`; Drizzle throws on error. Replace `if (error) return void res.status(500).json({ detail: error.message })` patterns with `try { ... } catch (err) { res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" }) }`. Express 4 doesn't auto-catch async errors — try/catch is required.

> **Pre-prod note (deferred):** the 500 response forwards `err.message` verbatim, which can leak Postgres column/constraint names. This is acceptable for migration parity (mirrors today's Supabase behavior). A separate hardening pass (Plan 3 or pre-prod task) replaces these with generic messages + server-side logging.

**Column-name mapping:** Drizzle uses camelCase JS property names with snake_case DB columns. e.g. `userProfiles.userId` (JS) → `user_id` (DB). Read `backend/src/db/schema.ts` for the exact JS prop names of each table. Common gotchas:
- `projects.userId` (text — already not a uuid in the legacy schema)
- `userProfiles.messageCreditsUsed`, `creditsResetDate`, `tabularModel`, `claudeApiKey`, `geminiApiKey`
- `documents.documentVersionId`, `originalFilename`
- `tabularReviews.columnsConfig` (jsonb), `sharedWith` (jsonb)

**Wire-shape preservation:** every endpoint must return the same JSON keys with the same casing as today (snake_case). Don't switch to camelCase. The frontend's `mikeApi.ts` and components consume the existing keys. Map Drizzle's camelCase reads back to snake_case keys explicitly in the response object (same pattern used in `routes/user.ts` GET /me).

---

## File Structure

**Modified (backend):**
- `backend/src/lib/access.ts` — 3 supabase calls
- `backend/src/lib/userSettings.ts` — 2 supabase calls
- `backend/src/lib/documentVersions.ts` — 4 supabase calls
- `backend/src/lib/chatTools.ts` — 20 supabase calls (largest lib file)
- `backend/src/routes/chat.ts` — 16 supabase calls
- `backend/src/routes/projectChat.ts` — 5 supabase calls
- `backend/src/routes/downloads.ts` — 2 supabase calls
- `backend/src/routes/projects.ts` — 35 supabase calls + 1 `auth.admin.listUsers`
- `backend/src/routes/documents.ts` — 30 supabase calls
- `backend/src/routes/workflows.ts` — 18 supabase calls + 1 `auth.admin.listUsers`
- `backend/src/routes/tabular.ts` — 49 supabase calls + 1 `auth.admin.listUsers`

**Modified (frontend):**
- `frontend/src/lib/auth.ts` — 1 supabase usage
- `frontend/src/app/hooks/useFetchSingleDoc.ts`, `useFetchDocxBytes.ts`, `useDocumentVersions.ts` — `supabase.auth.getSession()` for Bearer token (now obsolete; switch to `credentials: "include"`)
- `frontend/src/app/components/shared/DocPanel.tsx`, `DocxView.tsx` — same pattern
- `frontend/src/app/components/assistant/EditCard.tsx`, `AssistantMessage.tsx` — same pattern

**Deleted (frontend):**
- `frontend/src/lib/supabase.ts`
- `frontend/src/lib/supabase-server.ts`
- `frontend/src/lib/auth.ts` (replaced by Auth.js's `auth()`)

**Deleted (backend):**
- `backend/src/lib/supabase.ts`

**Modified (top-level):**
- `backend/package.json`, `frontend/package.json` — uninstall `@supabase/*`
- `README.md` — replace Supabase setup with Postgres-Docker + Auth.js
- `backend/migrations/000_one_shot_schema.sql` — add deprecated header
- `.serena/memories/*.md` — update Plan-2-complete status

---

## Task 1: Replace Supabase Auth Admin (`auth.admin.listUsers`) in 3 routes

**Files:**
- Modify: `backend/src/routes/workflows.ts:117` (one call inside a handler)
- Modify: `backend/src/routes/projects.ts:172` (one call inside a handler)
- Modify: `backend/src/routes/tabular.ts:368` (one call inside a handler)

Each of these calls fetches all auth users (with email + id) so the handler can resolve emails to user IDs (for sharing/collaboration features). With Auth.js, the auth identity now lives in our `public.users` table — replace with a Drizzle SELECT.

- [ ] **Step 1: Read each existing call site**

```bash
grep -nB3 -A20 "auth\.admin\.listUsers" backend/src/routes/workflows.ts backend/src/routes/projects.ts backend/src/routes/tabular.ts
```

For each handler, capture:
- What it does with the resulting list (lookup by email? bulk fetch?).
- What fields it reads from each user (typically `email`, `id`).

- [ ] **Step 2: Pick a replacement helper or inline pattern**

Each call boils down to "get all users with their id + email, build a lookup". Add a small helper to avoid duplication. Create `backend/src/lib/users.ts`:

```ts
import { db } from "@/db/client";
import { users } from "@/db/schema";

/**
 * Returns every user (id + email + name). Used by sharing/collaboration features
 * that need to resolve emails to user IDs. Matches the previous shape from
 * Supabase's auth.admin.listUsers().
 */
export async function listAllUsers(): Promise<{ id: string; email: string; name: string | null }[]> {
  return db.select({ id: users.id, email: users.email, name: users.name }).from(users);
}

/**
 * Convenience: returns a Map<email-lowercased, userId> built from listAllUsers.
 * Most callers need this exact shape.
 */
export async function emailToUserIdMap(): Promise<Map<string, string>> {
  const all = await listAllUsers();
  const map = new Map<string, string>();
  for (const u of all) {
    if (u.email) map.set(u.email.toLowerCase(), u.id);
  }
  return map;
}
```

- [ ] **Step 3: Rewrite each call site to use the helper**

In each of the 3 routes, replace the `auth.admin.listUsers` block:

Before:
```ts
const { data: usersData } = await db.auth.admin.listUsers({ perPage: 1000 });
const userMap = new Map<string, string>();
for (const u of usersData?.users ?? []) {
  if (u.email) userMap.set(u.email.toLowerCase(), u.id);
}
```

After:
```ts
import { emailToUserIdMap } from "@/lib/users";
// …
const userMap = await emailToUserIdMap();
```

If a call doesn't fit the email-to-id pattern (e.g., reads OAuth provider info), fall back to using `listAllUsers` and adapting inline.

- [ ] **Step 4: Type-check**

```bash
cd backend && npx tsc --noEmit
```

The backend will still have errors elsewhere (other Plan 2 tasks). Confirm no NEW errors introduced specifically by these 3 file edits — diff the error list against the baseline before your edits.

- [ ] **Step 5: Commit**

```bash
git add backend/src/lib/users.ts backend/src/routes/workflows.ts backend/src/routes/projects.ts backend/src/routes/tabular.ts
git commit -m "feat(backend): replace Supabase auth.admin.listUsers with Drizzle helper"
```

---

## Task 2: Backend lib files (access.ts, userSettings.ts, documentVersions.ts, chatTools.ts)

**Files:**
- Modify: `backend/src/lib/access.ts` (3 calls)
- Modify: `backend/src/lib/userSettings.ts` (2 calls)
- Modify: `backend/src/lib/documentVersions.ts` (4 calls)
- Modify: `backend/src/lib/chatTools.ts` (20 calls)

These are the shared library files used by routes. Migrate them first so routes that depend on them keep compiling once we touch the routes in Tasks 3–7.

For each file:

- [ ] **Step 1: Read the file**

Use `Read` on the whole file to understand the existing functions and their signatures. Note every supabase call.

- [ ] **Step 2: Rewrite using the translation reference**

- Replace `import { createServerSupabase } from "./supabase"` (or similar) with `import { db } from "./db/client"` (path adjusted for `lib/` depth — it's `"../db/client"`).
- Replace `import` of any Supabase types with the corresponding Drizzle types (most lib files don't import explicit Supabase types — they just use the chain return types).
- Apply the translation table to every `.from(...)` and `.rpc(...)` call.
- Wrap async handlers in try/catch where the calling route expects errors to bubble through.
- Preserve every function's public signature (name + arg list + return type).

- [ ] **Step 3: Type-check**

```bash
cd backend && npx tsc --noEmit
```

After this task, `lib/*` files type-check. Routes still don't (they import the lib but use the old supabase pattern). That's expected; routes are migrated in Tasks 3–7.

- [ ] **Step 4: Commit**

```bash
git add backend/src/lib/access.ts backend/src/lib/userSettings.ts backend/src/lib/documentVersions.ts backend/src/lib/chatTools.ts
git commit -m "feat(backend): migrate lib/* to Drizzle (access, userSettings, documentVersions, chatTools)"
```

---

## Task 3: Smaller backend routes (chat.ts, projectChat.ts, downloads.ts)

**Files:**
- Modify: `backend/src/routes/chat.ts` (16 calls)
- Modify: `backend/src/routes/projectChat.ts` (5 calls)
- Modify: `backend/src/routes/downloads.ts` (2 calls)

For each file:

- [ ] **Step 1: Read the file** to capture endpoint paths, request shapes, and response shapes (snake_case keys must be preserved).

- [ ] **Step 2: Apply the translation reference.** The pattern is mechanical given Plan 1's `routes/user.ts` as a reference.

- [ ] **Step 3: Type-check** (`cd backend && npx tsc --noEmit`).

- [ ] **Step 4: Manual smoke test** (only after both servers are runnable, which requires the lib files from Task 2 to be migrated):
  - Start backend + frontend, log in via the browser.
  - For at least one endpoint per file, hit it through `mikeApi.ts` (or directly via `/api/backend/<path>` from DevTools console with `credentials: "include"`).
  - Confirm 200 + correct shape.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/chat.ts backend/src/routes/projectChat.ts backend/src/routes/downloads.ts
git commit -m "feat(backend): migrate chat/projectChat/downloads routes to Drizzle"
```

---

## Task 4: routes/projects.ts (35 supabase calls)

**File:** `backend/src/routes/projects.ts`

This is one of the larger files. Migrate in one task — the pattern is uniform.

- [ ] **Step 1: Read the entire file.**

- [ ] **Step 2: Rewrite using the translation reference.**

Pay particular attention to:
- The `auth.admin.listUsers` call at line 172 — already replaced in Task 1, but verify the change is intact.
- Any `db.from("projects").select("*, owners:user_profiles(...)")` PostgREST-style nested selects → rewrite with explicit `leftJoin` or two queries.
- The `shared_with` jsonb column — the read shape is `Array<{ email, allow_edit }>` per the schema; preserve this.

- [ ] **Step 3: Type-check + manual smoke test:** projects list, project detail, share/unshare flows.

- [ ] **Step 4: Commit**

```bash
git add backend/src/routes/projects.ts
git commit -m "feat(backend): migrate projects route to Drizzle"
```

---

## Task 5: routes/documents.ts + workflows.ts (30 + 18 calls)

**Files:**
- Modify: `backend/src/routes/documents.ts` (30 calls)
- Modify: `backend/src/routes/workflows.ts` (18 calls + the auth.admin replacement done in Task 1)

For each file:

- [ ] **Step 1: Read the file.**

- [ ] **Step 2: Rewrite per the translation reference.** Document operations include uploads (multer), version inserts, soft deletes — preserve all that logic; only the data layer changes.

- [ ] **Step 3: Type-check + manual smoke test:** upload a doc, list docs in a project, run a workflow.

- [ ] **Step 4: Commit**

```bash
git add backend/src/routes/documents.ts backend/src/routes/workflows.ts
git commit -m "feat(backend): migrate documents and workflows routes to Drizzle"
```

---

## Task 6: routes/tabular.ts (49 supabase calls — largest file)

**File:** `backend/src/routes/tabular.ts`

The biggest file. Tabular reviews touch reviews, columns, cells, and chats — all in this one file.

- [ ] **Step 1: Read the entire file.**

- [ ] **Step 2: Rewrite per the translation reference.** Watch for:
  - `columns_config jsonb` reads/writes — keep as plain JS (Drizzle returns the parsed object directly).
  - Nested fetches across `tabular_reviews → tabular_review_chats → tabular_review_chat_messages → tabular_cells` — rewrite as separate queries or explicit joins.
  - The `auth.admin.listUsers` site at line 368 is already replaced in Task 1.

- [ ] **Step 3: Type-check.**

- [ ] **Step 4: Manual smoke test:** create a tabular review, add a column, run a cell, view the result.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/tabular.ts
git commit -m "feat(backend): migrate tabular route to Drizzle"
```

After this task, `cd backend && npx tsc --noEmit` should be 100% clean and every backend route runs against local Postgres.

---

## Task 7: Frontend supabase callers (~9 files)

**Files (modify):**
- `frontend/src/lib/auth.ts` — 1 use of `supabase.auth.getUser`. Replace with Auth.js `auth()` from `@/auth` (server side).
- `frontend/src/app/hooks/useFetchSingleDoc.ts`, `useFetchDocxBytes.ts`, `useDocumentVersions.ts` — drop `supabase.auth.getSession()` (no longer needed; cookie travels with `credentials: "include"`).
- `frontend/src/app/components/shared/DocPanel.tsx`, `DocxView.tsx` — same pattern.
- `frontend/src/app/components/assistant/EditCard.tsx`, `AssistantMessage.tsx` — same pattern.

**Files (delete):**
- `frontend/src/lib/supabase.ts`
- `frontend/src/lib/supabase-server.ts`
- `frontend/src/lib/auth.ts` (after the migration described below — remove `getUserFromRequest` and rely on `auth()` from `@/auth` instead).

For each file in the modify list:

- [ ] **Step 1: Read the file** to find every Supabase call site.

- [ ] **Step 2: For `supabase.auth.getSession()` + Bearer-token patterns**, rewrite to use `credentials: "include"` (the cookie auto-travels through the Next.js rewrite). Pattern:

Before:
```ts
import { supabase } from "@/lib/supabase";
// …
const { data: { session } } = await supabase.auth.getSession();
const headers = session?.access_token
  ? { Authorization: `Bearer ${session.access_token}` }
  : {};
const res = await fetch(`/api/backend/...`, { headers });
```

After:
```ts
const res = await fetch(`/api/backend/...`, { credentials: "include" });
```

If the call uses an absolute URL like `${API_BASE}/...`, switch to the relative `/api/backend/...` form (consistent with `mikeApi.ts`'s default). If it has a hard-coded absolute URL, replace with relative.

- [ ] **Step 3: For server-side `supabase.auth.getUser`** (if any), import `auth` from `@/auth` and use `await auth()` to get the session.

- [ ] **Step 4: Verify `frontend/src/lib/auth.ts` no longer has callers**, then delete it. Confirm `grep -rn "from \"@/lib/auth\"\\|from \"../lib/auth\"" frontend/src` returns nothing before deleting.

- [ ] **Step 5: Delete the dead Supabase wrappers:**
```bash
rm frontend/src/lib/supabase.ts frontend/src/lib/supabase-server.ts frontend/src/lib/auth.ts
```

- [ ] **Step 6: Type-check:** `cd frontend && npx tsc --noEmit`. Should be clean.

- [ ] **Step 7: Manual smoke test:** open `/assistant`, `/projects`, click around — confirm no 401s in the network tab and pages load with their data.

- [ ] **Step 8: Commit**

```bash
git add frontend/src/lib/ frontend/src/app/hooks/ frontend/src/app/components/
git commit -m "feat(frontend): drop Supabase auth.getSession in callers; remove dead lib/supabase.ts"
```

---

## Task 8: Cleanup — uninstall Supabase packages, README, memories, deprecation header

**Files:**
- Modify: `backend/package.json`, `backend/package-lock.json`
- Modify: `frontend/package.json`, `frontend/package-lock.json`
- Modify: `README.md`
- Modify: `backend/migrations/000_one_shot_schema.sql` (add deprecated header)
- Modify: `.serena/memories/tech_stack.md`, `.serena/memories/project_overview.md`
- Delete: `backend/src/lib/supabase.ts`

- [ ] **Step 1: Confirm no remaining Supabase imports**

```bash
grep -rEn "@supabase/" /Users/energy/W/legal/mike --include="*.ts" --include="*.tsx" | grep -v node_modules | grep -v package-lock || echo "OK: no @supabase/* imports remaining"
```

If any imports remain, address them before continuing. Also:
```bash
grep -rEn "supabase-js|supabase\\.from|createClient.*supabase" backend/src frontend/src 2>/dev/null || echo "OK"
```

- [ ] **Step 2: Delete `backend/src/lib/supabase.ts`**

```bash
rm backend/src/lib/supabase.ts
cd backend && npx tsc --noEmit
```

Type-check must be clean. If anything still imports from `lib/supabase`, it was missed in Tasks 1–6 — go fix it before proceeding.

- [ ] **Step 3: Uninstall Supabase packages**

```bash
cd backend && npm uninstall @supabase/supabase-js
cd ../frontend && npm uninstall @supabase/supabase-js @supabase/auth-helpers-nextjs @supabase/auth-js
```

Run the type checks again on both packages — should still be clean.

- [ ] **Step 4: Add deprecated header to legacy SQL**

Edit `backend/migrations/000_one_shot_schema.sql` to add at the very top:
```sql
-- DEPRECATED — KEPT FOR HISTORICAL REFERENCE ONLY.
-- The active schema is now managed by Drizzle migrations under `backend/drizzle/`.
-- Do not apply this file to a fresh database. See:
--   docs/superpowers/specs/2026-05-08-local-postgres-design.md
--   docs/superpowers/plans/2026-05-08-local-postgres-foundation.md
--   docs/superpowers/plans/2026-05-08-local-postgres-migration.md (this plan)
--
-- Original Supabase one-shot schema follows.
```

- [ ] **Step 5: Update `README.md`**

Read the current README first. Then in the "Required services" / "Setup" section, replace any Supabase-specific instructions with:

```md
## Required services

- **Postgres 16** (run via `docker compose up -d` — exposes `localhost:54322`).
- **S3-compatible object storage** (e.g. Cloudflare R2).
- **At least one LLM provider key** (Anthropic, Google GenAI, OpenRouter).
- **LibreOffice** binary on the host for DOC/DOCX → PDF conversion.

## Setup

1. `docker compose up -d` — starts Postgres on `54322`.
2. `cd backend && npm install && npm run db:migrate` — runs the Drizzle migrations.
3. Create `backend/.env` and `frontend/.env.local`. Both need the same `AUTH_SECRET` and `DATABASE_URL`. Generate the secret with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
4. `cd backend && npm run dev` (terminal 1) and `cd frontend && npm run dev` (terminal 2).
5. Visit `http://localhost:3000`.
```

Adapt to whatever the existing README structure looks like — preserve sections like "Project layout", "Contributing", etc.

- [ ] **Step 6: Update Serena memories**

Edit `.serena/memories/project_overview.md`:
- Repo layout: replace "Supabase access" with "Drizzle DB access" in the backend description.

Edit `.serena/memories/tech_stack.md`:
- Update the "Migration status" section to:
```md
## Migration status (2026-MM-DD)
- **Plan 1 + Plan 2 complete:** the codebase no longer depends on Supabase. Postgres + Auth.js + Drizzle is the only data/auth path. `@supabase/*` packages are uninstalled. Legacy `backend/migrations/000_one_shot_schema.sql` is deprecated; Drizzle migrations under `backend/drizzle/` are authoritative.
```

(Replace `2026-MM-DD` with the actual completion date.)

- [ ] **Step 7: Final manual smoke test**

The full happy path:
1. `docker compose down -v && docker compose up -d` — verify a fresh DB works.
2. `cd backend && npm run db:migrate` — apply migrations against the fresh DB.
3. Both dev servers up.
4. Browser: signup → create a project → upload a doc → run an assistant chat → make an edit → run a tabular review → run a workflow.
5. Sign out, sign back in, confirm everything still loads.

If anything fails, the migration of that feature's route(s) needs revisiting. Don't ship Plan 2 with broken features.

- [ ] **Step 8: Commit**

```bash
git add backend/package.json backend/package-lock.json frontend/package.json frontend/package-lock.json README.md backend/migrations/000_one_shot_schema.sql .serena/memories/
git rm backend/src/lib/supabase.ts
git commit -m "chore: uninstall Supabase, deprecate legacy schema, update docs (Plan 2 complete)"
```

---

## Self-Review

After every task is done, run a final cross-cutting check:

1. **No `@supabase/*` imports anywhere:**
```bash
grep -rEn "@supabase/" /Users/energy/W/legal/mike --include="*.ts" --include="*.tsx" | grep -v node_modules | grep -v package-lock
```
Output should be empty.

2. **No `supabase.from(...)` or `createServerSupabase`:**
```bash
grep -rEn "supabase\.(from|rpc|auth|storage)|createServerSupabase" backend/src frontend/src
```
Output should be empty.

3. **Backend + frontend type-check:**
```bash
cd backend && npx tsc --noEmit && cd ../frontend && npx tsc --noEmit
```

4. **Drizzle schema still single source of truth:** `backend/src/db/schema.ts` and `frontend/src/lib/schema.ts` are byte-identical (the `check-schema` npm script enforces this).

5. **Fresh-DB reproducibility:** `docker compose down -v && docker compose up -d && cd backend && npm run db:migrate` produces a working DB.

If any of those fail, fix before merging.

---

## Out of Scope (deferred to a separate hardening plan)

These were flagged during Plan 1 but are not part of the mechanical migration:

- **Generic 500 error responses.** The 500 fallback in every Drizzle-migrated handler currently passes `err.message` to the client, which can leak Postgres column/constraint names. Replace with a generic `"Internal server error"` + server-side log before any non-dev environment.
- **DELETE /user/account should clear the session cookie.** Currently the JWT cookie remains valid until expiry after the user is deleted; the next request will pass `requireAuth` but find no `users` row.
- **Production cookie name handling.** `backend/src/middleware/auth.ts` hardcodes the salt to `authjs.session-token` (the dev cookie name). Production HTTPS uses `__Secure-authjs.session-token` and will fail to decode without a salt update.
- **Drift guard between `backend/src/db/schema.ts` and `frontend/src/lib/schema.ts`.** The `check-schema` npm script does the diff but isn't wired into CI yet. Consider running it as a pre-commit hook or CI step.
- **Cross-package import cleanup.** The current setup keeps the schema duplicated. A future pass could turn the schema into a shared package (`packages/db-schema/`) and import it from both apps.
