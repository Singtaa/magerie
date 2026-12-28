// An untitled document is a real .mage file (a "draft"), so there is
// always a live DocumentHandle; the App treats its path as null, so the title
// says "Untitled" and Save asks for a path. Save As's asset migration already
// covers the move to a real path.
//
// A draft lives in the instance's session dir (`drafts/` beside `backups/`),
// exactly as long as its session:
//   - Document switch: the previous handle closes and its draft is deleted.
//   - Clean quit: native session Stop removes the dir. No JS cleanup can be
//     relied on there: the React tree is never unmounted on quit.
//   - Crash or kill: the dir stays while that crash is offered for recovery
//     and goes when the next launch resolves it.
// With no native session, drafts go to the tempDir root and the launch sweep
// removes them after 24 h.
//
// A draft is known by its filename alone (prefix, suffix, under tempDir or the
// session root in the app's data folder, since #956): no
// registry, nothing to keep across launches. The native fs calls are
// synchronous on purpose: callers are on the render path.

import { createDocument, openDocumentForEdit } from "./io"
import type { NodeRegistryReader } from "../node-types"
import type { DocumentHandle, DocumentResult, RecoveredArchive } from "./types"

// A dev launch names its drafts apart (src/core/runtime/AppDataDir.h), so neither
// build's sweep deletes the other's.
function draftPrefix(): string {
    return hasFs() && magerie.fs.appDataIsDev ? "magerie-dev-draft-" : "magerie-draft-"
}
const DRAFT_SUFFIX = ".mage"
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000
// SQLite's files beside a database; a killed process can leave them.
const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"]

function hasFs(): boolean {
    return typeof magerie !== "undefined" && magerie.fs !== undefined
}

function generateDraftFilename(): string {
    const timestamp = Date.now().toString(36)
    const random = Math.random().toString(36).slice(2, 10)
    return `${draftPrefix()}${timestamp}-${random}${DRAFT_SUFFIX}`
}

/** `dir` when it exists or can be made, else the tempDir root. */
function draftPath(dir: string | null | undefined): string {
    let base = magerie.fs.tempDir
    if (dir && (magerie.fs.exists(dir) || magerie.fs.mkdir(dir, true).ok)) base = dir
    return magerie.fs.join(base, generateDraftFilename())
}

export function isDraftPath(path: string): boolean {
    if (!hasFs()) return false
    return isDraftPathIn(path, magerie.fs.tempDir, magerie.fs.appDataDir)
}

/** The rule with its folders named: a draft's name, in the temp folder or
 *  in the session folder of the app data folder. Under --test the app data
 *  folder is the process's own (#1403), so the production one is named. */
export function _isDraftPathInForTests(path: string, tempDir: string, appDataDir: string): boolean {
    return isDraftPathIn(path, tempDir, appDataDir)
}

function isDraftPathIn(path: string, tempDir: string, appDataDir: string): boolean {
    const sessionRoot = appDataDir ? magerie.fs.join(appDataDir, "session") : ""
    if (!path.startsWith(tempDir) && !(sessionRoot && path.startsWith(sessionRoot))) return false
    const filename = magerie.fs.basename(path)
    return filename.startsWith(draftPrefix()) && filename.endsWith(DRAFT_SUFFIX)
}

/** A real file opened from disk with a JavaScript node must be trusted
 *  before its code runs. New and draft documents are trusted: the user wrote
 *  the code this session. */
export function documentRequiresTrustPrompt(filePath: string | null, nodeTypes: string[]): boolean {
    const openedFromDisk = !!filePath && !isDraftPath(filePath)
    return openedFromDisk && nodeTypes.includes("javascript")
}

let failNextDrafts = 0

/** Tests: the next `n` draft files fail to create, as a refused path or a
 *  full disk would (#949). */
export function _failNextDraftsForTests(n: number): void {
    failNextDrafts = n
}

function createDraftAt(path: string, name: string): DocumentResult<DocumentHandle> {
    if (failNextDrafts > 0) {
        failNextDrafts--
        return { ok: false, error: { code: "WRITE_FAILED", message: `Failed to create document at ${path} (test)` } }
    }
    return createDocument(path, name)
}

/** `dir`: `useSession().getDraftsDir()`; refused there, the tempDir root
 *  (#949). The caller treats the user-facing `filePath` as null. */
