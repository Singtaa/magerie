// Load and save .mage documents backed by the SQLite BlobStore.

import type { MagerieDocument, DocumentMeta, DocumentGraph, DocumentWorkspace, AssetReference, AssetLocation, AssetType, AssetCopyResult, DocumentHandle, DocumentLoadResult, DocumentResult } from "./types"
import { CURRENT_SCHEMA_VERSION, generateNodeId } from "./types"
import { assetIdFromRef } from "../assets"
import { compareVersions, migrateDocument, validateDocument } from "./migrations"
import { migrateDocumentNodes } from "./mage-format/convert"
import { scrubUserLibRefs } from "./scrubUserLibRefs"
import { findOrphanAssets } from "./assetReachability"
import { AssetStaging, assetStagingDir, resolveStagedRefs } from "./assetStaging"
import { isAssetTooLarge, assetTooLargeMessage } from "./assetLimits"
import type { NodeRegistryReader } from "../node-types"
import type { NodeType } from "./nodeParams"

import type { BlobStoreHandle, AssetMetaNative } from "../magerie"

// The store keys by bare id; callers may still pass "assets/<id>".
function normalizeAssetId(id: string): string {
    return assetIdFromRef(id) ?? id
}

function toAssetReference(meta: AssetMetaNative): AssetReference {
    const out: AssetReference = {
        id:   meta.id,
        type: meta.type as AssetType,
        hash: meta.hash,
        size: meta.size,
    }
    if (meta.originalPath) out.originalPath = meta.originalPath
    return out
}

// Assets live in the store's `assets` table, not the manifest.
interface PersistedManifest {
    schemaVersion: string
    meta: DocumentMeta
    graph: DocumentGraph
    workspace?: DocumentWorkspace
}

/** The share path `storePath` is a working copy of, else `storePath`. */
function workingCopyDocumentPath(storePath: string): string {
    const wc = typeof magerie !== "undefined" ? magerie.document?.workingCopy : undefined
    return wc?.isWorkingCopy(storePath) ? wc.documentPathOf(storePath) : storePath
}

class DocumentHandleImpl implements DocumentHandle {
    private _document: MagerieDocument
    private _store: BlobStoreHandle
    private _filePath: string
    private _documentPath: string
    private _isDirty: boolean
    /** Undos of the marks the running `save(writes)` made; null outside one. */
    private _rollbackUndos: Array<() => void> | null = null
    private _readOnly: boolean
    /** Renders since the last save, opened at the first (#1068). */
    private _staging: AssetStaging | null = null
    /** Precopies running into this store (prepareSave). */
    private _precopies = 0

    constructor(
        document: MagerieDocument,
        store: BlobStoreHandle,
        filePath: string,
        isDirty: boolean = false,
    ) {
        this._document = document
        this._store    = store
        this._filePath = filePath
        // Read once: the working copy is registered before its handle opens,
        // and forgotten when it closes.
        this._documentPath = workingCopyDocumentPath(filePath)
        this._isDirty  = isDirty
        // Cached: every mutator checks it. Optional for stub stores in tests.
        this._readOnly = store.isReadOnly?.() ?? false
    }

    get document(): MagerieDocument { return this._document }
    get filePath(): string           { return this._filePath }
    get documentPath(): string       { return this._documentPath }
    get isDirty(): boolean           { return this._isDirty }
    get readOnly(): boolean          { return this._readOnly }

    hasAsset(id: string): boolean {
        const bare = normalizeAssetId(id)
        if (this._staging?.has(bare)) return true
        // While a precopy writes into the store, the asset list held here
        // answers (#1084): its first step, a zero-filled row of the whole
        // blob, holds the store's lock for up to a second.
        if (this._precopies > 0) return this._document.assets.some(a => a.id === bare)
        return this._store.hasAsset(bare)
    }

    locateAsset(id: string): AssetLocation | null {
        const bare = normalizeAssetId(id)
        const staged = this._staging?.get(bare)
        if (staged) return { path: this._staging!.path, id: bare, hash: staged.hash, size: staged.size }
        const meta = this._document.assets.find(a => a.id === bare)
        return meta?.hash ? { path: this._filePath, id: bare, hash: meta.hash, size: meta.size } : null
    }

