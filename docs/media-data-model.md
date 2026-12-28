# Media in a Magerie document

A `.mage` file is a SQLite database. The graph names media by reference.
An `assets/<id>` reference looks up data in the document. A `mal:<id>`
reference names a library item. A linked video needs a file on disk.

## What travels with the board

| Node | What the board saves |
|---|---|
| Image | Imported image data or painted layers as PNGs |
| Flipbook | Individual frames |
| Timelapse | A recording manifest and segments |
| Audio Source | The audio file |
| Frames to Video | The baked video |
| Video | The video file, named by `params.assetRef` |
| Video Proxy | A link to the original file in `params.sourcePath` and a source ID in `params.sourceGuid` |

Choose **Copy into Board** to share a video with the board. **Link to File**
creates a Video Proxy. A pasted video file becomes a Video node.

**Optimize** puts a smaller playback copy in the local video cache.
The default height is 540 pixels. The board saves the cache key
(`proxyKey`), so sharing the board leaves that copy behind.
The player can also read an embedded proxy from `proxyRef`.
Optimizing sets the key and clears that reference. Relinking a node clears both.

## Missing video

On open, `scanMissingMedia` checks Video Proxy nodes throughout the graph,
including nested subgraphs. It reports missing sources separately from
those that can still play from optimized media. Only the first group
triggers the missing media prompt.

Choose a folder to relink several sources at once. Magerie matches each
filename against the files directly in that folder. The source ID keeps
clips associated with the same source. It cannot locate a moved file.
You can also use **Relink** on one Video Proxy.

If the original is missing, the player tries the cached or embedded proxy
even when optimized playback is off. Without either, the node returns
a transient empty output. See `js/src/document/missingMedia.ts` and
`js/src/nodes/video/videoProxy/definition.ts`.

## Storage and saving

The SQLite layout version (`PRAGMA user_version`) is separate from the
document schema version in the manifest. Layout 2 has four tables.

| Table | Contents |
|---|---|
| `manifest` | One JSON record with the schema version, metadata, graph and workspace |
| `assets` | Asset ID, type, content hash and optional original path |
| `blobs` | One row per hash with size, MIME type and reference count |
| `blob_chunks` | Data keyed by hash and chunk index, normally 1 MiB per chunk |

Opening a document reads the manifest and asset list. Call `readAsset`
when you need a whole buffer. The native store also supports chunked
reads and streamed copies. Layout 1 keeps data in `blobs.data`.
`BlobLayout.cpp` uses `sqlite3_blob_open` to read it and migrate it to chunks.

Imports normally go into a separate staging store. This keeps unsaved
imports out of the saved board. In `js/src/document/embedAsset.ts`,
`embedFileAsync` and `embedGeneratedFileAsync` let a worker hash and
stage a file in chunks. The synchronous `embedFileToHandle` reads the
whole file into JavaScript. The async path can fall back to that kind
of read if it cannot start the native job. Without staging, `stageAsset`
writes directly to the document store.

`DocumentHandle.save` runs any supplied writes, copies referenced staged
assets into the document and writes the manifest in one transaction.
After commit it drops the copied entries from staging. See
`js/src/document/io.ts` and `src/core/storage/BlobStore.cpp`.

For recovery, `writeLayerFiles` queues texture readback, PNG encoding,
hashing and file writes. If it cannot start a texture job, it can encode
the layer before queuing the file write. `writeRecoveryArchive` assembles
the backup. See `js/src/app/paintPersistence.ts` and
`js/src/app/recoveryArchive.ts`.

## Asset size

A document can hold many gigabytes. The document API checks the size of
each embedded asset before writing it. `MAX_ASSET_BYTES` in
`js/src/document/assetLimits.ts` is 1,000,000,000 bytes (about 954 MiB).
Link larger videos or compress them before embedding.
