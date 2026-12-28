# Storage Module

SQLite-backed single-file storage for `.mage` documents.

## Files

| File          | Purpose                                                          |
|---------------|------------------------------------------------------------------|
| `sqlite3.{c,h}`, `sqlite3ext.h` | Vendored SQLite 3.53.0 amalgamation (public domain) |
| `Sha256.{h,cpp}`                | Minimal SHA-256 used for content-addressed blobs    |
| `BlobStore.{h,cpp}`             | Document store API used from C++ and JS             |
| `BlobLayout.{h,cpp}`            | The file layout: tables, `user_version`, the layout 1 to 2 migration, chunk rows (#1160) |
| `OldCopy.{h,cpp}`               | The copy kept of an old file its first save rewrites (#1516) |
| `SqliteStatements.h`            | Statement helpers the two share (`ExecSQL`, `StepWrite`, ...) |
| `DocumentOwner.{h,cpp}`         | The owner file beside an open document (who has it open) |
| `WorkingCopy.{h,cpp}`           | A local working copy of a document on a network share |
| `SqliteFile.h`                  | `OpenSqliteFile`: every SQLite open of a file path; long Windows paths in the `\\?\` form (#949) |

## Writes between saves (`SetWrittenObserver`)

The open `.mage` is written between saves as well as at them: a Render's
video, a dropped picture's bytes, a timelapse, all through `BlobStore`. A
store tells one process-wide observer when a write has reached its file: after
each write made outside a transaction, after each `Commit`, after a
`Compact`; never for a read, a rollback or a refused write (SQLite's commit
hook marks it, the mutator tells as it returns). macOS's `MagerieDocument`
sets it and moves the matching document's known modification date: NSDocument
otherwise finds the file newer than its last read or save, and File > Save
puts up "changed by another application" and writes nothing (
`scripts/golden-path.mjs` step 8c, `js/tests/blobstore-tells-written.test.tsx`).
Windows has no such check and sets none.

## The owner file (`DocumentOwner`)

SQLite's locks do not hold between two machines over SMB, and the same
`.mage` open on both can be corrupted.
An exclusive create does hold there, so the window that opens a document
creates `.~<name>.owner` beside it: the machine as its OS names it, the pid,
the window, the time it opened. A second opener is refused the create and
reads who has it; the app asks before opening (`js/src/app/useDocumentOwner.ts`).

- **Heartbeat** every 60 s, on a worker: the bytes are rewritten, so a share's
  server stamps the modified time with its own clock (setting the time stores
  the writer's). A beat that finds another window's record there tells this
  window once and stops.
- **Stale**, taken over without asking: on this machine, a pid that is not
  running; from another machine, a file the server last stamped over 10 min
  ago.
- **A name another machine deleted:** Windows' SMB client keeps it for 9-14 s
  after the Mac deletes a file on its own disk, so a refused create asks the
  server past that cache (`WindowsFileSystem::CreateExclusive`) before it
  reads as held. A refused create whose file cannot be read is retried for up
  to 10 s before it reads as held by someone unknown.
- **Release** deletes it only while it is still ours: at a document switch on
  a worker, at quit on the main thread after the task queue's workers join.
- **No owner file at all** (a read-only folder): the open goes ahead, and the
  claim says why.

Bindings: `magerie.document.claimOwner` / `releaseOwner` / `onOwnerLost`
(`js/src/magerie-platform.d.ts`).

## Schema (user_version = 2)

```sql
CREATE TABLE manifest (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    json TEXT    NOT NULL
);

CREATE TABLE blobs (
    hash      TEXT    PRIMARY KEY,        -- SHA-256 hex of the bytes
    byte_size INTEGER NOT NULL,
    mime      TEXT,
    refcount  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE blob_chunks (
    hash TEXT    NOT NULL REFERENCES blobs(hash) ON DELETE CASCADE,
    idx  INTEGER NOT NULL,                -- 0, 1, 2 ...: the bytes in order
    data BLOB    NOT NULL,
    PRIMARY KEY (hash, idx)
);

CREATE TABLE assets (
    id            TEXT PRIMARY KEY,        -- e.g. "canvas-abc-layer-xyz.png"
    type          TEXT NOT NULL,           -- "canvasData" | "importedImage" | ...
    hash          TEXT NOT NULL REFERENCES blobs(hash),
    original_path TEXT
);
CREATE INDEX idx_assets_type ON assets(type);
CREATE INDEX idx_assets_hash ON assets(hash);
```

### Chunk rows (#1160)

A blob's bytes are its `blob_chunks` rows, 1 MB each but the last
(`SetPrecopyChunkBytesForTests`), each a fresh insert. A fresh insert's
pages are new, so the rollback journal copies nothing, and the bytes reach
the disk once. Layout 1 kept them in one `blobs.data` value written in
place: a zero-filled row, then each chunk written into it a transaction at a
time, so the journal copied every page first and the bytes were written about
three times (3.05x physically, measured 9 Nov; a drop to a saved file was
4.6x). A blob row now holds no bytes, so updating its `refcount` is cheap
too. Deleting a blob row deletes its chunks (`foreign_keys` is on).

`js/tests/blobstore-written-once.test.tsx` holds it, with #1158's
process write counter. macOS counts SQLite's 4 KB page writes about 1.26x
over even when the bytes are written once, so its budget is 1.4x.

**Opening never changes the file (#1516).** `Open` and `OpenReadOnly` read
layout 1 as it is. A writable store's first write (`PrepareWrite`: a save's
`Begin`, a precopy, any mutator outside a transaction) settles what the open
left alone:

1. A file in WAL mode goes to the rollback journal (below).
2. A layout-1 file is copied beside itself as `<name> (old copy).mage`
   (`OldCopy.h`; a taken name gives `(old copy 2)`, a very long one is cut),
   since Magerie up to 0.1.34 can't read layout 2. A read held open keeps
   another connection's save out of the file meanwhile, and one with the file
   open, even only reading, is `Locked` before any copy. Once per file: after it, the file is layout 2.
   No copy for a draft (`Open`'s `keepOldFile` false). A working copy's
   copy-back keeps it instead, beside the document on the share. A copy that
   fails (a full disk) stops the save: `TransactionResult::NotKept`.
3. `MigrateToChunks`, in one transaction: the bytes move into chunk rows a
   megabyte at a time, the old table goes, and an incremental vacuum returns
   its pages (0.44 s for a 77 MB board, 1.1 s for 194 MB). A failure leaves
   the file as it was, and the write fails.

A later layout opens in neither way: `FromNewerVersion` names it, so the app
says "made by a newer Magerie", and `createDocument` and a copy-back's target
refuse to replace it. Tests: `js/tests/blobstore-migrate-v1.test.tsx`, on the
files in `js/tests/fixtures/blobstore-v1/`; through the app,
`paint-save-old-board.test.tsx` and `working-copy-document.test.tsx`.

## Content-addressed storage

Blobs are stored by SHA-256 hash. Two assets holding identical bytes share a
single blob row. Refcounts are maintained on every `WriteAsset` / `DeleteAsset`:

- Writing an asset whose hash already exists just bumps the existing blob's
  refcount: no duplicate bytes written.
- Writing an asset that replaces an existing reference decrements the old
  blob's refcount and GCs it if it hits zero.
- Deleting an asset decrements and GCs in the same way.

This lets copy-paste of canvases, undo history sharing, and identical thumbnails
cost ~0 extra storage without a separate dedup pass.

`CopyAssetFrom(source, id)` (JS `store.copyAssetFrom(source, id)`) copies one
asset from another open store under the same id, reusing the source's hash, so
the bytes never cross into JS. Save As carries a document's assets into the new
file this way, inside its save transaction, one asset at a time (#821).

`Precopy(dest, source, hashes)` (JS `store.precopyBlobsFrom`) copies blobs in
ahead of a save, on a thread of its own (#1084), so the save's `CopyAssetFrom`
finds each blob and only points a row at it. Each chunk is a read of the
source under the source connection's lock, then one transaction on the
destination's own connection under its lock (SQLite is built serialized): a
call on either store waits at most its own half of a chunk (a source call
never waits the destination's sync), and no transaction stays open between
chunks. Closing either store, or a
`Begin` / `CopyAssetFrom` / `AliasBlob` on the destination, stops the job at
its next chunk and waits for it; a stopped job deletes the blob it had not
finished, so no copy finds half a blob by its hash. `Begin` drops every blob no
asset names (a crash mid-copy, a save that never came) but the ones this
handle's precopies finished. A precopied blob is inserted with `refcount` 1, paid ahead for the
save's first pointer, which then updates nothing (a rollback gives it back).
That came from layout 1, where `refcount` sat after the bytes and an
`UPDATE` rewrote the whole blob; a layout-2 row holds no bytes (#1103). The connection's mutex is not fair, so every public call
raises a waiting count (`ConnectionTurn`), and a precopy hands the connections
over between chunks while it is up: a call waits at most one chunk. While a
precopy runs, `DocumentHandle.hasAsset` answers from its asset list.

`StageFile(store, id, type, path, originalPath)` (JS `store.stageFileAsync`)
writes a file into an asset on a thread of its own (#1084 P2: a render's
output into the session's staging store, never whole in memory and never
on the main thread). It hashes the file a chunk at a time holding no lock,
then writes the blob's row (`refcount` 1, the reference the asset row
takes) and the file a chunk row a transaction, handed over between chunks
like a precopy, and the asset row last: a stage cut off (a close stops it at
its next chunk) names nothing and deletes its half blob. Bytes the store
holds already take one more reference and the row.

`AliasAsset(id, type, fromId)` (JS `store.aliasAsset`, `DocumentHandle.aliasAsset`)
points asset `id` at the blob `fromId` already names: one more row and one more
ref on the same bytes, nothing hashed or copied. An Image layer that still shows
the picture it was imported from is saved this way, so a dropped picture is
stored once, not once as the import and again as a re-encoded layer.
`AliasBlob(id, type, hash)` does the same by the blob's SHA-256: a timelapse
segment whose bytes are a picture the document already holds is saved this way
(docs/archive/design/timelapse-segments-design.md).

## Transactions

`Begin()` / `Commit()` wrap a save boundary. A typical save from JS looks like:

```js
store.begin()
store.writeAsset("canvas-abc.png", "canvasData", pngBuffer)
store.writeAsset("canvas-def.png", "canvasData", pngBuffer2)
store.writeManifest(JSON.stringify(doc))
store.commit()
```

If any step fails, `rollback()` leaves the file bytes unchanged. No temp-file
dance; atomicity comes from SQLite's rollback journal.

## Connection pragmas

Set on every `Open()` / `Create()`, `journal_mode` at the first write:

- `journal_mode = DELETE`. Rollback journal. A short-lived `<file>-journal`
  appears only while a transaction is open and is unlinked on commit/rollback.
  No persistent `-wal` / `-shm` sidecars next to the user's `.mage` (we don't
  need WAL's reader/writer concurrency for a single-user document).
- `synchronous = NORMAL`. Adequate durability for our save pattern.
- `foreign_keys = ON`. Enforces `assets.hash -> blobs.hash`.
- `temp_store = MEMORY`. Avoid scratch-file creation.

`journal_mode` is persisted in the database file header, so it waits for the
store's first write (`PrepareWrite`): a legacy WAL-mode `.mage` then goes
through a one-shot migration, where SQLite checkpoints the WAL into the main
DB, flips the header to DELETE, and unlinks the `-wal` and `-shm` files. The
destructor of a store that wrote re-runs the checkpoint + mode-switch as a
belt-and-suspenders pass, so even a file whose migration was blocked (another
reader held a lock) gets cleaned up before the handle goes away.

`OpenReadOnly()` skips these pragmas entirely. The URI flag
`?immutable=1` plus `SQLITE_OPEN_READONLY` is enough to suppress all
journaling for the lifetime of that handle.

The path is percent-escaped for the URI (`%`, `?`, `#`), or a document
named with one would not open. `immutable` also means the handle takes no
locks: a write through another connection to the same file (a save, an
incremental vacuum moving pages) can tear what it reads. A reader that must
not land torn bytes checks them: the background timelapse segment copy
(#766 P2-5) hashes every segment it reads.

## Reclaiming space (auto-vacuum)

`Create()` sets `PRAGMA auto_vacuum = INCREMENTAL` *before* the schema is
created: the only window when the mode can be set, since auto-vacuum is a
file-level pragma persisted in the database header. Every `Commit()` then
runs `PRAGMA incremental_vacuum`, which returns freelist pages produced by
`DeleteAsset` (or hash-replacing `WriteAsset`) to the OS. Without this, dead
pages would accumulate inside the file forever.

> Auto-vacuum only reclaims pages that `DeleteAsset` has freed: it can't
> see "this asset isn't referenced by anything anymore." That orphan-asset
> sweep lives one layer up at `DocumentHandle.gcOrphanAssets()`, which the
> application's save flow runs before commit. Without it, deleting an
> Image node leaves the underlying image bytes in the BlobStore and
> auto-vacuum has nothing to reclaim.

`Compact()` is the heavy reclaim path: a full `VACUUM` that rewrites the
entire file. Bound as `store.compact()`; there is no in-app "Compact
Document" action yet, and the only caller is `js/src/fixtures/slim-mal.ts`. New `.mage` files
don't normally need it; the per-commit `incremental_vacuum` keeps them
tight.

`Compact()` rejects calls inside an open transaction and resets every cached
prepared statement before VACUUM (SQLite refuses VACUUM with statements
mid-iteration).

## The working copy (`WorkingCopy`)

Two writers over SMB tore a `.mage` while Magerie reported success, and
SQLite's locks cannot stop that there. A document on a network volume
(`IFileSystem::VolumeOf`, `fs/Volume.h`) is copied at open into
`<AppData::Dir>/working/<id>/`, and SQLite only ever opens that copy, the
store path. The share file, the document path, is only replaced whole: a
save commits locally, then the copy-back snapshots the working copy under a
read transaction, writes it beside the document as `.~<name>.upload-<id>`,
flushes it to the server, checks the document is still the file this window
last saw (SQLite's change counter, size and modified time), and renames it
over. A document that changed meanwhile is a conflict: the working copy keeps
the work and the person chooses. Design: `docs/working-copy-design.md`.

- **Two worker threads per registry:** opens (each decides there whether
  the document wants a working copy, since statfs on a share that stopped
  answering can block), and copy-backs and closes in order, one in flight
  per document and one more queued (a newer request takes the queued one's
  place). An open never waits behind another document's upload.
- **A save waits out a snapshot:** a working copy's store has a 10 s busy
  timeout (`BlobStore::SetBusyTimeout`, set by `magerie.blobstore.open`).
- **Close** deletes the folder once the share holds the working copy's last
  commit, copying back first if it does not; a copy-back that does not land
  keeps it, for the caller to ask about. `source.json` in each folder names
  the document and what the share holds, for recovery after a crash.
- **Quit** stops the workers before the owner files go: a copy-back under
  way finishes its rename or stops at its next block (the share keeps what
  it had), so none lands after another machine could claim the document.
  Once the stores close with the JS, each folder whose last commit the share
  holds is deleted (`ForgetAll`); the rest stay for recovery. A JS reload
  does the same.

Bindings: `magerie.document.workingCopy` (`js/src/magerie-platform.d.ts`).