    readAsset(id: string): ArrayBuffer | null {
        const bare = normalizeAssetId(id)
        return this._staging?.read(bare) ?? this._store.readAsset(bare)
    }

    readAssetText(id: string): string | null {
        const bare = normalizeAssetId(id)
        return this._staging?.readText(bare) ?? this._store.readAssetText(bare)
    }

    stageAsset(id: string, type: AssetType, data: ArrayBuffer, originalPath?: string): boolean {
        if (this._warnIfReadOnly("stageAsset")) return false
        const dir = assetStagingDir()
        if (!dir) return this.writeAsset(id, type, data, originalPath)
        const normId = normalizeAssetId(id)
        if (isAssetTooLarge(data.byteLength)) {
            console.warn(`[DocumentHandle] refusing staged asset "${normId}": ${assetTooLargeMessage(data.byteLength)}`)
            return false
        }
        this._staging ??= AssetStaging.open(dir)
        // A folder that refuses the store: into the document, as before #1068.
        if (!this._staging) return this.writeAsset(id, type, data, originalPath)
        if (!this._staging.write(normId, type, data, originalPath)) {
            console.warn(`[DocumentHandle] staging refused asset "${normId}" (${data.byteLength} bytes)`)
            return false
        }
        this._isDirty = true
        return true
    }

    stageFileAsync(id: string, type: AssetType, path: string, originalPath?: string): Promise<boolean> {
        if (this._warnIfReadOnly("stageFileAsync")) return Promise.resolve(false)
        const normId = normalizeAssetId(id)
        const size = magerie.fs.stat(path)
        if (!size.ok || !size.value.isFile) return Promise.resolve(false)
        if (isAssetTooLarge(size.value.size)) {
            console.warn(`[DocumentHandle] refusing staged asset "${normId}": ${assetTooLargeMessage(size.value.size)}`)
            return Promise.resolve(false)
        }
        const dir = assetStagingDir()
        if (dir) this._staging ??= AssetStaging.open(dir)
        const staging = dir ? this._staging : null
        return new Promise<boolean>((resolve) => {
            const started = staging?.writeFile(normId, type, path, originalPath, (ok) => {
                if (ok) this._isDirty = true
                else console.warn(`[DocumentHandle] staging refused asset "${normId}" from ${path}`)
                resolve(ok)
            })
            if (started) return
            // No staging folder or no native job: the bytes through JS, as before.
            const read = magerie.fs.readFileBuffer(path)
            resolve(read.ok && this.stageAsset(id, type, read.value, originalPath))
        })
    }

    copyStagedTo(dest: DocumentHandle): number {
        const staging = this._staging
        if (!staging || dest === this) return 0
        const ids = staging.list().map(a => a.id)
        if (ids.length === 0) return 0
        return dest.withNativeStore(store => staging.copyInto(store, ids).length, { write: true }) ?? 0
    }

    nameStagedIn(archive: DocumentHandle, graph: DocumentGraph): number {
        const staging = this._staging
        if (!staging || archive === this) return 0
        const file = magerie.fs.basename(staging.path)
        let named = 0
        for (const id of this._stagedReferencedBy(graph)) {
            if (archive.writeAssetText(id, "stagedRef", file)) named++
        }
        return named
    }

    adoptStagedRefs(stagingFolder: string): number {
        if (this._warnIfReadOnly("adoptStagedRefs")) return 0
        if (!this._document.assets.some(a => a.type === "stagedRef")) return 0
        const dir = assetStagingDir()
        if (dir) this._staging ??= AssetStaging.open(dir)
        const staging = this._staging
        const lost = resolveStagedRefs(this._store, stagingFolder,
            staging ? (source, id) => staging.adopt(source, id) : (source, id) => this._store.copyAssetFrom(source, id))
        this._document = { ...this._document, assets: this._store.listAssets().map(toAssetReference) }
        return lost
    }

    /** The staged ids `graph` (and the workspace's Action Bar) references. */
    private _stagedReferencedBy(graph: DocumentGraph): string[] {
        const staged = this._staging?.list().map(toAssetReference) ?? []
        if (staged.length === 0) return []
        const orphans = new Set(findOrphanAssets(graph, staged, this._document.workspace))
        return staged.filter(a => !orphans.has(a.id)).map(a => a.id)
    }

