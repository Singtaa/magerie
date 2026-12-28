// What a document embeds waits here until the next save (#1068, #1081), so a
// document nobody saved never changes on disk and Don't Save leaves it as it
// was. One BlobStore file per document handle, in the instance's staging
// folder (never the temp folder, which the OS ages out), removed when the
// handle closes. A save copies in the ones its graph references, store to
// store inside its one transaction, and Save As copies them all; a crash
// backup only names them, and recovery copies them from the file a crash
// left (resolveStagedRefs).

import type { BlobStoreHandle, AssetMetaNative } from "../magerie"
import type { AssetType } from "./types"

let stagingDir: string | null = null

/** The instance's staging folder, set by useSession. Null: an embed goes
 *  into the document at once. */
export function setAssetStagingDir(dir: string | null): void {
    stagingDir = dir
}

export function assetStagingDir(): string | null {
    return stagingDir
}

const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"]

export class AssetStaging {
    private constructor(private readonly store: BlobStoreHandle, readonly path: string) {}

    /** Null without the native store or when the folder refuses the file. */
    static open(dir: string): AssetStaging | null {
        if (typeof magerie === "undefined" || !magerie.blobstore || !magerie.fs) return null
        magerie.fs.mkdir(dir, true)
        const name = `staged-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.mage`
        const path = magerie.fs.join(dir, name)
        const store = magerie.blobstore.create(path)
        return store ? new AssetStaging(store, path) : null
    }

    /** Moved into the document and on their way out (dropMovedIn): already
     *  gone as far as the handle can tell. */
    private readonly leaving = new Set<string>()

    has(id: string): boolean { return !this.leaving.has(id) && this.store.hasAsset(id) }
    get(id: string): AssetMetaNative | null { return this.leaving.has(id) ? null : this.store.getAsset(id) }
    read(id: string): ArrayBuffer | null { return this.leaving.has(id) ? null : this.store.readAsset(id) }
    readText(id: string): string | null { return this.leaving.has(id) ? null : this.store.readAssetText(id) }
    list(): AssetMetaNative[] { return this.store.listAssets().filter(a => !this.leaving.has(a.id)) }

    write(id: string, type: AssetType, data: ArrayBuffer, originalPath?: string): boolean {
        // Staged again: visible at once. The drop takes only the bytes it
        // was given (by hash), never new ones under the same id.
        this.leaving.delete(id)
        return this.store.writeAsset(id, type, data, originalPath)
    }

    /** The file at `path` into `id`, off the main thread (#1084 P2). False
     *  without the native job; then the caller writes it the old way. */
    writeFile(id: string, type: AssetType, path: string, originalPath: string | undefined, onDone: (ok: boolean) => void): boolean {
        const stage = this.store.stageFileAsync
        if (!stage) return false
        return stage.call(this.store, id, type, path, originalPath ?? null, (ok) => {
            if (ok) this.leaving.delete(id)
            onDone(ok)
        })
    }

    /** `source`'s asset `id`, streamed in (recovery). */
    adopt(source: BlobStoreHandle, id: string): boolean {
        return this.store.copyAssetFrom(source, id)
    }

    /** Natively into `dest`, inside whatever transaction it has open. The
     *  ids that landed. */
    copyInto(dest: BlobStoreHandle, ids: Iterable<string>): string[] {
        const landed: string[] = []
        for (const id of ids) {
            if (dest.copyAssetFrom(this.store, id)) landed.push(id)
            else console.warn(`[AssetStaging] staged asset "${id}" did not copy; it stays staged`)
        }
        return landed
    }

    /** Off the main thread, ahead of a save into `dest` (#1084): the blobs
     *  of `ids` that `dest` lacks. Resolves with how many it then holds. */
    precopyInto(dest: BlobStoreHandle, ids: Iterable<string>, onProgress?: (done: number, total: number) => void): Promise<number> {
        const hashes = [...new Set([...ids].map(id => this.store.getAsset(id)?.hash).filter((h): h is string => !!h))]
        const precopy = dest.precopyBlobsFrom
        if (hashes.length === 0 || !precopy) return Promise.resolve(0)
        return new Promise(resolve => {
            if (!precopy.call(dest, this.store, hashes, onProgress ?? null, resolve)) resolve(0)
        })
    }

    /** After a save moved `ids` into the document (#1084): off the main
     *  thread, since deleting a large staged blob rewrites and frees all of
     *  it. Until then the handle still finds them here, the same bytes. */
    dropMovedIn(ids: string[], onDone?: () => void): void {
        if (ids.length === 0) { onDone?.(); return }
        const drop = this.store.dropAssetsAsync
        const hashes = ids.map(id => this.store.getAsset(id)?.hash ?? "")
        for (const id of ids) this.leaving.add(id)
        const done = () => {
            for (const id of ids) this.leaving.delete(id)
            onDone?.()
        }
        if (drop && drop.call(this.store, ids, hashes, done)) return
        this.delete(ids)
        done()
    }

    delete(ids: Iterable<string>): void {
        for (const id of ids) this.store.deleteAsset(id)
    }

    /** The store and its file go: what was not saved is dropped. A crash
     *  never gets here, so the file waits in the instance's folder for
     *  recovery and goes with that folder. */
    close(): void {
        this.store.close()
        const fs = magerie.fs
        for (const suffix of ["", ...SQLITE_SIDECARS]) {
            const file = this.path + suffix
            if (!fs.exists(file)) continue
            // Said, not thrown: the session folder still goes at a clean
            // quit, or with the crash that a later launch resolves.
            const gone = fs.delete(file)
            if (!gone.ok) console.warn(`[AssetStaging] could not remove ${file}: ${gone.error.message}`)
        }
    }
}

/** Recovery: each asset an archive names in a crashed instance's staging
 *  file (`stagedRef` rows) is copied, streamed, by `copyIn` (into the
 *  recovering document's own staging, so a second crash keeps it too), and
 *  its row leaves the archive. A row whose file is gone or damaged, or no
 *  longer holds the asset, is just deleted, so the asset shows as missing
 *  like any other. Returns the count lost. */
export function resolveStagedRefs(
    archive: BlobStoreHandle,
    stagingFolder: string,
    copyIn: (source: BlobStoreHandle, id: string) => boolean,
): number {
    const refs = archive.listAssets().filter(a => a.type === "stagedRef")
    if (refs.length === 0) return 0
    const sources = new Map<string, BlobStoreHandle | null>()
    let lost = 0
    for (const ref of refs) {
        const file = archive.readAssetText(ref.id) ?? ""
        let source = sources.get(file)
        if (source === undefined) {
            // A bare file name, never a path out of the folder.
            const path = file && !/[\\/]/.test(file) ? magerie.fs.join(stagingFolder, file) : ""
            source = path && magerie.fs.exists(path) ? magerie.blobstore?.openReadOnly(path) ?? null : null
            sources.set(file, source)
        }
        let copied = false
        try {
            copied = !!source && source.hasAsset(ref.id) && copyIn(source, ref.id)
        } catch (err) {
            console.warn(`[AssetStaging] staged asset "${ref.id}" did not come back:`, err)
        }
        // copyIn into the archive itself already replaced the row.
        if (archive.getAsset(ref.id)?.type === "stagedRef") archive.deleteAsset(ref.id)
        if (!copied) lost++
    }
    for (const src of sources.values()) src?.close()
    return lost
}
