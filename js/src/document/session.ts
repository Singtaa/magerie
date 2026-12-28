// Native owns session.json, the lock, the autosave thread, backup retention
// and crash detection (Session.cpp names the files). This only converts
// BackupData / ViewportState to the binding's JSON strings.

import type { MagerieDocument, ViewportState, BackupData, CrashCheckResult, SessionDocument, SessionManagerOptions, SessionState } from "./types"
import type {
    SessionHandle,
    NativeSessionDocument,
    NativeSessionEvent,
} from "../magerie"

const DEFAULT_AUTOSAVE_INTERVAL = 30_000

const MAX_BACKUPS_PER_DOCUMENT = 5

export function generateSessionDocId(): string {
    const timestamp = Date.now().toString(36)
    const random = Math.random().toString(36).substring(2, 8)
    return `doc-${timestamp}-${random}`
}

const DEFAULT_VIEWPORT: ViewportState = { x: 0, y: 0, scale: 1 }

function parseViewport(json: string): ViewportState {
    if (!json) return { ...DEFAULT_VIEWPORT }
    try { return JSON.parse(json) as ViewportState }
    catch { return { ...DEFAULT_VIEWPORT } }
}

function nativeDocToJS(d: NativeSessionDocument): SessionDocument {
    return {
        id: d.id,
        filePath: d.filePath ? d.filePath : null,
        backupPath: d.backupPath ? d.backupPath : null,
        lastBackupAt: d.lastBackupAt ? d.lastBackupAt : null,
        name: d.name,
        isDirty: d.isDirty,
        viewport: parseViewport(d.viewportJson),
    }
}

export class SessionManager {
    private handle: SessionHandle
    private onBackupNeeded: ((docId: string, backupStem: string) => BackupData | null) | null = null
    private eventListeners: ((event: NativeSessionEvent) => void)[] = []
    /** Sessions a dev reload left this one to end (#1035), each kept, its
     *  backup the one to recover, until this session holds its own. */
    private retiring: string[] = []

    constructor(options: SessionManagerOptions = {}) {
        if (!magerie.session) {
            throw new Error("magerie.session not available - native session manager not mounted")
        }
        const handle = magerie.session.create({
            autoSaveIntervalMs: options.autoSaveInterval ?? DEFAULT_AUTOSAVE_INTERVAL,
            maxBackupsPerDocument: options.maxBackupsPerDocument ?? MAX_BACKUPS_PER_DOCUMENT,
            ...(options.rootDir ? { rootDir: options.rootDir } : {}),
        })
        if (!handle) throw new Error("magerie.session.create() failed: no native session registry")
        this.handle = handle
        this.handle.setBackupCallback((docId: string, backupStem: string) => {
            const data = this.onBackupNeeded?.(docId, backupStem) ?? null
            return data ? JSON.stringify(data) : ""
        })
        this.handle.onChange((event: NativeSessionEvent) => {
            if (event.kind === "backupComplete") this.retireIfCovered()
            for (const fn of this.eventListeners) fn(event)
        })
    }

    /** The native session's id: what magerie.session.get takes. */
    getId(): string { return this.handle.id }
    getSessionDir(): string { return this.handle.getSessionDir() }
    getBackupsDir(): string { return this.handle.getBackupsDir() }
    getDraftsDir(): string { return this.handle.getDraftsDir() }

    async initialize(): Promise<void> {
        this.handle.initialize()
    }

    async checkForCrash(): Promise<CrashCheckResult> {
        const r = this.handle.checkForCrash()
        return {
            crashed: r.crashed,
            previousSession: r.previousSession ? {
                version: r.previousSession.version,
                startedAt: r.previousSession.startedAt,
                lastUpdatedAt: r.previousSession.lastUpdatedAt,
                documents: r.previousSession.documents.map(nativeDocToJS),
            } : null,
            recoverableDocuments: r.recoverableDocuments.map(nativeDocToJS),
            othersToRecover: r.othersToRecover,
            stillLocked: r.stillLocked,
        }
    }

    async readBackup(backupPath: string): Promise<BackupData | null> {
        const raw = this.handle.readBackup(backupPath)
        if (!raw) return null
        try { return JSON.parse(raw) as BackupData }
        catch { return null }
    }

    async clearCrashState(): Promise<void> {
        this.handle.clearCrashState()
    }

    /** After a Restore: clears it once this session holds a backup with its
     *  archive (#954). */
    clearCrashStateOnBackup(): void {
        this.handle.clearCrashStateOnBackup()
    }

    async startSession(): Promise<void> {
        this.handle.start()
    }

    async endSession(): Promise<void> {
        this.handle.stop()
    }

    isSessionRunning(): boolean { return this.handle.isRunning() }

    getSessionState(): SessionState | null {
        const s = this.handle.getSessionState()
        if (!s || !s.version) return null
        return {
            version: s.version,
            startedAt: s.startedAt,
            lastUpdatedAt: s.lastUpdatedAt,
            documents: s.documents.map(nativeDocToJS),
        }
    }

    /** `backupStem`: the backup's path without an extension, picked once
     *  natively; a sidecar archive goes to `${backupStem}.mage`. */
    setBackupCallback(callback: (docId: string, backupStem: string) => BackupData | null): void {
        this.onBackupNeeded = callback
    }