    writeAsset(id: string, type: AssetType, data: ArrayBuffer, originalPath?: string): boolean {
        if (this._warnIfReadOnly("writeAsset")) return false
        const normId = normalizeAssetId(id)
        // Before the boundary: refusing here skips copying a huge buffer into
        // C++ only for SQLite to reject it.
        if (isAssetTooLarge(data.byteLength)) {
            console.warn(`[DocumentHandle] refusing asset "${normId}": ${assetTooLargeMessage(data.byteLength)}`)
            return false
        }
        const ok = this._store.writeAsset(normId, type, data, originalPath)
        if (!ok) {
            console.warn(`[DocumentHandle] store refused asset "${normId}" (${data.byteLength} bytes)`)
            return false
        }
        this._refreshAssetInMemory(normId)
        this._isDirty = true
        return true
    }

    writeAssetText(id: string, type: AssetType, content: string, originalPath?: string): boolean {
        if (this._warnIfReadOnly("writeAssetText")) return false
        const normId = normalizeAssetId(id)
        // Up to 4 UTF-8 bytes per char: measure conservatively.
        if (isAssetTooLarge(content.length * 4)) {
            console.warn(`[DocumentHandle] refusing text asset "${normId}": ${assetTooLargeMessage(content.length * 4)}`)
            return false
        }
        const ok = this._store.writeAssetText(normId, type, content, originalPath)
        if (!ok) {
            console.warn(`[DocumentHandle] store refused text asset "${normId}"`)
            return false
        }
        this._refreshAssetInMemory(normId)
        this._isDirty = true
        return true
    }

    aliasAsset(id: string, type: AssetType, fromId: string): boolean {
        if (this._warnIfReadOnly("aliasAsset")) return false
        const normId = normalizeAssetId(id)
        if (!this._store.aliasAsset(normId, type, normalizeAssetId(fromId))) return false
        this._refreshAssetInMemory(normId)
        this._isDirty = true
        return true
    }

    withNativeStore<T>(fn: (store: BlobStoreHandle) => T, opts?: { write?: boolean }): T | undefined {
        if (opts?.write && this._warnIfReadOnly("withNativeStore")) return undefined
        const result = fn(this._store)
        if (opts?.write) {
            this._document = { ...this._document, assets: this._store.listAssets().map(toAssetReference) }
            this._isDirty = true
        }
        return result
    }

    importLayerFile(id: string, hash: string): boolean {
        if (this._warnIfReadOnly("importLayerFile")) return false
        const canvas = magerie.canvas
        if (typeof canvas?.importLayerFileAsset !== "function") return false
        const normId = normalizeAssetId(id)
        if (!canvas.importLayerFileAsset(this._store, normId, hash)) return false
        this._refreshAssetInMemory(normId)
        this._isDirty = true
        return true
    }

    nameTimelapseManifest(id: string, hash: string): boolean {
        if (this._warnIfReadOnly("nameTimelapseManifest")) return false
        const canvas = magerie.canvas
        if (typeof canvas?.nameTimelapseManifest !== "function") return false
        const normId = normalizeAssetId(id)
        if (!canvas.nameTimelapseManifest(this._store, normId, hash)) return false
        this._refreshAssetInMemory(normId)
        this._isDirty = true
        return true
    }

    deleteAsset(id: string): void {
        if (this._warnIfReadOnly("deleteAsset")) return
        const normId = normalizeAssetId(id)
        const staged = this._staging?.has(normId) ?? false
        if (staged) this._staging!.delete([normId])
        const ok = this._store.deleteAsset(normId)
        if (!ok) {
            if (staged) this._isDirty = true
            return
        }
        this._document = {
            ...this._document,
            assets: this._document.assets.filter(a => a.id !== normId),
        }
        this._isDirty = true
    }

    updateGraph(graph: DocumentGraph): void {
        if (this._warnIfReadOnly("updateGraph")) return
        this._document = { ...this._document, graph }
        this._isDirty = true
    }

    updateWorkspace(workspace: DocumentWorkspace): void {
        if (this._warnIfReadOnly("updateWorkspace")) return
        this._document = { ...this._document, workspace }
        this._isDirty = true
    }

