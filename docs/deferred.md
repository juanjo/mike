# Deferred items

Known follow-ups and tech debt that are explicitly out of scope for current work. Move items out of this file (delete the line in a commit that explains what fixed it) when they're addressed. Add to it when planning surfaces something you're consciously not doing now.

## Pre-prod hardening

These must be addressed before deploying to a non-dev environment.

- **Generic 500 error responses.** Backend route handlers currently send `err.message` to the client on errors. Postgres/Drizzle messages can include column and constraint names. Replace with a generic `"Internal server error"` body and log the real error server-side.
- **`DELETE /user/account` cookie clear.** The JWT cookie remains valid until expiry after the user is deleted. The next request from the same browser passes `requireAuth` but finds no `users` row. The delete handler should also clear the session cookie.
- **Production cookie name / salt handling.** `backend/src/middleware/auth.ts` hardcodes the salt to `authjs.session-token` (the dev cookie name). Production HTTPS uses `__Secure-authjs.session-token`; decoding will fail without a salt update. The hardcoded line carries an inline comment pointing to this item.
- **Same-origin in production.** Frontend and backend MUST share an origin in prod (reverse proxy or single deployment) so the cookie is sent. If they're separated, switch to `SameSite=None; Secure` cookies plus CORS-with-credentials.

## Code quality / consistency

- **Pin MinIO image tags.** `docker-compose.yml` uses `minio/minio:latest` and `minio/mc:latest`. MinIO has had breaking releases (e.g. data-volume reformat in 2022-10). Pin both to a dated `RELEASE.YYYY-MM-DDTHH-MM-SSZ` tag and bump deliberately.
- **Rename `R2_*` env vars to `S3_*`.** The vars now drive any S3-compatible provider (MinIO locally, R2 in prod, AWS S3 / DO Spaces possible). The `R2_` prefix is misleading. Defer until an actual provider swap is on the table — touches `backend/src/lib/storage.ts`, three env files, the README, ADR-0002, and any deployment configs. See ADR-0002.
- **Frontend lint baseline is broken.** `npm run lint --prefix frontend` reports 38 errors / 69 warnings, none introduced by current work. Categories: `react-hooks/set-state-in-effect` (15, real architectural concerns), `no-explicit-any` (13), `no-unused-vars` (55), `exhaustive-deps` (11), and minor others. The `set-state-in-effect` ones in particular are pre-existing patterns that need testing per file before "fixing."
- **Frontend Next.js peer-dep conflict.** `frontend/package.json` pins `next@16.0.3` but `@opennextjs/cloudflare@1.18.0` requires `next ~16.0.11+`. `npm install` only succeeds with `--legacy-peer-deps`. Bump Next.js to ~16.0.11 (or pin opennextjs to a compatible version) and remove the flag dependency.
- **Mapper extraction.** `chatToWire`, `docToWire`, etc. are duplicated across `routes/projects.ts`, `routes/chat.ts`, and `routes/tabular.ts`. Extract to `backend/src/lib/wireMappers.ts`.
- **Schema as a shared package.** `frontend/src/lib/schema.ts` is currently a file copy of `backend/src/db/schema.ts`. The `check-schema` npm script verifies they match. A shared workspace package would eliminate the duplication.
- **CI hookup of `check-schema`.** The script exists and passes locally; it isn't wired into any CI pipeline yet.
- **`document_versions.document_id` FK.** Present in `backend/drizzle/0000_initial.sql` (manually appended) but not in the Drizzle TS schema due to a circular initializer error. The FK is enforced at the DB level; the omission is type-only. Future Drizzle versions may resolve this.
- **`hidden_workflows.workflow_id` is `text`, not `uuid`.** Pre-existing legacy schema inconsistency, preserved during migration. Worth fixing with a separate migration if convenient.
- **`schema.accounts as any` in `frontend/src/auth.ts`.** Type-cast workaround for the Auth.js DrizzleAdapter expecting snake_case JS prop names. Dormant today (Credentials-only, no OAuth writes to `accounts`). Address before adding OAuth providers.
- **`buildTabularContext` is dead code.** Defined in `backend/src/routes/tabular.ts` but not called (latent since pre-migration). Either delete or wire it into the chat flow.

## Authentication features

- **Email verification.** Users sign up without confirming their email. The Auth.js `verification_tokens` table is in place; flows are not.
- **Password reset.** No "forgot password" flow.
- **OAuth providers.** Auth.js is set up for Credentials only.
- **Rate limiting.** No throttling on signup, login, or password-check.
- **Session revocation.** JWT strategy means individual sessions cannot be revoked server-side. Switch to DB sessions if revocation becomes a requirement.

## Operational

- **Automated tests.** No Jest/Vitest/Playwright. `tsc --noEmit` and manual smoke tests are the only gates today. Target: a Vitest integration suite that exercises the auth flow plus one endpoint per resource.
- **Backup strategy for production Postgres.** Not addressed in this stack.
- **Observability.** No logging/metrics/error-tracking integration.

## Known limitations (informational)

- **Stale-session UX after account delete.** Same-tab session cookie remains valid until expiry after `DELETE /user/account` succeeds. Routes that follow may return 404/500 because the user row is gone.
- **`NEXT_PUBLIC_*` vars are baked at startup.** Editing them requires a frontend dev-server restart. Hot reload will not pick them up.
