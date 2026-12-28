// Addons — manager / orchestration core.
//
// Sequences EXISTING native primitives (fs, crypto, http via the Downloader)
// into the addon lifecycle: fetch registry → install (download → verify →
// atomic install → quarantine-strip) → list/remove/GC. No hot loops; the work
// is I/O-bound, so living in JS over native primitives is appropriate (same
// pattern as NativePipelineEngine). The perf-critical streaming download and the
// macOS xattr strip are the native pieces, injected via options (see README).

import { getFS } from "../fs"
import type { FileSystemAPI } from "../fs"
import { mkdirp } from "./fsUtil"
import { HttpDownloader } from "./httpDownloader"
import { NativeStreamingDownloader, hasNativeDownloader } from "./nativeDownloader"
import { createInstallProgress, installReducer } from "./installState"
import { AddonFeatures, AddonInUseError } from "./features"
import { deriveStatus, isForPlatform, selectBuild, verifyAndParseSignedRegistry } from "./manifest"
import { eq } from "./semver"
import { ADDON_ABI, abiSatisfies } from "./abi"
import { TRUSTED_REGISTRY_KEYS, TRUSTED_REGISTRY_URL_PREFIX } from "./trustedKeys"
import { nativeQuarantineStrip } from "./quarantine"
import type { AddonBuild, AddonDescriptor, AddonFeature, FeatureWatcher, AddonEntry, AddonManifest, AddonsManagerOptions, CancelSignal, Downloader, InstallEvent, InstallProgress, InstalledAddon, PreviousVersion, InstallHandle } from "./types"

declare const magerie:
    | {
          http?: { request: HttpRequestFn }
          crypto?: {
              sha256(buf: ArrayBuffer | Uint8Array): string
              verifyEd25519?: (message: string | ArrayBuffer | Uint8Array, signatureBase64: string, publicKeyBase64: string) => boolean
          }
      }
    | undefined

type HttpRequestFn = (
    options: { url: string; method?: string; binaryResponse?: boolean; timeoutSeconds?: number },
    callback: (response: { ok: boolean; status: number; body?: string; error?: string }) => void,
) => void

const INSTALLED_INDEX = "installed.json"
const STAGING_DIR = ".staging"
/** In the staging dir: an install moved out of the way, to be deleted. */
const ASIDE_SUFFIX = "-old"
/** Trashed prior versions, kept for a rollback window (#365). */
const TRASH_DIR = ".trash"
/** Default install channel (first-party, signed registry). Phase 3 adds "user". */
const OFFICIAL_CHANNEL = "official"
/** Per-install-dir record, written so the inventory rebuilds from disk if
 *  `installed.json` is lost/corrupt (reconcile-from-disk) without re-downloading. */
const META_FILE = "meta.json"
/** `installed.json` envelope version. Bump when the on-disk inventory shape
 *  changes; `parseInstalledIndex` migrates older forms instead of wiping. */
const LAYOUT_VERSION = 1

export class AddonsManager {
    private readonly fs: FileSystemAPI
    private readonly downloader: Downloader
    private readonly fetchText: (url: string) => Promise<string>
    private readonly hashFile: (path: string) => Promise<string | undefined>
    private readonly quarantineStrip: (path: string) => Promise<void>
    private readonly verifyRegistry: (text: string) => AddonManifest
    private readonly opts: AddonsManagerOptions

    private manifest: AddonManifest | null = null
    private installed = new Map<string, InstalledAddon>()
    /** Highest registry indexVersion seen; persisted for rollback protection. */
    private lastIndexVersion = 0
    private loaded = false
    private loading: Promise<void> | null = null
    private readonly features: AddonFeatures
    private subscribers = new Set<(installed: InstalledAddon[]) => void>()

    /** Target platform (selects which build to install). Read by the UI. */
    get platform() {
        return this.opts.platform
    }

    /** Soft cache cap for the disk meter (0 = no cap). Read by the UI (#371). */
    get maxCacheBytes() {
        return this.opts.maxCacheBytes ?? 0
    }

    /** Absolute cache dir holding installed addons (one subdir per addon id).
     *  The installed-addon -> node bridge reads this to resolve a downloaded
     *  model's path (<cacheDir>/<id>/<modelFile>) without the registry. */
    get cacheDir() {
        return this.opts.cacheDir
    }

    constructor(opts: AddonsManagerOptions) {
        this.opts = opts
        this.fs = opts.fs ?? getFS()
        this.features = new AddonFeatures(this.fs, opts.letGoMs)
        // Prefer the native streaming/resumable downloader for large model files;
        // fall back to whole-file HTTP when the binding isn't present.
        this.downloader = opts.downloader
            ?? (hasNativeDownloader() ? new NativeStreamingDownloader(this.fs) : new HttpDownloader(this.fs))
        this.fetchText = opts.fetchText ?? defaultFetchText
        this.hashFile = opts.hashFile ?? ((p: string) => defaultHashFile(this.fs, p))
        this.quarantineStrip = opts.quarantineStrip ?? nativeQuarantineStrip
        this.verifyRegistry = opts.verifyRegistry ?? ((text: string) => this.defaultVerifyRegistry(text))
    }

