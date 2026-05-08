# Mike

Open-source legal/document-processing AI assistant.

- `frontend/` — Next.js 16 (React 19) app, deployable to Cloudflare via OpenNext.
- `backend/` — Express API (TypeScript). Drizzle ORM over Postgres.
- `backend/drizzle/` — Drizzle migration files (authoritative schema).
- `backend/migrations/000_one_shot_schema.sql` — **deprecated** legacy Supabase schema, kept for historical reference only.

## Quick start

```bash
docker compose up -d
cd backend && npm install && npm run db:migrate
cd ../frontend && npm install
# copy env templates and generate AUTH_SECRET — see runbook below
cd ../backend && npm run dev      # terminal 1
cd ../frontend && npm run dev     # terminal 2
```

Then open <http://localhost:3000>.

## Documentation

- **[Local development](docs/runbooks/local-development.md)** — first-run setup and everyday workflow.
- **[Schema changes](docs/runbooks/schema-changes.md)** — Drizzle migrations.
- **[Architecture](docs/runbooks/architecture.md)** — request flow and where things live.
- **[Troubleshooting](docs/runbooks/troubleshooting.md)** — common errors and fixes.
- **[Deferred items](docs/deferred.md)** — known follow-ups and tech debt.
- **[ADRs](docs/adr/)** — architecture decision records.

## Build checks

```bash
npm run build --prefix backend
npm run build --prefix frontend
npm run lint --prefix frontend
```

## License

AGPL-3.0-only. See `LICENSE`.