    updateMeta(meta: Partial<DocumentMeta>): void {
        if (this._warnIfReadOnly("updateMeta")) return
        this._document = {
            ...this._document,
            meta: {
                ...this._document.meta,
                ...meta,
                modifiedAt: new Date().toISOString(),
            },
        }
        this._isDirty = true
    }

    /** True when the call should bail out: keeps memory consistent with a disk
     *  that would have refused the write. */
    private _warnIfReadOnly(op: string): boolean {
        if (!this._readOnly) return false
        console.warn(
            `[DocumentHandle] ${op}() called on a read-only handle (${this._filePath}); ignoring`,
        )
        return true
    }

    save(writes?: () => void): DocumentResult<void> {
        if (this._readOnly) {
            console.warn(`[DocumentHandle] save() called on a read-only handle (${this._filePath}); ignoring`)
            return {
                ok: false,
                error: { code: "WRITE_FAILED", message: "Cannot save a read-only document handle" },
            }
        }
        if (!writes && !this._isDirty) return { ok: true, value: undefined }

        const beginError = this._saveTransactionError("begin")
        if (beginError) {
            return {
                ok: false,
                error: { code: "WRITE_FAILED", message: beginError },
            }
        }
        this._rollbackUndos = []
        let json: string
        let movedIn: string[] = []
        try {
            writes?.()
            movedIn = this._moveStagedIn()
            if (!this._isDirty) {
                this._store.rollback()
                this._rollbackUndos = null
                return { ok: true, value: undefined }
            }

            // A saved doc depends only on itself and MAL: a stray `userLib:` ref
            // (bug, hand-edited file, legacy import) is stripped, in memory too,
            // so the file stays self-contained on every machine.
            scrubUserLibRefs(this._document.graph)

            this._document = {
                ...this._document,
                meta: {
                    ...this._document.meta,
                    modifiedAt: new Date().toISOString(),
                },
            }

            const manifest: PersistedManifest = {
                schemaVersion: this._document.schemaVersion,
                meta:          this._document.meta,
                graph:         this._document.graph,
                workspace:     this._document.workspace,
            }
            json = JSON.stringify(manifest)
        } catch (err) {
            return this._rollBackSave(`Save failed: ${err instanceof Error ? err.message : String(err)}`)
        }

        if (!this._store.writeManifest(json)) return this._rollBackSave("Failed to write manifest")
        const commitError = this._saveTransactionError("commit")
        if (commitError) return this._rollBackSave(commitError)

        // In the file now; a rolled-back save leaves them staged for the next.
        this._staging?.dropMovedIn(movedIn)
        this._rollbackUndos = null
        this._isDirty = false
        return { ok: true, value: undefined }
    }

    onSaveRollback(undo: () => void): void {
        this._rollbackUndos?.push(undo)
    }

    private _saveTransactionError(phase: "begin" | "commit"): string | null {
        const result = this._store.saveTransaction?.(phase) ?? (this._store[phase]() ? "ok" : "failed")
        if (result === "ok") return null
        if (result === "failed") return `Failed to ${phase} save transaction`
        if (result === "not-kept") return "This file is from an older Magerie, and a copy of it could not be kept beside it first. Nothing was saved. Check the free space, or save under another name."
        const pid = magerie.mcp?.otherInstanceWithDocument?.(this._filePath)
        if (pid) return `The document is open in another Magerie (PID ${pid}). Close the document there and retry, or choose another output path.`
        return "The document is locked. Close it in any other Magerie or program that has it open and retry, or choose another output path."
    }

    /** Marks are undone latest first; the document stays dirty. */
    private _rollBackSave(message: string): DocumentResult<void> {
        if (this._store.inTransaction()) this._store.rollback()
        const undos = this._rollbackUndos ?? []
        this._rollbackUndos = null
        for (let i = undos.length - 1; i >= 0; i--) {
            try {
                undos[i]()
            } catch (err) {
                console.warn("[DocumentHandle] a save rollback undo threw:", err)
            }
        }
        this._document = { ...this._document, assets: this._store.listAssets().map(toAssetReference) }
        this._isDirty = true
        return { ok: false, error: { code: "WRITE_FAILED", message } }
    }