    /** Default registry trust gate: Ed25519-verify the signed document against
     *  the compiled-in trusted keys, enforce expiry + rollback + trusted origin.
     *  Throws on any failure (caller surfaces it as the panel's error state). */
    private defaultVerifyRegistry(text: string): AddonManifest {
        const verifyFn = typeof magerie !== "undefined" ? magerie.crypto?.verifyEd25519 : undefined
        if (!verifyFn) throw new Error("registry verification unavailable (no native crypto)")
        const res = verifyAndParseSignedRegistry(text, {
            trustedKeys: TRUSTED_REGISTRY_KEYS,
            verify: (m, s, p) => verifyFn(m, s, p),
            now: Date.now(),
            minIndexVersion: this.lastIndexVersion,
            trustedUrlPrefix: TRUSTED_REGISTRY_URL_PREFIX,
        })
        if (!res.ok) throw new Error(`registry verification failed: ${res.error}`)
        return res.manifest
    }

    // Layout helpers (version-namespaced dirs, #365)

    /** Version-namespaced install dir: <cacheDir>/<channel>/<id>/<version>/. */
    private installDirFor(channel: string, id: string, version: string): string {
        return this.fs.join(this.opts.cacheDir, channel, id, version)
    }

    /** Per-(id,version) trash slot, where a replaced prior version is parked for
     *  the rollback window. */
    private trashDirFor(id: string, version: string): string {
        return this.fs.join(this.opts.cacheDir, TRASH_DIR, id, version)
    }

    /** The flat pre-Phase-2 install dir (<cacheDir>/<id>), used by the one-time
     *  migration to detect + relocate legacy installs. */
    private legacyDirFor(id: string): string {
        return this.fs.join(this.opts.cacheDir, id)
    }

    // Registry

    /** Fetch + verify + parse the registry from R2. Throws on network error or
     *  if the registry fails the trust gate (bad signature / expired / rolled
     *  back / untrusted origin). Persists the registry's indexVersion so a later
     *  rollback to an older signed registry is rejected across sessions. */
    async fetchRegistry(): Promise<AddonManifest> {
        await this.ensureLoaded() // loads lastIndexVersion for rollback protection
        const text = await this.fetchText(this.opts.registryUrl)
        const manifest = this.verifyRegistry(text)
        this.manifest = manifest
        let mutated = false
        if (typeof manifest.indexVersion === "number" && manifest.indexVersion > this.lastIndexVersion) {
            this.lastIndexVersion = manifest.indexVersion
            mutated = true
        }
        // Descriptor snapshots (#371): backfill installs that predate the field,
        // and refresh an existing snapshot for the SAME installed version (so a
        // yank / changelog edit reaches the offline view). Never stamp a NEWER
        // version's descriptor over an existing snapshot - the snapshot mirrors
        // what is on disk, not what the registry now offers.
        for (const rec of this.installed.values()) {
            const d = manifest.addons.find(a => a.id === rec.id)
            if (!d) continue
            const refresh = !rec.descriptor || eq(d.version, rec.version)
            if (refresh && JSON.stringify(rec.descriptor) !== JSON.stringify(d)) {
                rec.descriptor = d
                mutated = true
            }
        }
        if (mutated) await this.persist()
        return manifest
    }

    /** Entry built from an install's descriptor snapshot, for records the
     *  registry can't describe (offline, or dropped from the manifest). An
     *  "update-available" from a stale snapshot (e.g. after rollback) is
     *  clamped to "installed": without the registry descriptor `install()`
     *  cannot act on it, so offering Update would be a dead button (#371). */
    private snapshotEntry(installed: InstalledAddon): AddonEntry | null {
        if (!installed.descriptor) return null // pre-snapshot record; renders once online
        if (!isForPlatform(installed.descriptor, this.opts.platform)) return null
        const raw = deriveStatus(installed.descriptor, installed)
        const status = raw === "update-available" ? "installed" : raw
        return { descriptor: installed.descriptor, status, installed }
    }

