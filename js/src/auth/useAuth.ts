// useAuth — App-level authentication state + handlers.
//
// Owns the session-token lifecycle inside App: hydrates from settings on
// mount, validates the stored token against /auth/me, and exposes the
// sign-in / sign-out / rename handlers the Settings Account panel calls into.
//
// Persistence runs through an `updateSettings` ref the host supplies
// (the SettingsProvider bridge ref in app/App.tsx) — this keeps the hook
// independent of the settings context plumbing and avoids re-rendering
// every consumer whenever auth changes.

import { useCallback, useEffect, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import { loadSettings, type AppSettings } from "../settings"
import { API_BASE } from "../api-target"
import { checkAuth, logout } from "./service"
import { storedSession } from "./storedSession"
import type { AuthState, UseAuthOptions, UseAuthResult } from "./types"

export function useAuth(options: UseAuthOptions): UseAuthResult {
    const { updateSettingsRef, validateStoredToken = true } = options

    const [authState, setAuthState] = useState<AuthState>(() => storedSession(loadSettings(), API_BASE))
    const [lastLoginEmail, setLastLoginEmail] = useState<string | undefined>(() => {
        const s = loadSettings()
        return s.lastLoginEmail ?? s.authEmail
    })

    const authStateRef = useRef(authState)
    authStateRef.current = authState

    // Validate stored token on startup
    useEffect(() => {
        if (!authState.token || !validateStoredToken) return
        checkAuth(authState.token, (result) => {
            if (!result.ok) {
                // Only clear auth on actual auth failures (401), not network errors.
                // Network errors (backend unreachable) shouldn't wipe persisted credentials.
                if (result.code === "UNAUTHORIZED" || result.code === "TOKEN_EXPIRED") {
                    authStateRef.current = { isAuthenticated: false }
                    setAuthState({ isAuthenticated: false })
                    updateSettingsRef.current?.({ authToken: undefined, authUsername: undefined, authEmail: undefined })
                }
                return
            }
            // Update auth state from server. The /me endpoint backfills any
            // NULL username on the way out, so this is also the migration
            // hook for users who signed up before auto-assignment shipped:
            // their next /me round-trip lands a generated name and writes
            // it back to settings.
            const serverUser = result.data.user
            if (serverUser.username !== authStateRef.current.username) {
                const updated: AuthState = { ...authStateRef.current, username: serverUser.username }
                authStateRef.current = updated
                setAuthState(updated)
                updateSettingsRef.current?.({ authUsername: serverUser.username ?? undefined })
            }
        })
    }, []) // eslint-disable-line react-hooks/exhaustive-deps

    const handleLoginEmailSaved = useCallback((email: string) => {
        setLastLoginEmail(email)
        updateSettingsRef.current?.({ lastLoginEmail: email })
    }, [updateSettingsRef])

    // Auth: sign-in callback (called by the Account sign-in flow)
    const handleSignedIn = useCallback((token: string, username: string | null, email: string) => {
        const newAuth: AuthState = { isAuthenticated: true, token, username, email }
        authStateRef.current = newAuth
        setAuthState(newAuth)
        // immediate: true — the auth bundle must survive a fast quit so the
        // next launch picks up the same logged-in session.
        updateSettingsRef.current?.({ authToken: token, authUsername: username ?? undefined, authEmail: email, authApi: API_BASE }, { immediate: true })
    }, [updateSettingsRef])

    // Auth: sign-out
    const handleSignOut = useCallback(() => {
        const token = authStateRef.current.token
        if (token) {
            logout(token, () => {}) // Fire and forget
        }
        authStateRef.current = { isAuthenticated: false }
        setAuthState({ isAuthenticated: false })
        // immediate: true — without it a user who /logout-then-quits stays
        // auto-logged-in on next launch because the cleared authToken never
        // reached disk.
        //
        // signInNudgeShown: undefined re-arms the once-per-install sign-in
        // nudge (#592). Signing out is deliberate and, under feed gating,
        // stops updates entirely - one prompt saying so is information, not
        // nagging. The TOKEN_EXPIRED / UNAUTHORIZED path above deliberately
        // does NOT re-arm: expiry is not user-initiated, and re-arming there
        // would bring the per-launch nagging back through the side door.
        updateSettingsRef.current?.({ authToken: undefined, authUsername: undefined, authEmail: undefined, signInNudgeShown: undefined }, { immediate: true })
    }, [updateSettingsRef])

    // Auth: username changed (called after a successful /rename)
    const handleUsernameChanged = useCallback((newUsername: string) => {
        const prev = authStateRef.current
        if (!prev.isAuthenticated) return
        const updated: AuthState = { ...prev, username: newUsername }
        authStateRef.current = updated
        setAuthState(updated)
        updateSettingsRef.current?.({ authUsername: newUsername })
    }, [updateSettingsRef])

    return {
        authState,
        authStateRef,
        lastLoginEmail,
        handleSignedIn,
        handleSignOut,
        handleUsernameChanged,
        handleLoginEmailSaved,
    }
}
