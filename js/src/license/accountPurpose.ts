import { accountLinksLicense } from "../distribution"
import { isSharePaused } from "../share"

/** Whether this build shows the Account section and checks a stored sign-in.
 *  An account links an install for automatic updates (direct builds) and for
 *  publishing to magerie.com/share. A Steam build updates through Steam, so
 *  while share is paused its account has no purpose (docs/share-hidden-at-launch.md). */
export function accountHasPurpose(): boolean {
    return accountLinksLicense() || !isSharePaused()
}