    /** Registry joined with local install state, for UI. Before a successful
     *  `fetchRegistry` (e.g. offline) it degrades to the locally-known list:
     *  installed records rendered from their install-time descriptor snapshot,
     *  so the manager surface keeps its controls without the registry (#371).
     *  Online, installed records the manifest no longer lists are unioned in
     *  the same way - they must stay visible/removable and consistent with the
     *  disk meter (dropped descriptors today; user-channel addons in Phase 3).
     *  One that is not for this computer (`platforms`) is never here; a feature
     *  addon with damaged files reads as not installed, so the switch installs
     *  it again. */
    list(): AddonEntry[] {
        if (!this.manifest) {
            const entries: AddonEntry[] = []
            for (const installed of this.installed.values()) {
                const e = this.snapshotEntry(installed)
                if (e) entries.push(e)
            }
            return entries
        }
        const manifest = this.manifest
        const entries: AddonEntry[] = manifest.addons.filter(d => isForPlatform(d, this.opts.platform)).map(descriptor => {
            const installed = this.features.isDamaged(descriptor.id) ? undefined : this.installed.get(descriptor.id)
            return { descriptor, status: deriveStatus(descriptor, installed), installed }
        })
        for (const installed of this.installed.values()) {
            if (manifest.addons.some(a => a.id === installed.id)) continue
            const e = this.snapshotEntry(installed)
            if (e) entries.push(e)
        }
        return entries
    }

