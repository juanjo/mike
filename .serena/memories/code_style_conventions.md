# Code Style & Conventions

## Language / type system

- **TypeScript strict mode** in both packages (`tsconfig.json` → `"strict": true`).
- **Path alias `@/*` → `./src/*`** in both packages — prefer it over deep relative paths.
- **Backend:** CommonJS module output, ES2022 target.
- **Frontend:** ESNext modules, `bundler` resolution, `noEmit: true` (Next compiles), `target: ES2017`, `isolatedModules: true`, `jsx: react-jsx`.

## Formatting / linting

- **Backend:** `prettier` 3 only (no ESLint config). No script in package.json — invoke directly: `npx prettier --write …`.
- **Frontend:** ESLint 9 with `eslint-config-next` — `npm run lint --prefix frontend`. No standalone Prettier in frontend deps; rely on `next lint` rules + editor formatter.

## File / naming conventions (observed)

- **Backend** — camelCase filenames for shared lib modules (`documentVersions.ts`, `chatTools.ts`, `docxTrackedChanges.ts`, `userSettings.ts`); lowercase nouns for routes (`projects.ts`, `chat.ts`).
- **Frontend components** — PascalCase `.tsx` (`ChatView.tsx`, `TRTable.tsx`, `AppSidebar.tsx`).
- **Frontend non-component modules under `components/`** — kebab-case or camelCase `.ts` (`column-format.ts` style is mixed: `columnFormat.ts`, `columnPresets.ts`, `pillUtils.ts`, `citation-utils.ts`, `prompt-generator.ts`, `exportToExcel.ts`, `practices.ts`). Match the style of the surrounding directory rather than imposing one.
- **Frontend hooks** — `useXxx.ts` (camelCase `use` prefix).
- **shadcn-style UI primitives** at `frontend/src/components/ui/` use **kebab-case** filenames (`text-search-widget.tsx`, `dropdown-menu.tsx`, `cite-button.tsx`).

## Architectural conventions

- **Backend route ⇄ lib split:** Routes are thin handlers under `backend/src/routes/`; reusable logic lives in `backend/src/lib/`. LLM provider details are isolated under `backend/src/lib/llm/` behind `index.ts` + `types.ts` (Anthropic and Google adapters).
- **Frontend feature folders:** `app/components/{assistant,projects,tabular,workflows,modals,shared}/` group both presentation components and feature-local helpers (`columnFormat.ts`, `prompt-generator.ts`, `exportToExcel.ts`).
- **Two `components/` / `lib/` / `contexts/` directories on the frontend** (one inside `app/`, one outside). See `codebase_structure` memory — be careful which one you import from.
- **API access from frontend** — centralised through `frontend/src/app/lib/mikeApi.ts`. Add new endpoints there rather than fetching ad-hoc.

## Commenting / documentation

- No project-wide JSDoc convention observed; comments are sparse and used for non-obvious WHY, not WHAT.
- Avoid adding blanket docstrings. Match local file style.

## License headers

- Per AGPL-3.0 norms, the LICENSE file applies repo-wide. Source files are not individually headered in the open-source release as observed; do not add headers unless asked.
