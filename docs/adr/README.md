# Architecture Decision Records

Short documents that capture significant architectural choices, the alternatives weighed, and the consequences accepted. Each ADR is immutable once accepted: superseding decisions are recorded in new ADRs that reference the old one.

## How to add an ADR

1. Copy `template.md` to `NNNN-<short-slug>.md` (next free 4-digit number).
2. Set status to **Proposed**, fill in Context / Decision / Consequences / Alternatives.
3. Open a PR. When merged with consensus, change status to **Accepted**.
4. If a later ADR overrides this one, change this status to **Superseded by ADR-XXXX**.

## Index

- [ADR-0001: Replace Supabase with local Postgres + Auth.js + Drizzle](0001-replace-supabase-with-local-postgres-and-authjs.md) — Accepted (2026-05-08)
- [ADR-0002: Use MinIO for local S3-compatible object storage](0002-minio-for-local-s3-storage.md) — Accepted (2026-05-08)
