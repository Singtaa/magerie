// Addons System — Shape File
//
// Public types for the on-device AI Addons system: the model registry/manifest
// format, the install lifecycle state machine, and the swappable Downloader
// seam. This file is types only — no runtime code.
//
// Architecture (see README.md): a JS orchestration layer over EXISTING native
// primitives — `magerie.fs` (file I/O + atomic rename), `magerie.crypto.sha256`
// (verify), `magerie.http` (fetch). The only net-new NATIVE work is (1) a
// streaming/resumable downloader for large model files and (2) macOS
// quarantine-xattr stripping. Both slot in behind the `Downloader` seam and the
// `quarantineStrip` hook without touching the manager. Gate: #347/#355. Epic: #343.

import type { FileSystemAPI } from "../fs"

// Registry / manifest format (the JSON published to R2)

/** The on-device retouch op an addon powers. */
export type AddonOp = "background-removal" | "upscale" | "selection" | "inpaint"

/** What the addon is: a model behind an op and its node, or a feature of the
 *  app that needs a download (no node). An app from before "feature" (0.1.17
 *  to 0.1.36) skips the entry, so it is listed on none of them. */
export type AddonKind = "model" | "feature"

/** What a feature addon turns on. "voice-notes": its speech model. 0.1.37 knows a
 *  feature "speech" and has no Voice Notes to turn on with it: none may be called that. */
export type AddonFeature = "voice-notes"

/** On-device inference runtime an addon build targets. */
export type AddonRuntime = "coreml" | "onnx" | "mps"

/** Platform an addon build is for. Matches the spike's Mac-local/Windows-split axis. */
export type AddonPlatform = "mac" | "windows"

/** One downloadable file inside an addon build. */
export interface AddonFile {
    /** Path of this file within the addon's install dir (e.g. "model.mlpackage/Data.bin"). */
    path: string
    /** Absolute download URL (Cloudflare R2, e.g. https://dl.magerie.com/models/...). */
    url: string
    /** Lowercase hex SHA-256 of the file's bytes. Verified after download. */
    sha256: string
    /** File size in bytes. */
    bytes: number
}

/** A platform+runtime-specific build of an addon (e.g. CoreML on Mac, ONNX on Windows). */
export interface AddonBuild {
    platform: AddonPlatform
    runtime: AddonRuntime
    files: AddonFile[]
    /** Sum of `files[].bytes`, denormalized for UI sizing + GC accounting. */
    totalBytes: number
}

/** One addon in the registry: an op-providing model with per-platform builds. */
export interface AddonDescriptor {
    /** Stable id, e.g. "birefnet-lite". Used as the install-dir name. */
    id: string
    /** Human label, e.g. "Background Removal (Fast)". */
    name: string
    kind: AddonKind
    /** The op a "model" provides; none on a "feature". */
    op?: AddonOp
    /** What a "feature" turns on; none on a "model". */
    feature?: AddonFeature
    /** The computers it is for; on any other it is never listed or installed.
     *  Absent: all, by its builds. Older apps ignore the field, so only a
     *  "feature" is hidden on them. */
    platforms?: AddonPlatform[]
    /** Semantic version of the artifact (NOT the model's upstream version). */
    version: string
    /** SPDX-ish license id of the *weights*, e.g. "MIT", "BSD-3-Clause". */
    license: string
    /** Per-platform builds. A client picks the build matching its platform. */
    builds: AddonBuild[]
    /** Optional human-readable description. */
    description?: string
    /** Optional one-line "what's new in this version" note, shown next to an
     *  available update so "Update" isn't a blind click (#371). */
    changelog?: string
    /** If set, this addon contributes a node to the graph (#359). Declarative:
     *  Magerie has a built-in generic executor per `op`; the addon ships data,
     *  not code. See docs/archive/design/addon-nodes-design.md. */
    node?: AddonNodeSpec
    /** Host-interface compatibility (#365 axis C). A range over the host's
     *  ADDON_ABI, e.g. `{ magerie: "^1" }` = loads on ABI 1.x. Omitted => treated
     *  as compatible with the shipping ABI (back-compat for pre-Phase-2 entries).
     *  See js/src/addons/abi.ts for the bump rule. */
    engines?: { magerie?: string }
    /** Per-op model I/O contract version, e.g. "lama-v1" (#365). A v2 model with
     *  a different contract is a NEW build, never an in-place swap. Informational
     *  for now; the generic executor keys behavior off `op`. */
    inputSpec?: string
    /** When true the registry has pulled this build from new installs (a bad
     *  release). Already-installed copies still resolve but surface a "yanked"
     *  status nudging an update/remove (#365 axis B). */
    yanked?: boolean
}