    gcOrphanAssets(options?: { retainedGraphs?: Iterable<unknown> }): string[] {
        if (this._warnIfReadOnly("gcOrphanAssets")) return []
        const orphans = findOrphanAssets(this._document.graph, this._document.assets, this._document.workspace,
                                         options?.retainedGraphs)
        if (orphans.length === 0) return []
        const removed: string[] = []
        for (const id of orphans) {
            if (this._store.deleteAsset(id)) removed.push(id)
        }
        if (removed.length > 0) {
            const removedSet = new Set(removed)
            this._document = {
                ...this._document,
                assets: this._document.assets.filter(a => !removedSet.has(a.id)),
            }
            this._isDirty = true
        }
        return removed
    }

    compact(): boolean {
        if (this._warnIfReadOnly("compact")) return false
        if (this._store.inTransaction()) {
            console.warn(
                `[DocumentHandle] compact() called while a transaction is open (${this._filePath}); ignoring`,
            )
            return false
        }
        return this._store.compact?.() ?? false
    }

    close(): void {
        if (this._store.inTransaction()) this._store.rollback()
        this._store.close()
        // Unsaved renders go with the handle (Don't Save, a document switch).
        this._staging?.close()
        this._staging = null
    }

    prepareSave(graph: DocumentGraph, onProgress?: (done: number, total: number) => void): Promise<number> {
        if (this._readOnly || !this._staging) return Promise.resolve(0)
        const ids = this._stagedReferencedBy(graph)
        if (ids.length === 0) return Promise.resolve(0)
        this._precopies++
        return this._staging.precopyInto(this._store, ids, onProgress).finally(() => { this._precopies-- })
    }

    /** Inside the save's transaction: the staged renders the graph being
     *  saved references. Those it does not stay staged while the handle
     *  lives (an undo can still bring them back) and go with it. */
    private _moveStagedIn(): string[] {
        if (!this._staging) return []
        const ids = this._stagedReferencedBy(this._document.graph)
        if (ids.length === 0) return []
        const landed = this._staging.copyInto(this._store, ids)
        if (landed.length > 0) {
            this._document = { ...this._document, assets: this._store.listAssets().map(toAssetReference) }
        }
        return landed
    }

    hasMoved(): boolean {
        return this._store.hasMoved?.() ?? false
    }

    private _refreshAssetInMemory(id: string): void {
        // A direct write supersedes a staged copy: the save must not move the
        // older bytes over it.
        if (this._staging?.has(id)) this._staging.delete([id])
        const meta = this._store.getAsset(id)
        if (!meta) return
        const ref = toAssetReference(meta)
        const idx = this._document.assets.findIndex(a => a.id === id)
        if (idx >= 0) {
            const assets = this._document.assets.slice()
            assets[idx] = ref
            this._document = { ...this._document, assets }
        } else {
            this._document = {
                ...this._document,
                assets: [...this._document.assets, ref],
            }
        }
    }
}

export function hasArchive(): boolean {
    return typeof magerie !== "undefined" && magerie.blobstore !== undefined
}

/**
 * Save As: copy every asset (id, type, originalPath) into the new file,
 * inside the save's transaction, or its manifest points at refs that resolve
 * to null.
 *
 * Store to store natively, one asset at a time, never through JS; a mock
 * store without the native copy goes through JS, still one at a time.
 * An asset whose bytes can't be read is skipped with a warning.
 */
export function copyAssetBlobs(
    source: DocumentHandle,
    dest: DocumentHandle,
): AssetCopyResult {
    const warnings: string[] = []
    let count = 0
    const assets = source.document.assets
    const copied = source.withNativeStore(sourceStore => dest.withNativeStore(destStore => {
        const to = destStore as BlobStoreHandle
        if (typeof to.copyAssetFrom !== "function") return false
        for (const asset of assets) {
            if (to.copyAssetFrom(sourceStore as BlobStoreHandle, asset.id)) count++
            else warnings.push(`Asset ${asset.id} missing from source - skipping`)
        }
        return true
    }, { write: true }))
    // Renders not saved yet: all of them, the save's GC drops the rest.
    count += source.copyStagedTo(dest)
    if (copied) return { count, warnings }
    for (const asset of assets) {
        const data = source.readAsset(asset.id)
        if (!data) {
            warnings.push(`Asset ${asset.id} missing from source - skipping`)
            continue
        }
        if (dest.writeAsset(asset.id, asset.type, data, asset.originalPath)) count++
        else warnings.push(`Asset ${asset.id} refused by the destination`)
    }
    return { count, warnings }
}

