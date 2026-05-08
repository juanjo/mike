# Tech Stack

## Backend (`backend/`)
- **Runtime:** Node.js, TypeScript 5.8, dev via `tsx watch`, build via `tsc`.
- **Framework:** Express 4.
- **Module system:** CommonJS (`tsconfig.json` → `module: CommonJS`, target ES2022).
- **Path alias:** `@/*` → `./src/*`.
- **DB:** Drizzle ORM (`drizzle-orm`, `drizzle-kit`) over `postgres` driver. Schema: `backend/src/db/schema.ts`. Migrations: `backend/drizzle/`.
- **Auth (cookie verify):** `next-auth/jwt` `decode()` for the Auth.js session cookie. Backend has `cookie-parser` middleware. Shared `AUTH_SECRET` between frontend and backend.
- **Storage:** `@aws-sdk/client-s3` + presigner (S3-compatible, e.g. R2).
- **LLMs:** `@anthropic-ai/sdk`, `@google/genai`. (OpenRouter is frontend-side.)
- **Docs:** `docx`, `mammoth`, `pdfjs-dist`, `jszip`, `fast-xml-parser`, `libreoffice-convert`, `fast-diff`.
- **Misc:** `multer` (upload), `cors`, `dotenv`, `resend` (email).
- **Tooling:** `prettier` 3.

## Frontend (`frontend/`)
- **Framework:** Next.js 16, React 19, TypeScript 5.
- **React Compiler:** `babel-plugin-react-compiler` enabled.
- **Module:** ESNext + `moduleResolution: bundler`, `target: ES2017`, `noEmit: true` (Next handles emit).
- **Path alias:** `@/*` → `./src/*`.
- **Styling:** Tailwind v4 (`@tailwindcss/postcss`), `class-variance-authority`, `tailwind-merge`, `tw-animate-css`.
- **UI primitives:** Radix (`@radix-ui/react-dropdown-menu`, `react-icons`, `react-slot`), `lucide-react` icons.
- **Editor:** Tiptap 3 + `tiptap-markdown`; markdown rendering via `react-markdown` + `remark-gfm`/`remark-math`/`rehype-katex`/`rehype-raw`/`marked`; code editor `@uiw/react-md-editor`.
- **Doc rendering:** `docx`, `docx-preview`, `mammoth`, `pdfjs-dist@4.10.38` (pinned), `exceljs`.
- **Auth:** Auth.js v5 (`next-auth@5`) with `@auth/drizzle-adapter`, `bcryptjs`, JWT session strategy, httpOnly cookie `authjs.session-token`. Credentials provider (email + password). `<SessionProvider>` wraps the app via `frontend/src/components/auth-providers.tsx`.
- **DB (server-only):** Drizzle client at `frontend/src/lib/db.ts`, schema mirrored at `frontend/src/lib/schema.ts` (kept in sync via the `check-schema` npm script — diff against `backend/src/db/schema.ts`).
- **Storage client:** `@aws-sdk/client-s3` + presigner.
- **LLMs (frontend):** `@openrouter/sdk`.
- **Charts:** `recharts`.
- **Top loader:** `nextjs-toploader`.
- **Lint:** `eslint` 9 + `eslint-config-next`.
- **Cloudflare deploy:** `@opennextjs/cloudflare` + `wrangler` 4.

## Shared
- TypeScript strict mode in both packages.
- Both packages use lockfiles for **npm** (per README), but `bun.lock` and `pnpm-lock.yaml` are also checked in / present — npm is what the README actually uses (`npm install --prefix …`).

## Migration status (2026-05-08)

- **Plan 1 complete:** Postgres + Auth.js + Drizzle foundation; signup, login, and the user-profile route (`/user/me`, `/user/profile`, `/user/account`) are migrated end-to-end. The legacy Supabase npm packages remain installed (frontend) and `frontend/src/lib/supabase.ts` + `backend/src/lib/supabase.ts` still exist — used by every other route/component pending **Plan 2**.
- **Plan 2 (pending):** rewrite the remaining ~60 backend `db.from(...)` call sites and the ~15 frontend `supabase.*` callers to Drizzle/Auth.js, then delete the Supabase libs and uninstall packages.
