import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { db } from "../db/client";
import {
  projects as projectsTable,
  projectSubfolders,
  documents,
  documentVersions,
  chats,
  tabularReviews,
  userProfiles,
} from "../db/schema";
import { eq, and, ne, inArray, asc, desc, sql, count } from "drizzle-orm";
import { listAllUsers } from "../lib/users";
import {
  attachActiveVersionPaths,
  attachLatestVersionNumbers,
} from "../lib/documentVersions";
import { downloadFile, uploadFile, storageKey } from "../lib/storage";
import { docxToPdf, convertedPdfKey } from "../lib/convert";
import { checkProjectAccess } from "../lib/access";
import { singleFileUpload } from "../lib/upload";

export const projectsRouter = Router();
const ALLOWED_TYPES = new Set(["pdf", "docx", "doc"]);

// ── Wire-shape helpers ────────────────────────────────────────────────────────

function projectToWire(p: {
  id: string;
  userId: string;
  name: string;
  cmNumber: string | null;
  visibility: string;
  sharedWith: unknown;
  createdAt: string;
  updatedAt: string;
}) {
  return {
    id: p.id,
    user_id: p.userId,
    name: p.name,
    cm_number: p.cmNumber,
    visibility: p.visibility,
    shared_with: p.sharedWith,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
}

function docToWire(d: {
  id: string;
  projectId: string | null;
  userId: string;
  filename: string;
  fileType: string | null;
  sizeBytes: number;
  pageCount: number | null;
  structureTree: unknown;
  status: string;
  folderId: string | null;
  createdAt: string;
  updatedAt: string;
  currentVersionId: string | null;
  [k: string]: unknown;
}) {
  return {
    id: d.id,
    project_id: d.projectId,
    user_id: d.userId,
    filename: d.filename,
    file_type: d.fileType,
    size_bytes: d.sizeBytes,
    page_count: d.pageCount,
    structure_tree: d.structureTree,
    status: d.status,
    folder_id: d.folderId,
    created_at: d.createdAt,
    updated_at: d.updatedAt,
    current_version_id: d.currentVersionId,
    // pass through any extra keys attached by attachActiveVersionPaths etc.
    ...(d.storage_path !== undefined ? { storage_path: d.storage_path } : {}),
    ...(d.pdf_storage_path !== undefined ? { pdf_storage_path: d.pdf_storage_path } : {}),
    ...(d.active_version_number !== undefined ? { active_version_number: d.active_version_number } : {}),
    ...(d.latest_version_number !== undefined ? { latest_version_number: d.latest_version_number } : {}),
  };
}

function folderToWire(f: {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  parentFolderId: string | null;
  createdAt: string;
  updatedAt: string;
}) {
  return {
    id: f.id,
    project_id: f.projectId,
    user_id: f.userId,
    name: f.name,
    parent_folder_id: f.parentFolderId,
    created_at: f.createdAt,
    updated_at: f.updatedAt,
  };
}

function chatToWire(c: {
  id: string;
  projectId: string | null;
  userId: string;
  title: string | null;
  createdAt: string;
}) {
  return {
    id: c.id,
    project_id: c.projectId,
    user_id: c.userId,
    title: c.title,
    created_at: c.createdAt,
  };
}

// GET /projects
projectsRouter.get("/", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string;

  try {
    const [ownProjects, sharedProjects] = await Promise.all([
      db
        .select()
        .from(projectsTable)
        .where(eq(projectsTable.userId, userId))
        .orderBy(desc(projectsTable.createdAt)),
      userEmail
        ? db
            .select()
            .from(projectsTable)
            .where(
              sql`${projectsTable.sharedWith} @> ${JSON.stringify([userEmail])}::jsonb AND ${projectsTable.userId} != ${userId}`,
            )
            .orderBy(desc(projectsTable.createdAt))
        : Promise.resolve([] as (typeof projectsTable.$inferSelect)[]),
    ]);

    const allProjects = [...ownProjects, ...sharedProjects].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    const result = await Promise.all(
      allProjects.map(async (p) => {
        const [docCount, chatCount, reviewCount] = await Promise.all([
          db
            .select({ cnt: count() })
            .from(documents)
            .where(eq(documents.projectId, p.id)),
          db
            .select({ cnt: count() })
            .from(chats)
            .where(eq(chats.projectId, p.id)),
          db
            .select({ cnt: count() })
            .from(tabularReviews)
            .where(eq(tabularReviews.projectId, p.id)),
        ]);
        return {
          ...projectToWire(p),
          is_owner: p.userId === userId,
          document_count: docCount[0]?.cnt ?? 0,
          chat_count: chatCount[0]?.cnt ?? 0,
          review_count: reviewCount[0]?.cnt ?? 0,
        };
      }),
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// POST /projects
projectsRouter.post("/", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { name, cm_number, shared_with } = req.body as {
    name: string;
    cm_number?: string;
    shared_with?: string[];
  };
  if (!name?.trim())
    return void res.status(400).json({ detail: "name is required" });

  try {
    const row = (
      await db
        .insert(projectsTable)
        .values({
          userId,
          name: name.trim(),
          cmNumber: cm_number ?? null,
          sharedWith: shared_with ?? [],
        })
        .returning()
    )[0];
    if (!row)
      return void res.status(500).json({ detail: "Failed to create project" });
    res.status(201).json({ ...projectToWire(row), documents: [] });
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /projects/:projectId
projectsRouter.get("/:projectId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string;
  const { projectId } = req.params;

  try {
    const project = (
      await db
        .select()
        .from(projectsTable)
        .where(eq(projectsTable.id, projectId))
        .limit(1)
    )[0];
    if (!project)
      return void res.status(404).json({ detail: "Project not found" });

    const sharedWith = Array.isArray(project.sharedWith)
      ? (project.sharedWith as string[])
      : [];
    const canAccess =
      project.userId === userId ||
      (userEmail && sharedWith.includes(userEmail));
    if (!canAccess)
      return void res.status(404).json({ detail: "Project not found" });

    const [rawDocs, rawFolders] = await Promise.all([
      db
        .select()
        .from(documents)
        .where(eq(documents.projectId, projectId))
        .orderBy(asc(documents.createdAt)),
      db
        .select()
        .from(projectSubfolders)
        .where(eq(projectSubfolders.projectId, projectId))
        .orderBy(asc(projectSubfolders.createdAt)),
    ]);

    const docsTyped = rawDocs.map((d) => ({
      ...d,
      // snake_case for lib helpers that read current_version_id
      current_version_id: d.currentVersionId,
    })) as unknown as { id: string; current_version_id?: string | null }[];

    await attachLatestVersionNumbers(undefined, docsTyped);
    await attachActiveVersionPaths(undefined, docsTyped);

    res.json({
      ...projectToWire(project),
      is_owner: project.userId === userId,
      documents: (docsTyped as unknown as Record<string, unknown>[]).map(
        (d) => docToWire(d as Parameters<typeof docToWire>[0]),
      ),
      folders: rawFolders.map(folderToWire),
    });
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /projects/:projectId/people
// Resolve the owner + every shared member to {email, display_name}. Used
// by the People modal so the UI can show display names where available
// and tag the current user as "You".
projectsRouter.get("/:projectId/people", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { projectId } = req.params;

  try {
    const project = (
      await db
        .select({
          id: projectsTable.id,
          userId: projectsTable.userId,
          sharedWith: projectsTable.sharedWith,
        })
        .from(projectsTable)
        .where(eq(projectsTable.id, projectId))
        .limit(1)
    )[0];
    if (!project)
      return void res.status(404).json({ detail: "Project not found" });

    const isOwner = project.userId === userId;
    const sharedWith = (
      Array.isArray(project.sharedWith)
        ? (project.sharedWith as string[])
        : []
    ).map((e) => e.toLowerCase());
    const isShared =
      !!userEmail && sharedWith.includes(userEmail.toLowerCase());
    if (!isOwner && !isShared)
      return void res.status(404).json({ detail: "Project not found" });

    // Pull every auth user via Drizzle. For larger deployments this should
    // page or be replaced with a bulk-by-id query, but it keeps things simple
    // while user counts are modest.
    const allUsers = await listAllUsers();
    const userByEmail = new Map<string, { id: string; email: string }>();
    const userById = new Map<string, { id: string; email: string }>();
    for (const u of allUsers) {
      if (!u.email) continue;
      const lower = u.email.toLowerCase();
      userByEmail.set(lower, { id: u.id, email: u.email });
      userById.set(u.id, { id: u.id, email: u.email });
    }

    const memberUserIds: string[] = [];
    for (const email of sharedWith) {
      const u = userByEmail.get(email);
      if (u) memberUserIds.push(u.id);
    }

    const profileIds = [project.userId, ...memberUserIds].filter(
      (x, i, arr) => arr.indexOf(x) === i,
    );

    const profileByUserId = new Map<
      string,
      { display_name: string | null; organisation: string | null }
    >();
    if (profileIds.length > 0) {
      const profiles = await db
        .select({
          userId: userProfiles.userId,
          displayName: userProfiles.displayName,
          organisation: userProfiles.organisation,
        })
        .from(userProfiles)
        .where(inArray(userProfiles.userId, profileIds));
      for (const p of profiles) {
        profileByUserId.set(p.userId, {
          display_name: p.displayName ?? null,
          organisation: p.organisation ?? null,
        });
      }
    }

    const ownerInfo = userById.get(project.userId);
    const owner = {
      user_id: project.userId,
      email: ownerInfo?.email ?? null,
      display_name: profileByUserId.get(project.userId)?.display_name ?? null,
    };
    const members = sharedWith.map((email) => {
      const u = userByEmail.get(email);
      const display_name = u
        ? (profileByUserId.get(u.id)?.display_name ?? null)
        : null;
      return { email, display_name };
    });

    res.json({ owner, members });
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// PATCH /projects/:projectId
projectsRouter.patch("/:projectId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { projectId } = req.params;

  try {
    const updates: Partial<typeof projectsTable.$inferInsert> & {
      updatedAt: string;
    } = { updatedAt: new Date().toISOString() };

    if (req.body.name != null) updates.name = req.body.name;
    if (req.body.cm_number != null) updates.cmNumber = req.body.cm_number;
    if (Array.isArray(req.body.shared_with)) {
      // Normalise: lowercase + dedupe + drop empties.
      const seen = new Set<string>();
      const cleaned: string[] = [];
      for (const raw of req.body.shared_with) {
        if (typeof raw !== "string") continue;
        const e = raw.trim().toLowerCase();
        if (!e || seen.has(e)) continue;
        seen.add(e);
        cleaned.push(e);
      }
      updates.sharedWith = cleaned;
    }

    const row = (
      await db
        .update(projectsTable)
        .set(updates)
        .where(
          and(eq(projectsTable.id, projectId), eq(projectsTable.userId, userId)),
        )
        .returning()
    )[0];
    if (!row)
      return void res.status(404).json({ detail: "Project not found" });

    const [rawDocs, rawFolders] = await Promise.all([
      db
        .select()
        .from(documents)
        .where(eq(documents.projectId, projectId))
        .orderBy(asc(documents.createdAt)),
      db
        .select()
        .from(projectSubfolders)
        .where(eq(projectSubfolders.projectId, projectId))
        .orderBy(asc(projectSubfolders.createdAt)),
    ]);

    const docsTyped = rawDocs.map((d) => ({
      ...d,
      current_version_id: d.currentVersionId,
    })) as unknown as { id: string; current_version_id?: string | null }[];

    await attachActiveVersionPaths(undefined, docsTyped);

    res.json({
      ...projectToWire(row),
      documents: (docsTyped as unknown as Record<string, unknown>[]).map(
        (d) => docToWire(d as Parameters<typeof docToWire>[0]),
      ),
      folders: rawFolders.map(folderToWire),
    });
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// DELETE /projects/:projectId
projectsRouter.delete("/:projectId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { projectId } = req.params;

  try {
    await db
      .delete(projectsTable)
      .where(
        and(eq(projectsTable.id, projectId), eq(projectsTable.userId, userId)),
      );
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /projects/:projectId/documents
projectsRouter.get("/:projectId/documents", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { projectId } = req.params;

  try {
    const access = await checkProjectAccess(projectId, userId, userEmail);
    if (!access.ok)
      return void res.status(404).json({ detail: "Project not found" });

    const rawDocs = await db
      .select()
      .from(documents)
      .where(eq(documents.projectId, projectId))
      .orderBy(asc(documents.createdAt));

    const docsTyped = rawDocs.map((d) => ({
      ...d,
      current_version_id: d.currentVersionId,
    })) as unknown as { id: string; current_version_id?: string | null }[];

    await attachActiveVersionPaths(undefined, docsTyped);
    res.json(
      (docsTyped as unknown as Record<string, unknown>[]).map((d) =>
        docToWire(d as Parameters<typeof docToWire>[0]),
      ),
    );
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// POST /projects/:projectId/documents/:documentId — assign or copy existing doc into project
projectsRouter.post(
  "/:projectId/documents/:documentId",
  requireAuth,
  async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { projectId, documentId } = req.params;

    try {
      const access = await checkProjectAccess(projectId, userId, userEmail);
      if (!access.ok)
        return void res.status(404).json({ detail: "Project not found" });

      // Adding-by-id pulls a doc into the project — only the doc's owner
      // is allowed to do that, so other people's standalone docs can't be
      // siphoned into a project the requester happens to share.
      const doc = (
        await db
          .select()
          .from(documents)
          .where(
            and(eq(documents.id, documentId), eq(documents.userId, userId)),
          )
          .limit(1)
      )[0];
      if (!doc)
        return void res.status(404).json({ detail: "Document not found" });

      // Already in this project — idempotent
      if (doc.projectId === projectId)
        return void res.json(docToWire({ ...doc, current_version_id: doc.currentVersionId } as Parameters<typeof docToWire>[0]));

      if (doc.projectId === null) {
        // Standalone → assign project_id
        const updated = (
          await db
            .update(documents)
            .set({ projectId, updatedAt: new Date().toISOString() })
            .where(eq(documents.id, documentId))
            .returning()
        )[0];
        if (!updated)
          return void res
            .status(500)
            .json({ detail: "Failed to update document" });
        return void res.json(docToWire({ ...updated, current_version_id: updated.currentVersionId } as Parameters<typeof docToWire>[0]));
      } else {
        // Belongs to another project → duplicate record AND copy the
        // underlying storage objects so each project's copy is fully
        // independent (edits/version bumps on one don't leak into the
        // other).
        const copy = (
          await db
            .insert(documents)
            .values({
              projectId,
              userId,
              filename: doc.filename,
              fileType: doc.fileType,
              sizeBytes: doc.sizeBytes,
              pageCount: doc.pageCount,
              structureTree: doc.structureTree,
              status: doc.status,
            })
            .returning()
        )[0];
        if (!copy)
          return void res
            .status(500)
            .json({ detail: "Failed to copy document" });

        let copyVersionRowId: string | null = null;
        if (doc.currentVersionId) {
          const srcV = (
            await db
              .select({
                storagePath: documentVersions.storagePath,
                pdfStoragePath: documentVersions.pdfStoragePath,
                versionNumber: documentVersions.versionNumber,
                displayName: documentVersions.displayName,
                source: documentVersions.source,
              })
              .from(documentVersions)
              .where(eq(documentVersions.id, doc.currentVersionId))
              .limit(1)
          )[0];
          if (srcV?.storagePath) {
            const srcBytes = await downloadFile(srcV.storagePath);
            if (!srcBytes) {
              return void res
                .status(500)
                .json({ detail: "Failed to read source document bytes" });
            }
            const newKey = storageKey(userId, copy.id, doc.filename);
            const contentType =
              doc.fileType === "pdf"
                ? "application/pdf"
                : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            await uploadFile(newKey, srcBytes, contentType);

            // PDFs share one object for source + display rendition. DOCX
            // store the converted PDF at a separate `converted-pdfs/` key —
            // copy that too if it exists so the copy renders without going
            // back through libreoffice.
            let newPdfPath: string | null = null;
            if (srcV.pdfStoragePath) {
              if (srcV.pdfStoragePath === srcV.storagePath) {
                newPdfPath = newKey;
              } else {
                const pdfBytes = await downloadFile(srcV.pdfStoragePath);
                if (pdfBytes) {
                  const newPdfKey = convertedPdfKey(userId, copy.id);
                  await uploadFile(newPdfKey, pdfBytes, "application/pdf");
                  newPdfPath = newPdfKey;
                }
              }
            }

            const newV = (
              await db
                .insert(documentVersions)
                .values({
                  documentId: copy.id,
                  storagePath: newKey,
                  pdfStoragePath: newPdfPath,
                  source: srcV.source ?? "upload",
                  versionNumber: srcV.versionNumber ?? 1,
                  displayName: srcV.displayName ?? doc.filename,
                })
                .returning({ id: documentVersions.id })
            )[0];
            copyVersionRowId = newV?.id ?? null;
            if (copyVersionRowId) {
              await db
                .update(documents)
                .set({ currentVersionId: copyVersionRowId })
                .where(eq(documents.id, copy.id));
            }
          }
        }
        return void res.status(201).json(docToWire({ ...copy, current_version_id: copy.currentVersionId } as Parameters<typeof docToWire>[0]));
      }
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
  },
);

// POST /projects/:projectId/documents
projectsRouter.post(
  "/:projectId/documents",
  requireAuth,
  singleFileUpload("file"),
  async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { projectId } = req.params;

    try {
      const access = await checkProjectAccess(projectId, userId, userEmail);
      if (!access.ok)
        return void res.status(404).json({ detail: "Project not found" });

      await handleDocumentUpload(req, res, userId, projectId);
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
  },
);

// GET /projects/:projectId/chats — every assistant chat under this project
// (any author with project access). Used by the project page's chat tab so
// it doesn't have to filter the global GET /chat list — and so collaborators
// see each other's chats inside the project even though those don't appear
// in the global list.
projectsRouter.get("/:projectId/chats", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { projectId } = req.params;

  try {
    const access = await checkProjectAccess(projectId, userId, userEmail);
    if (!access.ok)
      return void res.status(404).json({ detail: "Project not found" });

    const rows = await db
      .select()
      .from(chats)
      .where(eq(chats.projectId, projectId))
      .orderBy(desc(chats.createdAt));

    res.json(rows.map(chatToWire));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// ── Folder routes ─────────────────────────────────────────────────────────────

// POST /projects/:projectId/folders
projectsRouter.post("/:projectId/folders", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { projectId } = req.params;
  const { name, parent_folder_id } = req.body as {
    name: string;
    parent_folder_id?: string | null;
  };
  if (!name?.trim())
    return void res.status(400).json({ detail: "name is required" });

  try {
    const access = await checkProjectAccess(projectId, userId, userEmail);
    if (!access.ok)
      return void res.status(404).json({ detail: "Project not found" });

    // Verify parent folder belongs to this project
    if (parent_folder_id) {
      const parent = (
        await db
          .select({ id: projectSubfolders.id })
          .from(projectSubfolders)
          .where(
            and(
              eq(projectSubfolders.id, parent_folder_id),
              eq(projectSubfolders.projectId, projectId),
            ),
          )
          .limit(1)
      )[0];
      if (!parent)
        return void res
          .status(404)
          .json({ detail: "Parent folder not found" });
    }

    const row = (
      await db
        .insert(projectSubfolders)
        .values({
          projectId,
          userId,
          name: name.trim(),
          parentFolderId: parent_folder_id ?? null,
        })
        .returning()
    )[0];
    if (!row)
      return void res.status(500).json({ detail: "Failed to create folder" });
    res.status(201).json(folderToWire(row));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// PATCH /projects/:projectId/folders/:folderId
projectsRouter.patch(
  "/:projectId/folders/:folderId",
  requireAuth,
  async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { projectId, folderId } = req.params;
    const body = req.body as { name?: string; parent_folder_id?: string | null };

    try {
      const access = await checkProjectAccess(projectId, userId, userEmail);
      if (!access.ok)
        return void res.status(404).json({ detail: "Project not found" });

      const updates: Partial<typeof projectSubfolders.$inferInsert> & {
        updatedAt: string;
      } = { updatedAt: new Date().toISOString() };
      if (body.name != null) updates.name = body.name.trim();
      if ("parent_folder_id" in body) {
        // Cycle check: walk up the tree from the proposed parent to ensure folderId is not an ancestor
        if (body.parent_folder_id) {
          let cur: string | null = body.parent_folder_id;
          while (cur) {
            if (cur === folderId)
              return void res.status(400).json({
                detail:
                  "Cannot move a folder into itself or a descendant",
              });
            const parentRows: { parentFolderId: string | null }[] = await db
              .select({ parentFolderId: projectSubfolders.parentFolderId })
              .from(projectSubfolders)
              .where(eq(projectSubfolders.id, cur))
              .limit(1);
            cur = parentRows[0]?.parentFolderId ?? null;
          }
        }
        updates.parentFolderId = body.parent_folder_id ?? null;
      }

      const row = (
        await db
          .update(projectSubfolders)
          .set(updates)
          .where(
            and(
              eq(projectSubfolders.id, folderId),
              eq(projectSubfolders.projectId, projectId),
            ),
          )
          .returning()
      )[0];
      if (!row)
        return void res.status(404).json({ detail: "Folder not found" });
      res.json(folderToWire(row));
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
  },
);

// DELETE /projects/:projectId/folders/:folderId
projectsRouter.delete(
  "/:projectId/folders/:folderId",
  requireAuth,
  async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { projectId, folderId } = req.params;

    try {
      const access = await checkProjectAccess(projectId, userId, userEmail);
      if (!access.ok)
        return void res.status(404).json({ detail: "Project not found" });

      // Move direct documents to root before cascade-deleting subfolders
      await db
        .update(documents)
        .set({ folderId: null })
        .where(eq(documents.folderId, folderId));

      await db
        .delete(projectSubfolders)
        .where(
          and(
            eq(projectSubfolders.id, folderId),
            eq(projectSubfolders.projectId, projectId),
          ),
        );
      res.status(204).send();
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
  },
);

// PATCH /projects/:projectId/documents/:documentId/folder — move doc to a folder
projectsRouter.patch(
  "/:projectId/documents/:documentId/folder",
  requireAuth,
  async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { projectId, documentId } = req.params;
    const { folder_id } = req.body as { folder_id: string | null };

    try {
      const access = await checkProjectAccess(projectId, userId, userEmail);
      if (!access.ok)
        return void res.status(404).json({ detail: "Project not found" });

      const row = (
        await db
          .update(documents)
          .set({ folderId: folder_id ?? null, updatedAt: new Date().toISOString() })
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.projectId, projectId),
            ),
          )
          .returning()
      )[0];
      if (!row)
        return void res.status(404).json({ detail: "Document not found" });
      res.json(docToWire({ ...row, current_version_id: row.currentVersionId } as Parameters<typeof docToWire>[0]));
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
  },
);

export async function handleDocumentUpload(
  req: import("express").Request,
  res: import("express").Response,
  userId: string,
  projectId: string | null,
) {
  const file = req.file;
  if (!file) return void res.status(400).json({ detail: "file is required" });

  const filename = file.originalname;
  const suffix = filename.includes(".")
    ? filename.split(".").pop()!.toLowerCase()
    : "";
  if (!ALLOWED_TYPES.has(suffix))
    return void res.status(400).json({
      detail: `Unsupported file type: ${suffix}. Allowed: pdf, docx, doc`,
    });

  const content = file.buffer;

  const doc = (
    await db
      .insert(documents)
      .values({
        projectId: projectId ?? null,
        userId,
        filename,
        fileType: suffix,
        sizeBytes: content.byteLength,
        status: "processing",
      })
      .returning()
  )[0];

  if (!doc)
    return void res
      .status(500)
      .json({ detail: "Failed to create document record" });

  try {
    const docId = doc.id;
    const key = storageKey(userId, docId, filename);
    const contentType =
      suffix === "pdf"
        ? "application/pdf"
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    await uploadFile(
      key,
      content.buffer.slice(
        content.byteOffset,
        content.byteOffset + content.byteLength,
      ) as ArrayBuffer,
      contentType,
    );

    const rawBuf = content.buffer.slice(
      content.byteOffset,
      content.byteOffset + content.byteLength,
    ) as ArrayBuffer;
    const tree = await extractStructureTree(rawBuf, suffix, filename);
    const pageCount = suffix === "pdf" ? await countPdfPages(rawBuf) : null;

    // Convert DOCX/DOC → PDF for display. PDFs are their own rendition.
    let pdfStoragePath: string | null = null;
    if (suffix === "docx" || suffix === "doc") {
      try {
        const pdfBuf = await docxToPdf(content);
        const pdfKey = convertedPdfKey(userId, docId);
        await uploadFile(
          pdfKey,
          pdfBuf.buffer.slice(
            pdfBuf.byteOffset,
            pdfBuf.byteOffset + pdfBuf.byteLength,
          ) as ArrayBuffer,
          "application/pdf",
        );
        pdfStoragePath = pdfKey;
      } catch (err) {
        console.error(
          `[upload] DOCX→PDF conversion failed for ${filename}:`,
          err,
        );
      }
    } else if (suffix === "pdf") {
      pdfStoragePath = key;
    }

    // Storage paths live on document_versions — create the V1 row and
    // point documents.current_version_id at it.
    const versionRow = (
      await db
        .insert(documentVersions)
        .values({
          documentId: docId,
          storagePath: key,
          pdfStoragePath: pdfStoragePath,
          source: "upload",
          versionNumber: 1,
          displayName: filename,
        })
        .returning({ id: documentVersions.id })
    )[0];
    if (!versionRow) {
      throw new Error("Failed to record upload version");
    }

    await db
      .update(documents)
      .set({
        currentVersionId: versionRow.id,
        sizeBytes: content.byteLength,
        pageCount: pageCount,
        structureTree: tree ?? null,
        status: "ready",
        updatedAt: new Date().toISOString(),
      })
      .where(eq(documents.id, docId));

    const updated = (
      await db
        .select()
        .from(documents)
        .where(eq(documents.id, docId))
        .limit(1)
    )[0];
    const responseDoc = updated
      ? {
          ...docToWire({ ...updated, current_version_id: updated.currentVersionId } as Parameters<typeof docToWire>[0]),
          storage_path: key,
          pdf_storage_path: pdfStoragePath,
        }
      : updated;
    return void res.status(201).json(responseDoc);
  } catch (e) {
    await db
      .update(documents)
      .set({ status: "error" })
      .where(eq(documents.id, doc.id));
    return void res
      .status(500)
      .json({ detail: `Document processing failed: ${String(e)}` });
  }
}

async function countPdfPages(buf: ArrayBuffer): Promise<number | null> {
  try {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs" as string);
    const pdf = await (
      pdfjsLib as unknown as {
        getDocument: (opts: unknown) => {
          promise: Promise<{ numPages: number }>;
        };
      }
    ).getDocument({ data: new Uint8Array(buf) }).promise;
    return pdf.numPages;
  } catch {
    return null;
  }
}

async function extractStructureTree(
  content: ArrayBuffer,
  fileType: string,
  filename: string,
): Promise<unknown[] | null> {
  try {
    if (fileType === "pdf") {
      const pdfjsLib = await import(
        "pdfjs-dist/legacy/build/pdf.mjs" as string
      );
      const pdf = await (
        pdfjsLib as unknown as {
          getDocument: (opts: unknown) => {
            promise: Promise<{
              numPages: number;
              getOutline: () => Promise<{ title?: string }[]>;
            }>;
          };
        }
      ).getDocument({ data: new Uint8Array(content) }).promise;
      if (pdf.numPages <= 5) return null;
      const outline = await pdf.getOutline();
      if (outline?.length) {
        return outline.map((item, i) => ({
          id: `h1-${i}`,
          title: item.title ?? `Item ${i + 1}`,
          level: 1,
          page_number: null,
          children: [],
        }));
      }
      return Array.from({ length: pdf.numPages }, (_, i) => ({
        id: `page-${i + 1}`,
        title: `Page ${i + 1}`,
        level: 1,
        page_number: i + 1,
        children: [],
      }));
    } else {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({
        buffer: Buffer.from(content),
      });
      const lines = result.value.split("\n").filter((l) => l.trim());
      const nodes = lines
        .slice(0, 30)
        .map((line, i) => ({
          id: `h1-${i}`,
          title: line.slice(0, 100),
          level: 1,
          page_number: null,
          children: [],
        }));
      return nodes.length ? nodes : null;
    }
  } catch {
    return null;
  }
}
