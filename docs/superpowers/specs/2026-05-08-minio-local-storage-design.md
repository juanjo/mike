# MinIO for local S3-compatible storage

**Date:** 2026-05-08
**Status:** Approved (brainstorm), pending implementation plan
**Author:** Juan Vidal (with Claude)

## Problem

The project's storage layer (`backend/src/lib/storage.ts`) targets Cloudflare R2 via `@aws-sdk/client-s3`. Running the project locally currently requires real R2 credentials, which is friction for new contributors and makes offline / air-gapped development impossible. There is no local equivalent of the storage backend in `docker-compose.yml` (which today only runs Postgres).

## Goal

Make `docker compose up -d` produce a fully working local environment, including object storage. Keep the storage layer provider-agnostic so the same code continues to work against R2 in production and could be pointed at AWS S3, DigitalOcean Spaces, or self-hosted MinIO later without further changes.

## Non-goals

- Renaming `R2_*` env vars to a neutral prefix (e.g. `S3_*`). Defer until a real provider swap is on the table.
- Adding a custom abstraction layer over the AWS SDK. The SDK already abstracts S3-compatible providers via `endpoint` + `forcePathStyle`.
- Adding MinIO to CI. Local dev only.
- Writing an ADR for this change.
- Adding automated storage tests. None exist today; not introducing the scaffolding as part of this work.

## Architecture

A new `minio` service and a one-shot `minio-init` sidecar are added to `docker-compose.yml`. The backend continues to read the same `R2_*` env vars and uses them as a generic S3-compatible config — for local dev they point at MinIO, for prod they point at R2 (or any other S3-compatible provider in the future).

Two small additions to `backend/src/lib/storage.ts` make the client provider-agnostic:

- `region` becomes env-driven via `R2_REGION` (default `"auto"`, preserving R2 behavior).
- `forcePathStyle` becomes env-driven via `R2_FORCE_PATH_STYLE` (default `false`, preserving R2 behavior; MinIO sets it to `true`).

Since both backend and browser run on the host, both can reach MinIO at `http://localhost:9000` directly. No split internal/public endpoint is needed. `forcePathStyle: true` ensures the SDK uses `localhost:9000/<bucket>/<key>` instead of attempting `<bucket>.localhost:9000` (which has no DNS).

## Components

### `docker-compose.yml` additions

**`minio`** service:
- Image: `minio/minio:latest`
- Command: `server /data --console-address ":9001"`
- Ports: `9000:9000` (S3 API), `9001:9001` (web console), bound to `localhost`
- Env: `MINIO_ROOT_USER=minioadmin`, `MINIO_ROOT_PASSWORD=minioadmin` (dev defaults — local-only, never used elsewhere)
- Volume: named `mike_minio_data` mounted at `/data`
- Healthcheck: `curl -f http://localhost:9000/minio/health/live`
- Restart policy: `unless-stopped` (matches the existing `postgres` service)

**`minio-init`** service:
- Image: `minio/mc:latest`
- `depends_on`: `minio` with `condition: service_healthy`
- Entrypoint: `sh -c "mc alias set local http://minio:9000 minioadmin minioadmin && mc mb --ignore-existing local/mike"`. Exits 0 on success; `--ignore-existing` makes re-runs idempotent.
- No restart policy (one-shot).

### `backend/src/lib/storage.ts`

`getClient()` reads two new env vars:

```ts
return new S3Client({
  region: process.env.R2_REGION ?? "auto",
  endpoint: process.env.R2_ENDPOINT_URL!,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
  forcePathStyle: process.env.R2_FORCE_PATH_STYLE === "true",
});
```

Header docstring updated: change "Cloudflare R2 storage utilities" / "R2 is S3-compatible" wording to "S3-compatible storage utilities (R2 in prod, MinIO locally; AWS S3 / DO Spaces also supported)." List the two new env vars in the docstring.

### `frontend/src/lib/storage.ts`

Delete this file. It is unused (zero importers in the frontend tree). It is a leftover duplicate from an earlier shape of the codebase. The frontend communicates with the backend over HTTP and only ever sees the signed URL the backend returns; it never holds S3 credentials.

### Env files

The same six-line block is added to three files:

```
R2_ENDPOINT_URL=http://localhost:9000
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=minioadmin
R2_BUCKET_NAME=mike
R2_REGION=us-east-1
R2_FORCE_PATH_STYLE=true
```

| File | Action |
|---|---|
| `/.env.example` (root) | Add the six vars (currently absent) |
| `/backend/.env.example` | Replace existing R2 placeholders (lines 6–9) with the MinIO defaults; add `R2_REGION` and `R2_FORCE_PATH_STYLE` |
| `/backend/.env` | Append the six vars; preserve the existing `AUTH_SECRET` and `DATABASE_URL` lines (do not overwrite the real `AUTH_SECRET`) |

`R2_REGION=us-east-1` is the conventional valid-looking region for MinIO. The literal value `"auto"` is an R2-only convention — passing it to MinIO works in practice but `us-east-1` matches what AWS S3 / DO Spaces would expect and avoids future confusion.

`frontend/.env.local` and `frontend/.env.local.example` are intentionally not touched — the frontend has no need for storage credentials.

### `README.md`

Add one short paragraph after the existing setup section:

> **Local object storage:** `docker compose up -d` brings up MinIO alongside Postgres. The `mike` bucket is auto-created on first run. Web console: <http://localhost:9001> (login `minioadmin` / `minioadmin`). The S3 API is at <http://localhost:9000> — this is what the backend talks to via the `R2_*` env vars.

## Env / config summary

| Var | Code default (when unset) | Local MinIO value | Prod R2 value |
|---|---|---|---|
| `R2_ENDPOINT_URL` | (required, no default) | `http://localhost:9000` | `https://<account>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | (required, no default) | `minioadmin` | (R2 token) |
| `R2_SECRET_ACCESS_KEY` | (required, no default) | `minioadmin` | (R2 token) |
| `R2_BUCKET_NAME` | `"mike"` | `mike` | `mike` |
| `R2_REGION` | `"auto"` | `us-east-1` | unset (defaults to `"auto"`) |
| `R2_FORCE_PATH_STYLE` | `false` | `true` | unset (defaults to `false`) |

The defaults are chosen so that an existing R2-pointed prod deployment with no env changes continues to work: `R2_REGION` stays `"auto"`, `R2_FORCE_PATH_STYLE` stays `false`. Only local dev opts into MinIO via the new vars.

## Testing

Manual verification only.

1. `docker compose up -d` — `postgres`, `minio`, and `minio-init` services start; `minio-init` exits 0.
2. `docker compose ps` — `minio` is healthy, `minio-init` is exited.
3. <http://localhost:9001> — log in as `minioadmin` / `minioadmin`, confirm the `mike` bucket exists.
4. Run backend + frontend, upload a document through the app — file appears under `documents/<userId>/<docId>/...` in the MinIO console.
5. Hit `GET /api/documents/:documentId/url`, follow the returned signed URL in a browser — the file downloads. (This validates path-style + signed URL together.)
6. Delete the document through the app — object disappears from the bucket.

## Open questions

None.

## Follow-ups (out of scope here)

- Decide on `R2_*` → `S3_*` rename if/when a real provider swap is planned.
- Consider adding a healthcheck/init smoke test in CI when the project gains test infrastructure.
