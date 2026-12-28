// License Module
// Account linking + license status for Settings. Enforcement lives at the
// distribution layer (dl worker), not in the app.

export type { EntitlementsResponse, FetchEntitlementsFn } from "./types"
export { fetchEntitlements } from "./service"
export { AccountSection } from "./AccountSection"
export { accountHasPurpose } from "./accountPurpose"
export type { AccountSectionProps } from "./AccountSection"
export { SignInNudge, SIGNIN_NUDGE_NOTIFICATION_ID } from "./SignInNudge"
export type { SignInNudgeProps } from "./SignInNudge"