export function createDraftDocument(name?: string, dir?: string | null): DocumentResult<DocumentHandle> {
    if (!hasFs()) {
        return { ok: false, error: { code: "UNKNOWN", message: "fs API unavailable" } }
    }
    const created = createDraftAt(draftPath(dir), name ?? "Untitled")
    if (created.ok || !dir) return created
    console.warn(`[draft] ${created.error.message}; trying the temp folder`)
    return createDraftAt(draftPath(null), name ?? "Untitled")
}

/** The archive is COPIED to a draft and the draft opened: the archive is in
 *  the crashed instance's session dir, which recovery removes right after.
 *  Opened in place, the live file went with it on the Mac and blocked the
 *  removal on Windows. */
export function openRecoveredArchive(archivePath: string, registry?: NodeRegistryReader, dir?: string | null): DocumentResult<RecoveredArchive> {
    if (!hasFs()) {
        return { ok: false, error: { code: "UNKNOWN", message: "fs API unavailable" } }
    }
    const recoveredPath = draftPath(dir)
    const copied = magerie.fs.copy(archivePath, recoveredPath)
    if (!copied.ok) {
        return { ok: false, error: { code: "UNKNOWN", message: `could not copy the recovery archive: ${copied.error.message}` } }
    }
    // Not expected (the archive is closed after its bake), but a -wal a crash
    // left holds committed pages.
    if (magerie.fs.exists(`${archivePath}-wal`)) magerie.fs.copy(`${archivePath}-wal`, `${recoveredPath}-wal`)
    const opened = openDocumentForEdit(recoveredPath, registry, false)
    if (!opened.ok) {
        try { magerie.fs.delete(recoveredPath) } catch { /* ignore */ }
        return opened
    }
    // An autosave archive names its layer PNGs and parked recordings'
    // manifests (in the crashed instance's folders) instead of carrying
    // them; import them before anything reads the asset list, so the
    // document is an ordinary one.
    const canvas = magerie.canvas
    const imported = typeof canvas?.importArchiveFiles === "function"
        ? opened.value.withNativeStore(store => canvas.importArchiveFiles(store,
            backupInstanceFolder(archivePath, "layers"), backupInstanceFolder(archivePath, "timelapse")), { write: true })
        : undefined
    // Drops, pastes and renders since the last save wait in the crashed
    // instance's staging file; the archive names them (#1081).
    const lostAssets = opened.value.adoptStagedRefs(backupInstanceFolder(archivePath, "staging"))
    const missing = { layers: imported?.layersMissing ?? 0, recordings: imported?.recordingsMissing ?? 0, assets: lostAssets }
    return { ok: true, value: { handle: opened.value, missing } }
}

/** `<instance>/<name>` for an archive in `<instance>/backups/`: `timelapse`
 *  or `layers`. Either separator (Windows backups use "\\"). */
export function backupInstanceFolder(archivePath: string, name: string): string {
    const parts = archivePath.split(/[\\/]/)
    parts.splice(-2, 2, name)
    const sep = archivePath.includes("\\") && !archivePath.includes("/") ? "\\" : "/"
    return parts.join(sep)
}

export function deleteDraftIfDraftPath(path: string | null | undefined): void {
    if (!path || !hasFs()) return
    if (!isDraftPath(path)) return
    try { magerie.fs.delete(path) } catch { /* ignore */ }
}

/**
 * At launch: delete root drafts older than 24 h, with their SQLite files.
 * Session drafts never come here; this sweeps a session-less run's.
 *
 * Another instance's draft idle for over 24 h can be purged: SQLite touches
 * the mtime on every commit, so only a draft untouched for a day (empty, in
 * effect) is at risk. A PID or lock file would close it.
 */
export function purgeStaleDrafts(): number {
    if (!hasFs()) return 0
    const dirResult = magerie.fs.readDir(magerie.fs.tempDir)
    if (!dirResult.ok) return 0
    const cutoff = Date.now() - DRAFT_MAX_AGE_MS
    const prefix = draftPrefix()
    let deleted = 0
    for (const entry of dirResult.value) {
        if (!entry.isFile) continue
        if (!entry.name.startsWith(prefix)) continue
        if (!entry.name.endsWith(DRAFT_SUFFIX)) continue
        if (entry.modifiedAt > cutoff) continue
        try {
            magerie.fs.delete(entry.path)
            deleted++
        } catch { /* ignore */ }
        for (const suffix of SQLITE_SIDECARS) {
            const sidecar = entry.path + suffix
            try { if (magerie.fs.exists(sidecar)) magerie.fs.delete(sidecar) } catch { /* ignore */ }
        }
    }
    return deleted
}
