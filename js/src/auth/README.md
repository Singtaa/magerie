# Auth Module

Client-side authentication for the Magerie backend (`api.magerie.com/v1`).

## Overview

Handles passwordless magic link authentication, sign-out, and token validation. Usernames are auto-assigned by the API on first login (adjective+noun+number): clients no longer need a username-picker step. Auth tokens are stored in app settings and sent as Bearer tokens with API requests. The backend is accounts + one-time license billing + asset storage only; there is no cloud AI or usage metering (cloud AI removed from the product, see #363).

Every service call is callback-based (`ApiResult<T>` = `{ ok: true, data }` or `{ ok: false, error, code }`; `code` is `NETWORK_ERROR` / `PARSE_ERROR` or the server's own code). `apiRequest` is the shared low-level helper.

## Usage

```typescript
import { requestMagicLink, pollMagicLinkStatus, logout, checkAuth } from "./auth"
import type { AuthState } from "./auth"

// Request magic link email
requestMagicLink("user@example.com", (result) => {
    if (result.ok) {
        // result.data.pendingToken: use for polling
    }
})

// Poll for magic link completion (desktop app)
pollMagicLinkStatus(pendingToken, (result) => {
    if (result.ok && result.data.status === "completed") {
        // result.data.token, result.data.user (user.username is always set)
    }
})

// Check if stored token is valid
checkAuth(token, (result) => {
    if (!result.ok) {
        // Token expired or invalid: clear from settings
    }
})
```

## Files

| File | Purpose |
|------|---------|
| `types.ts` | AuthState, magic link types, response types, `ApiResult`, `useAuth`'s options and result |
| `service.ts` | API calls via `magerie.http.request()`: `apiRequest`, `requestMagicLink`, `pollMagicLinkStatus`, `logout`, `checkAuth` |
| `storedSession.ts` | The saved sign-in, only for the server that gave it |
| `useAuth.ts` | `useAuth(options)`: App-level session state (hydrate token from settings, validate against `/auth/me` unless `validateStoredToken` is false, sign-in / sign-out / rename handlers). Persists through an `updateSettings` ref supplied by the host so the hook stays independent of the settings context |