/** In memory only. */
export function createNewDocument(name: string = "Main Board"): MagerieDocument {
    const now = new Date().toISOString()
    return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        meta: {
            name,
            author: null,
            createdAt: now,
            modifiedAt: now,
        },
        graph: {
            nodes: [],
            connections: [],
        },
        assets: [],
    }
}

export function createDocument(
    filePath: string,
    name?: string,
): DocumentResult<DocumentHandle> {
    const created = createUnsavedDocument(filePath, name)
    if (!created.ok) return created
    const saveResult = created.value.save()
    if (!saveResult.ok) {
        created.value.close()
        return saveResult as DocumentResult<DocumentHandle>
    }
    return created
}

function newerVersionWords(filePath: string): string {
    return `"${filePath.split(/[\\/]/).pop()}" was made by a newer Magerie.`
}

function newerVersionError(filePath: string): DocumentResult<never> {
    return { ok: false, error: { code: "NEWER_VERSION", message: `${newerVersionWords(filePath)} Update this one to open it.` } }
}

/** A new store with no manifest yet: the caller's save writes the first. */
function createUnsavedDocument(
    filePath: string,
    name?: string,
): DocumentResult<DocumentHandle> {
    if (!hasArchive()) {
        return {
            ok: false,
            error: { code: "UNKNOWN", message: "BlobStore API not available" },
        }
    }

    if (magerie.blobstore!.fromNewerVersion?.(filePath)) {
        return {
            ok: false,
            error: { code: "NEWER_VERSION", message: `${newerVersionWords(filePath)} Nothing was saved over it. Save under another name.` },
        }
    }

    const store = magerie.blobstore!.create(filePath)
    if (!store) {
        return {
            ok: false,
            error: { code: "WRITE_FAILED", message: `Failed to create document at ${filePath}` },
        }
    }

    const document = createNewDocument(name)
    return { ok: true, value: new DocumentHandleImpl(document, store, filePath, true) }
}

const PARTIAL_DOCUMENT_SUFFIX = ".part"

/**
 * A file under `filePath` is always complete: it is built as `.part` (`build`
 * fills and saves the handle), closed, then renamed. A failed build leaves
 * nothing under either name; a kill mid-build leaves only the `.part`, which
 * native deletes when it claims the crashed instance. The autosave's recovery
 * archives are written this way.
 */
export function buildDocumentFile(
    filePath: string,
    name: string | undefined,
    build: (handle: DocumentHandle) => DocumentResult<void>,
): DocumentResult<void> {
    const partPath = filePath + PARTIAL_DOCUMENT_SUFFIX
    // Unsaved: `build` saves, and nothing reads the .part before that.
    const created = createUnsavedDocument(partPath, name)
    if (!created.ok) return created
    const handle = created.value
    let result: DocumentResult<void>
    try {
        result = build(handle)
    } catch (e) {
        result = { ok: false, error: { code: "WRITE_FAILED", message: `build threw: ${e}` } }
    } finally {
        handle.close()
    }
    if (result.ok) {
        const renamed = magerie.fs.rename(partPath, filePath)
        if (!renamed.ok) result = { ok: false, error: { code: "WRITE_FAILED", message: renamed.error.message } }
    }
    if (!result.ok) magerie.fs.delete(partPath)
    return result
}

/**
 * Open, parse, validate and migrate, returning the document WITH the open
 * store: the caller owns it (closed here on failure), so every open touches
 * SQLite once. `readOnly` opens immutable: a library file is never opened
 * writable, not even to read its manifest. Opening never changes the file;
 * `keepOldFile` false: nor does its first save keep an old file's copy.
 */
