# Local development

How to set up and run Mike locally.

## Prerequisites

- Node 20+ and npm.
- Docker (for Postgres and MinIO). Docker Desktop or Colima both work.
- LibreOffice on the host (DOC/DOCX → PDF conversion via `libreoffice-convert`).
- (Optional) API keys for at least one LLM provider — Anthropic, Google, or OpenRouter. Not needed for first-run exploration: signup, projects, and document upload all work without one. Required for the assistant and generation features.

Object storage no longer requires an external account — `docker compose` brings up MinIO and auto-creates the `mike` bucket. See [ADR-0002](../adr/0002-minio-for-local-s3-storage.md).

## First-run setup

1. **Start Postgres and MinIO.**
   ```bash
   docker compose up -d
   ```
   Three services come up: `mike-postgres` (port `54322`), `mike-minio` (S3 API on `9000`, web console on `9001`), and a one-shot `mike-minio-init` sidecar that creates the `mike` bucket and exits 0. Verify:
   ```bash
   docker compose ps -a
   ```
   `mike-postgres` and `mike-minio` should be `healthy`; `mike-minio-init` should be `Exited (0)` (success).

   MinIO web console: <http://localhost:9001> (login `minioadmin` / `minioadmin`).

   On first Postgres boot, `db/init/01-extensions.sql` runs automatically and enables the `pgcrypto` extension. If you wipe the data volume (see "Reset local DB" below), it runs again on next start.

2. **Install backend deps and apply the schema.**
   ```bash
   cd backend
   npm install
   npm run db:migrate
   ```

3. **Install frontend deps.**
   ```bash
   cd ../frontend
   npm install --legacy-peer-deps
   ```
   The `--legacy-peer-deps` flag is currently required because of a peer-dep conflict between the pinned `next` version and `@opennextjs/cloudflare`. Tracked in `docs/deferred.md`; remove the flag once the underlying versions are aligned.

4. **Generate `AUTH_SECRET`.**
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
   Save the output; you will paste the same value into both env files.

5. **Create `backend/.env`** by copying `backend/.env.example`. The defaults work as-is for local development (Postgres + MinIO + bucket `mike`). You only need to fill in:
   - `AUTH_SECRET=<value from step 4>`
   - At least one LLM provider key (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, or `OPENROUTER_API_KEY`) if you want to use assistant / generation features. Skip if you're just exploring.

   The pre-populated `R2_*` block points at the local MinIO from step 1. To talk to a real R2 bucket instead, replace the values; the storage code is provider-agnostic (see [ADR-0002](../adr/0002-minio-for-local-s3-storage.md)).

6. **Create `frontend/.env.local`** by copying `frontend/.env.local.example`. Fill in:
   - `DATABASE_URL=postgresql://mike:mike@localhost:54322/mike`
   - `AUTH_SECRET=<same value as backend>` — must match exactly.
   - Leave `NEXT_PUBLIC_API_BASE_URL` empty (defaults to `/api/backend`, which routes through the Next.js rewrite).

7. **Run the dev servers** in two terminals:
   ```bash
   cd backend && npm run dev      # terminal 1, port 3001
   cd frontend && npm run dev     # terminal 2, port 3000
   ```

8. Visit <http://localhost:3000> and sign up.

## Everyday workflow

- **Backend** changes auto-reload via `tsx watch`. If TypeScript drifts, run `npx tsc --noEmit` from `backend/`.
- **Frontend** changes hot-reload most files. Changes to `next.config.ts` or any `NEXT_PUBLIC_*` env var require a dev-server restart.
- **Schema** changes follow [the schema-changes runbook](./schema-changes.md).
- **DB inspection:** any of:
  - `psql "$DATABASE_URL"`
  - `npm run db:studio --prefix backend` (Drizzle Studio web UI)
  - GUI clients (TablePlus, DBeaver) pointing at `localhost:54322`.

## Reset local DB

To wipe all local data and start from a clean DB:
```bash
docker compose down -v
docker compose up -d
cd backend && npm run db:migrate
```

## Build checks (run before pushing)

```bash
npm run build --prefix backend
npm run build --prefix frontend
npm run lint --prefix frontend
```

There is no automated test suite yet. See `docs/deferred.md` ("Operational" section) for the plan to add one.
