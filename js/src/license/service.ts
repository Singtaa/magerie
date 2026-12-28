// License Service — entitlement fetch against the Magerie api.

import { apiRequest, type ApiResult } from "../auth"
import type { EntitlementsResponse } from "./types"

/** Ask the api whether the signed-in account owns Early Access. */
export function fetchEntitlements(
    token: string,
    callback: (result: ApiResult<EntitlementsResponse>) => void
) {
    apiRequest<EntitlementsResponse>("/billing/entitlements", { method: "GET", token }, callback)
}
