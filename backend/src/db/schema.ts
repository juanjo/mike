import {
  pgTable,
  index,
  unique,
  uuid,
  text,
  integer,
  timestamp,
  type AnyPgColumn,
  foreignKey,
  jsonb,
  check,
  boolean,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Auth tables (new — replace Supabase auth.*)
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", { withTimezone: true, mode: "date" }),
  passwordHash: text("password_hash"),
  name: text("name"),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refreshToken: text("refresh_token"),
    accessToken: text("access_token"),
    expiresAt: integer("expires_at"),
    tokenType: text("token_type"),
    scope: text("scope"),
    idToken: text("id_token"),
    sessionState: text("session_state"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.provider, t.providerAccountId] }),
  }),
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.identifier, t.token] }),
  }),
);

// ---------------------------------------------------------------------------
// Legacy tables (introspected from bootstrap schema)
// ---------------------------------------------------------------------------

export const userProfiles = pgTable("user_profiles", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  displayName: text("display_name"),
  organisation: text(),
  tier: text().default('Free').notNull(),
  messageCreditsUsed: integer("message_credits_used").default(0).notNull(),
  creditsResetDate: timestamp("credits_reset_date", { withTimezone: true, mode: 'string' }).default(sql`(now() + '30 days'::interval)`).notNull(),
  tabularModel: text("tabular_model").default('gemini-3-flash-preview').notNull(),
  claudeApiKey: text("claude_api_key"),
  geminiApiKey: text("gemini_api_key"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_user_profiles_user").using("btree", table.userId.asc().nullsLast().op("uuid_ops")),
  unique("user_profiles_user_id_key").on(table.userId),
]);

export const projects = pgTable("projects", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  userId: text("user_id").notNull(),
  name: text().notNull(),
  cmNumber: text("cm_number"),
  visibility: text().default('private').notNull(),
  sharedWith: jsonb("shared_with").default([]).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_projects_user").using("btree", table.userId.asc().nullsLast().op("text_ops")),
  index("projects_shared_with_idx").using("gin", table.sharedWith.asc().nullsLast().op("jsonb_ops")),
]);

export const projectSubfolders = pgTable("project_subfolders", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  projectId: uuid("project_id").notNull(),
  userId: text("user_id").notNull(),
  name: text().notNull(),
  parentFolderId: uuid("parent_folder_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_project_subfolders_project").using("btree", table.projectId.asc().nullsLast().op("uuid_ops")),
  foreignKey({
    columns: [table.projectId],
    foreignColumns: [projects.id],
    name: "project_subfolders_project_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.parentFolderId],
    foreignColumns: [table.id],
    name: "project_subfolders_parent_folder_id_fkey"
  }).onDelete("cascade"),
]);

