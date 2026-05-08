# Mike

Open-source release containing the Mike frontend and backend.

## Contents

- `frontend/` - Next.js application
- `backend/` - Express API, Drizzle DB access, document processing, and migrations
- `backend/drizzle/` - Drizzle migration files (authoritative schema)
- `backend/migrations/000_one_shot_schema.sql` - **deprecated** legacy Supabase schema (historical reference only)

## Required services

- **Postgres 16** (run via `docker compose up -d` — exposes `localhost:54322`).
- **S3-compatible object storage** (e.g. Cloudflare R2).
- **At least one LLM provider key** (Anthropic, Google GenAI, OpenRouter).
- **LibreOffice** binary on the host for DOC/DOCX → PDF conversion.

## Setup

1. `docker compose up -d` — starts Postgres on port `54322`.
2. `cd backend && npm install && npm run db:migrate` — installs dependencies and runs Drizzle migrations.
3. `cd frontend && npm install`.
4. Create `backend/.env` and `frontend/.env.local`. Both need the same `AUTH_SECRET` and `DATABASE_URL`. Generate the secret with:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
5. Run `cd backend && npm run dev` (terminal 1) and `cd frontend && npm run dev` (terminal 2).
6. Visit http://localhost:3000.

## Checks

```bash
npm run build --prefix backend
npm run build --prefix frontend
npm run lint --prefix frontend
```

## License

AGPL-3.0-only. See `LICENSE`.