/** The op-family an addon node provides; selects the built-in generic executor. */
export type AddonNodeOp = "upscale" | "background-removal"

/** Declarative node an addon contributes (no executable code). */
export interface AddonNodeSpec {
    op: AddonNodeOp
    /** Menu + node label, e.g. "Upscale (Real-ESRGAN)". */
    label: string
    /** Background removal: when true, an active lasso selection scopes the result
     *  (optional refinement, not a segmentation prompt). */
    usesLasso?: boolean
}

/** The registry document fetched from R2 (after signature verification). */
export interface AddonManifest {
    /** Manifest *format* version (bump on breaking schema changes). */
    schema: number
    /** When the registry was published (ISO-8601), for staleness display. */
    publishedAt?: string
    /** Monotonic counter from the signed registry; drives rollback protection. */
    indexVersion?: number
    /** ISO-8601 expiry of the signed registry, if set. */
    expires?: string
    /** The id of the signing key the registry was verified against. */
    keyId?: string
    addons: AddonDescriptor[]
}

// Installed inventory (local, persisted to <cacheDir>/installed.json)

/** One file inside an installed addon, recorded so the inventory survives
 *  relocation + corruption (the model loads from `files[]` relative to
 *  `installRoot`, not a hardcoded filename). Subset of `AddonFile` (no url). */
export interface AddonInstalledFile {
    /** Path within the install dir (e.g. "model.mlpackage"). */
    path: string
    /** Lowercase hex SHA-256 of the file's bytes (as installed). */
    sha256: string
    /** File size in bytes. */
    bytes: number
}

export interface InstalledAddon {
    id: string
    version: string
    platform: AddonPlatform
    runtime: AddonRuntime
    /** Absolute path to the addon's (version-namespaced, #365) install dir. */
    path: string
    /** Total bytes on disk (sum of installed files). */
    bytes: number
    /** Epoch ms when installed. */
    installedAt: number
    /** Epoch ms of last use; drives LRU garbage collection. */
    lastUsedAt: number
    /** Absolute root the `files[]` paths are relative to. Equals `path` for a
     *  flat install; recorded so a relocated cache dir still resolves models.
     *  Optional only for migrated pre-envelope (v0) records. */
    installRoot?: string
    /** The files installed, for offline resolution + reconcile-from-disk.
     *  Optional only for migrated v0 records (which predate the field). */
    files?: AddonInstalledFile[]
    // Phase 2 (#365): versioning, ABI gate, lifecycle
    /** Install-root channel: "official" (registry, signed) vs "user"
     *  (sideloaded, Phase 3). Defaults to "official". Drives the dir split
     *  <channel>/<id>/<version>/. */
    channel?: "official" | "user"
    /** Host-interface range this build declared at install (from the descriptor's
     *  `engines`), recorded so the launch-time gate can decide compatibility
     *  OFFLINE without the registry. */
    engines?: { magerie?: string }
    /** ADDON_ABI at install time (what the build was validated against). */
    abi?: number
    /** Pinned: never GC-evicted (e.g. wired into a saved .mage). */
    pinned?: boolean
    /** User toggle distinct from removal. `false` = installed but disabled (node
     *  not registered). `undefined`/`true` = enabled. */
    enabled?: boolean
    /** Set by the launch-time soft gate when the install is incompatible with the
     *  running host (or yanked). The bridge skips registration; the UI shows the
     *  reason + an "Enable anyway". Cleared when it becomes compatible again. */
    dormantReason?: string
    /** "Enable anyway" was chosen: suppress the ABI dormancy gate for this
     *  install even if it lapses (the WoW-footgun-free escape hatch). */
    abiOverride?: boolean
    /** The immediately-prior version, moved to `.trash/` on upgrade and kept for
     *  a rollback window. `rollback()` flips back to it. Not GC-counted. */
    previous?: PreviousVersion
    /** Snapshot of the registry descriptor at install time (#371). Lets the UI
     *  render locally-known addons (name / op / license / version) when the
     *  registry is unreachable (offline list). Backfilled on the next successful
     *  registry fetch for records that predate the field. */
    descriptor?: AddonDescriptor
}

/** A trashed prior version retained for rollback (#365). */
export interface PreviousVersion {
    version: string
    /** Absolute path inside `.trash/` where the prior version's files live. */
    path: string
    installRoot: string
    bytes: number
    files?: AddonInstalledFile[]
    engines?: { magerie?: string }
    abi?: number
    runtime: AddonRuntime
    platform: AddonPlatform
}

