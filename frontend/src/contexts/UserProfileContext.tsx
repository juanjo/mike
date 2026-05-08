"use client";

import React, {
    createContext,
    useContext,
    useEffect,
    useState,
    ReactNode,
    useCallback,
} from "react";
import { useAuth } from "@/contexts/AuthContext";

interface UserProfile {
    displayName: string | null;
    organisation: string | null;
    messageCreditsUsed: number;
    creditsResetDate: string;
    creditsRemaining: number;
    tier: string;
    tabularModel: string;
    claudeApiKey: string | null;
    geminiApiKey: string | null;
}

interface UserProfileContextType {
    profile: UserProfile | null;
    loading: boolean;
    updateDisplayName: (name: string) => Promise<boolean>;
    updateOrganisation: (organisation: string) => Promise<boolean>;
    updateModelPreference: (
        field: "tabularModel",
        value: string,
    ) => Promise<boolean>;
    updateApiKey: (
        provider: "claude" | "gemini",
        value: string | null,
    ) => Promise<boolean>;
    reloadProfile: () => Promise<void>;
    incrementMessageCredits: () => Promise<boolean>;
}

interface ProfileResponse {
    user_id: string;
    display_name: string | null;
    organisation: string | null;
    tier: string;
    message_credits_used: number;
    credits_reset_date: string;
    tabular_model: string;
    claude_api_key: string | null;
    gemini_api_key: string | null;
    created_at: string;
    updated_at: string;
}

const UserProfileContext = createContext<UserProfileContextType | undefined>(
    undefined,
);

async function getProfile(): Promise<ProfileResponse | null> {
    const res = await fetch("/api/backend/user/me", { credentials: "include" });
    if (!res.ok) return null;
    return res.json();
}

