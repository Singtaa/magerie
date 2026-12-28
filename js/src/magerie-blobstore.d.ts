// The SQLite-backed .mage container (src/core/storage/BlobStore). Import the
// types from ./magerie. Optional: unit-test mocks of the global omit it.

export interface AssetMetaNative {
  id: string
  type: string
  hash: string
  size: number
  originalPath: string
}

export interface BlobStoreHandle {
  readManifest: () => string | null
  writeManifest: (json: string) => boolean
  hasAsset: (id: string) => boolean
  getAsset: (id: string) => AssetMetaNative | null
  readAsset: (id: string) => ArrayBuffer | null
  readAssetText: (id: string) => string | null
  writeAsset: (id: string, type: string, data: ArrayBuffer, originalPath?: string) => boolean
  writeAssetText: (id: string, type: string, content: string, originalPath?: string) => boolean
  /** Same id, inside this store's open transaction; the bytes stay native. */
  copyAssetFrom: (source: BlobStoreHandle, id: string) => boolean
  /**
   * The blobs `hashes` name in `source`, copied in ahead of a save on a
   * thread of its own (#1084): a chunk transaction at a time, so the main
   * thread stays live and the save's copyAssetFrom then moves no bytes.
   * `onProgress` at most ten times a second; `onDone(count)` with how many
   * of the blobs this store now holds. Closing either store stops the copy at
   * its next chunk (the close waits for it), and so does a begin or a
   * copyAssetFrom on this store, deleting the blob it had not finished. A
   * blob no save names is dropped by the next save's begin. False (no
   * callback) when it cannot start. Optional for stub stores.
   */
  precopyBlobsFrom?: (source: BlobStoreHandle, hashes: string[], onProgress: ((done: number, total: number) => void) | null, onDone: (count: number) => void) => boolean
  /**
   * A session staging store's assets deleted on a thread of its own (#1084),
   * each only while it still names `hashes[i]` (a new write under the same
   * id stays): a blob goes when no other asset names it, and refcount is not
   * kept, so never on a document. `onDone(count)` on the main thread.
   * Closing the store stops it at its next asset. Optional for stub stores.
   */
  dropAssetsAsync?: (ids: string[], hashes: string[], onDone: ((count: number) => void) | null) => boolean
  /**
   * The file at `path` into asset `id` on a thread of its own (#1084 P2: a
   * render's output), hashed and written a chunk at a time, never whole in
   * memory and never on the main thread. `onDone(ok)` on the main thread:
   * ok = the asset names the file's bytes. Closing the store stops it at its
   * next chunk, naming nothing. Optional for stub stores.
   */
  stageFileAsync?: (id: string, type: string, path: string, originalPath: string | null, onDone: ((ok: boolean) => void) | null) => boolean
  /** `id` names the bytes `fromId` names: one more row, no bytes moved. False when `fromId` is absent. */
  aliasAsset: (id: string, type: string, fromId: string) => boolean
  deleteAsset: (id: string) => boolean
  listAssets: () => AssetMetaNative[]
  begin: () => boolean
  commit: () => boolean
  /** Begin or commit a save, distinguishing a SQLite lock from other
   *  failures. "not-kept": an old file's first save could not keep a copy of
   *  it first, so nothing was written. Optional for stub stores. */
  saveTransaction?: (phase: "begin" | "commit") => "ok" | "locked" | "not-kept" | "failed"
  rollback: () => boolean
  inTransaction: () => boolean
  /** The file was renamed over or deleted since the open (another
   *  machine's working-copy copy-back): every write is refused. Mac only;
   *  false elsewhere. Optional for stub stores. */
  hasMoved?: () => boolean
  /**
   * Full VACUUM: rewrites the whole file, so slow. For an explicit Compact
   * Document; commits already run incremental_vacuum. Never inside a
   * transaction.
   */
  compact: () => boolean
  getPath: () => string | null
  /** Mutators silently no-op. */
  isReadOnly: () => boolean
  close: () => void
}

export interface BlobStoreAPI {
  /**
   * The file's bytes stay as they are until the first write. That write
   * moves a file of the old layout to this one, and keeps the old file
   * beside it as "<name> (old copy).mage" unless `keepOldFile` is false (a
   * draft). Null for a newer Magerie's file (`fromNewerVersion`).
   * @owns close(); dropping the handle keeps the file open
   */
  open: (path: string, keepOldFile?: boolean) => BlobStoreHandle | null
  /** A .mage a newer Magerie wrote: neither open takes it, and no save may
   *  replace it. Optional for stub stores. */
  fromNewerVersion?: (path: string) => boolean
  /**
   * Immutable: no journal sidecar of any kind, ever (not even the short-lived
   * `-journal`). Mutators fail at the SQLite layer. For libraries we only
   * read (MAL, User Library).
   * @owns close(); dropping the handle keeps the file open
   */
  openReadOnly: (path: string) => BlobStoreHandle | null
  /** @owns close(); dropping the handle keeps the file open */
  create: (path: string) => BlobStoreHandle | null
  /** Tests: every asset read, on every store and thread, waits `ms` first
   *  (a document on a slow share). null or 0 = none. */
  setReadDelayForTests: (ms: number | null) => void
  /** Tests: count what every store runs on the calling thread from now on
   *  (the main thread); true resets the counts. Statements are every SQL
   *  statement a connection starts. `onlyFile`: only connections to a file
   *  of that name (no folder), such as the open document beside an archive
   *  the same code writes. */
  countThreadIoForTests: (on: boolean, onlyFile?: string) => void
  /** Tests: the bytes of one chunk row a store writes, and of one step of
   *  precopyBlobsFrom or stageFileAsync (1 MB); 0 = the default. */
  setPrecopyChunkBytesForTests?: (bytes: number) => void
  /** Tests: what was counted since counting began. */
  /** `written`: times a store told the platform a write reached its file
   *  (BlobStore::SetWrittenObserver): once per write outside a transaction,
   *  once per commit. */
  /** `largestRead`: the most bytes one read held at once (a whole asset, or
   *  one chunk of a streamed copy). */
  countedIoForTests: () => { statements: number; readBytes: number; largestRead: number; writeBytes: number; commits: number; written: number }
}

declare module "./magerie" {
  interface MagerieGlobal {
    blobstore?: BlobStoreAPI
  }
}
