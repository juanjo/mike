# ADR-0002: Use MinIO for local S3-compatible object storage

- **Status:** Accepted
- **Date:** 2026-05-08
- **Deciders:** Project owner

## Context

After [ADR-0001](./0001-replace-supabase-with-local-postgres-and-authjs.md) replaced Supabase with local Postgres + Auth.js, the remaining external dependency for local development was object storage. `backend/src/lib/storage.ts` targeted Cloudflare R2 directly (`@aws-sdk/client-s3` against `https://<account>.r2.cloudflarestorage.com`), so a fresh contributor needed real R2 credentials before they could upload a single document.

This:

- Blocked offline / air-gapped development.
- Forced every contributor through the friction of provisioning an R2 bucket and account-scoped tokens.
- Coupled local dev failures to network conditions and a third party's SLA.

The owner asked to make the project end-to-end runnable from `docker compose up -d` alone, mirroring what ADR-0001 achieved for Postgres + Auth.

## Decision

Add **MinIO** to `docker-compose.yml` as a local S3-compatible storage backend. Make the storage client provider-agnostic so the same code path works against MinIO (local), Cloudflare R2 (current prod), or any other S3-compatible provider (AWS S3, DigitalOcean Spaces, self-hosted MinIO) without code changes.

Concrete changes:

- **`docker-compose.yml`** gains two services:
  - `minio` — `minio/minio:latest` serving the S3 API on host port `9000` and the web console on `9001`. Persistence via the named volume `mike_minio_data`. Credentials parameterized via `${MINIO_ROOT_USER:-minioadmin}` / `${MINIO_ROOT_PASSWORD:-minioadmin}` to match the `postgres` service convention.
  - `minio-init` — one-shot `minio/mc:latest` sidecar that waits for MinIO's healthcheck, creates the `mike` bucket via `mc mb --ignore-existing`, and exits 0. The exit-zero state is the success state.

- **`backend/src/lib/storage.ts`** reads two new optional env vars whose defaults preserve the prior R2-only behavior:
  - `R2_REGION` — defaults to `"auto"` (R2's convention). For MinIO/DO Spaces use `"us-east-1"`; for AWS S3 use the real region.
  - `R2_FORCE_PATH_STYLE` — `"true"` to use path-style addressing (`http://host:9000/bucket/key`). Required for MinIO on `localhost` (no wildcard DNS for `<bucket>.localhost`). Defaults to `false`, which is correct for R2.

  The header docstring was updated to describe the module as S3-compatible rather than R2-specific.

- **Env files** (`/.env.example`, `/backend/.env.example`, `/backend/.env`) ship MinIO defaults out of the box: `R2_ENDPOINT_URL=http://localhost:9000`, `R2_ACCESS_KEY_ID=minioadmin`, `R2_SECRET_ACCESS_KEY=minioadmin`, `R2_BUCKET_NAME=mike`, `R2_REGION=us-east-1`, `R2_FORCE_PATH_STYLE=true`.

- **`frontend/src/lib/storage.ts`** was deleted. It was an unused duplicate of the backend module — the frontend talks to the backend over HTTP and only ever sees signed URLs that the backend returns. Storage credentials only ever live on the server. The corresponding `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` entries were removed from `frontend/package.json` as dead deps.

- **Env-var naming was intentionally kept as `R2_*`** rather than renaming to a neutral `S3_*` prefix. The prefix is now slightly misnamed (it's no longer R2-specific) but renaming would touch storage code, env files in three places, and any downstream deployment configs. Deferred until a real provider swap (see Deferred items).

## Consequences

**Easier:**

- Local development is now fully offline. `docker compose up -d` produces a working `mike` bucket with no manual steps and no external account.
- The same code path runs against R2 in prod and MinIO locally — fewer surprises when something works in dev but not prod.
- The provider abstraction is implicit (driven by env), not a custom interface — leverages the AWS SDK's existing S3-compatible support rather than hand-rolling indirection.
- Replacing R2 with another S3-compatible provider (AWS S3, Spaces, self-hosted MinIO) is now an env-vars change, not a code change.

**Harder:**

- One more service in `docker compose ps`. Slightly slower cold start on first `up` (MinIO image is ~150MB).
- Two new pieces of provider-conditional knowledge live in env vars rather than code: `R2_REGION` and `R2_FORCE_PATH_STYLE`. Code defaults are R2-friendly; local and AWS configs need to set them explicitly.
- The `R2_*` prefix is technically misleading post-change. Documented; defer-then-rename when a real provider swap is on the table.

**New risks:**

- `minio/minio:latest` and `minio/mc:latest` are unpinned image tags. MinIO has historically had breaking releases (e.g., the 2022-10 epoch change required reformatting data volumes). Listed as a deferred item — pin to a dated `RELEASE.YYYY-MM-DD...` tag before any meaningful contributor count.
- Browser-reachable signed URLs depend on path-style addressing for the localhost case. Setting `R2_FORCE_PATH_STYLE=false` against MinIO will produce signed URLs the browser cannot resolve (`mike.localhost:9000/...`).
- Hardcoded dev credentials (`minioadmin` / `minioadmin`) ship in the example env files. Acceptable because they are the documented MinIO defaults that match what the local container runs; they are useless against any non-local instance. Don't reuse them anywhere real.

## Alternatives considered

- **`localstack`** — broader AWS emulator. Heavier than needed; we only want S3.
- **`adobe/s3mock`** / similar Java-based mocks — fewer features, unfamiliar to most contributors.
- **Pure file-system implementation behind a custom interface** — would require introducing a new abstraction layer over the SDK and writing/testing two implementations. The S3 SDK already abstracts S3-compatible providers; building our own indirection is premature.
- **Keep requiring real R2 credentials** — status quo; rejected because it blocks offline development.
