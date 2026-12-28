// Auth Module
// Handles authentication with the Magerie backend (api.magerie.com)

export type { AuthState, MagicLinkResponse, MagicLinkStatusResponse, MeResponse, ApiErrorResponse, ApiResult, UseAuthOptions, UseAuthResult } from "./types"
export { requestMagicLink, pollMagicLinkStatus, logout, checkAuth, apiRequest } from "./service"
export { storedSession } from "./storedSession"
export { useAuth } from "./useAuth"
