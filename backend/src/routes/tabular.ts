import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { listAllUsers } from "../lib/users";
import { downloadFile } from "../lib/storage";
import { loadActiveVersion } from "../lib/documentVersions";
import { normalizeDocxZipPaths } from "../lib/convert";
import {
    runLLMStream,
    TABULAR_TOOLS,
    type ChatMessage,
    type TabularCellStore,
} from "../lib/chatTools";
import { completeText, streamChatWithTools } from "../lib/llm";
import { getUserApiKeys, getUserModelSettings } from "../lib/userSettings";
import {
    checkProjectAccess,
    ensureReviewAccess,
    listAccessibleProjectIds,
} from "../lib/access";
import { db } from "../db/client";
import {
    tabularReviews,
    tabularReviewChats,
    tabularReviewChatMessages,
    tabularCells,
    documents,
    userProfiles,
} from "../db/schema";
import { eq, and, inArray, ne, desc, asc, sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Wire-shape helpers — Drizzle returns camelCase; API consumers expect snake_case
// ---------------------------------------------------------------------------

type TabularReviewRow = typeof tabularReviews.$inferSelect;
type TabularCellRow = typeof tabularCells.$inferSelect;
type TabularReviewChatRow = typeof tabularReviewChats.$inferSelect;
type TabularReviewChatMessageRow = typeof tabularReviewChatMessages.$inferSelect;

function tabularReviewToWire(r: TabularReviewRow) {
    return {
        id: r.id,
        user_id: r.userId,
        project_id: r.projectId ?? null,
        title: r.title ?? null,
        columns_config: r.columnsConfig ?? null,
        workflow_id: r.workflowId ?? null,
        practice: r.practice ?? null,
        shared_with: r.sharedWith ?? [],
        created_at: r.createdAt,
        updated_at: r.updatedAt,
    };
}

function cellToWire(c: TabularCellRow) {
    return {
        id: c.id,
        review_id: c.reviewId,
        document_id: c.documentId,
        column_index: c.columnIndex,
        content: c.content ?? null,
        status: c.status,
        created_at: c.createdAt,
    };
}

function chatToWire(c: TabularReviewChatRow) {
    return {
        id: c.id,
        review_id: c.reviewId,
        user_id: c.userId,
        title: c.title ?? null,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
    };
}

function chatMessageToWire(m: TabularReviewChatMessageRow) {
    return {
        id: m.id,
        chat_id: m.chatId,
        role: m.role,
        content: m.content ?? null,
        annotations: m.annotations ?? null,
        created_at: m.createdAt,
    };
}

/** Reshape a Drizzle tabularReviews row for lib/access helpers (need snake_case). */
function reviewForAccess(r: Pick<TabularReviewRow, "userId" | "projectId" | "sharedWith">) {
    return {
        user_id: r.userId,
        project_id: r.projectId ?? null,
        shared_with: Array.isArray(r.sharedWith) ? (r.sharedWith as string[]) : null,
    };
}

function formatPromptSuffix(format?: string, tags?: string[]): string {
    switch (format) {
        case "bulleted_list":
            return ' The "summary" field in your JSON response must be a markdown bulleted list only — no prose. Format: each item on its own line, prefixed with "* " (asterisk + single space), e.g.\n* First item\n* Second item\n* Third item';
        case "number":
            return ' The "summary" field in your JSON response must be a single number only. No units or explanation.';
        case "percentage":
            return ' The "summary" field in your JSON response must be a single percentage value only (e.g. 42%). No explanation.';
        case "monetary_amount":
            return ' The "summary" field in your JSON response must be the monetary value only, including currency symbol (e.g. $1,234.56). No explanation.';
        case "currency":
            return ' The "summary" field in your JSON response must contain only the currency code(s). Wrap each code in double square brackets, e.g. [[USD]] or [[EUR]]. No other text.';
        case "yes_no":
            return ' The "summary" field in your JSON response must be [[Yes]] or [[No]] only. The "reasoning" field MUST include an inline citation [[page:N||quote:verbatim excerpt ≤25 words]] pointing to the exact language in the document that supports the Yes/No answer.';
        case "date":
            return ' The "summary" field in your JSON response must be the date only in DD Month YYYY format (e.g. 1 January 2024). If a range, give both dates separated by an em dash. The "reasoning" field MUST include an inline citation [[page:N||quote:verbatim excerpt ≤25 words]] pointing to the exact place in the document where the date is found.';
        case "tag":
            return tags?.length
                ? ` The \"summary\" field in your JSON response must contain exactly one tag wrapped in double square brackets. Available tags: ${tags.map((t) => `[[${t}]]`).join(", ")}. No other text. The \"reasoning\" field MUST include an inline citation [[page:N||quote:verbatim excerpt ≤25 words]] pointing to the exact language in the document that supports the chosen tag.`
                : "";
        default:
            return "";
    }
}

export const tabularRouter = Router();

// GET /tabular-review
tabularRouter.get("/", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;

        // Optional ?project_id= scopes results to a single project. Project-page
        // callers pass it; the global tabular-reviews page omits it. We still
        // enforce access via listAccessibleProjectIds so a stranger can't request
        // an arbitrary project_id.
        const projectIdFilter =
            typeof req.query.project_id === "string" && req.query.project_id
                ? (req.query.project_id as string)
                : null;

        // Visible reviews = user's own + reviews in any accessible project.
        const projectIds = await listAccessibleProjectIds(userId, userEmail);

        if (projectIdFilter && !projectIds.includes(projectIdFilter)) {
            // No access to that project — also covers "project doesn't exist".
            return void res.json([]);
        }

        const sharedProjectIds = projectIdFilter ? [projectIdFilter] : projectIds;

        // Three sources to merge:
        //  - own:           reviews this user created
        //  - sharedProj:    reviews in a project the user has access to
        //  - sharedDirect:  standalone reviews (project_id null) where the
        //                   user's email is in tabular_reviews.shared_with
        const [ownRows, sharedRows, sharedDirectRows] = await Promise.all([
            projectIdFilter
                ? db
                      .select()
                      .from(tabularReviews)
                      .where(
                          and(
                              eq(tabularReviews.userId, userId),
                              eq(tabularReviews.projectId, projectIdFilter),
                          ),
                      )
                      .orderBy(desc(tabularReviews.createdAt))
                : db
                      .select()
                      .from(tabularReviews)
                      .where(eq(tabularReviews.userId, userId))
                      .orderBy(desc(tabularReviews.createdAt)),
            sharedProjectIds.length > 0
                ? db
                      .select()
                      .from(tabularReviews)
                      .where(
                          and(
                              inArray(tabularReviews.projectId, sharedProjectIds),
                              ne(tabularReviews.userId, userId),
                          ),
                      )
                      .orderBy(desc(tabularReviews.createdAt))
                : Promise.resolve([] as TabularReviewRow[]),
            // Skip the direct-share lookup when the caller is filtering to a
            // specific project — direct shares are inherently project-id-null.
            userEmail && !projectIdFilter
                ? db
                      .select()
                      .from(tabularReviews)
                      .where(
                          and(
                              sql`${tabularReviews.sharedWith} @> ${JSON.stringify([userEmail])}::jsonb`,
                              ne(tabularReviews.userId, userId),
                          ),
                      )
                      .orderBy(desc(tabularReviews.createdAt))
                : Promise.resolve([] as TabularReviewRow[]),
        ]);

        const seen = new Set<string>();
        const reviews: TabularReviewRow[] = [];
        for (const r of [...ownRows, ...sharedRows, ...sharedDirectRows]) {
            if (seen.has(r.id)) continue;
            seen.add(r.id);
            reviews.push(r);
        }

        // Fetch distinct document counts per review
        const reviewIds = reviews.map((r) => r.id);
        let docCounts: Record<string, number> = {};
        if (reviewIds.length > 0) {
            const cells = await db
                .select({ reviewId: tabularCells.reviewId, documentId: tabularCells.documentId })
                .from(tabularCells)
                .where(inArray(tabularCells.reviewId, reviewIds));
            const seenKeys = new Set<string>();
            for (const cell of cells) {
                const key = `${cell.reviewId}:${cell.documentId}`;
                if (!seenKeys.has(key)) {
                    seenKeys.add(key);
                    docCounts[cell.reviewId] = (docCounts[cell.reviewId] ?? 0) + 1;
                }
            }
        }

        res.json(
            reviews.map((r) => ({
                ...tabularReviewToWire(r),
                document_count: docCounts[r.id] ?? 0,
            })),
        );
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// POST /tabular-review
tabularRouter.post("/", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { title, document_ids, columns_config, workflow_id, project_id } =
            req.body as {
                title?: string;
                document_ids: string[];
                columns_config: { index: number; name: string; prompt: string }[];
                workflow_id?: string;
                project_id?: string;
            };

        if (project_id) {
            const access = await checkProjectAccess(project_id, userId, userEmail);
            if (!access.ok)
                return void res.status(404).json({ detail: "Project not found" });
        }

        const review = (
            await db
                .insert(tabularReviews)
                .values({
                    userId,
                    title: title ?? null,
                    columnsConfig: columns_config,
                    projectId: project_id ?? null,
                    workflowId: workflow_id ?? null,
                })
                .returning()
        )[0];
        if (!review)
            return void res.status(500).json({ detail: "Failed to create review" });

        const cells = document_ids.flatMap((docId) =>
            columns_config.map((col) => ({
                reviewId: review.id,
                documentId: docId,
                columnIndex: col.index,
                status: "pending",
            })),
        );
        if (cells.length) await db.insert(tabularCells).values(cells);

        res.status(201).json(tabularReviewToWire(review));
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// POST /tabular-review/prompt (must come before /:reviewId routes)
tabularRouter.post("/prompt", requireAuth, async (req, res) => {
    const userId = res.locals.userId as string;
    const title =
        typeof req.body.title === "string" ? req.body.title.trim() : "";
    if (!title)
        return void res.status(400).json({ detail: "title is required" });

    const format: string =
        typeof req.body.format === "string" ? req.body.format : "text";
    const documentName: string =
        typeof req.body.documentName === "string"
            ? req.body.documentName.trim()
            : "";
    const tags: string[] = Array.isArray(req.body.tags)
        ? req.body.tags.filter((t: unknown) => typeof t === "string")
        : [];

    const formatDescriptions: Record<string, string> = {
        text: "free-form text",
        bulleted_list: "a bulleted list",
        number: "a single number",
        percentage: "a percentage value",
        monetary_amount: "a monetary amount",
        currency: "a currency code",
        yes_no: "Yes or No",
        date: "a date",
        tag: tags.length ? `one of these tags: ${tags.join(", ")}` : "a tag",
    };
    const formatHint = formatDescriptions[format] ?? "free-form text";
    const tagsNote =
        format === "tag" && tags.length
            ? `\nAvailable tags: ${tags.join(", ")}`
            : "";
    const docNote = documentName ? `\nDocument type/name: ${documentName}` : "";

    const userMessage =
        `Column title: ${title}` +
        docNote +
        `\nExpected response format: ${formatHint}` +
        tagsNote +
        `\n\nWrite the best extraction prompt for a legal tabular review column with this title. ` +
        `Do NOT include any instruction about the response format in the prompt — ` +
        `format handling is applied separately and must not be duplicated inside the prompt text.`;

    try {
        const { title_model, api_keys } = await getUserModelSettings(userId);
        const raw = await completeText({
            model: title_model,
            systemPrompt:
                'You write high-quality column prompts for legal tabular review workflows. Return only valid JSON with a single field: {"prompt": string}. The prompt you write must focus solely on what to extract — never on how to format the response.',
            user: userMessage,
            maxTokens: 512,
            apiKeys: api_keys,
        });
        const parsed = JSON.parse(
            raw
                .replace(/^```(?:json)?\n?/i, "")
                .replace(/\n?```$/, "")
                .trim(),
        ) as { prompt?: unknown };
        if (typeof parsed.prompt === "string" && parsed.prompt.trim()) {
            res.json({ prompt: parsed.prompt.trim(), source: "llm" });
        } else {
            res.status(502).json({ detail: "LLM returned an empty prompt" });
        }
    } catch {
        res.status(502).json({ detail: "Failed to generate prompt from LLM" });
    }
});

// GET /tabular-review/:reviewId
tabularRouter.get("/:reviewId", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { reviewId } = req.params;

        const review = (
            await db
                .select()
                .from(tabularReviews)
                .where(eq(tabularReviews.id, reviewId))
                .limit(1)
        )[0];
        if (!review)
            return void res.status(404).json({ detail: "Review not found" });
        const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
        if (!access.ok)
            return void res.status(404).json({ detail: "Review not found" });

        const cells = await db
            .select()
            .from(tabularCells)
            .where(eq(tabularCells.reviewId, reviewId));

        const docIds = [...new Set(cells.map((c) => c.documentId))];
        let docsRows: (typeof documents.$inferSelect)[] = [];
        if (docIds.length > 0) {
            docsRows = await db
                .select()
                .from(documents)
                .where(inArray(documents.id, docIds));
        } else if (review.projectId) {
            docsRows = await db
                .select()
                .from(documents)
                .where(eq(documents.projectId, review.projectId))
                .orderBy(asc(documents.createdAt));
        }

        res.json({
            review: { ...tabularReviewToWire(review), is_owner: access.isOwner },
            cells: cells.map((cell) => ({
                ...cellToWire(cell),
                content: parseCellContent(cell.content),
            })),
            documents: docsRows.map((d) => ({
                id: d.id,
                project_id: d.projectId ?? null,
                user_id: d.userId,
                filename: d.filename,
                file_type: d.fileType ?? null,
                size_bytes: d.sizeBytes,
                page_count: d.pageCount ?? null,
                status: d.status,
                folder_id: d.folderId ?? null,
                created_at: d.createdAt,
                updated_at: d.updatedAt,
            })),
        });
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// GET /tabular-review/:reviewId/people
// Owner email + display_name plus member display_names — the analog of
// /projects/:id/people. Used by the standalone TR detail page's People
// modal so the roster can show display_names alongside emails.
tabularRouter.get("/:reviewId/people", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { reviewId } = req.params;

        const review = (
            await db
                .select({
                    id: tabularReviews.id,
                    userId: tabularReviews.userId,
                    projectId: tabularReviews.projectId,
                    sharedWith: tabularReviews.sharedWith,
                })
                .from(tabularReviews)
                .where(eq(tabularReviews.id, reviewId))
                .limit(1)
        )[0];
        if (!review)
            return void res.status(404).json({ detail: "Review not found" });
        const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
        if (!access.ok)
            return void res.status(404).json({ detail: "Review not found" });

        const sharedWith: string[] = (
            Array.isArray(review.sharedWith)
                ? (review.sharedWith as string[])
                : []
        ).map((e) => (e ?? "").toLowerCase());

        // Same pattern as /projects/:id/people: walk users to map emails
        // to user_ids, then pull display_names from user_profiles by user_id.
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

        const profileIds = [review.userId, ...memberUserIds].filter(
            (x, i, arr) => arr.indexOf(x) === i,
        );

        const profileByUserId = new Map<string, string | null>();
        if (profileIds.length > 0) {
            const profiles = await db
                .select({ userId: userProfiles.userId, displayName: userProfiles.displayName })
                .from(userProfiles)
                .where(inArray(userProfiles.userId, profileIds));
            for (const p of profiles) {
                profileByUserId.set(p.userId, p.displayName ?? null);
            }
        }

        const ownerInfo = userById.get(review.userId);
        res.json({
            owner: {
                user_id: review.userId,
                email: ownerInfo?.email ?? null,
                display_name: profileByUserId.get(review.userId) ?? null,
            },
            members: sharedWith.map((email) => {
                const u = userByEmail.get(email);
                const display_name = u ? (profileByUserId.get(u.id) ?? null) : null;
                return { email, display_name };
            }),
        });
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// PATCH /tabular-review/:reviewId
tabularRouter.patch("/:reviewId", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { reviewId } = req.params;

        const updateSet: Partial<typeof tabularReviews.$inferInsert> = {};
        if (req.body.title != null) updateSet.title = req.body.title;
        if (req.body.columns_config != null)
            updateSet.columnsConfig = req.body.columns_config;
        if (req.body.project_id !== undefined)
            updateSet.projectId = req.body.project_id;
        // shared_with edits are owner-only — gated below after we know who's
        // making the call. Normalize lowercase + dedupe + drop empties.
        let sharedWithUpdate: string[] | undefined;
        if (Array.isArray(req.body.shared_with)) {
            const seen = new Set<string>();
            const cleaned: string[] = [];
            for (const raw of req.body.shared_with) {
                if (typeof raw !== "string") continue;
                const e = raw.trim().toLowerCase();
                if (!e || seen.has(e)) continue;
                seen.add(e);
                cleaned.push(e);
            }
            sharedWithUpdate = cleaned;
        }
        updateSet.updatedAt = new Date().toISOString();

        const existingReview = (
            await db
                .select()
                .from(tabularReviews)
                .where(eq(tabularReviews.id, reviewId))
                .limit(1)
        )[0];
        if (!existingReview)
            return void res.status(404).json({ detail: "Review not found" });
        const access = await ensureReviewAccess(reviewForAccess(existingReview), userId, userEmail);
        if (!access.ok)
            return void res.status(404).json({ detail: "Review not found" });
        if (sharedWithUpdate !== undefined) {
            if (!access.isOwner)
                return void res
                    .status(403)
                    .json({ detail: "Only the review owner can change sharing" });
            updateSet.sharedWith = sharedWithUpdate;
        }

        const updatedReview = (
            await db
                .update(tabularReviews)
                .set(updateSet)
                .where(eq(tabularReviews.id, reviewId))
                .returning()
        )[0];
        if (!updatedReview)
            return void res.status(500).json({ detail: "Failed to update review" });

        if (
            Array.isArray(req.body.columns_config) ||
            Array.isArray(req.body.document_ids)
        ) {
            const existingCells = await db
                .select({ documentId: tabularCells.documentId, columnIndex: tabularCells.columnIndex })
                .from(tabularCells)
                .where(eq(tabularCells.reviewId, reviewId));

            const existingKeys = new Set(
                existingCells.map(
                    (cell) => `${cell.documentId}:${cell.columnIndex}`,
                ),
            );

            let documentIds: string[];

            if (Array.isArray(req.body.document_ids)) {
                // document_ids is the new source of truth — delete removed docs' cells
                const newDocIds = req.body.document_ids as string[];
                const existingDocIds = existingCells.map((cell) => cell.documentId);
                const removedDocIds = existingDocIds.filter(
                    (id) => !newDocIds.includes(id),
                );

                if (removedDocIds.length > 0) {
                    await db
                        .delete(tabularCells)
                        .where(
                            and(
                                eq(tabularCells.reviewId, reviewId),
                                inArray(tabularCells.documentId, removedDocIds),
                            ),
                        );
                }

                documentIds = newDocIds;
            } else {
                // No document change — derive from existing cells
                documentIds = [
                    ...new Set(existingCells.map((cell) => cell.documentId)),
                ];
                if (documentIds.length === 0 && existingReview.projectId) {
                    const projectDocs = await db
                        .select({ id: documents.id })
                        .from(documents)
                        .where(eq(documents.projectId, existingReview.projectId));
                    documentIds = projectDocs.map((doc) => doc.id);
                }
            }

            const activeColumns = Array.isArray(req.body.columns_config)
                ? req.body.columns_config
                : ((updatedReview.columnsConfig ?? []) as { index: number }[]);
            const newCells = documentIds.flatMap((documentId) =>
                (activeColumns as { index: number }[])
                    .filter(
                        (column) =>
                            !existingKeys.has(`${documentId}:${column.index}`),
                    )
                    .map((column) => ({
                        reviewId,
                        documentId,
                        columnIndex: column.index,
                        status: "pending",
                    })),
            );

            if (newCells.length > 0) {
                await db.insert(tabularCells).values(newCells);
            }
        }

        res.json(tabularReviewToWire(updatedReview));
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// DELETE /tabular-review/:reviewId
tabularRouter.delete("/:reviewId", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const { reviewId } = req.params;
        await db
            .delete(tabularReviews)
            .where(
                and(
                    eq(tabularReviews.id, reviewId),
                    eq(tabularReviews.userId, userId),
                ),
            );
        res.status(204).send();
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// POST /tabular-review/:reviewId/clear-cells
// Reset cells to an empty/pending state for the given document_ids. Does not
// delete the rows — it blanks `content` and sets `status` back to "pending".
tabularRouter.post("/:reviewId/clear-cells", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { reviewId } = req.params;
        const { document_ids } = req.body as { document_ids?: string[] };

        if (!Array.isArray(document_ids) || document_ids.length === 0)
            return void res
                .status(400)
                .json({ detail: "document_ids is required" });

        const review = (
            await db
                .select({
                    id: tabularReviews.id,
                    userId: tabularReviews.userId,
                    projectId: tabularReviews.projectId,
                    sharedWith: tabularReviews.sharedWith,
                })
                .from(tabularReviews)
                .where(eq(tabularReviews.id, reviewId))
                .limit(1)
        )[0];
        if (!review)
            return void res.status(404).json({ detail: "Review not found" });
        const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
        if (!access.ok)
            return void res.status(404).json({ detail: "Review not found" });

        await db
            .update(tabularCells)
            .set({ content: null, status: "pending" })
            .where(
                and(
                    eq(tabularCells.reviewId, reviewId),
                    inArray(tabularCells.documentId, document_ids),
                ),
            );
        res.status(204).send();
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// POST /tabular-review/:reviewId/regenerate-cell
tabularRouter.post(
    "/:reviewId/regenerate-cell",
    requireAuth,
    async (req, res) => {
        try {
            const userId = res.locals.userId as string;
            const userEmail = res.locals.userEmail as string | undefined;
            const { reviewId } = req.params;
            const { document_id, column_index } = req.body as {
                document_id: string;
                column_index: number;
            };

            if (!document_id || column_index == null)
                return void res
                    .status(400)
                    .json({ detail: "document_id and column_index are required" });

            const review = (
                await db
                    .select()
                    .from(tabularReviews)
                    .where(eq(tabularReviews.id, reviewId))
                    .limit(1)
            )[0];
            if (!review)
                return void res.status(404).json({ detail: "Review not found" });
            const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
            if (!access.ok)
                return void res.status(404).json({ detail: "Review not found" });

            const column = (
                (review.columnsConfig ?? []) as {
                    index: number;
                    name: string;
                    prompt: string;
                    format?: string;
                    tags?: string[];
                }[]
            ).find((c) => c.index === column_index);
            if (!column)
                return void res.status(400).json({ detail: "Column not found" });

            const doc = (
                await db
                    .select({
                        id: documents.id,
                        filename: documents.filename,
                        fileType: documents.fileType,
                    })
                    .from(documents)
                    .where(eq(documents.id, document_id))
                    .limit(1)
            )[0];
            if (!doc)
                return void res.status(404).json({ detail: "Document not found" });
            const docActive = await loadActiveVersion(document_id);

            await db
                .update(tabularCells)
                .set({ status: "generating", content: null })
                .where(
                    and(
                        eq(tabularCells.reviewId, reviewId),
                        eq(tabularCells.documentId, document_id),
                        eq(tabularCells.columnIndex, column_index),
                    ),
                );

            let markdown = "";
            if (docActive) {
                const buf = await downloadFile(docActive.storage_path);
                if (buf) {
                    try {
                        markdown =
                            doc.fileType === "pdf"
                                ? await extractPdfMarkdown(buf)
                                : await extractDocxMarkdown(buf);
                    } catch (err) {
                        console.error(
                            `[regenerate-cell] extraction error doc=${document_id}`,
                            err,
                        );
                    }
                }
            }

            const { tabular_model, api_keys } = await getUserModelSettings(userId);
            const result = await queryGemini(
                tabular_model,
                doc.filename,
                markdown,
                column.prompt,
                column.format,
                column.tags,
                api_keys,
            );

            if (!result) {
                await db
                    .update(tabularCells)
                    .set({ status: "error" })
                    .where(
                        and(
                            eq(tabularCells.reviewId, reviewId),
                            eq(tabularCells.documentId, document_id),
                            eq(tabularCells.columnIndex, column_index),
                        ),
                    );
                return void res.status(500).json({ detail: "Generation failed" });
            }

            await db
                .update(tabularCells)
                .set({ content: JSON.stringify(result), status: "done" })
                .where(
                    and(
                        eq(tabularCells.reviewId, reviewId),
                        eq(tabularCells.documentId, document_id),
                        eq(tabularCells.columnIndex, column_index),
                    ),
                );

            res.json(result);
        } catch (err) {
            res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
        }
    },
);

// POST /tabular-review/:reviewId/generate
tabularRouter.post("/:reviewId/generate", requireAuth, async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { reviewId } = req.params;

    const review = (
        await db
            .select()
            .from(tabularReviews)
            .where(eq(tabularReviews.id, reviewId))
            .limit(1)
    )[0];
    if (!review)
        return void res.status(404).json({ detail: "Review not found" });
    const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
    if (!access.ok)
        return void res.status(404).json({ detail: "Review not found" });

    const columns: {
        index: number;
        name: string;
        prompt: string;
        format?: string;
        tags?: string[];
    }[] = (review.columnsConfig ?? []) as {
        index: number;
        name: string;
        prompt: string;
        format?: string;
        tags?: string[];
    }[];
    if (columns.length === 0)
        return void res.status(400).json({ detail: "No columns configured" });

    const cells = await db
        .select()
        .from(tabularCells)
        .where(eq(tabularCells.reviewId, reviewId));

    const cellMap = new Map<string, TabularCellRow>();
    for (const cell of cells)
        cellMap.set(`${cell.documentId}:${cell.columnIndex}`, cell);

    const docIds = [...new Set(cells.map((c) => c.documentId))];
    let docs: { id: string; filename: string; fileType: string | null; pageCount: number | null }[] = [];
    if (docIds.length > 0) {
        docs = await db
            .select({
                id: documents.id,
                filename: documents.filename,
                fileType: documents.fileType,
                pageCount: documents.pageCount,
            })
            .from(documents)
            .where(inArray(documents.id, docIds));
    } else if (review.projectId) {
        docs = await db
            .select({
                id: documents.id,
                filename: documents.filename,
                fileType: documents.fileType,
                pageCount: documents.pageCount,
            })
            .from(documents)
            .where(eq(documents.projectId, review.projectId))
            .orderBy(asc(documents.createdAt));
    }

    const { tabular_model, api_keys } = await getUserModelSettings(userId);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const write = (line: string) => res.write(line);

    try {
        await Promise.all(
            docs.map(async (doc) => {
                const docId = doc.id;
                const filename = doc.filename;
                let markdown = "";

                const active = await loadActiveVersion(docId);
                if (active) {
                    const buf = await downloadFile(active.storage_path);
                    if (buf) {
                        try {
                            markdown =
                                doc.fileType === "pdf"
                                    ? await extractPdfMarkdown(buf)
                                    : await extractDocxMarkdown(buf);
                        } catch (err) {
                            console.error(
                                `[tabular/generate] extraction error doc=${docId}`,
                                err,
                            );
                        }
                    }
                }

                // Filter to only columns that need processing
                const columnsToProcess = columns.filter((col) => {
                    const cell = cellMap.get(`${docId}:${col.index}`);
                    return !(cell?.status === "done" && cell?.content);
                });
                if (columnsToProcess.length === 0) return;

                // Mark all as generating upfront
                for (const col of columnsToProcess) {
                    write(
                        `data: ${JSON.stringify({ type: "cell_update", document_id: docId, column_index: col.index, content: null, status: "generating" })}\n\n`,
                    );
                    const existingCell = cellMap.get(`${docId}:${col.index}`);
                    if (existingCell) {
                        await db
                            .update(tabularCells)
                            .set({ status: "generating", content: null })
                            .where(eq(tabularCells.id, existingCell.id));
                    } else {
                        await db.insert(tabularCells).values({
                            reviewId,
                            documentId: docId,
                            columnIndex: col.index,
                            status: "generating",
                        });
                    }
                }

                // Single LLM call for all columns, streaming one JSON line per column
                const receivedColumns = new Set<number>();
                try {
                    await queryGeminiAllColumns(
                        tabular_model,
                        filename,
                        markdown,
                        columnsToProcess,
                        async (columnIndex, result) => {
                            receivedColumns.add(columnIndex);
                            await db
                                .update(tabularCells)
                                .set({
                                    content: JSON.stringify(result),
                                    status: "done",
                                })
                                .where(
                                    and(
                                        eq(tabularCells.reviewId, reviewId),
                                        eq(tabularCells.documentId, docId),
                                        eq(tabularCells.columnIndex, columnIndex),
                                    ),
                                );
                            write(
                                `data: ${JSON.stringify({ type: "cell_update", document_id: docId, column_index: columnIndex, content: result, status: "done" })}\n\n`,
                            );
                        },
                        api_keys,
                    );
                } catch (err) {
                    console.error(
                        `[tabular/generate] queryGeminiAllColumns error doc=${docId}`,
                        err,
                    );
                }

                // Mark any columns the LLM didn't return as error
                for (const col of columnsToProcess) {
                    if (!receivedColumns.has(col.index)) {
                        await db
                            .update(tabularCells)
                            .set({ status: "error" })
                            .where(
                                and(
                                    eq(tabularCells.reviewId, reviewId),
                                    eq(tabularCells.documentId, docId),
                                    eq(tabularCells.columnIndex, col.index),
                                ),
                            );
                        write(
                            `data: ${JSON.stringify({ type: "cell_update", document_id: docId, column_index: col.index, content: null, status: "error" })}\n\n`,
                        );
                    }
                }
            }),
        );

        write("data: [DONE]\n\n");
    } catch (err) {
        console.error("[tabular/generate] stream error", err);
        try {
            write(
                `data: ${JSON.stringify({ type: "error", message: String(err) })}\n\ndata: [DONE]\n\n`,
            );
        } catch {
            /* ignore */
        }
    } finally {
        res.end();
    }
});

// GET /tabular-review/:reviewId/chats — list chats (metadata only, no messages)
tabularRouter.get("/:reviewId/chats", requireAuth, async (req, res) => {
    try {
        const userId = res.locals.userId as string;
        const userEmail = res.locals.userEmail as string | undefined;
        const { reviewId } = req.params;

        // Verify access (owner or shared-project member).
        const review = (
            await db
                .select({
                    id: tabularReviews.id,
                    userId: tabularReviews.userId,
                    projectId: tabularReviews.projectId,
                    sharedWith: tabularReviews.sharedWith,
                })
                .from(tabularReviews)
                .where(eq(tabularReviews.id, reviewId))
                .limit(1)
        )[0];
        if (!review)
            return void res.status(404).json({ detail: "Review not found" });
        const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
        if (!access.ok)
            return void res.status(404).json({ detail: "Review not found" });

        // Show every member's chats for the review (collaborative), not just
        // the requester's. Per-chat access is gated above by review access.
        const chats = await db
            .select({
                id: tabularReviewChats.id,
                title: tabularReviewChats.title,
                createdAt: tabularReviewChats.createdAt,
                updatedAt: tabularReviewChats.updatedAt,
                userId: tabularReviewChats.userId,
            })
            .from(tabularReviewChats)
            .where(eq(tabularReviewChats.reviewId, reviewId))
            .orderBy(desc(tabularReviewChats.updatedAt));

        res.json(
            chats.map((c) => ({
                id: c.id,
                title: c.title ?? null,
                created_at: c.createdAt,
                updated_at: c.updatedAt,
                user_id: c.userId,
            })),
        );
    } catch (err) {
        res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
    }
});

// DELETE /tabular-review/:reviewId/chats/:chatId — delete a single chat
tabularRouter.delete(
    "/:reviewId/chats/:chatId",
    requireAuth,
    async (req, res) => {
        try {
            const userId = res.locals.userId as string;
            const { chatId } = req.params;
            // Owner-only delete — sibling collaborators shouldn't be able to wipe
            // each other's threads.
            await db
                .delete(tabularReviewChats)
                .where(
                    and(
                        eq(tabularReviewChats.id, chatId),
                        eq(tabularReviewChats.userId, userId),
                    ),
                );
            res.status(204).send();
        } catch (err) {
            res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
        }
    },
);

// GET /tabular-review/:reviewId/chats/:chatId/messages — messages for a single chat
tabularRouter.get(
    "/:reviewId/chats/:chatId/messages",
    requireAuth,
    async (req, res) => {
        try {
            const userId = res.locals.userId as string;
            const userEmail = res.locals.userEmail as string | undefined;
            const { reviewId, chatId } = req.params;

            const review = (
                await db
                    .select({
                        id: tabularReviews.id,
                        userId: tabularReviews.userId,
                        projectId: tabularReviews.projectId,
                        sharedWith: tabularReviews.sharedWith,
                    })
                    .from(tabularReviews)
                    .where(eq(tabularReviews.id, reviewId))
                    .limit(1)
            )[0];
            if (!review)
                return void res.status(404).json({ detail: "Review not found" });
            const access = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
            if (!access.ok)
                return void res.status(404).json({ detail: "Review not found" });

            const chat = (
                await db
                    .select({ id: tabularReviewChats.id, reviewId: tabularReviewChats.reviewId })
                    .from(tabularReviewChats)
                    .where(eq(tabularReviewChats.id, chatId))
                    .limit(1)
            )[0];
            if (!chat || chat.reviewId !== reviewId)
                return void res.status(404).json({ detail: "Chat not found" });

            const messages = await db
                .select({
                    id: tabularReviewChatMessages.id,
                    role: tabularReviewChatMessages.role,
                    content: tabularReviewChatMessages.content,
                    annotations: tabularReviewChatMessages.annotations,
                    createdAt: tabularReviewChatMessages.createdAt,
                })
                .from(tabularReviewChatMessages)
                .where(eq(tabularReviewChatMessages.chatId, chatId))
                .orderBy(asc(tabularReviewChatMessages.createdAt));

            res.json(
                messages.map((m) => ({
                    id: m.id,
                    role: m.role,
                    content: m.content ?? null,
                    annotations: m.annotations ?? null,
                    created_at: m.createdAt,
                })),
            );
        } catch (err) {
            res.status(500).json({ detail: err instanceof Error ? err.message : "Operation failed" });
        }
    },
);

// ---------------------------------------------------------------------------
// Tabular citation parsing
// ---------------------------------------------------------------------------

type TabularParsedCitation = {
    ref: number;
    col_index: number;
    row_index: number;
    quote: string;
};

const TABULAR_CITATIONS_BLOCK_RE = /<CITATIONS>\s*([\s\S]*?)\s*<\/CITATIONS>/;

function parseTabularCitations(text: string): TabularParsedCitation[] {
    const match = text.match(TABULAR_CITATIONS_BLOCK_RE);
    if (!match) return [];
    try {
        return JSON.parse(match[1]) as TabularParsedCitation[];
    } catch {
        return [];
    }
}

function extractTabularAnnotations(
    fullText: string,
    tabularStore: TabularCellStore,
) {
    return parseTabularCitations(fullText).map((c) => ({
        type: "tabular_citation" as const,
        ref: c.ref,
        col_index: c.col_index,
        row_index: c.row_index,
        col_name:
            tabularStore.columns[c.col_index]?.name ?? `Col ${c.col_index}`,
        doc_name:
            tabularStore.documents[c.row_index]?.filename ??
            `Row ${c.row_index}`,
        quote: c.quote,
    }));
}

// ---------------------------------------------------------------------------
// Build messages for tabular chat
// ---------------------------------------------------------------------------

function buildTabularMessages(
    messages: ChatMessage[],
    tabularStore: TabularCellStore,
    reviewTitle: string,
): unknown[] {
    const docList = tabularStore.documents
        .map((d, i) => `- ROW:${i} "${d.filename}"`)
        .join("\n");
    const colList = tabularStore.columns
        .map((c, i) => `- COL:${i} "${c.name}"`)
        .join("\n");

    const systemContent = `You are Mike, an AI legal assistant. You are helping with the tabular review titled "${reviewTitle}".

The review extracts specific fields from multiple legal documents into a structured table.
You do NOT have the cell content yet — call read_table_cells to fetch the cells you need before answering.

DOCUMENTS (rows):
${docList || "- (none)"}

COLUMNS (fields):
${colList || "- (none)"}

TABULAR CITATION INSTRUCTIONS:
When you reference specific cell content, place a numbered marker [1], [2], etc. inline in your prose at the point of reference.

After your complete response, append a <CITATIONS> block containing a JSON array with one entry per marker:

<CITATIONS>
[
  {"ref": 1, "col_index": 0, "row_index": 2, "quote": "verbatim text from the cell"},
  {"ref": 2, "col_index": 1, "row_index": 0, "quote": "another excerpt"}
]
</CITATIONS>

Rules:
- col_index and row_index are 0-based (matching the COL/ROW numbers listed above)
- Only cite cells you have read via read_table_cells
- quote should be verbatim text from the cell's summary
- Omit <CITATIONS> if you make no citations
- Do not fabricate cell content
- Answer in clear, concise prose. You may use markdown formatting.`;

    const formatted: unknown[] = [{ role: "system", content: systemContent }];
    for (const msg of messages) {
        formatted.push({ role: msg.role, content: msg.content ?? "" });
    }
    return formatted;
}

// ---------------------------------------------------------------------------
// POST /tabular-review/:reviewId/chat — agentic streaming
// ---------------------------------------------------------------------------

// POST /tabular-review/:reviewId/chat
tabularRouter.post("/:reviewId/chat", requireAuth, async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = res.locals.userEmail as string | undefined;
    const { reviewId } = req.params;
    const {
        messages,
        chat_id: existingChatId,
        review_title: clientReviewTitle,
        project_name: clientProjectName,
    } = req.body as {
        messages: ChatMessage[];
        chat_id?: string;
        review_title?: string;
        project_name?: string;
    };

    const lastUser = [...(messages ?? [])]
        .reverse()
        .find((m) => m.role === "user");
    if (!lastUser?.content?.trim()) {
        return void res
            .status(400)
            .json({ detail: "messages must include a user message" });
    }

    const review = (
        await db
            .select()
            .from(tabularReviews)
            .where(eq(tabularReviews.id, reviewId))
            .limit(1)
    )[0];
    if (!review)
        return void res.status(404).json({ detail: "Review not found" });
    const reviewAccess = await ensureReviewAccess(reviewForAccess(review), userId, userEmail);
    if (!reviewAccess.ok)
        return void res.status(404).json({ detail: "Review not found" });

    // Fetch all cells and documents for this review
    const cells = await db
        .select()
        .from(tabularCells)
        .where(eq(tabularCells.reviewId, reviewId));

    const docIds = [...new Set(cells.map((c) => c.documentId))];
    let docs: { id: string; filename: string }[] = [];
    if (docIds.length > 0) {
        docs = await db
            .select({ id: documents.id, filename: documents.filename })
            .from(documents)
            .where(inArray(documents.id, docIds))
            .orderBy(asc(documents.createdAt));
    }

    const sortedColumns = (
        (review.columnsConfig ?? []) as { index: number; name: string }[]
    ).sort((a, b) => a.index - b.index);

    const tabularStore: TabularCellStore = {
        columns: sortedColumns,
        documents: docs,
        cells: new Map(
            cells.map((c) => [
                `${c.columnIndex}:${c.documentId}`,
                parseCellContent(c.content),
            ]),
        ),
    };

    // Create or verify chat record
    let chatId = existingChatId ?? null;
    let chatTitle: string | null = null;
    const isFirstExchange =
        messages.filter((m) => m.role === "user").length === 1;

    if (chatId) {
        // Either chat owner OR any project member of the parent review can
        // continue the chat. We've already verified review access above.
        const existing = (
            await db
                .select({
                    id: tabularReviewChats.id,
                    title: tabularReviewChats.title,
                    reviewId: tabularReviewChats.reviewId,
                    userId: tabularReviewChats.userId,
                })
                .from(tabularReviewChats)
                .where(eq(tabularReviewChats.id, chatId))
                .limit(1)
        )[0];
        const canUse =
            !!existing &&
            (existing.reviewId === reviewId || existing.userId === userId);
        if (!canUse || !existing) chatId = null;
        else chatTitle = existing.title ?? null;
    }

    if (!chatId) {
        const newChat = (
            await db
                .insert(tabularReviewChats)
                .values({ reviewId, userId })
                .returning({ id: tabularReviewChats.id, title: tabularReviewChats.title })
        )[0];
        chatId = newChat?.id ?? null;
        chatTitle = newChat?.title ?? null;
    }

    // Persist user message
    if (chatId) {
        await db.insert(tabularReviewChatMessages).values({
            chatId,
            role: "user",
            content: lastUser.content,
        });
    }

    const apiMessages = buildTabularMessages(
        messages,
        tabularStore,
        review.title ?? "Untitled Review",
    );

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const write = (line: string) => res.write(line);

    if (chatId) {
        write(`data: ${JSON.stringify({ type: "chat_id", chatId })}\n\n`);
    }

    const apiKeys = await getUserApiKeys(userId);

    try {
        const { fullText, events } = await runLLMStream({
            apiMessages,
            docStore: new Map(),
            docIndex: {},
            userId,
            write,
            extraTools: TABULAR_TOOLS,
            tabularStore,
            buildCitations: (text) =>
                extractTabularAnnotations(text, tabularStore),
            apiKeys,
        });

        const annotations = extractTabularAnnotations(fullText, tabularStore);

        if (chatId) {
            await db.insert(tabularReviewChatMessages).values({
                chatId,
                role: "assistant",
                content: events.length ? events : null,
                annotations: annotations.length ? annotations : null,
            });
            await db
                .update(tabularReviewChats)
                .set({ updatedAt: new Date().toISOString() })
                .where(eq(tabularReviewChats.id, chatId));
        }

        // Generate title on first exchange
        if (chatId && isFirstExchange && !chatTitle && lastUser.content) {
            const { title_model } = await getUserModelSettings(userId);
            const title = await generateChatTitle(
                title_model,
                lastUser.content,
                {
                    reviewTitle: clientReviewTitle ?? review.title ?? null,
                    projectName: clientProjectName ?? null,
                },
                apiKeys,
            );
            if (title) {
                await db
                    .update(tabularReviewChats)
                    .set({ title })
                    .where(eq(tabularReviewChats.id, chatId));
                write(
                    `data: ${JSON.stringify({ type: "chat_title", chatId, title })}\n\n`,
                );
            }
        }
    } catch (err) {
        console.error("[tabular/chat] error", err);
        try {
            write(
                `data: ${JSON.stringify({ type: "error", message: String(err) })}\n\n`,
            );
            write("data: [DONE]\n\n");
        } catch {
            /* ignore */
        }
    } finally {
        res.end();
    }
});

function parseCellContent(
    raw: unknown,
): { summary: string; flag?: string; reasoning?: string } | null {
    if (!raw) return null;
    if (typeof raw === "object" && raw !== null && "summary" in raw) {
        const c = raw as {
            summary?: unknown;
            flag?: unknown;
            reasoning?: unknown;
        };
        return {
            summary: String(c.summary ?? ""),
            flag: (["green", "grey", "yellow", "red"] as const).includes(
                c.flag as "green",
            )
                ? (c.flag as string)
                : undefined,
            reasoning: typeof c.reasoning === "string" ? c.reasoning : "",
        };
    }
    if (typeof raw === "string") {
        try {
            const p = JSON.parse(raw) as {
                summary?: unknown;
                value?: unknown;
                flag?: unknown;
                reasoning?: unknown;
            };
            return {
                summary: String(p.summary ?? p.value ?? "").trim(),
                flag: (["green", "grey", "yellow", "red"] as const).includes(
                    p.flag as "green",
                )
                    ? (p.flag as string)
                    : undefined,
                reasoning: typeof p.reasoning === "string" ? p.reasoning : "",
            };
        } catch {
            return { summary: raw, flag: "grey", reasoning: "" };
        }
    }
    return null;
}

async function queryGemini(
    model: string,
    filename: string,
    documentText: string,
    columnPrompt: string,
    format?: string,
    tags?: string[],
    apiKeys?: import("../lib/llm").UserApiKeys,
) {
    const suffix = formatPromptSuffix(format as never, tags);
    const fullPrompt = `${columnPrompt}${suffix} If not found, state "Not Found". Leave all reasoning and explanation in the "reasoning" field only.`;

    const EXTRACTION_SYSTEM = `You are a legal document analyst. Return ONLY valid JSON:
{"summary": string, "flag": "green"|"grey"|"yellow"|"red", "reasoning": string}

The "summary" and "reasoning" field values may use markdown formatting (bullets, bold, italics, etc.) — the values are still plain JSON strings (escape newlines as \\n), but the text inside will be rendered as markdown in the UI.

The "summary" field must contain only the extracted value with inline citations — no explanation or reasoning. Every factual claim in "summary" must be followed immediately by a citation in the format [[page:N||quote:exact quoted text]], where N is the page number and the quote is a short verbatim excerpt (≤ 25 words). The quote must be narrowly scoped to the specific claim it supports — extract only the exact words that support that statement, not the surrounding sentence or paragraph. Do not have multiple claims share the same long quote; if two different statements need different evidence, give each its own short, narrowly-scoped quote. All reasoning and explanation belongs in "reasoning" only, which may also contain citations.`;

    let raw: string;
    try {
        raw = await completeText({
            model,
            systemPrompt: EXTRACTION_SYSTEM,
            user: `Document: ${filename}\n\n${documentText.slice(0, 120_000)}\n\n---\nInstruction: ${fullPrompt}`,
            maxTokens: 2048,
            apiKeys,
        });
    } catch (err) {
        console.error("[queryGemini] completion failed", err);
        return null;
    }
    try {
        const parsed = JSON.parse(
            raw
                .replace(/^```(?:json)?\n?/i, "")
                .replace(/\n?```$/, "")
                .trim(),
        ) as {
            summary?: unknown;
            value?: unknown;
            flag?: unknown;
            reasoning?: unknown;
        };
        return {
            summary:
                String(parsed.summary ?? parsed.value ?? "").trim() ||
                "Not addressed",
            flag: (["green", "grey", "yellow", "red"] as const).includes(
                parsed.flag as "green",
            )
                ? (parsed.flag as "green")
                : "grey",
            reasoning: String(parsed.reasoning ?? ""),
        };
    } catch {
        return raw.trim()
            ? {
                  summary: raw.trim().slice(0, 500),
                  flag: "grey" as const,
                  reasoning: "",
              }
            : null;
    }
}

async function generateChatTitle(
    model: string,
    firstUserMessage: string,
    context?: { reviewTitle?: string | null; projectName?: string | null },
    apiKeys?: import("../lib/llm").UserApiKeys,
): Promise<string | null> {
    try {
        const contextLines: string[] = [];
        if (context?.projectName)
            contextLines.push(`Project: ${context.projectName}`);
        if (context?.reviewTitle)
            contextLines.push(`Tabular review: ${context.reviewTitle}`);
        const contextBlock = contextLines.length
            ? `This chat is in the context of a tabular review.\n${contextLines.join("\n")}\n\n`
            : "";

        const raw = await completeText({
            model,
            user: `${contextBlock}Generate a short title (4-6 words) for a chat that starts with the message below. The title should reflect the user's specific question, not the review or project name. Return only the title, no punctuation, no quotes:\n\n${firstUserMessage}`,
            maxTokens: 64,
            apiKeys,
        });
        return raw.trim().slice(0, 80) || null;
    } catch {
        return null;
    }
}

type TabularContextColumn = { index: number; name: string; prompt: string; format?: string; tags?: string[] };

function buildTabularContext(
    columns: TabularContextColumn[],
    docs: (typeof documents.$inferSelect)[],
    cells: (typeof tabularCells.$inferSelect)[],
): string {
    const lines: string[] = [
        "# Tabular Review Context\n",
        "Columns (0-based index):",
    ];
    columns.forEach((col, i) =>
        lines.push(`- COL:${i} → "${col.name}"`),
    );
    lines.push("", "Documents (0-based row index):");
    docs.forEach((doc, i) =>
        lines.push(`- ROW:${i} → "${doc.filename}"`),
    );
    lines.push("", "## Table Data\n");
    lines.push(`| Document | ${columns.map((c) => c.name).join(" | ")} |`);
    lines.push(`|---|${columns.map(() => "---").join("|")}|`);
    docs.forEach((doc, rowIdx) => {
        const rowCells = columns.map((col, colPos) => {
            const cell = cells.find(
                (c) =>
                    c.documentId === doc.id && c.columnIndex === col.index,
            );
            if (
                !cell ||
                cell.status === "pending" ||
                cell.status === "generating"
            ) {
                return `(pending) [[COL:${colPos}||ROW:${rowIdx}]]`;
            }
            if (cell.status === "error") {
                return `(error) [[COL:${colPos}||ROW:${rowIdx}]]`;
            }
            const content = parseCellContent(cell.content);
            const summary = content?.summary?.trim() || "(not yet generated)";
            const truncated =
                summary.length > 400 ? summary.slice(0, 400) + "…" : summary;
            return `${truncated} [[COL:${colPos}||ROW:${rowIdx}]]`;
        });
        lines.push(
            `| ROW:${rowIdx} ${doc.filename} | ${rowCells.join(" | ")} |`,
        );
    });
    return lines.join("\n");
}

type CellResult = {
    summary: string;
    flag: "green" | "grey" | "yellow" | "red";
    reasoning: string;
};
type Column = {
    index: number;
    name: string;
    prompt: string;
    format?: string;
    tags?: string[];
};

async function queryGeminiAllColumns(
    model: string,
    filename: string,
    documentText: string,
    columns: Column[],
    onResult: (columnIndex: number, result: CellResult) => Promise<void>,
    apiKeys?: import("../lib/llm").UserApiKeys,
): Promise<void> {
    const columnsDesc = columns
        .map((col) => {
            const suffix = formatPromptSuffix(col.format as never, col.tags);
            const fullPrompt = `${col.prompt}${suffix} If not found, state "Not Found".`;
            return `Column ${col.index} — "${col.name}": ${fullPrompt}`;
        })
        .join("\n");

    const SYSTEM = `You are a legal document analyst. Extract information for each column listed below.

For each column, output exactly one minified JSON object on its own line (no line breaks inside the JSON), then a newline. Process columns in order and output each result as soon as you finish it.

Line format:
{"column_index": <N>, "summary": <string>, "flag": <"green"|"grey"|"yellow"|"red">, "reasoning": <string>}

Rules:
- "summary": the extracted value with inline citations [[page:N||quote:verbatim excerpt ≤25 words]] after every factual claim. No explanation or reasoning here. Quotes must be narrowly scoped to the specific claim — extract only the exact supporting words, not the full surrounding sentence. Do not reuse one long quote across multiple statements; give each claim its own short, precise quote.
- "flag": green = standard/favorable, yellow = needs attention, red = problematic/unfavorable, grey = neutral/not found
- "reasoning": brief explanation of the extraction
- The "summary" and "reasoning" string VALUES may use markdown (bullets, bold, italics, etc.) — escape newlines as \\n inside the JSON string. This markdown is rendered in the UI.
- Output ONLY the JSON lines themselves. Do NOT wrap the response in markdown code fences (e.g. \`\`\`json), and do not add any preamble or summary.`;

    const USER = `Document: ${filename}\n\n${documentText.slice(0, 120_000)}\n\n---\nColumns to extract:\n${columnsDesc}`;

    let contentBuffer = "";
    const pending: Promise<unknown>[] = [];

    const processLine = async (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
            const parsed = JSON.parse(trimmed) as {
                column_index?: unknown;
                summary?: unknown;
                flag?: unknown;
                reasoning?: unknown;
            };
            if (typeof parsed.column_index !== "number") return;
            const col = columns.find((c) => c.index === parsed.column_index);
            if (!col) return;
            await onResult(parsed.column_index, {
                summary: String(parsed.summary ?? "").trim() || "Not addressed",
                flag: (["green", "grey", "yellow", "red"] as const).includes(
                    parsed.flag as "green",
                )
                    ? (parsed.flag as CellResult["flag"])
                    : "grey",
                reasoning: String(parsed.reasoning ?? ""),
            });
        } catch {
            // malformed line — skip
        }
    };

    try {
        await streamChatWithTools({
            model,
            systemPrompt: SYSTEM,
            messages: [{ role: "user", content: USER }],
            tools: [],
            apiKeys,
            callbacks: {
                onContentDelta: (delta) => {
                    contentBuffer += delta;
                    let newlineIdx: number;
                    while ((newlineIdx = contentBuffer.indexOf("\n")) !== -1) {
                        const completedLine = contentBuffer.slice(
                            0,
                            newlineIdx,
                        );
                        contentBuffer = contentBuffer.slice(newlineIdx + 1);
                        pending.push(processLine(completedLine));
                    }
                },
            },
        });
    } catch (err) {
        console.error("[queryGeminiAllColumns] stream failed", err);
    }

    if (contentBuffer.trim()) pending.push(processLine(contentBuffer));
    await Promise.all(pending);
}

async function extractPdfMarkdown(buf: ArrayBuffer): Promise<string> {
    try {
        const pdfjsLib = await import(
            "pdfjs-dist/legacy/build/pdf.mjs" as string
        );
        const pdf = await (
            pdfjsLib as unknown as {
                getDocument: (opts: unknown) => {
                    promise: Promise<{
                        numPages: number;
                        getPage: (n: number) => Promise<{
                            getTextContent: () => Promise<{
                                items: { str?: string; hasEOL?: boolean }[];
                            }>;
                        }>;
                    }>;
                };
            }
        ).getDocument({ data: new Uint8Array(buf) }).promise;
        const pages: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const tc = await page.getTextContent();
            const text = tc.items
                .filter((it): it is { str: string } => "str" in it)
                .map((it) => it.str)
                .join(" ")
                .trim();
            if (text) pages.push(`## Page ${i}\n\n${text}`);
        }
        return pages.join("\n\n");
    } catch {
        return "";
    }
}

async function extractDocxMarkdown(buf: ArrayBuffer): Promise<string> {
    try {
        const mammoth = await import("mammoth");
        const normalized = await normalizeDocxZipPaths(Buffer.from(buf));
        const { value: html } = await mammoth.convertToHtml({
            buffer: normalized,
        });
        return html
            .replace(
                /<h([1-6])[^>]*>(.*?)<\/h\1>/gi,
                (_, l, t) => "#".repeat(Number(l)) + " " + t + "\n\n",
            )
            .replace(/<strong[^>]*>(.*?)<\/strong>/gi, "**$1**")
            .replace(/<li[^>]*>(.*?)<\/li>/gi, "- $1\n")
            .replace(/<p[^>]*>(.*?)<\/p>/gi, "$1\n\n")
            .replace(/<[^>]+>/g, "")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    } catch {
        return "";
    }
}
