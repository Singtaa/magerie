import { useState, useEffect, useCallback, useRef } from "react"
import type { MagerieDocument, ViewportState, BackupCallbackDeps, BackupStamp, TrackedDocument, UseSessionOptions, UseSessionResult, CrashCheckResult, SessionDocument, BackupData } from "./types"
import { noteArchiveFailure } from "./archiveFallback"
import { SessionManager, generateSessionDocId } from "./session"
import { setAssetStagingDir } from "./assetStaging"

export const BACKUP_QUIET_MS = 5_000

/** Cap on consecutive QUIET-WINDOW deferrals. Past it the backup runs as soon
 *  as no stroke is in flight; it never punches through a stroke (that baked
 *  mid-line and smeared it). */
export const MAX_CONSECUTIVE_BACKUP_DEFERS = 4

/** How often a backup held back by a stroke checks for the stroke's end. */
const STROKE_END_POLL_MS = 16

// How long a crashed session's taken lock is tried again. Freed at once on a
// quiet PC, after up to 17 s on one at full load (#1525).
const STILL_LOCKED_WAIT_MS = 60_000
const stillLockedPollMs = (waited: number) => waited < 2_000 ? 50 : 250

/** Cap on consecutive `"deferred"` bakes. If the user re-dirties content
 *  faster than the budgeted warm-up converges, the cap forces one unbudgeted
 *  bake, so a marathon session still gets pixel-level crash protection. */
export const MAX_CONSECUTIVE_CHUNK_DEFERS = 10

/** A stroke in flight always defers; the cap overrides only the quiet window. */
export function shouldDeferBackup(
    lastInteractionAt: number,
    consecutiveDefers: number,
    now: number,
    strokeInFlight: boolean,
): boolean {
    if (strokeInFlight) return true
    if (consecutiveDefers >= MAX_CONSECUTIVE_BACKUP_DEFERS) return false
    return now - lastInteractionAt < BACKUP_QUIET_MS
}

/** "Dirty" means unsaved to FILE and stays true between saves, so without
 *  this every tick re-runs the full sidecar bake (readback + encode per layer
 *  + a synchronous save) with nothing changed. Current when the last
 *  interaction is older than the last completed backup's snapshot and the
 *  board is where that backup wrote it. */
export function backupIsCurrent(
    lastInteractionAt: number | undefined,
    last: BackupStamp | undefined,
    position?: string,
): boolean {
    if (!last || last.builtAt <= 0) return false
    if (lastInteractionAt === undefined) return false // no signal: never skip
    return lastInteractionAt < last.builtAt && last.position === position
}

/** Exported so the integration suite drives the real production closure
 *  through native autosave ticks: the gate must not fork between them. */
