import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { db } from "../db/client";
import { workflows, workflowShares, hiddenWorkflows, userProfiles } from "../db/schema";
import { eq, and, inArray } from "drizzle-orm";
import { listAllUsers } from "../lib/users";

export const workflowsRouter = Router();

type WorkflowRecord = {
  id: string;
  user_id: string | null;
  is_system: boolean;
  [key: string]: unknown;
};

type WorkflowAccess =
  | {
      workflow: WorkflowRecord;
      allowEdit: boolean;
      isOwner: boolean;
    }
  | null;

function withWorkflowAccess<T extends Record<string, unknown>>(
  workflow: T,
  access: { allowEdit: boolean; isOwner: boolean; sharedByName?: string | null },
) {
  return {
    ...workflow,
    allow_edit: access.allowEdit,
    is_owner: access.isOwner,
    shared_by_name: access.sharedByName ?? null,
  };
}

function workflowToWire(w: typeof workflows.$inferSelect): WorkflowRecord {
  return {
    id: w.id,
    user_id: w.userId,
    title: w.title,
    type: w.type,
    prompt_md: w.promptMd,
    columns_config: w.columnsConfig,
    practice: w.practice,
    is_system: w.isSystem,
    created_at: w.createdAt,
  };
}

async function resolveWorkflowAccess(
  workflowId: string,
  userId: string,
  userEmail: string | null | undefined,
): Promise<WorkflowAccess> {
  const row = (
    await db
      .select()
      .from(workflows)
      .where(eq(workflows.id, workflowId))
      .limit(1)
  )[0];
  if (!row) return null;
  const workflowRecord = workflowToWire(row);
  if (workflowRecord.user_id === userId) {
    return { workflow: workflowRecord, allowEdit: true, isOwner: true };
  }

  const normalizedUserEmail = (userEmail ?? "").trim().toLowerCase();
  if (!normalizedUserEmail) return null;

  const share = (
    await db
      .select({ allowEdit: workflowShares.allowEdit })
      .from(workflowShares)
      .where(
        and(
          eq(workflowShares.workflowId, workflowId),
          eq(workflowShares.sharedWithEmail, normalizedUserEmail),
        ),
      )
      .limit(1)
  )[0];
  if (!share) return null;

  return { workflow: workflowRecord, allowEdit: !!share.allowEdit, isOwner: false };
}

