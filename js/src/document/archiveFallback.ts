// Crash-backup archives (pixels included) and their fallback, the backup's
// JSON (graph only): every fallback is logged with its reason and counted (#948).
import type { ArchiveFailureStage, MagerieDocument, DocumentHandle, DocumentResult, BackupData, RecoveredArchive } from "./types"

let count = 0
let last: string | null = null

export function noteArchiveFailure(stage: ArchiveFailureStage, docId: string, reason: string): void {
    count++
    last = `${stage}: ${reason}`
    const then = stage === "bake" ? "this backup holds the graph only" : "recovering the graph from the JSON"
    console.warn(`[archive-fallback] ${stage} ${docId} (${count} this session): ${reason}; ${then}`)
}

/** This process's archive failures and the latest reason. */
export function archiveFailures(): { count: number; last: string | null } {
    return { count, last }
}

/** What a recovery opens: the backup's archive, else its JSON. */
export function openRecoveredSource(
    docId: string,
    backup: BackupData,
    open: (archivePath: string) => DocumentResult<RecoveredArchive>,
): { document: MagerieDocument; handle: DocumentHandle | null; missing?: RecoveredArchive["missing"] } {
    const path = backup.archivePath
    let reason: string
    if (!path) {
        reason = `no archive: ${backup.archiveError ?? "none was written"}`
    } else if (!magerie.fs?.exists(path)) {
        reason = `archive missing: ${path}`
    } else {
        const opened = open(path)
        if (opened.ok) return { document: opened.value.handle.document, handle: opened.value.handle, missing: opened.value.missing }
        reason = `archive failed to open: ${opened.error.message}`
    }
    noteArchiveFailure("recover", docId, reason)
    return { document: backup.document, handle: null }
}