/** Whether an addon needs nothing, is installed, has a newer registry version,
 *  is incompatible with the running host, or was yanked from the registry. */
export type AddonStatus = "not-installed" | "installed" | "update-available" | "incompatible" | "yanked"

/** Registry descriptor joined with local install state, for UI. */
export interface AddonEntry {
    descriptor: AddonDescriptor
    status: AddonStatus
    installed?: InstalledAddon
}

// Install lifecycle state machine

export type InstallPhase =
    | "idle"
    | "queued"
    | "downloading"
    | "verifying"
    | "installing"
    | "installed"
    | "error"
    | "cancelled"

export interface InstallProgress {
    phase: InstallPhase
    /** 0..1 across the whole install (download dominates). */
    progress: number
    /** Bytes downloaded so far across all files in the build. */
    bytesDone: number
    /** Total bytes to download for the build. */
    bytesTotal: number
    /** 0-based index of the file currently transferring. */
    fileIndex: number
    /** Number of files in the build. */
    fileCount: number
    /** Set only when phase === "error". */
    error?: string
}

export type InstallEvent =
    | { type: "queue" }
    | { type: "start"; bytesTotal: number; fileCount: number }
    | { type: "progress"; bytesDone: number; fileIndex: number }
    | { type: "verify" }
    | { type: "install" }
    | { type: "done" }
    | { type: "error"; error: string }
    | { type: "cancel" }

// Downloader seam (swap whole-file HTTP for native streaming/resume later)

/** Cooperative cancellation token. The manager flips `cancelled`; downloaders poll it. */
export interface CancelSignal {
    cancelled: boolean
}

export interface DownloadOptions {
    /** Called as bytes arrive (cumulative for this file). */
    onProgress?: (bytesDoneForFile: number) => void
    signal?: CancelSignal
}

export interface DownloadResult {
    /** SHA-256 computed *during* transfer (native streaming path). When present,
     *  the manager skips a separate read-back hash. Omitted by the whole-file
     *  HTTP downloader, which is verified by reading the file back. */
    sha256?: string
}

/** Fetches one file to a destination path. The single seam between JS
 *  orchestration and the (current) whole-file HTTP vs (future) native
 *  streaming/resumable implementation. */
export interface Downloader {
    /** Download `url` to `destPath`, creating parent dirs as needed. Resolves on
     *  success, rejects on network/IO error or cancellation. */
    fetchToFile(
        url: string,
        destPath: string,
        expectedBytes: number,
        opts?: DownloadOptions,
    ): Promise<DownloadResult>
    /** True if interrupted downloads can resume from a partial file. */
    readonly resumable: boolean
}

// Manager configuration

export interface AddonsManagerOptions {
    /** URL of the registry JSON on R2. */
    registryUrl: string
    /** Absolute cache dir holding installed addons + installed.json. */
    cacheDir: string
    /** Pre-relocation cache dir to migrate FROM, once, if it still exists and
     *  `cacheDir` does not (Windows #174 phase1: models used to live inside the
     *  Velopack install root; the manager moves them to `cacheDir` on first load
     *  so an app uninstall/update can't wipe them). Undefined = no migration. */
    legacyCacheDir?: string
    /** Reads the cache and never writes it: no migration, no index write, no
     *  folder made (a missing cache is empty). A background export's child
     *  (record/exportJob.ts), which must leave the person's state alone. */
    readOnly?: boolean
    /** Current platform; selects which build to install. */
    platform: AddonPlatform
    /** Soft cap on total cache bytes. LRU-evict above it. 0/undefined = no GC. */
    maxCacheBytes?: number
    /** Override the downloader (defaults to the whole-file HTTP downloader). */
    downloader?: Downloader
    /** How long a feature addon's user has to let go of its files, ms (tests). */
    letGoMs?: number
    /** Override the filesystem (defaults to `getFS()`). */
    fs?: FileSystemAPI
    /** Override registry fetch (defaults to `magerie.http`). Returns the raw body. */
    fetchText?: (url: string) => Promise<string>
    /** Override registry verification + parse. Defaults to the signed-registry
     *  verifier (Ed25519 against the compiled-in trusted keys + expiry +
     *  rollback + trusted origin). Tests inject a plain parser to drive the
     *  manager with unsigned fixtures. Throws on an untrusted/invalid registry. */
    verifyRegistry?: (text: string) => AddonManifest
    /** Override file hashing (defaults to read-back + `magerie.crypto.sha256`). */
    hashFile?: (path: string) => Promise<string | undefined>
    /** macOS quarantine-xattr strip hook (defaults to no-op until the native
     *  binding lands; see README + #343). Called on each installed file. */
    quarantineStrip?: (path: string) => Promise<void>
}