export function createBackupCallback(deps: BackupCallbackDeps): (docId: string, backupStem: string) => BackupData | null {
    const now = deps.now ?? Date.now
    // Per doc, the board position the previous tick saw.
    const seenPosition = new Map<string, string | undefined>()
    return (docId: string, backupStem: string): BackupData | null => {
        const tracked = deps.getTracked(docId)
        if (!tracked) {
            return null
        }

        // null keeps the doc dirty; the next tick retries.
        const lastInteraction = deps.getLastInteractionAt()
        const strokeInFlight = deps.isStrokeInFlight()
        if ((lastInteraction !== undefined || strokeInFlight)
            && shouldDeferBackup(lastInteraction ?? 0, deps.consecutiveDefers.current, now(), strokeInFlight)) {
            // Past the cap (or pinned there by a chunked bake) the quiet
            // window no longer holds it: only the stroke does.
            if (strokeInFlight && deps.consecutiveDefers.current >= MAX_CONSECUTIVE_BACKUP_DEFERS) {
                deps.retryAfterStroke?.(docId)
            }
            deps.consecutiveDefers.current++
            return null
        }
        deps.consecutiveDefers.current = 0

        const position = deps.getBoardPosition?.()
        const last = deps.lastBackup.get(docId)
        const previous = seenPosition.get(docId)
        seenPosition.set(docId, position)
        if (backupIsCurrent(lastInteraction, last, position)) {
            return null
        }
        // Only moved: bake once two ticks agree, so its 100-400 ms lands on
        // a still board, not mid-pan.
        if (backupIsCurrent(lastInteraction, last, last?.position) && previous !== position) {
            return null
        }
        const builtAt = now()

        // At native's stem, beside its `<stem>.json`, so rotation deletes the
        // two together.
        let archivePath: string | undefined = undefined
        let archiveError: string | undefined = undefined
        if (backupStem) {
            const candidate = `${backupStem}.mage`
            try {
                const mustComplete = deps.consecutiveChunkDefers.current >= MAX_CONSECUTIVE_CHUNK_DEFERS
                const baked = deps.bakeBackupArchive(docId, candidate, { mustComplete })
                if (baked === "deferred") {
                    // Defer the WHOLE backup: a manifest-only one would promote
                    // lastBackup and let backupIsCurrent skip the retry
                    // if the user pauses. The quiet-window counter is pinned at
                    // its cap so the retry isn't deferred another full cycle.
                    deps.consecutiveChunkDefers.current++
                    deps.consecutiveDefers.current = MAX_CONSECUTIVE_BACKUP_DEFERS
                    return null
                }
                deps.consecutiveChunkDefers.current = 0
                if (baked) archivePath = candidate
                else archiveError = "the bake returned no archive"
            } catch (e) {
                archiveError = e instanceof Error ? e.message : String(e)
                deps.consecutiveChunkDefers.current = 0
            }
            if (archiveError) noteArchiveFailure("bake", docId, archiveError)
        }

        deps.pendingBackup.set(docId, { builtAt, position })
        return {
            document: tracked.buildDocument(),
            viewport: tracked.viewport,
            backedUpAt: new Date().toISOString(),
            archivePath,
            ...(archiveError ? { archiveError } : {}),
        }
    }
}

// The app tracked its document while the recovery prompt was up, before the
// session ran, so native dropped it. Without re-tracking nothing is backed up
// after a recovery.
async function startAfterRecovery(mgr: SessionManager, documents: Map<string, TrackedDocument>): Promise<void> {
    await mgr.startSession()
    for (const [id, doc] of documents) {
        mgr.trackDocument(id, doc.name, doc.filePath, doc.viewport, doc.isDirty)
    }
}