function openDocumentCore(
    filePath: string,
    registry?: NodeRegistryReader,
    readOnly = false,
    keepOldFile = true,
): DocumentResult<DocumentLoadResult & { store: BlobStoreHandle }> {
    if (!hasArchive()) {
        return {
            ok: false,
            error: { code: "UNKNOWN", message: "BlobStore API not available" },
        }
    }

    const store = readOnly ? magerie.blobstore!.openReadOnly(filePath) : magerie.blobstore!.open(filePath, keepOldFile)
    if (!store) {
        if (magerie.blobstore!.fromNewerVersion?.(filePath)) return newerVersionError(filePath)
        return {
            ok: false,
            error: { code: "NOT_FOUND", message: `File not found or invalid: ${filePath}` },
        }
    }

    const json = store.readManifest()
    if (!json) {
        store.close()
        return {
            ok: false,
            error: { code: "INVALID_FORMAT", message: "Document missing manifest" },
        }
    }

    let parsed: PersistedManifest
    try {
        parsed = JSON.parse(json)
    } catch (e) {
        store.close()
        return {
            ok: false,
            error: { code: "INVALID_FORMAT", message: `Invalid manifest JSON: ${e}` },
        }
    }

    if (typeof parsed.schemaVersion === "string" && compareVersions(parsed.schemaVersion as MagerieDocument["schemaVersion"], CURRENT_SCHEMA_VERSION) > 0) {
        store.close()
        return newerVersionError(filePath)
    }

    const rawDoc: MagerieDocument = {
        schemaVersion: (parsed.schemaVersion as MagerieDocument["schemaVersion"]) ?? CURRENT_SCHEMA_VERSION,
        meta:          parsed.meta,
        graph:         parsed.graph,
        assets:        store.listAssets().map(toAssetReference),
        workspace:     parsed.workspace,
    }

    const validationErrors = validateDocument(rawDoc)
    if (validationErrors.length > 0) {
        store.close()
        return {
            ok: false,
            error: {
                code:    "INVALID_FORMAT",
                message: `Invalid document: ${validationErrors.join(", ")}`,
            },
        }
    }

    const warnings: string[] = []
    let document: MagerieDocument
    try {
        if (rawDoc.schemaVersion !== CURRENT_SCHEMA_VERSION) {
            warnings.push(`Migrated from schema ${rawDoc.schemaVersion} to ${CURRENT_SCHEMA_VERSION}`)
        }
        document = migrateDocument(rawDoc)
    } catch (e) {
        store.close()
        return {
            ok: false,
            error: { code: "MIGRATION_FAILED", message: `Migration failed: ${e}` },
        }
    }

    if (registry) {
        const nodeWarnings = migrateDocumentNodes(document, registry)
        warnings.push(...nodeWarnings)
    }

    return {
        ok: true,
        value: { document, warnings, store },
    }
}

/** The store is closed before returning: `openDocumentForEdit` to mutate. */
export function openDocument(
    filePath: string,
    registry?: NodeRegistryReader,
): DocumentResult<DocumentLoadResult> {
    const result = openDocumentCore(filePath, registry)
    if (!result.ok) return result
    result.value.store.close()
    return {
        ok: true,
        value: { document: result.value.document, warnings: result.value.warnings },
    }
}

/** `keepOldFile` false for a file that is not the person's (a draft). */
export function openDocumentForEdit(
    filePath: string,
    registry?: NodeRegistryReader,
    keepOldFile = true,
): DocumentResult<DocumentHandle> {
    const result = openDocumentCore(filePath, registry, false, keepOldFile)
    if (!result.ok) return result as DocumentResult<DocumentHandle>

    const handle = new DocumentHandleImpl(result.value.document, result.value.store, filePath, false)
    return { ok: true, value: handle }
}

/**
 * Opened `?immutable=1`, so no `-wal` / `-shm` sidecars appear; mutators fail
 * at the SQLite layer. For MAL and the User Library, never the active
 * document.
 */
export function openDocumentReadOnly(
    filePath: string,
    registry?: NodeRegistryReader,
): DocumentResult<DocumentHandle> {
    const result = openDocumentCore(filePath, registry, true)
    if (!result.ok) return result as DocumentResult<DocumentHandle>

    const handle = new DocumentHandleImpl(result.value.document, result.value.store, filePath, false)
    return { ok: true, value: handle }
}

export { generateNodeId }
export type { NodeType }