// documentVersions is declared before documents to avoid a circular TS reference.
// The FK documentVersions.documentId → documents is enforced in the DB (migration SQL)
// but omitted here to prevent TypeScript circular-initializer errors.
export const documentVersions = pgTable("document_versions", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  documentId: uuid("document_id").notNull(),
  storagePath: text("storage_path").notNull(),
  pdfStoragePath: text("pdf_storage_path"),
  source: text().default('upload').notNull(),
  versionNumber: integer("version_number"),
  displayName: text("display_name"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("document_versions_doc_vnum_idx").using("btree", table.documentId.asc().nullsLast().op("uuid_ops"), table.versionNumber.asc().nullsLast().op("int4_ops")),
  index("document_versions_document_id_idx").using("btree", table.documentId.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")),
  // document_versions_document_id_fkey — omitted here (circular ref); enforced in DB
  check("document_versions_source_check", sql`source = ANY (ARRAY['upload'::text, 'user_upload'::text, 'assistant_edit'::text, 'user_accept'::text, 'user_reject'::text, 'generated'::text])`),
]);

export const documents = pgTable("documents", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  projectId: uuid("project_id"),
  userId: text("user_id").notNull(),
  filename: text().notNull(),
  fileType: text("file_type"),
  sizeBytes: integer("size_bytes").default(0).notNull(),
  pageCount: integer("page_count"),
  structureTree: jsonb("structure_tree"),
  status: text().default('pending').notNull(),
  folderId: uuid("folder_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  currentVersionId: uuid("current_version_id"),
}, (table) => [
  index("idx_documents_project_folder").using("btree", table.projectId.asc().nullsLast().op("uuid_ops"), table.folderId.asc().nullsLast().op("uuid_ops")),
  index("idx_documents_user_project").using("btree", table.userId.asc().nullsLast().op("text_ops"), table.projectId.asc().nullsLast().op("uuid_ops")),
  foreignKey({
    columns: [table.projectId],
    foreignColumns: [projects.id],
    name: "documents_project_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.folderId],
    foreignColumns: [projectSubfolders.id],
    name: "documents_folder_id_fkey"
  }).onDelete("set null"),
  foreignKey({
    columns: [table.currentVersionId],
    foreignColumns: [documentVersions.id],
    name: "documents_current_version_id_fkey"
  }).onDelete("set null"),
]);

// chats declared before chatMessages; chatMessages uses deferred lambda for chats FK
export const chats = pgTable("chats", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  projectId: uuid("project_id"),
  userId: text("user_id").notNull(),
  title: text(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_chats_project").using("btree", table.projectId.asc().nullsLast().op("uuid_ops")),
  index("idx_chats_user").using("btree", table.userId.asc().nullsLast().op("text_ops")),
  foreignKey({
    columns: [table.projectId],
    foreignColumns: [projects.id],
    name: "chats_project_id_fkey"
  }).onDelete("cascade"),
]);

export const chatMessages = pgTable("chat_messages", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  chatId: uuid("chat_id").notNull(),
  role: text().notNull(),
  content: jsonb(),
  files: jsonb(),
  annotations: jsonb(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_chat_messages_chat").using("btree", table.chatId.asc().nullsLast().op("uuid_ops")),
  foreignKey({
    columns: [table.chatId],
    foreignColumns: [chats.id],
    name: "chat_messages_chat_id_fkey"
  }).onDelete("cascade"),
]);

export const documentEdits = pgTable("document_edits", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  documentId: uuid("document_id").notNull(),
  chatMessageId: uuid("chat_message_id"),
  versionId: uuid("version_id").notNull(),
  changeId: text("change_id").notNull(),
  delWId: text("del_w_id"),
  insWId: text("ins_w_id"),
  deletedText: text("deleted_text").default('').notNull(),
  insertedText: text("inserted_text").default('').notNull(),
  contextBefore: text("context_before"),
  contextAfter: text("context_after"),
  status: text().default('pending').notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
  index("document_edits_document_id_idx").using("btree", table.documentId.asc().nullsLast().op("uuid_ops"), table.createdAt.desc().nullsFirst().op("timestamptz_ops")),
  index("document_edits_message_id_idx").using("btree", table.chatMessageId.asc().nullsLast().op("uuid_ops")),
  index("document_edits_version_id_idx").using("btree", table.versionId.asc().nullsLast().op("uuid_ops")),
  foreignKey({
    columns: [table.documentId],
    foreignColumns: [documents.id],
    name: "document_edits_document_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.versionId],
    foreignColumns: [documentVersions.id],
    name: "document_edits_version_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.chatMessageId],
    foreignColumns: [chatMessages.id],
    name: "document_edits_chat_message_id_fkey"
  }).onDelete("set null"),
  check("document_edits_status_check", sql`status = ANY (ARRAY['pending'::text, 'accepted'::text, 'rejected'::text])`),
]);

export const workflows = pgTable("workflows", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  userId: text("user_id"),
  title: text().notNull(),
  type: text().notNull(),
  promptMd: text("prompt_md"),
  columnsConfig: jsonb("columns_config"),
  practice: text(),
  isSystem: boolean("is_system").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_workflows_user").using("btree", table.userId.asc().nullsLast().op("text_ops")),
]);

export const hiddenWorkflows = pgTable("hidden_workflows", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  userId: text("user_id").notNull(),
  workflowId: text("workflow_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_hidden_workflows_user").using("btree", table.userId.asc().nullsLast().op("text_ops")),
  unique("hidden_workflows_user_id_workflow_id_key").on(table.userId, table.workflowId),
]);

