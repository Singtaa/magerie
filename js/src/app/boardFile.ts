// Show in Finder (Explorer) for the board: the title bar menu's item and the
// Omni command select its .mage in its folder. A file moved or deleted since
// it was saved raises a card instead (BoardFileNotifier); the menu row also
// says so as it opens (panels/titleBarMenu.ts boardFileStatus).

let missingPath: string | null = null
let missingSeq = 0
const listeners = new Set<() => void>()

function setMissing(path: string | null): void {
    if (path === null && missingPath === null) return
    missingPath = path
    missingSeq++
    for (const listener of listeners) listener()
}

/** The board's file selected in its folder. False with nothing shown: an
 *  untitled board (no file yet), or a file not where it was saved,
 *  which the card then says. */
export function showBoardInFolder(filePath: string | null): boolean {
    if (!filePath) return false
    const shown = magerie.shell.revealInFolder(filePath)
    setMissing(shown ? null : filePath)
    return shown
}

/** The file the last Show in Finder could not find, and a count that moves on
 *  each miss, so the same miss twice raises the card twice. */
export function getMissingBoardFile(): { path: string | null; seq: number } {
    return { path: missingPath, seq: missingSeq }
}

export function subscribeMissingBoardFile(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** The card goes: the board was saved anew, or another board opened. */
export function clearMissingBoardFile(): void {
    setMissing(null)
}