// UI controller contract (the AddonsManager subset the React hook depends on)

/** Per-install options. Structurally matches the manager's `InstallHandle`. */
export interface AddonInstallHandle {
    onProgress?: (p: InstallProgress) => void
    signal?: CancelSignal
}

/** Who uses a feature addon (`AddonsManager.watchFeature`). */
export interface FeatureWatcher {
    /** The feature became ready, or stopped being. */
    changed?(ready: boolean): void
    /** The addon's files are about to be moved or deleted: stop using them.
     *  Resolved when none is open. Past a few seconds the move is called off. */
    letGo?(): Promise<void> | void
    /** The files are in use now: the automatic clean-up takes another addon.
     *  Only a person's Remove, update or rollback asks to let go. */
    inUse?(): boolean
}

/** The slice of `AddonsManager` a feature of the app asks. */
export interface AddonFeatureSource {
    ensureLoaded(): Promise<void>
    /** The name of the addon that turns it on, as the list for this computer has
     *  it; "" when none does. Reads the list where nothing has yet. */
    featureAddonName(feature: AddonFeature): Promise<string>
    isFeatureReady(feature: AddonFeature): boolean
    /** The folder its files are in, "" while it is not ready. */
    featureDir(feature: AddonFeature): string
    watchFeature(feature: AddonFeature, watcher: FeatureWatcher): { unsubscribe(): void }
    markFeatureUsed(feature: AddonFeature): void
}

/** The slice of `AddonsManager` the `useAddons` hook / UI needs. Lets tests
 *  drive the panel with a fake controller, and keeps the UI off the concrete
 *  manager. `AddonsManager` satisfies this structurally. */
export interface AddonsController {
    readonly platform: AddonPlatform
    /** Soft cap on total cache bytes for the disk meter. 0 = no cap. */
    readonly maxCacheBytes: number
    fetchRegistry(): Promise<AddonManifest>
    list(): AddonEntry[]
    install(id: string, handle?: AddonInstallHandle): Promise<InstalledAddon>
    remove(id: string): Promise<void>
    /** Pin/unpin: a pinned install is never GC-evicted. */
    setPinned(id: string, pinned: boolean): Promise<void>
    /** Enable/disable WITHOUT removing (files stay on disk for instant re-enable). */
    setEnabled(id: string, enabled: boolean): Promise<void>
    /** Override the soft ABI gate for a dormant install ("Enable anyway"). */
    enableAnyway(id: string): Promise<void>
    /** Restore the trashed prior version, or resolve null when none exists. */
    rollback(id: string): Promise<InstalledAddon | null>
    /** Total bytes of installed addons (drives the disk meter). */
    totalBytes(): number
    subscribe(cb: (installed: InstalledAddon[]) => void): { unsubscribe(): void }
}

export interface InstallHandle {
    onProgress?: (p: InstallProgress) => void
    signal?: CancelSignal
}

export interface ParseOk {
    ok: true
    manifest: AddonManifest
}

export interface ParseErr {
    ok: false
    error: string
}

export type ParseResult = ParseOk | ParseErr

/** Result of degrading an addons array: the valid descriptors plus a per-entry
 *  skip log (for diagnostics / `log()`). */
export interface CollectResult {
    addons: AddonDescriptor[]
    skipped: { index: number; error: string }[]
}

/** Detached Ed25519 verifier: true iff `signatureBase64` signs `message` under
 *  `publicKeyBase64`. Backed by `magerie.crypto.verifyEd25519` in production. */
export type Ed25519Verifier = (message: string, signatureBase64: string, publicKeyBase64: string) => boolean

export interface VerifyRegistryOptions {
    /** keyId -> base64 public key. Empty => nothing is trusted (reject all). */
    trustedKeys: Record<string, string>
    /** The signature-checking primitive (native). */
    verify: Ed25519Verifier
    /** Current time (epoch ms) for the `expires` check. Omit to skip expiry. */
    now?: number
    /** Reject if the signed `indexVersion` is below this (rollback protection). */
    minIndexVersion?: number
    /** If set, every `file.url` must start with this (trusted origin). */
    trustedUrlPrefix?: string
}

export interface SemVer {
    major: number
    minor: number
    patch: number
    /** Dot-separated prerelease identifiers ([] = a release). */
    prerelease: string[]
    /** The original string (sans leading "v"/"="), for display. */
    raw: string
}