    /** Local install records (sorted by least-recently-used first). */
    installedList(): InstalledAddon[] {
        return [...this.installed.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    }

    // Install / remove

    async install(id: string, handle: InstallHandle = {}): Promise<InstalledAddon> {
        await this.ensureLoaded()
        const descriptor = this.requireDescriptor(id)
        if (!isForPlatform(descriptor, this.opts.platform)) throw new Error(`addon "${id}" is not for platform "${this.opts.platform}"`)
        const build = selectBuild(descriptor, this.opts.platform)
        if (!build) throw new Error(`addon "${id}" has no build for platform "${this.opts.platform}"`)

        let state = createInstallProgress()
        const dispatch = (event: InstallEvent) => {
            state = installReducer(state, event)
            handle.onProgress?.(state)
        }
        dispatch({ type: "queue" })
        dispatch({ type: "start", bytesTotal: build.totalBytes, fileCount: build.files.length })

        const stamp = Date.now()
        const stagingRoot = this.fs.join(this.opts.cacheDir, STAGING_DIR, `${id}-${stamp}`)
        try {
            await mkdirp(this.fs, stagingRoot)
            const installedAddon = await this.downloadVerifyInstall(descriptor, build, stagingRoot, stamp, handle, dispatch)
            await this.cleanup(stagingRoot)
            dispatch({ type: "done" })
            return installedAddon
        } catch (e) {
            await this.cleanup(stagingRoot)
            if (handle.signal?.cancelled) dispatch({ type: "cancel" })
            else dispatch({ type: "error", error: (e as Error).message })
            throw e
        }
    }

    private async downloadVerifyInstall(
        descriptor: AddonDescriptor,
        build: AddonBuild,
        stagingRoot: string,
        stamp: number,
        handle: InstallHandle,
        dispatch: (event: InstallEvent) => void,
    ): Promise<InstalledAddon> {
        // Deterministic, version-namespaced final dir (#365), computed up front so
        // the record (and its meta.json) can be written into staging and moved
        // atomically: <cacheDir>/<channel>/<id>/<version>/.
        const channel = OFFICIAL_CHANNEL
        const installDir = this.installDirFor(channel, descriptor.id, descriptor.version)
        // Carry forward user preferences across an upgrade (pin / enabled /
        // ABI override persist; never silently reset — the WoW footgun).
        const prior = this.installed.get(descriptor.id)

        // 1. Download each file into staging, accumulating progress.
        let completedBytes = 0
        for (let i = 0; i < build.files.length; i++) {
            const file = build.files[i]
            const stagedPath = this.fs.join(stagingRoot, file.path)
            // Defense in depth: parse-time validation already rejects unsafe
            // paths, but never let a join escape the staging root.
            assertInside(this.fs, stagingRoot, stagedPath)
            const result = await this.downloader.fetchToFile(file.url, stagedPath, file.bytes, {
                signal: handle.signal,
                onProgress: bytesForFile => dispatch({ type: "progress", bytesDone: completedBytes + bytesForFile, fileIndex: i }),
            })
            completedBytes += file.bytes
            dispatch({ type: "progress", bytesDone: completedBytes, fileIndex: i })

            // 2. Verify hash (streaming downloader may supply it; else read back).
            const got = result.sha256 ?? (await this.hashFile(stagedPath))
            if (!got) throw new Error(`could not hash ${file.path}`)
            if (got.toLowerCase() !== file.sha256.toLowerCase()) {
                throw new Error(`hash mismatch for ${file.path}: got ${got}, expected ${file.sha256}`)
            }
        }
        dispatch({ type: "verify" })

        // 3. Build the record + write meta.json INTO staging so the inventory
        //    metadata moves atomically with the files (reconcile-from-disk reads
        //    it if installed.json is ever lost). installRoot/files let the model
        //    resolve without re-deriving a hardcoded path (#361 P4).
        const record: InstalledAddon = {
            id: descriptor.id,
            version: descriptor.version,
            platform: build.platform,
            runtime: build.runtime,
            path: installDir,
            installRoot: installDir,
            channel,
            engines: descriptor.engines,
            abi: ADDON_ABI,
            files: build.files.map(f => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
            bytes: build.totalBytes,
            installedAt: stamp,
            lastUsedAt: stamp,
            // Preserve user state across an upgrade (default enabled for a fresh
            // install). dormantReason is recomputed by the launch-time gate.
            pinned: prior?.pinned,
            enabled: prior?.enabled,
            abiOverride: prior?.abiOverride,
            // Snapshot for the offline list (#371): render name/op/version with
            // the registry unreachable.
            descriptor,
        }
        const metaWrite = await this.fs.writeFile(this.fs.join(stagingRoot, META_FILE), JSON.stringify(record, null, 2))
        if (!metaWrite.ok) throw new Error(`could not write install metadata: ${metaWrite.error.message}`)

        // 4. Atomic install. A prior DIFFERENT version is moved to .trash (kept
        //    for rollback, never destructively deleted); a same-version reinstall
        //    replaces in place. Then move staging → versioned install dir.
        dispatch({ type: "install" })
        await mkdirp(this.fs, this.fs.join(this.opts.cacheDir, channel, descriptor.id))
        // Only now do the files in use change: until here a recording went on.
        await this.whileMoving(prior, async () => {
            const moves: Array<{ from: string; to: string }> = []
            let replaced: string | null = null
            try {
                if (prior && prior.version !== descriptor.version && (await this.fs.exists(prior.path))) {
                    record.previous = await this.trashPriorVersion(prior)
                    moves.push({ from: record.previous.path, to: prior.path })
                } else if (prior?.previous) {
                    record.previous = prior.previous // same-version reinstall keeps the rollback target
                }
                if (await this.fs.exists(installDir)) {
                    replaced = await this.setAside(installDir, descriptor.id, stamp)
                    moves.push({ from: replaced, to: installDir })
                }
                const moved = await this.fs.rename(stagingRoot, installDir)
                if (!moved.ok) throw new Error(`install move failed: ${moved.error.message}`)
            } catch (e) {
                // Whatever moved goes back: the version before is whole.
                for (const m of moves.reverse()) await this.fs.rename(m.from, m.to)
                throw e
            }
            if (replaced) await this.fs.deleteRecursive(replaced)
            if (record.previous) await this.keepOnlyInTrash(descriptor.id, record.previous.version)
            this.revalidateRecord(record) // stamp dormancy vs the running ABI immediately
            this.installed.set(descriptor.id, record)
        })

        // 5. macOS quarantine strip (no-op until the native binding lands).
        for (const file of build.files) {
            const installedFile = this.fs.join(installDir, file.path)
            assertInside(this.fs, installDir, installedFile)
            await this.quarantineStrip(installedFile)
        }

        await this.persist()
        await this.gc(descriptor.id)
        this.notify()
        return record
    }

    /** Runs `move`, which moves or deletes `rec`'s files, once whoever uses
     *  them has let go. In use past the limit: AddonInUseError, nothing moved.
     *  A move that fails leaves the feature as it was. */
    private async whileMoving(rec: InstalledAddon | undefined, move: () => Promise<void>): Promise<void> {
        if (!rec) return move()
        try {
            await this.features.leave(rec, this.installed.values())
            await move()
        } finally {
            this.features.stay(rec.id)
            await this.features.checkFiles(this.installed.values())
            this.notify()
        }
    }

    /** Moves an install dir out of the way in one step (a rename), so a file
     *  that cannot go leaves the whole of it. The new place. */
    private async setAside(dir: string, id: string, stamp: number): Promise<string> {
        const aside = this.fs.join(this.opts.cacheDir, STAGING_DIR, `${id}-${stamp}${ASIDE_SUFFIX}`)
        await mkdirp(this.fs, this.fs.dirname(aside))
        const moved = await this.fs.rename(dir, aside)
        // Windows moves no folder with a file open in it (another Magerie's, say).
        if (!moved.ok) throw new AddonInUseError()
        return aside
    }

    /** Drops an addon's older versions from `.trash`: one is kept per id. */
    private async keepOnlyInTrash(id: string, version: string): Promise<void> {
        const listed = await this.fs.readDir(this.fs.join(this.opts.cacheDir, TRASH_DIR, id))
        if (!listed.ok) return
        for (const e of listed.value) if (e.name !== version) await this.fs.deleteRecursive(this.trashDirFor(id, e.name))
    }

    /** Moves a replaced version into `.trash` and gives its rollback record. The
     *  older one there stays until the update is in (`keepOnlyInTrash`). */
    private async trashPriorVersion(prior: InstalledAddon): Promise<PreviousVersion> {
        const trashPath = this.trashDirFor(prior.id, prior.version)
        if (await this.fs.exists(trashPath)) await this.fs.deleteRecursive(trashPath)
        await mkdirp(this.fs, this.fs.dirname(trashPath))
        const moved = await this.fs.rename(prior.path, trashPath)
        if (!moved.ok) throw new AddonInUseError()
        return {
            version: prior.version,
            path: trashPath,
            installRoot: trashPath,
            bytes: prior.bytes,
            files: prior.files,
            engines: prior.engines,
            abi: prior.abi,
            runtime: prior.runtime,
            platform: prior.platform,
        }
    }

    /** Roll an addon back to its trashed prior version (#365): flip the active
     *  pointer — restore the prior version and trash the current one (so a
     *  roll-forward stays possible). Returns the now-active record, or null when
     *  there's nothing to roll back to. */
    async rollback(id: string): Promise<InstalledAddon | null> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        const prev = rec?.previous
        if (!rec || !prev) return null
        if (!(await this.fs.exists(prev.path))) return null
        const channel = rec.channel ?? OFFICIAL_CHANNEL
        const restoreDir = this.installDirFor(channel, id, prev.version)

        // 1. Restore the prior version OUT of trash first (so trashing the
        //    current one below doesn't wipe it).
        let restoredRec!: InstalledAddon
        await this.whileMoving(rec, async () => {
            if (await this.fs.exists(restoreDir)) await this.fs.deleteRecursive(restoreDir)
            await mkdirp(this.fs, this.fs.join(this.opts.cacheDir, channel, id))
            const restored = await this.fs.rename(prev.path, restoreDir)
            if (!restored.ok) throw new Error(`rollback restore failed: ${restored.error.message}`)

            // 2. Trash the current active version as the new rollback target.
            //    It cannot go: the prior one goes back to trash, all as before.
            let newPrevious: PreviousVersion | undefined
            try {
                if (await this.fs.exists(rec.path)) newPrevious = await this.trashPriorVersion(rec)
            } catch (e) {
                await this.fs.rename(restoreDir, prev.path)
                throw e
            }

            const now = Date.now()
            restoredRec = {
                id,
                version: prev.version,
                platform: prev.platform,
                runtime: prev.runtime,
                path: restoreDir,
                installRoot: restoreDir,
                channel,
                engines: prev.engines,
                abi: prev.abi,
                files: prev.files,
                bytes: prev.bytes,
                installedAt: now,
                lastUsedAt: now,
                pinned: rec.pinned,
                enabled: rec.enabled,
                abiOverride: rec.abiOverride,
                previous: newPrevious,
                descriptor: rec.descriptor,
            }
            this.revalidateRecord(restoredRec)
            this.installed.set(id, restoredRec)
            await this.persist()
        })
        return restoredRec
    }

    /** Pin/unpin: a pinned addon is never GC-evicted (e.g. wired into a saved
     *  .mage). #365. */
    async setPinned(id: string, pinned: boolean): Promise<void> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        if (!rec || rec.pinned === pinned) return
        rec.pinned = pinned
        await this.persist()
        this.notify()
    }

