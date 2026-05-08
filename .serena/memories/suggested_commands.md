# Suggested Commands

## Setup
```bash
npm install --prefix backend
npm install --prefix frontend
cp backend/.env.example backend/.env
cp frontend/.env.local.example frontend/.env.local
# Run backend/migrations/000_one_shot_schema.sql in Supabase SQL editor for a fresh DB.
```

## Run dev servers
```bash
npm run dev --prefix backend    # Express via tsx watch
npm run dev --prefix frontend   # next dev — http://localhost:3000
```

## Build / Start (production)
```bash
# Backend
npm run build --prefix backend  # tsc → dist/
npm run start --prefix backend  # node dist/index.js

# Frontend
npm run build --prefix frontend # next build
npm run start --prefix frontend # next start
```

## Lint
```bash
npm run lint --prefix frontend  # eslint (no eslint script on backend; prettier only)
```

## Cloudflare (frontend)
```bash
npm run preview  --prefix frontend  # opennextjs-cloudflare build && preview
npm run deploy   --prefix frontend  # opennextjs-cloudflare build && deploy
npm run upload   --prefix frontend  # opennextjs-cloudflare build && upload
npm run cf-typegen --prefix frontend # wrangler types — generates cloudflare-env.d.ts
```

## Checks (per README "Checks" section — run all three before merging)
```bash
npm run build --prefix backend
npm run build --prefix frontend
npm run lint  --prefix frontend
```

## Darwin (macOS) system utilities

This is a Darwin/zsh system. Mostly BSD coreutils — some flags differ from GNU:

- `ls` — BSD; `-G` for colour (not `--color`).
- `sed -i` — BSD requires an extension arg, e.g. `sed -i '' 's/a/b/' file`. Prefer the Edit tool.
- `find` — BSD lacks `-printf`; use `-exec` or pipe.
- `grep` — `-E`/`-i`/`-n`/`-r` work as expected; `ripgrep` (`rg`) is preferred when available.
- `realpath` — present on modern macOS (no need for greadlink fallback in most cases).
- `date` — BSD `date` differs from GNU; for ISO use `date -u +"%Y-%m-%dT%H:%M:%SZ"`.

Standard utilities used here normally: `git`, `ls`, `cd`, `mv`, `cp`, `rm`, `mkdir`, `cat`, `head`, `tail`, `awk`, `cut`, `sort`, `uniq`, `wc`, `xargs`, `which`, `tee`, `pbcopy`/`pbpaste` (macOS clipboard).
