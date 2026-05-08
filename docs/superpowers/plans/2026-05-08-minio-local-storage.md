# MinIO Local Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring up an S3-compatible object store (MinIO) inside `docker compose up -d` so a fresh clone can run end-to-end locally without real Cloudflare R2 credentials.

**Architecture:** Add a `minio` service plus a one-shot `minio-init` sidecar (using the `mc` client to create the `mike` bucket) to `docker-compose.yml`. Make `backend/src/lib/storage.ts` provider-agnostic via two new env vars (`R2_REGION`, `R2_FORCE_PATH_STYLE`) whose defaults preserve current R2-prod behavior. Delete the unused `frontend/src/lib/storage.ts` duplicate. Add MinIO defaults to the env files.

**Tech Stack:** Docker Compose v2, MinIO server + `mc` client, Node 20 / TypeScript, `@aws-sdk/client-s3` (already a dep), Express, Next.js.

**Spec:** `docs/superpowers/specs/2026-05-08-minio-local-storage-design.md`

---

## File map

- **Modify** `docker-compose.yml` — add `minio` and `minio-init` services, add `mike_minio_data` named volume.
- **Modify** `backend/src/lib/storage.ts` — read `R2_REGION` and `R2_FORCE_PATH_STYLE`, update header docstring.
- **Delete** `frontend/src/lib/storage.ts` — unused duplicate (zero importers).
- **Modify** `.env.example` (root) — add the six `R2_*` MinIO defaults (currently absent).
- **Modify** `backend/.env.example` — replace R2 placeholders (lines 6–9) with MinIO defaults; add `R2_REGION` and `R2_FORCE_PATH_STYLE`.
- **Modify** `backend/.env` — append the six `R2_*` MinIO defaults; preserve existing `AUTH_SECRET` / `DATABASE_URL` lines.
- **Modify** `README.md` — add a short paragraph after the Quick start section.

No automated tests are added — there is no storage test scaffolding today, and the spec scope explicitly excludes introducing it. Verification is via manual smoke test in the final task.

---

## Task 1: Add MinIO and bucket-init to docker-compose

**Files:**
- Modify: `docker-compose.yml`

- [ ] **Step 1: Read the current `docker-compose.yml`**

Run: `cat docker-compose.yml`

Expected: a single `postgres` service definition and a `volumes:` block declaring `mike_pg_data:`. This is the file you're about to extend.

- [ ] **Step 2: Replace the file with the version that includes MinIO**

Open `docker-compose.yml` and replace its entire contents with:

```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: mike-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-mike}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-mike}
      POSTGRES_DB: ${POSTGRES_DB:-mike}
    ports:
      - "54322:5432"
    volumes:
      - mike_pg_data:/var/lib/postgresql/data
      - ./db/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-mike} -d ${POSTGRES_DB:-mike}"]
      interval: 5s
      timeout: 5s
      retries: 10

  minio:
    image: minio/minio:latest
    container_name: mike-minio
    restart: unless-stopped
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: minioadmin
      MINIO_ROOT_PASSWORD: minioadmin
    ports:
      - "9000:9000"
      - "9001:9001"
    volumes:
      - mike_minio_data:/data
    healthcheck:
      test: ["CMD-SHELL", "curl -f http://localhost:9000/minio/health/live || exit 1"]
      interval: 5s
      timeout: 5s
      retries: 10

  minio-init:
    image: minio/mc:latest
    container_name: mike-minio-init
    depends_on:
      minio:
        condition: service_healthy
    entrypoint:
      - sh
      - -c
      - "mc alias set local http://minio:9000 minioadmin minioadmin && mc mb --ignore-existing local/mike"

volumes:
  mike_pg_data:
  mike_minio_data:
```

Notes for the implementer:
- The `postgres` service is unchanged — copied verbatim from the existing file.
- `minio` uses the same `restart: unless-stopped` policy and 5s healthcheck cadence as `postgres` for consistency.
- The healthcheck uses `curl` because the official `minio/minio` image bundles it. If a future image variant drops `curl`, swap the test to `["CMD", "mc", "ready", "local"]` after running `mc alias set` in an init step (the `mc` binary is also bundled).
- `minio-init` has no `restart` policy — it's intentionally one-shot. After it exits 0, `docker compose ps` will show it as `Exited (0)`. That is the success state.
- Credentials `minioadmin` / `minioadmin` are MinIO's documented dev defaults. They are local-only and never propagate elsewhere.