    trackDocument(
        id: string,
        name: string,
        filePath: string | null,
        viewport: ViewportState,
        isDirty: boolean = false,
    ): void {
        this.handle.registerDocument({
            id,
            filePath: filePath ?? "",
            backupPath: "",
            lastBackupAt: "",
            name,
            isDirty,
            viewportJson: JSON.stringify(viewport),
        })
    }

    updateDocumentState(
        id: string,
        updates: Partial<Pick<SessionDocument, "filePath" | "name" | "isDirty" | "viewport">>,
    ): void {
        const update: {
            filePath?: string; name?: string; isDirty?: boolean; viewportJson?: string;
        } = {}
        if (updates.filePath !== undefined) update.filePath = updates.filePath ?? ""
        if (updates.name !== undefined) update.name = updates.name
        if (updates.isDirty !== undefined) update.isDirty = updates.isDirty
        if (updates.viewport !== undefined) update.viewportJson = JSON.stringify(updates.viewport)
        this.handle.updateDocumentState(id, update)
    }

    untrackDocument(id: string): void {
        this.handle.unregisterDocument(id)
    }

    getTrackedDocuments(): SessionDocument[] {
        return this.handle.getTrackedDocuments().map(nativeDocToJS)
    }

    /** A dev reload's bake of `docId` (#1028): the archive the next script
     *  adopts, or null when `bake` fails (it may throw its reason, #948).
     *  The bake is a backup of this session, so a crash before the next
     *  script adopts it is offered it (#1035). `base`: the backup's manifest. */
    backupForReload(docId: string, base: () => Pick<BackupData, "document" | "viewport">, bake: (archivePath: string) => boolean): string | null {
        let invoked = false
        let archivePath: string | null = null
        const prev = this.onBackupNeeded
        this.onBackupNeeded = (id, stem) => {
            if (id !== docId) return prev?.(id, stem) ?? null
            invoked = true
            const path = `${stem}.mage`
            if (!bakeForReload(path, bake)) return null
            archivePath = path
            return { ...base(), backedUpAt: new Date().toISOString(), archivePath: path }
        }
        try {
            this.handle.requestBackup(docId, "forcedBackup")
        } finally {
            this.onBackupNeeded = prev
        }
        if (invoked) return archivePath
        // Not backed up here (the session is not running, or the document is
        // not tracked): the archive still crosses the reload.
        const path = `${this.getBackupsDir()}/reload-${docId}.mage`
        return bakeForReload(path, bake) ? path : null
    }

    /** The next script's side of a reload (#1028): the session the old script
     *  ran, once its board is adopted. Its backup stays the one a crash is
     *  offered until this session holds a backup with its archive for every
     *  unsaved document, then it goes, its folder with it (#1035). With
     *  nothing unsaved it goes now. */
    takeOverSession(sessionId: string): void {
        this.retiring.push(sessionId)
        this.retireIfCovered()
    }

    private retireIfCovered(): void {
        if (this.retiring.length === 0) return
        for (const d of this.handle.getTrackedDocuments()) {
            if (d.isDirty && !hasArchiveBeside(d.backupPath)) return
        }
        const ids = this.retiring
        this.retiring = []
        for (const id of ids) endSessionById(id)
    }

    /** Writes `data`, bypassing the registered callback for this one write. */
    async backupDocument(id: string, data: BackupData): Promise<string | null> {
        const prev = this.onBackupNeeded
        this.onBackupNeeded = (docId, backupStem) => (docId === id ? data : prev?.(docId, backupStem) ?? null)
        try {
            const ok = this.handle.requestBackup(id, "forcedBackup")
            if (!ok) return null
            return this.handle.getDocument(id)?.backupPath || null
        } finally {
            this.onBackupNeeded = prev
        }
    }

    /** As a tick would, through the callback and its gates (async write):
     *  for a tick that deferred on work that has since finished. */
    requestAutoSave(id: string): boolean {
        return this.handle.requestBackup(id, "autoSave")
    }

    /** The native thread ticks on its own. */
    async _triggerAutoSaveTickForTests(): Promise<void> {
        this.handle._triggerAutoSaveTickForTests()
    }

    /** Prefer this to polling getTrackedDocuments. Returns an unsubscribe. */
    onEvent(callback: (event: NativeSessionEvent) => void): () => void {
        this.eventListeners.push(callback)
        return () => {
            const i = this.eventListeners.indexOf(callback)
            if (i >= 0) this.eventListeners.splice(i, 1)
        }
    }

    dispose(): void {
        this.handle.release()
    }
}

/** A reload's bake into `archivePath`. A failure says why: the bake throws
 *  its reason, as a backup's does (#948). */
function bakeForReload(archivePath: string, bake: (archivePath: string) => boolean): boolean {
    let reason = "the bake returned no archive"
    try {
        if (bake(archivePath)) return true
    } catch (e) {
        reason = e instanceof Error ? e.message : String(e)
    }
    console.warn(`[reload] the board did not bake (${reason}): the reload reopens its file`)
    return false
}

/** A backup whose sidecar archive is on disk: `<stem>.json` beside
 *  `<stem>.mage`, as native names them. */
function hasArchiveBeside(backupPath: string): boolean {
    return backupPath.endsWith(".json") && !!magerie.fs?.exists(`${backupPath.slice(0, -".json".length)}.mage`)
}

/** Ends a session the script before a reload started (#1028): a clean end
 *  removes its folder, the hand-off archive with it. */
function endSessionById(sessionId: string): void {
    const handle = magerie.session?.get(sessionId)
    if (!handle) return
    handle.stop()
    magerie.session?.release(sessionId)
}
