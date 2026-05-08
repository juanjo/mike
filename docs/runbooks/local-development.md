# Local development

How to set up and run Mike locally.

## Prerequisites

- Node 20+ and npm.
- Docker (for Postgres). Docker Desktop or Colima both work.
- LibreOffice on the host (DOC/DOCX → PDF conversion via `libreoffice-convert`).
- API keys for at least one LLM provider (Anthropic, Google, or OpenRouter).
- An S3-compatible object-storage account (e.g. Cloudflare R2).

## First-run setup

1. **Start Postgres.**
   ```bash
   docker compose up -d
   ```
   Container `mike-postgres` listens on host port `54322`. Verify health:
   ```bash
   docker compose ps postgres
   ```
   Status should be `healthy`.

2. **Install backend deps and apply the schema.**
   ```bash
   cd backend
   npm install
   npm run db:migrate
   ```

3. **Install frontend deps.**
   ```bash
   cd ../frontend
   npm install
   ```

4. **Generate `AUTH_SECRET`.**
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
   Save the output; you will paste the same value into both env files.

5. **Create `backend/.env`** by copying `backend/.env.example`. Fill in:
   - `DATABASE_URL=postgresql://mike:mike@localhost:54322/mike`
   - `AUTH_SECRET=<value from step 4>`
   - R2/S3 credentials and LLM provider keys.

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