    /** Enable/disable an install WITHOUT removing it (distinct from remove). A
     *  disabled addon stays on disk but its node is not registered. #365. */
    async setEnabled(id: string, enabled: boolean): Promise<void> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        if (!rec) return
        const next = enabled ? undefined : false
        if (rec.enabled === next) return
        rec.enabled = next
        await this.persist()
        this.notify()
    }

    /** "Enable anyway" escape hatch (#365): override the soft ABI gate for this
     *  install so it loads even when the host no longer satisfies its `engines`.
     *  Persists, so a later re-validation won't silently re-disable it (the WoW
     *  auto-uncheck footgun). */
    async enableAnyway(id: string): Promise<void> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        if (!rec) return
        rec.abiOverride = true
        rec.dormantReason = undefined
        await this.persist()
        this.notify()
    }

    /** Re-run the launch-time soft ABI gate across all installs. Only re-flags
     *  installs that ACTUALLY lapsed; never clears a user's "Enable anyway". */
    async revalidate(): Promise<void> {
        await this.ensureLoaded()
        let mutated = false
        for (const rec of this.installed.values()) if (this.revalidateRecord(rec)) mutated = true
        if (mutated) {
            await this.persist()
            this.notify()
        }
    }

    /** Compare a record's recorded `engines` against the running ADDON_ABI and
     *  set/clear `dormantReason`. An "Enable anyway" override suppresses the gate.
     *  Returns true if the dormancy state changed. */
    private revalidateRecord(rec: InstalledAddon): boolean {
        const before = rec.dormantReason
        if (rec.abiOverride) {
            rec.dormantReason = undefined
            return before !== undefined
        }
        const ok = abiSatisfies(rec.engines?.magerie, ADDON_ABI)
        rec.dormantReason = ok
            ? undefined
            : `Needs a newer Magerie (this build is host ABI ${ADDON_ABI}; addon requires "${rec.engines?.magerie}")`
        return rec.dormantReason !== before
    }

    /** Delete an installed addon, its files, and any trashed prior version. */
    async remove(id: string): Promise<void> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        if (!rec) return
        await this.whileMoving(rec, async () => {
            const aside = (await this.fs.exists(rec.path)) ? await this.setAside(rec.path, id, Date.now()) : null
            this.installed.delete(id)
            await this.persist()
            if (aside) await this.fs.deleteRecursive(aside)
            const trashBase = this.fs.join(this.opts.cacheDir, TRASH_DIR, id)
            if (await this.fs.exists(trashBase)) await this.fs.deleteRecursive(trashBase)
        })
    }

    /** Whether the addon behind a feature is installed, whole and switched on. */
    isFeatureReady(feature: AddonFeature): boolean {
        return this.features.isReady(feature)
    }

    async featureAddonName(feature: AddonFeature): Promise<string> {
        if (!this.manifest) await this.fetchRegistry()
        return this.list().find(e => e.descriptor.feature === feature)?.descriptor.name ?? ""
    }

    featureDir(feature: AddonFeature): string {
        const rec = this.features.addonFor(feature)
        return rec ? rec.installRoot ?? rec.path : ""
    }

    /** Told when a feature becomes ready or stops being, and before its files go. */
    watchFeature(feature: AddonFeature, watcher: FeatureWatcher): { unsubscribe(): void } {
        return this.features.watch(feature, watcher)
    }

    /** `markUsed` for the addon behind a feature. */
    markFeatureUsed(feature: AddonFeature): void {
        const rec = this.features.addonFor(feature)
        if (rec) void this.markUsed(rec.id).catch(() => {})
    }

    /** Bump an addon's last-used time (drives LRU GC). Call when an op runs it. */
    async markUsed(id: string): Promise<void> {
        await this.ensureLoaded()
        const rec = this.installed.get(id)
        if (!rec) return
        rec.lastUsedAt = Date.now()
        await this.persist()
    }

    /** Evict least-recently-used addons until total cache bytes <= maxCacheBytes.
     *  Pinned installs are never evicted (#365). When only pinned/protected
     *  entries remain and we're still over cap, stop and warn rather than loop
     *  forever or evict something wired into a saved document. `keepId` was
     *  just downloaded: it stays, over the soft cap, until a later install. */
    async gc(keepId?: string): Promise<string[]> {
        const cap = this.opts.maxCacheBytes ?? 0
        if (cap <= 0) return []
        let total = this.totalBytes()
        if (total <= cap) return []
        const evicted: string[] = []
        const lru = this.installedList() // least-recently-used first
        for (const rec of lru) {
            if (total <= cap) break
            if (rec.pinned || rec.id === keepId) continue
            // A clean-up never stops a recording: only a person's Remove does.
            if (this.features.inUse(rec)) continue
            try {
                await this.remove(rec.id)
            } catch (e) {
                if (e instanceof AddonInUseError) continue // the next one, then
                throw e
            }
            total -= rec.bytes
            evicted.push(rec.id)
        }
        if (total > cap) {
            // eslint-disable-next-line no-console
            console.warn(`[addons] cache ${total} bytes over cap ${cap} but only addons pinned, in use or just installed remain; not evicting`)
        }
        return evicted
    }

    totalBytes(): number {
        let sum = 0
        for (const rec of this.installed.values()) sum += rec.bytes
        return sum
    }

    // Subscription

    subscribe(cb: (installed: InstalledAddon[]) => void): { unsubscribe(): void } {
        this.subscribers.add(cb)
        return {
            unsubscribe: () => {
                this.subscribers.delete(cb)
            },
        }
    }

    private notify(): void {
        this.features.update(this.installed.values())
        const snapshot = this.installedList()
        for (const cb of this.subscribers) cb(snapshot)
    }

    // Persistence

    /** One-time relocation of the entire cache dir from a pre-relocation path to
     *  `cacheDir` (Windows #174 phase1: moving models OUT of the Velopack install
     *  root so an app uninstall/update can't wipe them). Runs before the cache
     *  dir is created or read. Fires only when a legacy dir exists AND the new
     *  one does not, so it is idempotent and never clobbers a populated new dir.
     *  Best-effort: a rename failure leaves the legacy models intact (worst case
     *  the user re-downloads) - it is never a delete, so no data-loss path. */
    private async migrateLegacyCacheDir(): Promise<void> {
        const legacy = this.opts.legacyCacheDir
        if (!legacy || legacy === this.opts.cacheDir) return
        if (!(await this.fs.exists(legacy))) return
        if (await this.fs.exists(this.opts.cacheDir)) return
        try {
            // Ensure the new parent exists so the move lands (both dirs are under
            // the same volume, so rename is an atomic metadata operation).
            const parent = this.fs.dirname(this.opts.cacheDir)
            if (parent && parent !== this.opts.cacheDir) await mkdirp(this.fs, parent)
            await this.fs.rename(legacy, this.opts.cacheDir)
        } catch {
            // Swallow: ensureLoaded's mkdirp then creates a fresh empty cache dir
            // and the inventory rebuilds empty; the legacy dir is untouched.
        }
    }

    /** Load the installed index from disk (idempotent). Tolerates the
     *  pre-envelope v0 bare array (upgrades it in place) and recovers from a
     *  missing/corrupt index by scanning per-dir meta.json rather than wiping.
     *  Two callers at launch share one load. */
    async ensureLoaded(): Promise<void> {
        if (this.loaded) return
        this.loading ??= this.load().finally(() => { this.loading = null })
        return this.loading
    }

    /** Deletes what a remove moved aside and could not delete then. */
    private async sweepAside(): Promise<void> {
        const staging = this.fs.join(this.opts.cacheDir, STAGING_DIR)
        const listed = await this.fs.readDir(staging)
        if (!listed.ok) return
        for (const e of listed.value) if (e.name.endsWith(ASIDE_SUFFIX)) await this.fs.deleteRecursive(this.fs.join(staging, e.name))
    }

    private async load(): Promise<void> {
        if (this.opts.readOnly) {
            // Nothing to read; nothing made.
            if (!(await this.fs.exists(this.opts.cacheDir))) {
                this.loaded = true
                return
            }
        } else {
            await this.migrateLegacyCacheDir()
            await mkdirp(this.fs, this.opts.cacheDir)
            await this.sweepAside()
        }
        const indexPath = this.fs.join(this.opts.cacheDir, INSTALLED_INDEX)

        let parsed: { addons: InstalledAddon[]; legacy: boolean; lastIndexVersion: number } | null = null
        let indexExisted = false
        if (await this.fs.exists(indexPath)) {
            indexExisted = true
            const read = await this.fs.readFile(indexPath)
            if (read.ok) parsed = parseInstalledIndex(read.value)
        }

        let mutated = false
        if (parsed) {
            for (const rec of parsed.addons) this.installed.set(rec.id, rec)
            this.lastIndexVersion = parsed.lastIndexVersion
            if (parsed.legacy) mutated = true // upgrade the bare array to the envelope on disk
        } else {
            // Missing or corrupt index: rebuild from per-dir meta.json instead of
            // starting clean, so one bad byte can't orphan multi-GB model dirs.
            const recovered = await this.reconcileFromDisk()
            if (recovered > 0 || indexExisted) mutated = true
        }

        // Migrate legacy flat installs (<cacheDir>/<id>) into the version-
        // namespaced layout (<cacheDir>/<channel>/<id>/<version>/) and normalize
        // each record's recorded paths. Moves the dir on disk when present;
        // never deletes (the migration is one-time + idempotent). #365.
        for (const rec of this.installed.values()) {
            if (await this.migrateRecordLayout(rec)) mutated = true
        }

        // Launch-time soft ABI gate (#365): flag installs the running host no
        // longer satisfies as dormant-with-reason (the bridge skips them) rather
        // than silently feeding them a contract they don't match. Only the ones
        // that actually lapsed are flagged; "Enable anyway" overrides persist.
        for (const rec of this.installed.values()) {
            if (this.revalidateRecord(rec)) mutated = true
        }

        await this.features.checkFiles(this.installed.values())
        this.loaded = true
        if (mutated) await this.persist()
        this.features.update(this.installed.values())
    }

    /** One-time migration + normalization of a record to the versioned layout
     *  <cacheDir>/<channel>/<id>/<version>/. Relocates a legacy flat
     *  <cacheDir>/<id> dir on disk when present. Idempotent. Returns true if the
     *  record (or disk) changed. */
    private async migrateRecordLayout(rec: InstalledAddon): Promise<boolean> {
        const channel = rec.channel ?? OFFICIAL_CHANNEL
        const target = this.installDirFor(channel, rec.id, rec.version)
        if (rec.channel === channel && rec.path === target && rec.installRoot === target) return false

        // Already at the versioned dir on disk (e.g. recovered-from-disk): just
        // stamp the recorded paths/channel.
        if (await this.fs.exists(target)) {
            rec.channel = channel
            rec.path = target
            rec.installRoot = target
            return true
        }
        // Legacy flat dir present? Move it into the versioned layout (the
        // writing app's job: a read-only manager leaves it).
        const legacy = this.legacyDirFor(rec.id)
        if (!this.opts.readOnly && (await this.fs.exists(legacy))) {
            await mkdirp(this.fs, this.fs.join(this.opts.cacheDir, channel, rec.id))
            const moved = await this.fs.rename(legacy, target)
            if (moved.ok) {
                rec.channel = channel
                rec.path = target
                rec.installRoot = target
                return true
            }
        }
        // No dir on disk (headless record / relocated cache): normalize the
        // recorded paths so persistence + the resolver agree.
        rec.channel = channel
        rec.path = target
        rec.installRoot = target
        return true
    }

    /** Rebuild the in-memory inventory from each install dir's meta.json. Used
     *  when installed.json is missing/corrupt so downloaded models are never
     *  stranded. Scans both the versioned layout (<channel>/<id>/<version>/) and
     *  legacy flat dirs (<id>/), trusting each dir's actual location over a stale
     *  recorded root. Returns records recovered. */
    private async reconcileFromDisk(): Promise<number> {
        let recovered = 0
        const scan = async (dir: string, depth: number): Promise<void> => {
            if (depth > 3) return
            const listing = await this.fs.readDir(dir)
            if (!listing.ok) return
            // A meta.json here means this dir is an install root.
            const metaPath = this.fs.join(dir, META_FILE)
            if (await this.fs.exists(metaPath)) {
                const read = await this.fs.readFile(metaPath)
                if (read.ok) {
                    const rec = parseInstalledRecord(read.value)
                    if (rec) {
                        rec.path = dir
                        rec.installRoot = dir
                        this.installed.set(rec.id, rec)
                        recovered++
                        return // don't descend into an install dir's own files
                    }
                }
            }
            for (const entry of listing.value) {
                if (!entry.isDirectory) continue
                if (entry.name === STAGING_DIR || entry.name === TRASH_DIR || entry.name.startsWith(".")) continue
                await scan(entry.path, depth + 1)
            }
        }
        await scan(this.opts.cacheDir, 0)
        return recovered
    }

    private async persist(): Promise<void> {
        if (this.opts.readOnly) return
        const indexPath = this.fs.join(this.opts.cacheDir, INSTALLED_INDEX)
        const envelope = {
            layoutVersion: LAYOUT_VERSION,
            lastIndexVersion: this.lastIndexVersion,
            addons: [...this.installed.values()],
        }
        await this.fs.writeFile(indexPath, JSON.stringify(envelope, null, 2))
    }

    private async cleanup(path: string): Promise<void> {
        if (await this.fs.exists(path)) await this.fs.deleteRecursive(path)
    }

    private requireDescriptor(id: string): AddonDescriptor {
        const d = this.manifest?.addons.find(a => a.id === id)
        if (!d) throw new Error(`addon "${id}" not in registry (fetchRegistry first?)`)
        return d
    }
}

