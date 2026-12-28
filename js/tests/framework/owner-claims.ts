// owner-claims.ts: the document owner claims a test leaves behind.
//
// The window keeps every owner claim it makes (magerie.document.claimOwner,
// src/core/storage/DocumentOwner.h) until releaseOwner, and so does the
// production App: useDocumentOwner lets a path go when the app's path moves
// off it, never at unmount, since a window that closes ends its claims
// natively. A test that opens a document in the App, or claims one itself,
// and ends without letting go left the next tests a window that still owns
// that path: document-owner's "held is exactly [Main.mage]" saw M7's
// paint-save-old-board copy beside its own (m37). So the runner takes the
// claims at each test's start and fails a test that ends holding more, and
// lets those go so they never reach the next test.
//
// A claim still on its worker is not judged until it lands: a release while
// it runs cancels it, and it then lands holding nothing (DocumentBindings'
// claimOwner). Judged in flight, Windows' slower claim worker failed
// document-owner's Open Anyway test, whose cleanup releases the path while
// the app's own second claim of it is still running.

import { wallSleep } from "./timers"

/** How long a test's claims still on their workers get to land. */
const LAND_BUDGET_MS = 5000

function owners(): { held: string[]; claiming: string[] } | null {
    return typeof magerie !== "undefined" ? magerie.document?._ownersForTests?.() ?? null : null
}

export function ownerClaimsAtTestStart(): ReadonlySet<string> {
    const o = owners()
    return new Set(o ? [...o.held, ...o.claiming] : [])
}

/** After the test and its afterEach hooks: the failure for each claim the
 *  test made and kept, or null. Releases those claims, so the failure is
 *  this test's only. */
export async function ownerClaimsAtTestEnd(start: ReadonlySet<string>): Promise<string | null> {
    const inFlight = (): string[] => (owners()?.claiming ?? []).filter(p => !start.has(p))
    const deadline = Date.now() + LAND_BUDGET_MS
    while (inFlight().length > 0 && Date.now() < deadline) await wallSleep(10)
    const stuck = inFlight()
    const left = [...new Set([...(owners()?.held ?? []), ...stuck])].filter(p => !start.has(p))
    if (left.length === 0) return null
    for (const path of left) magerie.document!.releaseOwner(path)
    const still = stuck.length > 0 ? ` (still on its worker after ${LAND_BUDGET_MS} ms: ${stuck.join(", ")})` : ""
    return `left this window holding the owner claim on ${left.join(", ")}${still}: release it (magerie.document.releaseOwner) before the test ends (js/tests/framework/owner-claims.ts)`
}
