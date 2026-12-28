// Auth Service — API calls to Magerie backend

import type { MagicLinkResponse, MagicLinkStatusResponse, MeResponse, ApiErrorResponse, ApiResult } from "./types"

import { API_BASE } from "../api-target"

type AuthResult<T> = ApiResult<T>

/** Generic authenticated request against the Magerie api. Exported for
 *  sibling modules (license) so the base URL + error mapping live once. */
export function apiRequest<T>(
    path: string,
    options: { method: string; body?: string; token?: string },
    callback: (result: ApiResult<T>) => void
) {
    request(path, options, callback)
}

function request(
    path: string,
    options: { method: string; body?: string; token?: string },
    callback: (result: any) => void
) {
    magerie.http.request(
        {
            url: `${API_BASE}${path}`,
            method: options.method,
            headers: {
                "Content-Type": "application/json",
                ...(options.token ? { "Authorization": `Bearer ${options.token}` } : {}),
            },
            body: options.body,
            timeoutSeconds: 30,
        },
        (response) => {
            if (!response.ok || response.error) {
                let error = response.error || "Request failed"
                let code = "NETWORK_ERROR"
                if (response.body) {
                    try {
                        const parsed = JSON.parse(response.body) as ApiErrorResponse
                        error = parsed.error || error
                        code = parsed.code || code
                    } catch {
                        // Use network error
                    }
                }
                callback({ ok: false, error, code })
                return
            }

            try {
                const data = JSON.parse(response.body ?? "")
                callback({ ok: true, data })
            } catch {
                callback({ ok: false, error: "Invalid response", code: "PARSE_ERROR" })
            }
        }
    )
}

/** Request a magic link email. `source: "app"` tells the server to send a
 *  link that lands on the api worker's self-contained confirmation page
 *  (not the website's sign-in flow), so the user just sees a "Signed in,
 *  return to Magerie" page on click. */
export function requestMagicLink(
    email: string,
    callback: (result: AuthResult<MagicLinkResponse>) => void
) {
    request("/auth/magic-link", {
        method: "POST",
        body: JSON.stringify({ email, source: "app" }),
    }, callback)
}

/** Poll for magic link completion (desktop app) */
export function pollMagicLinkStatus(
    pendingToken: string,
    callback: (result: AuthResult<MagicLinkStatusResponse>) => void
) {
    request(`/auth/magic-link/status?pending=${encodeURIComponent(pendingToken)}`, {
        method: "GET",
    }, callback)
}

/** Sign out (invalidate token on server) */
export function logout(
    token: string,
    callback: (result: AuthResult<{ ok: boolean }>) => void
) {
    request("/auth/logout", {
        method: "POST",
        token,
    }, callback)
}

/** Verify a stored token is still valid */
export function checkAuth(
    token: string,
    callback: (result: AuthResult<MeResponse>) => void
) {
    request("/auth/me", {
        method: "GET",
        token,
    }, callback)
}

