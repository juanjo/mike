"use client";

import { AuthProviders } from "@/components/auth-providers";
import { UserProfileProvider } from "@/contexts/UserProfileContext";

export function Providers({ children }: { children: React.ReactNode }) {
    return (
        <AuthProviders>
            <UserProfileProvider>
                {children}
            </UserProfileProvider>
        </AuthProviders>
    );
}
