// A new, empty window's board name: "Board 1", "Board 2", ... (the scheme
// is in docs/design/driving-magerie.md section 4). The name is what the
// person reads in the title bar pill and what an agent's `magerie --target
// Board 3` finds.
//
// The lowest number no board open right now on this machine has, in any
// Magerie: close Board 1, open another, it is Board 1 again. Native claims it
// for the window (src/core/runtime/BoardNames.h), so two apps starting at the
// same moment never take the same number. A document opened from disk keeps
// its own name; only a new, empty window takes one.

/** The scheme's word. One constant, so changing it stays one edit. */
export const BOARD_NAME_PREFIX = "Board"

/** "Board 2", held for this window while it keeps that name. */
export function nextBoardName(): string {
    return magerie.document?.claimBoardName?.(BOARD_NAME_PREFIX) ?? `${BOARD_NAME_PREFIX} 1`
}
