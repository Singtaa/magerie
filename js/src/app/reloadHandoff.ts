// The board across a dev hot reload (#1028). A reload tears the script down
// and boots the bundle again (App::ReloadJavaScript), so nothing the old
// script held reaches the new one but a string. As the reload begins, the old
// script bakes a dirty board as a backup of its session, as autosave does,
// and hands over where the archive is with what it cannot say (dirty, the
// file, the session). The new script adopts the archive through the
// crash-recovery open and takes the old session over: it stays, its backup
// the one a crash is offered, until the new session holds a backup with its
// archive, then it goes, its folder with it (#1035). A clean board hands over
// no archive: getInitialFilePath names the document open as the reload began,
// and the boot reopens it.

/** What one script hands the next across a reload. */
export interface ReloadHandoff {
    /** The baked board, in the old session's backups folder; null when the
     *  board was clean (or its bake failed). */
    archivePath: string | null
    /** Unsaved to its file as the reload began. */
    isDirty: boolean
    /** The document's file; null for an untitled board. */
    filePath: string | null
    /** The old script's native session: ended once the board is adopted. */
    sessionId: string | null
}

export function encodeReloadHandoff(handoff: ReloadHandoff): string {
    return JSON.stringify({ v: 1, ...handoff })
}

/** The hand-off from the script before a reload, once (null at a launch, and
 *  for one the bundle cannot read). */
export function takeReloadHandoff(): ReloadHandoff | null {
    const raw = magerie.document?.takeReloadHandoff?.() ?? null
    if (!raw) return null
    try {
        const h = JSON.parse(raw)
        if (h?.v !== 1) return null
        const str = (v: unknown) => typeof v === "string" && v !== "" ? v : null
        return { archivePath: str(h.archivePath), isDirty: h.isDirty === true, filePath: str(h.filePath), sessionId: str(h.sessionId) }
    } catch {
        return null
    }
}
