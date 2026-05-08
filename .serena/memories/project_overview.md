# Project Overview — Mike

Open-source legal/document-processing web app. AGPL-3.0-only.

## What it does (inferred from structure)

A document-centric AI assistant for legal/professional work, organised around:

- **Projects** — workspace folders that hold documents and conversations.
- **Assistant chat** — LLM chat over project documents, with edit suggestions to DOCX (tracked changes), citations into source PDFs/DOCX, and document version tracking.
- **Workflows** — reusable, parameterised prompts/playbooks (built-in + user-defined, shareable).
- **Tabular reviews** — spreadsheet-style review of multiple documents against a set of column-questions, exportable to Excel.

## Repo layout

- `frontend/` — Next.js 16 (React 19) app, deployable to Cloudflare via OpenNext.
- `backend/` — Express API (TypeScript, Node/`tsx`), Drizzle DB access, S3-compatible storage, document processing, migrations.
- `backend/drizzle/` — Drizzle migration files (authoritative schema).
- `backend/migrations/000_one_shot_schema.sql` — **deprecated** legacy Supabase schema (historical reference only; do not apply to fresh DBs).
- `LICENSE` — AGPL-3.0-only.
- `README.md` — setup, required services, checks.

## Required external services

- Postgres (run via `docker compose up -d`, exposed on `localhost:54322`).
- Auth lives in the Next.js frontend via Auth.js v5 (Credentials provider). Express verifies the same session cookie via `next-auth/jwt`'s `decode()`.
- S3-compatible object storage (e.g. Cloudflare R2)
- ≥1 LLM provider key (Anthropic, Google GenAI, OpenRouter — depending on enabled models)
- LibreOffice (local binary) for DOC/DOCX → PDF conversion via `libreoffice-convert`

## Local dev URLs

- Frontend dev: <http://localhost:3000>
- Backend dev: started via `npm run dev --prefix backend` (Express + tsx watch)
- Postgres: `postgresql://mike:mike@localhost:54322/mike` (Docker).