// GET /workflows
workflowsRouter.get("/", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string;
  const { type } = req.query as { type?: string };

  try {
    // Own workflows
    const ownQuery = db
      .select()
      .from(workflows)
      .where(
        and(
          eq(workflows.userId, userId),
          eq(workflows.isSystem, false),
          ...(type ? [eq(workflows.type, type)] : []),
        ),
      )
      .orderBy(workflows.createdAt);
    const own = await ownQuery;

    // Shared workflows (where the current user's email appears in workflow_shares)
    const normalizedUserEmail = userEmail.trim().toLowerCase();
    const shares = await db
      .select({
        workflowId: workflowShares.workflowId,
        sharedByUserId: workflowShares.sharedByUserId,
        allowEdit: workflowShares.allowEdit,
      })
      .from(workflowShares)
      .where(eq(workflowShares.sharedWithEmail, normalizedUserEmail));

    let sharedWorkflows: Record<string, unknown>[] = [];
    if (shares.length > 0) {
      const sharedIds = shares.map((s) => s.workflowId as string);
      const sharedQuery = db
        .select()
        .from(workflows)
        .where(
          and(
            inArray(workflows.id, sharedIds),
            ...(type ? [eq(workflows.type, type)] : []),
          ),
        );
      const wfs = await sharedQuery;

      if (wfs.length > 0) {
        // Fetch sharer profiles
        const sharerIds = [...new Set(shares.map((s) => s.sharedByUserId).filter(Boolean))] as string[];
        const profiles = sharerIds.length > 0
          ? await db
              .select({ userId: userProfiles.userId, displayName: userProfiles.displayName })
              .from(userProfiles)
              .where(inArray(userProfiles.userId, sharerIds as `${string}-${string}-${string}-${string}-${string}`[]))
          : [];

        // Fetch sharer emails via Drizzle
        const allUsers = await listAllUsers();
        const userEmailById = new Map<string, string>();
        for (const u of allUsers) {
          if (u.email) userEmailById.set(u.id, u.email);
        }

        sharedWorkflows = wfs.map((wf) => {
          const share = shares.find((s) => s.workflowId === wf.id);
          const sharerId = share?.sharedByUserId;
          const profile = profiles.find((p) => p.userId === sharerId);
          const shared_by_name = profile?.displayName || (sharerId ? (userEmailById.get(sharerId) ?? null) : null);
          return withWorkflowAccess(workflowToWire(wf), {
            allowEdit: !!share?.allowEdit,
            isOwner: false,
            sharedByName: shared_by_name,
          });
        });
      }
    }

    const ownWithFlag = own.map((wf) =>
      withWorkflowAccess(workflowToWire(wf), { allowEdit: true, isOwner: true }),
    );
    res.json([...ownWithFlag, ...sharedWorkflows]);
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// POST /workflows
workflowsRouter.post("/", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { title, type, prompt_md, columns_config, practice } = req.body as {
    title: string;
    type: string;
    prompt_md?: string;
    columns_config?: unknown;
    practice?: string | null;
  };
  if (!title?.trim())
    return void res.status(400).json({ detail: "title is required" });
  if (!["assistant", "tabular"].includes(type))
    return void res
      .status(400)
      .json({ detail: "type must be 'assistant' or 'tabular'" });

  try {
    const row = (
      await db
        .insert(workflows)
        .values({
          userId,
          title: title.trim(),
          type,
          promptMd: prompt_md ?? null,
          columnsConfig: columns_config ?? null,
          practice: practice ?? null,
          isSystem: false,
        })
        .returning()
    )[0];
    if (!row) return void res.status(500).json({ detail: "Failed to create workflow" });
    res.status(201).json(workflowToWire(row));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

async function handleWorkflowUpdate(req: import("express").Request, res: import("express").Response) {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { workflowId } = req.params;
  const updates: Record<string, unknown> = {};
  if (req.body.title != null) updates.title = req.body.title;
  if (req.body.prompt_md != null) updates.promptMd = req.body.prompt_md;
  if (req.body.columns_config != null)
    updates.columnsConfig = req.body.columns_config;
  if ("practice" in req.body) updates.practice = req.body.practice ?? null;

  try {
    const access = await resolveWorkflowAccess(workflowId, userId, userEmail);
    if (!access || access.workflow.is_system || !access.allowEdit) {
      return void res
        .status(404)
        .json({ detail: "Workflow not found or not editable" });
    }
    const row = (
      await db
        .update(workflows)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .set(updates as any)
        .where(
          and(
            eq(workflows.id, workflowId),
            eq(workflows.isSystem, false),
          ),
        )
        .returning()
    )[0];
    if (!row)
      return void res
        .status(404)
        .json({ detail: "Workflow not found or not editable" });
    res.json(
      withWorkflowAccess(workflowToWire(row), {
        allowEdit: access.allowEdit,
        isOwner: access.isOwner,
      }),
    );
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
}

// PUT /workflows/:workflowId
workflowsRouter.put("/:workflowId", requireAuth, handleWorkflowUpdate);

// PATCH /workflows/:workflowId
workflowsRouter.patch("/:workflowId", requireAuth, handleWorkflowUpdate);

// DELETE /workflows/:workflowId
workflowsRouter.delete("/:workflowId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflowId } = req.params;
  try {
    await db
      .delete(workflows)
      .where(
        and(
          eq(workflows.id, workflowId),
          eq(workflows.userId, userId),
          eq(workflows.isSystem, false),
        ),
      );
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /workflows/hidden
workflowsRouter.get("/hidden", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  try {
    const rows = await db
      .select({ workflowId: hiddenWorkflows.workflowId })
      .from(hiddenWorkflows)
      .where(eq(hiddenWorkflows.userId, userId));
    res.json(rows.map((r) => r.workflowId));
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// POST /workflows/hidden
workflowsRouter.post("/hidden", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflow_id } = req.body as { workflow_id: string };
  if (!workflow_id?.trim())
    return void res.status(400).json({ detail: "workflow_id is required" });
  try {
    await db
      .insert(hiddenWorkflows)
      .values({ userId, workflowId: workflow_id })
      .onConflictDoNothing({ target: [hiddenWorkflows.userId, hiddenWorkflows.workflowId] });
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// DELETE /workflows/hidden/:workflowId
workflowsRouter.delete("/hidden/:workflowId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflowId } = req.params;
  try {
    await db
      .delete(hiddenWorkflows)
      .where(
        and(
          eq(hiddenWorkflows.userId, userId),
          eq(hiddenWorkflows.workflowId, workflowId),
        ),
      );
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /workflows/:workflowId
workflowsRouter.get("/:workflowId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const userEmail = res.locals.userEmail as string | undefined;
  const { workflowId } = req.params;
  try {
    const access = await resolveWorkflowAccess(workflowId, userId, userEmail);
    if (!access)
      return void res.status(404).json({ detail: "Workflow not found" });
    res.json(
      withWorkflowAccess(access.workflow, {
        allowEdit: access.allowEdit,
        isOwner: access.isOwner,
      }),
    );
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// GET /workflows/:workflowId/shares
workflowsRouter.get("/:workflowId/shares", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflowId } = req.params;
  try {
    const wf = (
      await db
        .select({ id: workflows.id })
        .from(workflows)
        .where(
          and(
            eq(workflows.id, workflowId),
            eq(workflows.userId, userId),
            eq(workflows.isSystem, false),
          ),
        )
        .limit(1)
    )[0];
    if (!wf) return void res.status(404).json({ detail: "Workflow not found or not editable" });

    const shares = await db
      .select({
        id: workflowShares.id,
        sharedWithEmail: workflowShares.sharedWithEmail,
        allowEdit: workflowShares.allowEdit,
        createdAt: workflowShares.createdAt,
      })
      .from(workflowShares)
      .where(eq(workflowShares.workflowId, workflowId))
      .orderBy(workflowShares.createdAt);

    res.json(
      shares.map((s) => ({
        id: s.id,
        shared_with_email: s.sharedWithEmail,
        allow_edit: s.allowEdit,
        created_at: s.createdAt,
      })),
    );
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// DELETE /workflows/:workflowId/shares/:shareId
workflowsRouter.delete("/:workflowId/shares/:shareId", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflowId, shareId } = req.params;
  try {
    const wf = (
      await db
        .select({ id: workflows.id })
        .from(workflows)
        .where(
          and(
            eq(workflows.id, workflowId),
            eq(workflows.userId, userId),
          ),
        )
        .limit(1)
    )[0];
    if (!wf) return void res.status(404).json({ detail: "Workflow not found" });

    await db
      .delete(workflowShares)
      .where(
        and(
          eq(workflowShares.id, shareId),
          eq(workflowShares.workflowId, workflowId),
        ),
      );
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});

// POST /workflows/:workflowId/share
workflowsRouter.post("/:workflowId/share", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const { workflowId } = req.params;
  const { emails, allow_edit } = req.body as { emails: string[]; allow_edit: boolean };

  if (!emails?.length) return void res.status(400).json({ detail: "emails is required" });

  try {
    // Verify ownership
    const wf = (
      await db
        .select({ id: workflows.id })
        .from(workflows)
        .where(
          and(
            eq(workflows.id, workflowId),
            eq(workflows.userId, userId),
            eq(workflows.isSystem, false),
          ),
        )
        .limit(1)
    )[0];
    if (!wf) return void res.status(404).json({ detail: "Workflow not found or not editable" });

    const rows = emails.map((email: string) => ({
      workflowId,
      sharedByUserId: userId,
      sharedWithEmail: email.trim().toLowerCase(),
      allowEdit: allow_edit ?? false,
    }));
    // Upsert on (workflow_id, shared_with_email) so re-sharing to the same
    // person updates the existing row instead of stacking duplicates.
    await db
      .insert(workflowShares)
      .values(rows)
      .onConflictDoUpdate({
        target: [workflowShares.workflowId, workflowShares.sharedWithEmail],
        set: { allowEdit: allow_edit ?? false },
      });

    res.status(204).send();
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
  }
});
