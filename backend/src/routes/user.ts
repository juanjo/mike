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
