import { db } from "../db/client";
import { userProfiles } from "../db/schema";
import { eq } from "drizzle-orm";
import {
    resolveModel,
    DEFAULT_TITLE_MODEL,
    DEFAULT_TABULAR_MODEL,
    type UserApiKeys,
} from "./llm";

export type UserModelSettings = {
    title_model: string;
    tabular_model: string;
    api_keys: UserApiKeys;
};

// Title generation is a lightweight task — always routed to the cheapest model
// of whichever provider the user has keys for: Gemini Flash Lite if Gemini is
// available, otherwise Claude Haiku. With no user keys set, defaults to Gemini
// (the dev-mode env fallback).
function resolveTitleModel(apiKeys: UserApiKeys): string {
    if (apiKeys.gemini?.trim()) return DEFAULT_TITLE_MODEL;
    if (apiKeys.claude?.trim()) return "claude-haiku-4-5";
    return DEFAULT_TITLE_MODEL;
}

export async function getUserModelSettings(
    userId: string,
    _db?: unknown,
): Promise<UserModelSettings> {
    const row = (
        await db
            .select({
                tabularModel: userProfiles.tabularModel,
                claudeApiKey: userProfiles.claudeApiKey,
                geminiApiKey: userProfiles.geminiApiKey,
            })
            .from(userProfiles)
            .where(eq(userProfiles.userId, userId))
            .limit(1)
    )[0];

    const api_keys: UserApiKeys = {
        claude: row?.claudeApiKey ?? null,
        gemini: row?.geminiApiKey ?? null,
    };

    return {
        title_model: resolveTitleModel(api_keys),
        tabular_model: resolveModel(row?.tabularModel, DEFAULT_TABULAR_MODEL),
        api_keys,
    };
}

export async function getUserApiKeys(
    userId: string,
    _db?: unknown,
): Promise<UserApiKeys> {
    const row = (
        await db
            .select({
                claudeApiKey: userProfiles.claudeApiKey,
                geminiApiKey: userProfiles.geminiApiKey,
            })
            .from(userProfiles)
            .where(eq(userProfiles.userId, userId))
            .limit(1)
    )[0];
    return {
        claude: row?.claudeApiKey ?? null,
        gemini: row?.geminiApiKey ?? null,
    };
}