export function useSession(options: UseSessionOptions): UseSessionResult {
    const { autoSaveInterval, maxBackupsPerDocument, rootDir, bakeBackupArchive, getLastInteractionAt, isStrokeInFlight, getBoardPosition } = options
    const openWindowRef = useRef(options.openWindow)
    openWindowRef.current = options.openWindow
    const bakeBackupArchiveRef = useRef(bakeBackupArchive)
    bakeBackupArchiveRef.current = bakeBackupArchive
    const getLastInteractionAtRef = useRef(getLastInteractionAt)
    getLastInteractionAtRef.current = getLastInteractionAt
    const isStrokeInFlightRef = useRef(isStrokeInFlight)
    isStrokeInFlightRef.current = isStrokeInFlight
    const getBoardPositionRef = useRef(getBoardPosition)
    getBoardPositionRef.current = getBoardPosition
    const consecutiveDefersRef = useRef(0)
    const consecutiveChunkDefersRef = useRef(0)
    // Per doc, the poll waiting out a stroke for a held-back backup.
    const strokeWaitsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

    // Staged in `pending` when the callback returns data, promoted on the
    // native backupComplete event: a failed async write never promotes.
    const lastBackupRef = useRef<Map<string, BackupStamp>>(new Map())
    const pendingBackupRef = useRef<Map<string, BackupStamp>>(new Map())

    const [isReady, setIsReady] = useState(false)
    const [crashInfo, setCrashInfo] = useState<CrashCheckResult | null>(null)
    const [crashStillLocked, setCrashStillLocked] = useState(false)

    const documentsRef = useRef<Map<string, TrackedDocument>>(new Map())

    const managerRef = useRef<SessionManager | null>(null)

    // Without the native session binding the app still boots, with no
    // auto-backup or crash recovery.
    useEffect(() => {
        let manager: SessionManager
        try {
            manager = new SessionManager({
                autoSaveInterval,
                maxBackupsPerDocument,
                ...(rootDir ? { rootDir } : {}),
            })
        } catch (err) {
            console.warn(
                "[useSession] native session manager unavailable; auto-backup / crash recovery disabled this session.",
                err instanceof Error ? err.message : err,
            )
            managerRef.current = null
            setIsReady(true)
            return
        }
        managerRef.current = manager
        // What a document staged waits in the session folder until a save
        // (#1068, #1081); after a crash, until that crash is resolved.
        const sessionDir = manager.getSessionDir?.() || null
        setAssetStagingDir(sessionDir ? `${sessionDir}/staging` : null)

        const strokeWaits = strokeWaitsRef.current
        const retryAfterStroke = (docId: string) => {
            if (strokeWaits.has(docId)) return
            const poll = () => {
                if (isStrokeInFlightRef.current?.()) {
                    strokeWaits.set(docId, setTimeout(poll, STROKE_END_POLL_MS))
                    return
                }
                strokeWaits.delete(docId)
                manager.requestAutoSave(docId)
            }
            strokeWaits.set(docId, setTimeout(poll, STROKE_END_POLL_MS))
        }

        manager.setBackupCallback(createBackupCallback({
            getTracked: (docId) => documentsRef.current.get(docId),
            getLastInteractionAt: () => getLastInteractionAtRef.current?.(),
            isStrokeInFlight: () => isStrokeInFlightRef.current?.() ?? false,
            getBoardPosition: () => getBoardPositionRef.current?.(),
            consecutiveDefers: consecutiveDefersRef,
            consecutiveChunkDefers: consecutiveChunkDefersRef,
            lastBackup: lastBackupRef.current,
            pendingBackup: pendingBackupRef.current,
            bakeBackupArchive: (docId, archivePath, opts) =>
                bakeBackupArchiveRef.current?.(docId, archivePath, opts) ?? false,
            retryAfterStroke,
        }))

        // The JSON write is async on autosave ticks.
        const offBackupEvents = manager.onEvent((event) => {
            if (event.kind === "backupComplete") {
                const stamp = pendingBackupRef.current.get(event.docId)
                if (stamp) {
                    lastBackupRef.current.set(event.docId, stamp)
                    pendingBackupRef.current.delete(event.docId)
                }
            } else if (event.kind === "backupFailed") {
                pendingBackupRef.current.delete(event.docId)
            }
        })

        let closed = false
        const init = async () => {
            await manager.initialize()
            let crash = await manager.checkForCrash()
            // Windows holds a killed app's lock until it has taken the whole
            // process down (#1525). The app asks about the restore meanwhile;
            // past the limit the next start offers it.
            setCrashStillLocked(crash.stillLocked > 0)
            for (let waited = 0; crash.stillLocked > 0 && waited < STILL_LOCKED_WAIT_MS; ) {
                const pause = stillLockedPollMs(waited)
                await new Promise<void>(resolve => { setTimeout(resolve, pause) })
                waited += pause
                if (closed) return
                crash = await manager.checkForCrash()
            }
            setCrashInfo(crash)
            // Each crashed window's work gets a window of its own, whose check
            // claims the next (#955).
            if (crash.othersToRecover > 0) {
                if (openWindowRef.current) openWindowRef.current()
                else magerie.window?.openNew()
            }

            // Start unless there is something to recover. A stale lock with no
            // recoverable docs must be cleared and started, or every track call
            // no-ops natively and the next launch sees the same lock: a loop.
            const hasRecoverable = crash.crashed && crash.recoverableDocuments.length > 0
            if (!hasRecoverable) {
                if (crash.crashed) await manager.clearCrashState()
                await manager.startSession()
            }

            setIsReady(true)
            setCrashStillLocked(false)   // last: a kept answer runs on it
        }

        init()

        return () => {
            closed = true
            offBackupEvents()
            setAssetStagingDir(null)
            for (const timer of strokeWaits.values()) clearTimeout(timer)
            strokeWaits.clear()
            const mgr = managerRef.current
            if (!mgr) return
            if (mgr.isSessionRunning()) mgr.endSession()
            mgr.dispose()
        }
    }, [autoSaveInterval, maxBackupsPerDocument, rootDir])

    const trackDocument = useCallback((doc: TrackedDocument): string => {
        const sessionId = doc.sessionId || generateSessionDocId()

        documentsRef.current.set(sessionId, { ...doc, sessionId })

        managerRef.current?.trackDocument(
            sessionId,
            doc.name,
            doc.filePath,
            doc.viewport,
            doc.isDirty
        )

        return sessionId
    }, [])

    const updateDocument = useCallback((
        sessionId: string,
        updates: Partial<Omit<TrackedDocument, "sessionId">>
    ) => {
        const existing = documentsRef.current.get(sessionId)
        if (!existing) {
            return
        }

        const updated = { ...existing, ...updates }
        documentsRef.current.set(sessionId, updated)

        managerRef.current?.updateDocumentState(sessionId, {
            filePath: updates.filePath,
            name: updates.name,
            isDirty: updates.isDirty,
            viewport: updates.viewport,
        })
    }, [])

    const untrackDocument = useCallback((sessionId: string) => {
        documentsRef.current.delete(sessionId)
        managerRef.current?.untrackDocument(sessionId)
    }, [])

    const recoverDocument = useCallback(async (sessionDoc: SessionDocument): Promise<BackupData | null> => {
        if (!sessionDoc.backupPath) {
            return null
        }

        return managerRef.current?.readBackup(sessionDoc.backupPath) ?? null
    }, [])

    const dismissRecovery = useCallback(async () => {
        const mgr = managerRef.current
        if (mgr) {
            await mgr.clearCrashState()
            await startAfterRecovery(mgr, documentsRef.current)
        }
        setCrashInfo(null)
    }, [])

    const finishRestore = useCallback(async (options?: { keepCrashed?: boolean }) => {
        const mgr = managerRef.current
        if (mgr) {
            await startAfterRecovery(mgr, documentsRef.current)
            if (!options?.keepCrashed) mgr.clearCrashStateOnBackup()
            for (const [id, doc] of documentsRef.current) {
                if (doc.isDirty) mgr.requestAutoSave(id)
            }
        }
        setCrashInfo(null)
    }, [])

    const retryAutoSave = useCallback((sessionId: string): boolean =>
        managerRef.current?.requestAutoSave(sessionId) ?? false, [])

    const endSession = useCallback(async () => {
        await managerRef.current?.endSession()
    }, [])

    const getTrackedDocuments = useCallback((): SessionDocument[] =>
        managerRef.current?.getTrackedDocuments() ?? [], [])

    const getDraftsDir = useCallback((): string | null => managerRef.current?.getDraftsDir?.() || null, [])
    const getTimelapseDir = useCallback((): string | null => {
        const dir = managerRef.current?.getSessionDir?.()
        return dir ? `${dir}/timelapse` : null
    }, [])
    const getLayersDir = useCallback((): string | null => {
        const dir = managerRef.current?.getSessionDir?.()
        return dir ? `${dir}/layers` : null
    }, [])
    const getSessionId = useCallback((): string | null => managerRef.current?.getId?.() || null, [])
    const backupForReload = useCallback((docId: string, bake: (archivePath: string) => boolean): string | null => {
        const tracked = documentsRef.current.get(docId)
        if (!tracked) return null
        return managerRef.current?.backupForReload(docId, () => ({ document: tracked.buildDocument(), viewport: tracked.viewport }), bake) ?? null
    }, [])
    const takeOverSession = useCallback((sessionId: string) => {
        const mgr = managerRef.current
        if (!mgr) return
        mgr.takeOverSession(sessionId)
        // The old session goes once this one backs up: soon, not a whole
        // interval away (#1035).
        for (const [id, doc] of documentsRef.current) {
            if (doc.isDirty) mgr.requestAutoSave(id)
        }
    }, [])

    return {
        isReady,
        crashInfo,
        crashStillLocked,
        getTrackedDocuments,
        trackDocument,
        updateDocument,
        untrackDocument,
        recoverDocument,
        dismissRecovery,
        finishRestore,
        retryAutoSave,
        endSession,
        getDraftsDir,
        getTimelapseDir,
        getLayersDir,
        getSessionId,
        backupForReload,
        takeOverSession,
    }
}
