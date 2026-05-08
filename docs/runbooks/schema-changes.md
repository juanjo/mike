# Schema changes

The DB schema lives in `backend/src/db/schema.ts`. It is the single source of truth.

`frontend/src/lib/schema.ts` is a copy used by frontend server-side code (signup, the Auth.js Drizzle adapter). The two files must stay byte-identical. The `check-schema` npm script in `frontend/` runs a `diff` to verify. CI hookup is a deferred item.

## Adding or modifying a table

1. Edit `backend/src/db/schema.ts`.
2. Generate a SQL migration:
   ```bash
   cd backend
   npm run db:generate
   ```
   This produces a new file in `backend/drizzle/` (e.g. `0001_<auto-name>.sql`).
3. Inspect the generated SQL. Confirm it does what you expect:
   - column types, NOT NULL, defaults
   - indexes
   - cascade behavior on FKs
   - data preservation if you altered an existing column
4. Apply locally:
   ```bash
   npm run db:migrate
   ```
5. Mirror the schema to the frontend:
   ```bash
   cp backend/src/db/schema.ts frontend/src/lib/schema.ts
   ```
   Verify:
   ```bash
   cd frontend && npm run check-schema
   ```
   Should produce no diff output.
6. Commit:
   - `backend/src/db/schema.ts`
   - `frontend/src/lib/schema.ts`
   - new `backend/drizzle/<n>_<name>.sql`
   - updated `backend/drizzle/meta/_journal.json` (and `<n>_snapshot.json` if generated)

## drizzle-kit commands

- `npm run db:generate` — generate a SQL migration from the schema diff.
- `npm run db:migrate` — apply pending migrations.
- `npm run db:pull` — introspect the live DB into a TypeScript schema. Rarely needed once `schema.ts` is the source of truth.
- `npm run db:studio` — open Drizzle Studio (browser-based DB GUI).

## Rolling back

Drizzle does not produce automatic down-migrations. If a migration was destructive and you need to revert:

- Restore from a Postgres backup, or
- For local dev, wipe and replay (`docker compose down -v && npm run db:migrate`).
- For production, write a forward-only migration that undoes the change.

## Working with `jsonb` columns

`projects.shared_with`, `tabular_reviews.columns_config`, `tabular_reviews.shared_with`, `chat_messages.content`, etc. are `jsonb`. Drizzle returns parsed values directly — pass JS objects/arrays as-is to `.values()`/`.set()`.

For containment queries (e.g. "projects shared with this email"), Drizzle has no first-class `contains` helper. Use the `sql` template:
```ts
where(sql`${projects.sharedWith} @> ${JSON.stringify([userEmail])}::jsonb`)
```
Drizzle parameterizes the interpolated string value, so this is safe against injection.