export const workflowShares = pgTable("workflow_shares", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  workflowId: uuid("workflow_id").notNull(),
  sharedByUserId: text("shared_by_user_id").notNull(),
  sharedWithEmail: text("shared_with_email").notNull(),
  allowEdit: boolean("allow_edit").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("workflow_shares_email_idx").using("btree", table.sharedWithEmail.asc().nullsLast().op("text_ops")),
  index("workflow_shares_workflow_id_idx").using("btree", table.workflowId.asc().nullsLast().op("uuid_ops")),
  foreignKey({
    columns: [table.workflowId],
    foreignColumns: [workflows.id],
    name: "workflow_shares_workflow_id_fkey"
  }).onDelete("cascade"),
  unique("workflow_shares_workflow_email_unique").on(table.workflowId, table.sharedWithEmail),
]);

export const tabularReviews = pgTable("tabular_reviews", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  projectId: uuid("project_id"),
  userId: text("user_id").notNull(),
  title: text(),
  columnsConfig: jsonb("columns_config"),
  workflowId: uuid("workflow_id"),
  practice: text(),
  sharedWith: jsonb("shared_with").default([]).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_tabular_reviews_project").using("btree", table.projectId.asc().nullsLast().op("uuid_ops")),
  index("idx_tabular_reviews_user").using("btree", table.userId.asc().nullsLast().op("text_ops")),
  index("tabular_reviews_shared_with_idx").using("gin", table.sharedWith.asc().nullsLast().op("jsonb_ops")),
  foreignKey({
    columns: [table.projectId],
    foreignColumns: [projects.id],
    name: "tabular_reviews_project_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.workflowId],
    foreignColumns: [workflows.id],
    name: "tabular_reviews_workflow_id_fkey"
  }).onDelete("set null"),
]);

export const tabularCells = pgTable("tabular_cells", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  reviewId: uuid("review_id").notNull(),
  documentId: uuid("document_id").notNull(),
  columnIndex: integer("column_index").notNull(),
  content: text(),
  citations: jsonb(),
  status: text().default('pending').notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("idx_tabular_cells_review").using("btree", table.reviewId.asc().nullsLast().op("uuid_ops"), table.documentId.asc().nullsLast().op("uuid_ops"), table.columnIndex.asc().nullsLast().op("int4_ops")),
  foreignKey({
    columns: [table.reviewId],
    foreignColumns: [tabularReviews.id],
    name: "tabular_cells_review_id_fkey"
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.documentId],
    foreignColumns: [documents.id],
    name: "tabular_cells_document_id_fkey"
  }).onDelete("cascade"),
]);

export const tabularReviewChats = pgTable("tabular_review_chats", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  reviewId: uuid("review_id").notNull(),
  userId: text("user_id").notNull(),
  title: text(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("tabular_review_chats_review_idx").using("btree", table.reviewId.asc().nullsLast().op("uuid_ops"), table.updatedAt.desc().nullsFirst().op("timestamptz_ops")),
  index("tabular_review_chats_user_idx").using("btree", table.userId.asc().nullsLast().op("text_ops")),
  foreignKey({
    columns: [table.reviewId],
    foreignColumns: [tabularReviews.id],
    name: "tabular_review_chats_review_id_fkey"
  }).onDelete("cascade"),
]);

export const tabularReviewChatMessages = pgTable("tabular_review_chat_messages", {
  id: uuid().defaultRandom().primaryKey().notNull(),
  chatId: uuid("chat_id").notNull(),
  role: text().notNull(),
  content: jsonb(),
  annotations: jsonb(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
  index("tabular_review_chat_messages_chat_idx").using("btree", table.chatId.asc().nullsLast().op("uuid_ops"), table.createdAt.asc().nullsLast().op("timestamptz_ops")),
  foreignKey({
    columns: [table.chatId],
    foreignColumns: [tabularReviewChats.id],
    name: "tabular_review_chat_messages_chat_id_fkey"
  }).onDelete("cascade"),
]);
