// License Module - Type Definitions
//
// A license covers the finished installers and their update feeds (gated
// server-side), NOT running the app: there is no runtime gate. The
// app's job is only to let the user link this install to their account
// (Settings, Account) and show their license status.

import type { fetchEntitlements } from "./service"

/** Response of GET /billing/entitlements. */
export interface EntitlementsResponse {
    earlyAccess: boolean
    issuedAt: string
    ttlSeconds: number
}

export type FetchEntitlementsFn = typeof fetchEntitlements
