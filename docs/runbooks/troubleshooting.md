# Troubleshooting

Common problems and their fixes. If you hit something not listed here, the backend's terminal log is usually where the actual error is.

## `ERR_CONNECTION_REFUSED` from the browser

The browser is hitting an absolute URL like `http://localhost:3002/projects` instead of going through the Next.js rewrite.

**Cause:** `NEXT_PUBLIC_API_BASE_URL` is set in `frontend/.env.local`, overriding the relative default.

**Fix:** remove the line (or set it empty):
```
NEXT_PUBLIC_API_BASE_URL=
```
Then **restart the frontend dev server** (`Ctrl-C`, `npm run dev`). `NEXT_PUBLIC_*` vars are baked at startup; hot reload will not pick this up.

## 401 on every authenticated request

The Auth.js cookie is not decoding on the backend.

**Most common cause:** `AUTH_SECRET` differs between `backend/.env` and `frontend/.env.local`.

**Fix:** make them identical. Restart both dev servers.

**Other causes:**
- The cookie is not being sent. In DevTools → Application → Cookies, confirm `authjs.session-token` exists for `localhost:3000`. If missing, the login flow failed silently — check the frontend console.
- `cookie-parser` is not mounted. Verify `app.use(cookieParser())` is in `backend/src/index.ts` BEFORE the route mounts.

## `404` on `/api/backend/<anything>`

The Next.js rewrite is not active.

**Cause:** the dev server was started before the rewrite was added (or `next.config.ts` was edited without a restart).

**Fix:** restart `npm run dev` for the frontend.

## Backend won't start: `DATABASE_URL is required`

`backend/.env` is missing `DATABASE_URL`, or `dotenv/config` is not being loaded.

**Fix:** ensure `backend/.env` exists with `DATABASE_URL=postgresql://mike:mike@localhost:54322/mike`. Run from the `backend/` directory (`tsx` resolves `.env` relative to cwd).

## `relation "<table>" does not exist`

Migrations haven't been applied to the local DB.

**Fix:**
```bash
cd backend && npm run db:migrate
```

## Postgres connection refused

The Docker container isn't running.

**Fix:**
```bash
docker compose ps           # check status
docker compose up -d        # start if needed
```

If port `54322` is taken by another Postgres, see the `ports:` block in `docker-compose.yml` and adjust both there and in `DATABASE_URL` in both env files. Restart the container after editing.

## Backend boots but shows no logs when a request arrives

You're likely looking at the wrong terminal (e.g. `npm run dev` started silently, or `tsx watch` crashed without restarting). Confirm:
- The startup line `Mike backend running on port 3001` is present.
- The PID is still alive (`lsof -nP -iTCP:3001 -sTCP:LISTEN`).

If the backend crashed, scroll up — the stack trace will be in the same terminal.

## Frontend boots on port 3001 instead of 3000

Port 3000 is held by another process. Next.js silently falls back to the next free port. If the backend is on 3001, the frontend may pick 3002, etc.

**Fix:** find and stop whatever owns 3000:
```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
```
The PID column tells you what to inspect/kill.

## `Cannot set headers after they are sent`

A streaming endpoint (`/api/backend/chat`, `/api/backend/project-chat`, `/api/backend/tabular-review/:id/generate`, `/api/backend/tabular-review/:id/chat`) tried to send a JSON 500 response after `flushHeaders()` had already committed the SSE response.

The current handlers all guard with `if (!res.headersSent)`. If you see this on a non-streaming route after adding new code, wrap the catch block similarly.

## Tabular-review cell context shows up as all "(pending)"

Known regression flagged during P2-6 in `buildTabularContext`. Fix landed in commit `bdb80c4`. If you're seeing this on an older revision, rebase or cherry-pick that commit.

## "Stale pnpm/bun lockfiles in `git status`"

The project uses npm. Other lockfiles are gitignored at root. If they reappear, confirm `.gitignore` contains:
```
backend/pnpm-lock.yaml
frontend/pnpm-lock.yaml
backend/bun.lock
frontend/bun.lock
```

## Schema drift: `frontend/src/lib/schema.ts` differs from `backend/src/db/schema.ts`

The `check-schema` script in `frontend/` enforces parity:
```bash
cd frontend && npm run check-schema
```
On any non-empty diff, copy the backend version over:
```bash
cp backend/src/db/schema.ts frontend/src/lib/schema.ts
```
This is a deferred follow-up — eventually the schema will live in a shared workspace package and the copy will go away.
