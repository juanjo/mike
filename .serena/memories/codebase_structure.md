# Codebase Structure

## `backend/src/`

```
index.ts              # Express app entrypoint
middleware/auth.ts    # Auth.js cookie verification (next-auth/jwt decode)
routes/               # Express route modules
  projects.ts
  workflows.ts
  chat.ts
  projectChat.ts
  documents.ts
  downloads.ts
  tabular.ts
  user.ts
db/                   # Drizzle ORM
  client.ts           # Drizzle client (postgres-js driver)
  schema.ts           # Single source of truth — shared with frontend
lib/                  # Shared backend logic
  users.ts            # User listing helper (replaces auth.admin.listUsers)
  storage.ts          # S3 / R2 client + presigning
  upload.ts           # multer setup, ingest pipeline
  convert.ts          # LibreOffice / format conversion
  access.ts           # Authz helpers
  documentVersions.ts # Versioning model
  docxTrackedChanges.ts # DOCX tracked-change generation
  builtinWorkflows.ts
  chatTools.ts        # Assistant tool implementations
  downloadTokens.ts
  userSettings.ts
  llm/
    index.ts          # Dispatcher / provider abstraction
    types.ts
    models.ts         # Model registry
    tools.ts          # Tool schemas for LLMs
    claude.ts         # Anthropic adapter
    gemini.ts         # Google GenAI adapter
```

## `frontend/src/`

```
app/                              # Next.js App Router root
  layout.tsx, page.tsx, error.tsx, global-error.tsx, not-found.tsx
  globals.css, favicon.ico, icon.svg
  login/page.tsx, signup/page.tsx
  contexts/
    ChatHistoryContext.tsx
    SidebarContext.tsx
  (pages)/                        # Route group for authenticated app
    layout.tsx
    assistant/
      page.tsx
      chat/[id]/page.tsx
    projects/
      page.tsx
      [id]/
        page.tsx
        assistant/chat/[chatId]/page.tsx
        tabular-reviews/[reviewId]/page.tsx
    workflows/
      page.tsx
      [id]/page.tsx
    tabular-reviews/
      page.tsx
      [id]/page.tsx
    account/
      layout.tsx, page.tsx
      models/page.tsx
  components/                      # App-router-scoped components
    assistant/   # ChatView, ChatInput, EditCard, AssistantMessage, …
    projects/    # ProjectExplorer, ProjectsOverview, ProjectPage, …
    tabular/     # TRTable, TRChatPanel, TRSidePanel, exportToExcel, …
    workflows/   # WorkflowList, NewWorkflowModal, WorkflowPromptEditor, …
    modals/      # credits-exhausted, delete-chats, simple-link-dialog
    shared/      # AppSidebar, DocView, DocxView, DocPanel, DocumentCard,
                 # FileDirectory, AddDocumentsModal, PeopleModal, types.ts, …
  hooks/         # useAssistantChat, useDocumentVersions,
                 # useFetchDocxBytes, useFetchSingleDoc,
                 # useGenerateChatTitle, useSelectedModel
  lib/
    mikeApi.ts             # Backend API client
    modelAvailability.ts
contexts/                          # Top-level (outside app/)
  AuthContext.tsx
  UserProfileContext.tsx
components/                        # Top-level shared (outside app/)
  providers.tsx
  site-logo.tsx
  ui/        # button, badge, input, dropdown-menu, cite-button, text-search-widget
  chat/      # mike-icon
lib/                               # Top-level shared lib
  db.ts, schema.ts                 # Drizzle client + mirrored schema
  auth.ts                          # Thin Auth.js helper (uses `auth()` from @/auth)
  storage.ts, fileConverter.ts
  types.ts, slug.ts, label.ts, utils.ts
scripts/
  convert-courts-to-ts.js
global.d.ts
```

## Notable conventions to be aware of

- **Two `components/` folders** in frontend: `frontend/src/app/components/` (App-Router-scoped, feature-organised) and `frontend/src/components/` (shadcn-style UI primitives + tiny shared widgets). They are **not duplicates** — pay attention to which one to import from.
- **Two `lib/` folders** in frontend: `frontend/src/app/lib/` (mikeApi client, model availability) vs `frontend/src/lib/` (Drizzle db client, schema mirror, auth helper, storage, types, utils). Same caveat.
- **Two `contexts/` folders** in frontend: `frontend/src/contexts/` (AuthContext, UserProfileContext — global) vs `frontend/src/app/contexts/` (ChatHistoryContext, SidebarContext — App-Router-scoped).
- Backend route file = top-level resource. Most cross-cutting logic lives in `backend/src/lib/`.