async function patchProfile(body: Record<string, unknown>): Promise<boolean> {
    const res = await fetch("/api/backend/user/me", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return res.ok;
}

export function UserProfileProvider({ children }: { children: ReactNode }) {
    const { user, isAuthenticated } = useAuth();
    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [loading, setLoading] = useState(true);

    const loadProfile = useCallback(async () => {
        try {
            const MONTHLY_CREDIT_LIMIT = 999999; // temporarily unlimited

            // Calculate a default future reset date (30 days from now)
            const futureResetDate = new Date();
            futureResetDate.setDate(futureResetDate.getDate() + 30);
            const defaultResetDateStr = futureResetDate.toISOString();

            const data = await getProfile();

            if (!data) {
                // Set fallback profile data if profile doesn't exist
                setProfile({
                    displayName: null,
                    organisation: null,
                    messageCreditsUsed: 0,
                    creditsResetDate: defaultResetDateStr,
                    creditsRemaining: MONTHLY_CREDIT_LIMIT,
                    tier: "Free",
                    tabularModel: "gemini-3-flash-preview",
                    claudeApiKey: null,
                    geminiApiKey: null,
                });
                return;
            }

            let creditsUsed = data.message_credits_used;
            let resetDate = data.credits_reset_date;
            let creditsRemaining = MONTHLY_CREDIT_LIMIT - creditsUsed;
            let shouldUpdateDb = false;

            // Check if credits have expired and need reset
            if (resetDate && new Date() > new Date(resetDate)) {
                // Calculate new reset date
                const newResetDate = new Date();
                newResetDate.setDate(newResetDate.getDate() + 30);
                resetDate = newResetDate.toISOString();
                creditsUsed = 0;
                creditsRemaining = MONTHLY_CREDIT_LIMIT;
                shouldUpdateDb = true;
            }

            // 1. Update local state immediately
            setProfile({
                displayName: data.display_name,
                organisation: data.organisation ?? null,
                messageCreditsUsed: creditsUsed,
                creditsResetDate: resetDate,
                creditsRemaining: creditsRemaining,
                tier: data.tier || "Free",
                tabularModel: data.tabular_model || "gemini-3-flash-preview",
                claudeApiKey: data.claude_api_key ?? null,
                geminiApiKey: data.gemini_api_key ?? null,
            });

            // 2. Update database in background if needed
            if (shouldUpdateDb) {
                patchProfile({
                    message_credits_used: 0,
                    credits_reset_date: resetDate,
                }).catch((err) =>
                    console.error("Failed to auto-reset credits", err),
                );
            }
        } catch (e) {
            // Calculate a default future reset date for fallback
            const futureResetDate = new Date();
            futureResetDate.setDate(futureResetDate.getDate() + 30);

            // Set fallback profile data on exception
            setProfile({
                displayName: null,
                organisation: null,
                messageCreditsUsed: 0,
                creditsResetDate: futureResetDate.toISOString(),
                creditsRemaining: 999999, // temporarily unlimited
                tier: "Free",
                tabularModel: "gemini-3-flash-preview",
                claudeApiKey: null,
                geminiApiKey: null,
            });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (isAuthenticated && user) {
            setLoading(true);
            loadProfile();
        } else {
            setProfile(null);
            setLoading(false);
        }
    }, [isAuthenticated, user, loadProfile]);

    const updateDisplayName = useCallback(
        async (displayName: string): Promise<boolean> => {
            if (!user) return false;
            try {
                const ok = await patchProfile({ display_name: displayName });
                if (!ok) return false;
                setProfile((prev) => (prev ? { ...prev, displayName } : null));
                return true;
            } catch {
                return false;
            }
        },
        [user],
    );

    const updateOrganisation = useCallback(
        async (organisation: string): Promise<boolean> => {
            if (!user) return false;
            try {
                const ok = await patchProfile({ organisation });
                if (!ok) return false;
                setProfile((prev) =>
                    prev ? { ...prev, organisation } : null,
                );
                return true;
            } catch {
                return false;
            }
        },
        [user],
    );

    const updateModelPreference = useCallback(
        async (
            field: "tabularModel",
            value: string,
        ): Promise<boolean> => {
            if (!user) return false;
            const bodyKey = field === "tabularModel" ? "tabular_model" : "";
            if (!bodyKey) return false;
            try {
                const ok = await patchProfile({ [bodyKey]: value });
                if (!ok) return false;
                setProfile((prev) =>
                    prev ? { ...prev, [field]: value } : null,
                );
                return true;
            } catch {
                return false;
            }
        },
        [user],
    );

    const updateApiKey = useCallback(
        async (
            provider: "claude" | "gemini",
            value: string | null,
        ): Promise<boolean> => {
            if (!user) return false;
            const bodyKey =
                provider === "claude" ? "claude_api_key" : "gemini_api_key";
            const stateField =
                provider === "claude" ? "claudeApiKey" : "geminiApiKey";
            const normalized = value?.trim() ? value.trim() : null;
            try {
                const ok = await patchProfile({ [bodyKey]: normalized });
                if (!ok) return false;
                setProfile((prev) =>
                    prev ? { ...prev, [stateField]: normalized } : null,
                );
                return true;
            } catch {
                return false;
            }
        },
        [user],
    );

    const reloadProfile = useCallback(async () => {
        if (user) {
            await loadProfile();
        }
    }, [user, loadProfile]);

    const incrementMessageCredits = useCallback(async (): Promise<boolean> => {
        if (!user || !profile) return false;

        // Check if user has credits remaining
        if (profile.creditsRemaining <= 0) return false;

        try {
            const newCreditsUsed = profile.messageCreditsUsed + 1;

            const ok = await patchProfile({
                message_credits_used: newCreditsUsed,
            });

            if (!ok) return false;

            // Update local state
            setProfile((prev) =>
                prev
                    ? {
                          ...prev,
                          messageCreditsUsed: newCreditsUsed,
                          creditsRemaining: 999999 - newCreditsUsed, // temporarily unlimited
                      }
                    : null,
            );

            return true;
        } catch {
            return false;
        }
    }, [user, profile]);

    return (
        <UserProfileContext.Provider
            value={{
                profile,
                loading,
                updateDisplayName,
                updateOrganisation,
                updateModelPreference,
                updateApiKey,
                reloadProfile,
                incrementMessageCredits,
            }}
        >
            {children}
        </UserProfileContext.Provider>
    );
}

export function useUserProfile() {
    const context = useContext(UserProfileContext);
    if (context === undefined) {
        throw new Error(
            "useUserProfile must be used within a UserProfileProvider",
        );
    }
    return context;
}
