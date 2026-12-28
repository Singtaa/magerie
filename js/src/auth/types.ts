// Auth Module — Type Definitions

import type { AppSettings } from "../settings"
import type { MutableRefObject } from "react"

/** Current authentication state */
export interface AuthState {
    /** Whether the user is authenticated */
    isAuthenticated: boolean
    /** Username (when authenticated, null if not yet set) */
    username?: string | null
    /** User email (when authenticated) */
    email?: string
    /** Session token (when authenticated) */
    token?: string
    /** Whether the user needs to set a username */
    needsUsername?: boolean
}

/** Response from magic link request */
export interface MagicLinkResponse {
    pendingToken: string
}

/** Response from verify-magic-link */
export interface VerifyResponse {
    token: string
    user: { id: string; username: string | null; email: string }
    needsUsername: boolean
}

/** Response from magic-link/status polling */
export interface MagicLinkStatusResponse {
    status: "pending" | "completed" | "expired"
    token?: string
    user?: { id: string; username: string | null; email: string }
}

/** Response from /auth/me */
export interface MeResponse {
    user: { id: string; username: string | null; email: string }
}

/** API error response */
export interface ApiErrorResponse {
    error: string
    code: string
}

/** Result of an api.magerie.com call. */
export type ApiResult<T> =
    | { ok: true; data: T }
    | { ok: false; error: string; code: string }

export type UpdateSettingsFn = (
    partial: Partial<AppSettings>,
    options?: { immediate?: boolean },
) => void

export interface UseAuthOptions {
    /** Bridge ref to the SettingsProvider's `updateSettings`. App wires
     *  this up after the hook runs; the hook reads through `.current` so
     *  it never depends on the bridge being ready at the moment of a
     *  particular call. */
    updateSettingsRef: MutableRefObject<UpdateSettingsFn | null>
    /** False: the stored token is not checked against /auth/me at startup
     *  (a build whose account has no purpose makes no api call). Default true. */
    validateStoredToken?: boolean
}

export interface UseAuthResult {
    authState: AuthState
    /** Ref mirror — read by callers that need the latest state without
     *  taking the reactive `authState` as a dep. */
    authStateRef: MutableRefObject<AuthState>
    /** Most-recent email the user typed into /login. Falls back to the
     *  persisted `authEmail` so users signed in before this shipped can
     *  still auto-fill. */
    lastLoginEmail: string | undefined

    handleSignedIn: (token: string, username: string | null, email: string) => void
    handleSignOut: () => void
    handleUsernameChanged: (newUsername: string) => void
    /** Called by /login flows to persist the typed email separately from
     *  the authenticated email (so it survives a sign-out). */
    handleLoginEmailSaved: (email: string) => void
}
