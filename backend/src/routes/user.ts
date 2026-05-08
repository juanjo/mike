import { Router } from "express";
import { eq } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { db } from "../db/client";
import { users, userProfiles } from "../db/schema";

export const userRouter = Router();

// GET /user/me — current user's profile (vertical-slice read target).
userRouter.get("/me", requireAuth, async (_req, res) => {
  const userId = res.locals.userId as string;
  try {
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    if (!profile) {
      res.status(404).json({ detail: "Profile not found" });
      return;
    }
    res.json({
      user_id: profile.userId,
      display_name: profile.displayName,
      organisation: profile.organisation,
      tier: profile.tier,
      message_credits_used: profile.messageCreditsUsed,
      credits_reset_date: profile.creditsResetDate,
      tabular_model: profile.tabularModel,
      claude_api_key: profile.claudeApiKey,
      gemini_api_key: profile.geminiApiKey,
      created_at: profile.createdAt,
      updated_at: profile.updatedAt,
    });
  } catch (err) {
    res
      .status(500)
      .json({ detail: err instanceof Error ? err.message : "Lookup failed" });
  }
});

// POST /user/profile — idempotent: ensure a user_profiles row exists for the current user.
userRouter.post("/profile", requireAuth, async (_req, res) => {
  const userId = res.locals.userId as string;
  try {
    await db
      .insert(userProfiles)
      .values({ userId })
      .onConflictDoNothing({ target: userProfiles.userId });
    res.json({ ok: true });
  } catch (err) {
    res
      .status(500)
      .json({ detail: err instanceof Error ? err.message : "Insert failed" });
  }
});

// PATCH /user/me — partial update of the current user's profile.
userRouter.patch("/me", requireAuth, async (req, res) => {
  const userId = res.locals.userId as string;
  const body = (req.body ?? {}) as {
    display_name?: string;
    organisation?: string;
    tabular_model?: string;
    claude_api_key?: string | null;
    gemini_api_key?: string | null;
    message_credits_used?: number;
    credits_reset_date?: string;
  };

  const updates: Partial<typeof userProfiles.$inferInsert> = {};
  if (typeof body.display_name === "string") updates.displayName = body.display_name;
  if (typeof body.organisation === "string") updates.organisation = body.organisation;
  if (typeof body.tabular_model === "string") updates.tabularModel = body.tabular_model;
  if (body.claude_api_key === null || typeof body.claude_api_key === "string") {
    updates.claudeApiKey = body.claude_api_key;
  }
  if (body.gemini_api_key === null || typeof body.gemini_api_key === "string") {
    updates.geminiApiKey = body.gemini_api_key;
  }
  if (typeof body.message_credits_used === "number") {
    updates.messageCreditsUsed = body.message_credits_used;
  }
  if (typeof body.credits_reset_date === "string") {
    updates.creditsResetDate = body.credits_reset_date;
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ detail: "No allowed fields to update" });
    return;
  }

  updates.updatedAt = new Date().toISOString();

  try {
    const [updated] = await db
      .update(userProfiles)
      .set(updates)
      .where(eq(userProfiles.userId, userId))
      .returning();
    if (!updated) {
      res.status(404).json({ detail: "Profile not found" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ detail: err instanceof Error ? err.message : "Update failed" });
  }
});

// DELETE /user/account — delete the user (cascades to user_profiles via FK).
userRouter.delete("/account", requireAuth, async (_req, res) => {
  const userId = res.locals.userId as string;
  try {
    await db.delete(users).where(eq(users.id, userId));
    res.status(204).send();
  } catch (err) {
    res
      .status(500)
      .json({ detail: err instanceof Error ? err.message : "Delete failed" });
  }
});
