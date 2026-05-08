# Task Completion Checklist

After completing any code change, run the README's "Checks" section. There is **no test suite** in this repo — verification is build + lint + manual exercise.

## Always run

```bash
npm run build --prefix backend     # tsc — typecheck + emit
npm run build --prefix frontend    # next build — typecheck + bundle
npm run lint  --prefix frontend    # eslint
```

All three must pass. Backend has no separate `lint` script — `tsc` is the lint surrogate. Backend has no `test` script.

## Format (when touching backend files)

```bash
npx prettier --write <changed-files>      # backend uses prettier 3
```

Frontend has no standalone prettier dep — formatting is handled by the editor + ESLint rules from `eslint-config-next`. Don't add prettier to the frontend without asking.

## Manual verification (UI/feature changes)

- Start both dev servers (`npm run dev --prefix backend`, `npm run dev --prefix frontend`) and exercise the feature in the browser at <http://localhost:3000>.
- Don't claim a UI change is done from typecheck alone — Mike's UI involves LLM streaming, document rendering (DOCX/PDF/Excel), Auth.js cookie sessions, S3 presigned uploads, and tracked-change diffs. Any of these can fail at runtime while the build passes.
- If you cannot test the UI in this session, say so explicitly rather than claiming success.

## Migrations / schema changes

- New schema lives in `backend/migrations/000_one_shot_schema.sql` (one-shot for fresh DBs).
- For incremental changes against an existing DB, **add a new migration file** rather than editing the one-shot — coordinate with the user before touching `000_one_shot_schema.sql`.

## Cloudflare-specific (frontend deployment changes)

- After touching `open-next.config.ts`, `next.config.ts`, or `wrangler.*`, run:
  ```bash
  npm run cf-typegen --prefix frontend     # regenerate cloudflare-env.d.ts
  npm run preview    --prefix frontend     # local OpenNext preview before deploy
  ```

## Git hygiene

- Don't commit `.env`, `.env.local`, or anything outside the README-listed safe set.
- Both `bun.lock` and `pnpm-lock.yaml` exist alongside `package-lock.json`. README uses **npm**. Don't switch package managers without asking.