- [ ] **Step 3: Bring up the stack**

Run: `docker compose up -d`

Expected: three containers start. Output mentions creating `mike-postgres`, `mike-minio`, `mike-minio-init`, plus the new `mike_minio_data` volume.

- [ ] **Step 4: Wait briefly, then verify all three services landed correctly**

Run: `docker compose ps`

Expected:
- `mike-postgres` — `Up (healthy)`
- `mike-minio` — `Up (healthy)` (give it ~10–20s after first pull; rerun if it's still "starting")
- `mike-minio-init` — `Exited (0)` (this is success — the bucket has been created)

If `minio-init` exited with a nonzero code, run `docker compose logs minio-init` to see the `mc` error.

- [ ] **Step 5: Confirm the bucket exists**

Run: `docker compose exec minio mc alias set local http://localhost:9000 minioadmin minioadmin && docker compose exec minio mc ls local/`

Expected: output includes a line like `[<timestamp>]     0B mike/`. The bucket exists.

(Alternative manual check: open <http://localhost:9001> in a browser, log in `minioadmin` / `minioadmin`, and confirm the `mike` bucket is visible.)

- [ ] **Step 6: Commit**

```bash
git add docker-compose.yml
git commit -m "$(cat <<'EOF'
feat(compose): add MinIO and bucket-init for local S3 storage

Adds a minio service (S3 API on :9000, console on :9001) and a
one-shot minio/mc sidecar that creates the 'mike' bucket on first
compose-up. Persistence via mike_minio_data named volume.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: Update env files with MinIO defaults

**Files:**
- Modify: `.env.example`
- Modify: `backend/.env.example`
- Modify: `backend/.env`

This task updates three env files. The same six-line block is the target in each.

- [ ] **Step 1: Add the R2_* block to the root `.env.example`**

Read the current file:

```bash
cat .env.example
```

Expected current contents:

```
AUTH_SECRET=<generate-with-openssl>
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike
# Where the Express backend runs. Default is fine for local dev.
BACKEND_INTERNAL_URL=http://localhost:3001
```

Append the R2 block. The final file should be:

```
AUTH_SECRET=<generate-with-openssl>
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike
# Where the Express backend runs. Default is fine for local dev.
BACKEND_INTERNAL_URL=http://localhost:3001

# Local S3-compatible storage (MinIO via docker-compose).
# In prod these point at Cloudflare R2 (or any S3-compatible provider).
R2_ENDPOINT_URL=http://localhost:9000
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=minioadmin
R2_BUCKET_NAME=mike
R2_REGION=us-east-1
R2_FORCE_PATH_STYLE=true
```

- [ ] **Step 2: Update `backend/.env.example` — replace placeholders, add new vars**

Read the current file:

```bash
cat backend/.env.example
```

Expected current contents (relevant section, lines 6–9):

```
R2_ENDPOINT_URL=https://your-account-id.r2.cloudflarestorage.com
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET_NAME=mike
```

Replace exactly those four lines with this six-line block (note the two new vars at the end):

```
R2_ENDPOINT_URL=http://localhost:9000
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=minioadmin
R2_BUCKET_NAME=mike
R2_REGION=us-east-1
R2_FORCE_PATH_STYLE=true
```

Leave the rest of the file (DATABASE_URL, AUTH_SECRET, PORT, FRONTEND_URL, GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENROUTER_API_KEY, RESEND_API_KEY) untouched.

- [ ] **Step 3: Append the R2_* block to `backend/.env`**

⚠ This is the developer's real local env file. It is gitignored and contains a real `AUTH_SECRET`. Do **not** overwrite the existing lines — only append.

Read the current file first:

```bash
cat backend/.env
```

Verify it does **not** already contain any `R2_` line. If it does (unexpected), stop and ask the user before continuing.

If clean, append the R2 block. The final file should look like:

```
AUTH_SECRET=<the existing real secret value — leave untouched>
DATABASE_URL=postgresql://mike:mike@localhost:54322/mike

# Local S3-compatible storage (MinIO via docker-compose).
R2_ENDPOINT_URL=http://localhost:9000
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=minioadmin
R2_BUCKET_NAME=mike
R2_REGION=us-east-1
R2_FORCE_PATH_STYLE=true
```

- [ ] **Step 4: Verify the .example files**

```bash
grep -n '^R2_' .env.example backend/.env.example
```

Expected: each file shows six `R2_*` lines, all with the MinIO defaults above.

- [ ] **Step 5: Commit (only the .example files — `backend/.env` is gitignored)**

```bash
git add .env.example backend/.env.example
git status
```

Confirm the staged set is exactly those two files. (`backend/.env` should appear as ignored / not listed.)

```bash
git commit -m "$(cat <<'EOF'
chore(env): default R2_* vars to local MinIO

Updates root and backend .env.example with MinIO endpoint and dev
credentials, plus the new R2_REGION and R2_FORCE_PATH_STYLE knobs.
Prod R2 config is unaffected — both new vars default to R2-friendly
values when unset in the storage client.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: Make `backend/src/lib/storage.ts` provider-agnostic

**Files:**
- Modify: `backend/src/lib/storage.ts` (lines 1–37 — the header docstring, `getClient`, `BUCKET`, and `storageEnabled`)

- [ ] **Step 1: Replace the header docstring (lines 1–10)**

Find this block:

```ts
/**
 * Cloudflare R2 storage utilities for Mike document management.
 * R2 is S3-compatible — uses @aws-sdk/client-s3.
 *
 * Required env vars:
 *   R2_ENDPOINT_URL     — https://<account-id>.r2.cloudflarestorage.com
 *   R2_ACCESS_KEY_ID    — R2 API token (Access Key ID)
 *   R2_SECRET_ACCESS_KEY — R2 API token (Secret Access Key)
 *   R2_BUCKET_NAME      — bucket name (default: "mike")
 */
```

Replace it with:

```ts
/**
 * S3-compatible object storage utilities for Mike document management.
 * Uses @aws-sdk/client-s3, which works against any S3-compatible
 * provider: Cloudflare R2 (prod), MinIO (local dev), AWS S3, or
 * DigitalOcean Spaces — all driven by env vars.
 *
 * Required env vars:
 *   R2_ENDPOINT_URL       — provider endpoint (e.g. http://localhost:9000 for MinIO)
 *   R2_ACCESS_KEY_ID      — access key
 *   R2_SECRET_ACCESS_KEY  — secret key
 *   R2_BUCKET_NAME        — bucket name (default: "mike")
 *
 * Optional env vars:
 *   R2_REGION             — region string (default: "auto", which is R2's convention;
 *                           use "us-east-1" for MinIO / DO Spaces, real region for AWS)
 *   R2_FORCE_PATH_STYLE   — "true" to use path-style addressing (required for MinIO
 *                           on localhost; default: false, correct for R2)
 */
```

- [ ] **Step 2: Replace `getClient()` to read the two new env vars**

Find:

```ts
function getClient(): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT_URL!,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
}
```

Replace with:

```ts
function getClient(): S3Client {
  return new S3Client({
    region: process.env.R2_REGION ?? "auto",
    endpoint: process.env.R2_ENDPOINT_URL!,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
    forcePathStyle: process.env.R2_FORCE_PATH_STYLE === "true",
  });
}
```

`BUCKET` and `storageEnabled` immediately below are unchanged.

- [ ] **Step 3: Verify the backend still type-checks**

Run: `npm run build --prefix backend`

Expected: `tsc` finishes with no errors. (No new TypeScript-visible surface was introduced — both new env reads return `string | undefined`, which the `??` and `===` handle without typing changes.)

- [ ] **Step 4: Commit**

```bash
git add backend/src/lib/storage.ts
git commit -m "$(cat <<'EOF'
feat(storage): make S3 client region and path-style env-driven

R2_REGION (default 'auto') and R2_FORCE_PATH_STYLE (default false)
preserve current R2 prod behavior when unset, and let MinIO drop in
for local dev (region 'us-east-1', forcePathStyle true).

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: Delete the unused `frontend/src/lib/storage.ts`

**Files:**
- Delete: `frontend/src/lib/storage.ts`

- [ ] **Step 1: Re-confirm zero importers before deleting**

Run from the repo root:

```bash
grep -RIn --include='*.ts' --include='*.tsx' "from ['\"].*lib/storage['\"]" frontend/src
grep -RIn --include='*.ts' --include='*.tsx' "lib/storage" frontend/src
```

Expected: no output from either command (no file imports from `lib/storage`). If either command returns a line, **stop** — the file is not actually unused. Surface this to the reviewer rather than continuing.

- [ ] **Step 2: Delete the file**

```bash
rm frontend/src/lib/storage.ts
```

- [ ] **Step 3: Verify the frontend still builds and lints**

```bash
npm run build --prefix frontend
npm run lint --prefix frontend
```

Expected: both finish successfully. No "module not found" or unused-import errors anywhere.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/lib/storage.ts
git commit -m "$(cat <<'EOF'
chore(frontend): remove unused storage.ts duplicate

frontend/src/lib/storage.ts had zero importers — a leftover copy of
the backend module. Storage credentials only ever live on the server;
the frontend gets a signed URL from the backend and never holds keys.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: Document MinIO in the README

**Files:**
- Modify: `README.md` (insert a new section between the existing "Quick start" and "Documentation" sections — i.e. after line 21 in the current file)

- [ ] **Step 1: Read the current README**

```bash
cat README.md
```

Confirm that line 21 is `Then open <http://localhost:3000>.` and line 23 is `## Documentation`. (If the file has shifted since this plan was written, locate the same two anchors and insert the new section between them.)

- [ ] **Step 2: Insert the new section between Quick start and Documentation**

After the line `Then open <http://localhost:3000>.` and before `## Documentation`, insert:

```markdown

## Local object storage (MinIO)

`docker compose up -d` brings up MinIO alongside Postgres. The `mike` bucket is auto-created on first run by the `minio-init` sidecar.

- **S3 API:** <http://localhost:9000> — what the backend talks to via the `R2_*` env vars.
- **Web console:** <http://localhost:9001> — login `minioadmin` / `minioadmin`.

In production these env vars point at Cloudflare R2 (or any other S3-compatible provider). The same `backend/src/lib/storage.ts` code path is used in both environments.

```

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "$(cat <<'EOF'
docs(readme): document local MinIO setup

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 6: End-to-end smoke test

This task does not modify code. It runs the manual verification steps from the spec to confirm the full upload → store → signed URL → delete loop works against MinIO.

**Files:** None modified.

- [ ] **Step 1: Restart the stack so the backend picks up the new env values**

If your backend dev server is running, stop it. Then:

```bash
docker compose down
docker compose up -d
docker compose ps
```

Expected: `mike-postgres` healthy, `mike-minio` healthy, `mike-minio-init` exited 0.

- [ ] **Step 2: Start backend and frontend dev servers**

In two terminals:

```bash
# terminal 1
npm run dev --prefix backend
```

```bash
# terminal 2
npm run dev --prefix frontend
```

Expected: backend listens on :3001, frontend on :3000, neither logs any storage / S3 client errors at boot.

- [ ] **Step 3: Upload a document through the app**

Open <http://localhost:3000>, sign in (or sign up), and upload any small document via the normal in-app upload flow.

- [ ] **Step 4: Verify the file landed in MinIO**

Open the MinIO console at <http://localhost:9001> (login `minioadmin` / `minioadmin`), navigate into the `mike` bucket, and confirm a new object exists under `documents/<userId>/<docId>/...`.

(CLI alternative:
```bash
docker compose exec minio mc ls --recursive local/mike/documents
```
Expected: a line for the uploaded source file.)

- [ ] **Step 5: Verify the signed URL flow**

In the app, trigger a download / view action on the uploaded document — this hits `GET /api/documents/:documentId/url`, which returns a signed URL. Follow it (the browser should download / display the file).

If the signed URL returns 403 or "SignatureDoesNotMatch": double-check that `R2_FORCE_PATH_STYLE=true` is set in `backend/.env` and that the backend was restarted after the env change.

- [ ] **Step 6: Verify deletion**

Delete the document through the app, then re-list MinIO:

```bash
docker compose exec minio mc ls --recursive local/mike/documents
```

Expected: the previously-uploaded object is gone.

- [ ] **Step 7: All steps green — feature complete**

No commit (this task only verifies). At this point all the prior commits add up to a feature-complete change. Push the branch and open a PR if that matches the team's flow.

---

## Spec coverage check

Each spec section maps to at least one task above:

| Spec section | Covered by |
|---|---|
| Architecture (compose services + provider-agnostic client) | Task 1 + Task 3 |
| `docker-compose.yml` additions | Task 1 |
| `backend/src/lib/storage.ts` changes | Task 3 |
| Delete `frontend/src/lib/storage.ts` | Task 4 |
| Three env files updated with MinIO defaults | Task 2 |
| README paragraph | Task 5 |
| Manual smoke test (steps 1–6 from spec) | Task 6 |

No spec requirement is left unimplemented.