// path containment + inventory parsing

/** Throw if `full` is not `root` itself or strictly inside it. Defense in depth
 *  behind manifest-time `isSafeRelPath`: a join must never escape its root. */
function assertInside(fs: FileSystemAPI, root: string, full: string): void {
    const sep = fs.separator || "/"
    const prefix = root.endsWith(sep) ? root : root + sep
    if (full !== root && !full.startsWith(prefix)) {
        throw new Error(`unsafe install path escapes root: ${full}`)
    }
}

function isInstalledRecord(v: unknown): v is InstalledAddon {
    return (
        !!v &&
        typeof v === "object" &&
        typeof (v as InstalledAddon).id === "string" &&
        typeof (v as InstalledAddon).version === "string"
    )
}

function parseInstalledRecord(text: string): InstalledAddon | null {
    try {
        const raw = JSON.parse(text)
        return isInstalledRecord(raw) ? raw : null
    } catch {
        return null
    }
}

/** Parse installed.json, tolerating the pre-envelope v0 bare array. Returns null
 *  only when the text is unparseable / wrong shape (caller reconciles from disk
 *  rather than wiping). `legacy` flags a v0 array so it gets upgraded on disk. */
function parseInstalledIndex(text: string): { addons: InstalledAddon[]; legacy: boolean; lastIndexVersion: number } | null {
    let raw: unknown
    try {
        raw = JSON.parse(text)
    } catch {
        return null
    }
    if (Array.isArray(raw)) {
        return { addons: raw.filter(isInstalledRecord), legacy: true, lastIndexVersion: 0 }
    }
    const obj = raw as { addons?: unknown; lastIndexVersion?: unknown } | null
    if (obj && typeof obj === "object" && Array.isArray(obj.addons)) {
        return {
            addons: obj.addons.filter(isInstalledRecord),
            legacy: false,
            lastIndexVersion: typeof obj.lastIndexVersion === "number" ? obj.lastIndexVersion : 0,
        }
    }
    return null
}

// defaults backed by native primitives

function defaultFetchText(url: string): Promise<string> {
    return new Promise((resolve, reject) => {
        if (typeof magerie === "undefined" || !magerie.http) {
            reject(new Error("magerie.http unavailable"))
            return
        }
        magerie.http.request({ url, method: "GET", timeoutSeconds: 30 }, res => {
            if (!res.ok) reject(new Error(res.error || `HTTP ${res.status}`))
            else resolve(res.body ?? "")
        })
    })
}

async function defaultHashFile(fs: FileSystemAPI, path: string): Promise<string | undefined> {
    if (typeof magerie === "undefined" || !magerie.crypto) return undefined
    const read = await fs.readFileBuffer(path)
    if (!read.ok) return undefined
    return magerie.crypto.sha256(read.value)
}
