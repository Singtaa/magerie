import { PRODUCTION_BASE } from "../api-target"
import type { AppSettings } from "../settings"
import type { AuthState } from "./types"

/** The saved sign-in, if server `api` gave it. A run against a local server
 *  shares the settings file with one against ours, and must never send our
 *  token there. A sign-in saved before `authApi` came from ours. */
export function storedSession(s: Pick<AppSettings, "authToken" | "authUsername" | "authEmail" | "authApi">, api: string): AuthState {
    if (!s.authToken || !s.authEmail || (s.authApi ?? PRODUCTION_BASE) !== api) return { isAuthenticated: false }
    return { isAuthenticated: true, token: s.authToken, username: s.authUsername, email: s.authEmail }
}
