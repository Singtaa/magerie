# Document Module

Magerie document format for saving and loading node graph projects.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Core types: MagerieDocument, DocumentMeta, DocumentGraph, AssetReference; `DocumentHandle` and the io results; the session, lifecycle, asset-carry, asset-walk and missing-media shapes |
| `nodeParams.ts` | Typed parameters for each node type (canvas, blur, noise, etc.) |
| `migrations.ts` | Schema versioning and migration system |
| `io.ts` | DocumentHandle API for create/open/save |
| `session.ts` | SessionManager: auto-backup, lock files, crash detection |
| `useSession.ts` | React hook wrapping SessionManager for component integration |
| `archiveFallback.ts` | A crash backup without its archive: every bake or recovery-open failure logged with its reason and counted (`archiveFailures()`); `openRecoveredSource` opens the archive, else the backup JSON (#948) |
| `useDocumentLifecycle.ts` | React hook owning App's document state: name, file path, dirty flag, handle, the recents operations (the list is `settings.recentDocuments`), native-doc sync |
| `draft.ts` | Untitled-document drafts: real `.mage` files in the running instance's session dir (`drafts/`, removed with the session), deleted on document switch; session-less and old-build drafts at the tempDir root are purged after 24h. A draft the session dir refuses goes to the tempDir root (#949). `openRecoveredArchive` copies an autosave archive to a draft and turns its `canvasDataRef` layers into `canvasData` from the crashed instance's `layers/` folder (#778), its `timelapseRef` recordings into `timelapse` from `timelapse/`. `missing`: refs whose files were gone |
| `scrubUserLibRefs.ts` | Save-time guard: clears `userLib:` refs so saved docs depend only on themselves and MAL |
| `formerNodeTypes.ts` | A saved node of a type folded into another (`NodeDefinition.formerTypes`) becomes the survivor, its wires and params mapped, before any other load step: document levels, sidecars, packages |
| `formerPortIds.ts` | A saved wire end naming a renamed port by a former id (`PortDefinition.formerIds`) moves to its id now: document levels, sidecars, packages |
| `growingInputCounts.ts` | Each growing-input count (`capabilities.growingInputs`) set from the saved wires, after the param migration: document levels, sidecars, packages. A board saved before a node's inputs grew opens with every wired input shown |
| `wiredParamMigration.ts` | Wire-aware half of per-node migration (#719): finds wires into params whose meaning a `migrateWiredParams` migration changed and inserts labelled Math converters on them, for document, sidecar and package shapes |
| `subgraphSidecar.ts` | Stored form of a subgraph's internal graph (MageGraph + layout and Action Bar sidecars) |
| `boardView.ts` | `parseBoardView`: reads the saved Main Board view (`workspace.view`: visible-centre world point + zoom) off disk; anything incomplete or non-finite is "no saved view", so the board opens fitted |
| `assetReachability.ts` | Walks the graph for live `assets/<id>` refs - backs `gcOrphanAssets()`; also owns the `canvas-<nodeId>(-layer-<layerId>)?.png` / flipbook asset-id parsers |
| `assetRefWalk.ts` | The one walk for blob refs a node carries (#707): `assets/` and `userLib:` strings in params at any depth, subgraph interiors, each subgraph's Action Bar. `mapNodeAssetRefs` / `mapAssetRefStrings` (visit + rewrite), `collectEmbeddedAssetIds`. Used by reachability, the User Library subgraph clone and cross-document paste |
| `assetCarry.ts` | `carryNodeAssets` reads the bytes of every embedded ref a node set carries, a large one (a video) as a file written on a worker instead; `landCarriedAssets` writes them into another document under fresh ids and rewrites the refs (no-op back in the source), a carried file staged on a worker (`ready`). The clipboard's cross-document paste (#707) |
| `assetLimits.ts` | `MAX_ASSET_BYTES` (= `SQLITE_MAX_LENGTH`), `isAssetTooLarge`, `assetTooLargeMessage`: the single-asset size ceiling, checked before the write |
| `embedAsset.ts` | `embedFileToHandle` / `embedGeneratedFileToHandle` / `embedGeneratedFileAsync` / `embedBufferToHandle`: stage bytes for the document (below); return an `assets/<id>` ref only when they were stored. Renders and bakes use `embedGeneratedFileAsync` (`handle.stageFileAsync`, #1084 P2): a worker hashes and writes the file, and the ref resolves once the handle finds it |
| `assetStaging.ts` | Staging (#1068, #1081): `setAssetStagingDir` (set by `useSession` to the instance's `staging/` folder), `AssetStaging` (one BlobStore file per handle that holds embeds until a save) and `resolveStagedRefs` (recovery) |
| `missingMedia.ts` | Document-level scan for unresolvable video `sourcePath`s + relink helpers (`scanMissingMedia`, `resolveRelinkCandidates`); every level, each entry with its path from the root (#894) |
| `toolMode.ts` | `BRUSH_TOOL_MODES` / `isBrushToolMode`: the one list of tool modes that put a brush in hand |
| `mage-format/` | `MageGraph` shape used by subgraph sidecars, `migrateDocumentNodes` per-node migration run on open (own README) |
| `nodePackage/` | `NodePackage`: portable content-addressed serialization for paste, chat links, subgraph save (own README) |

## Document Format

`.mage` files are **SQLite databases** (schema `user_version = 2`) with four tables:

- `manifest(id=1, json)`: schema version, document meta, graph, workspace as one JSON blob
- `blobs(hash, byte_size, mime, refcount)`: content-addressed blob storage
- `blob_chunks(hash → blobs.hash, idx, data)`: each blob's bytes, in 1 MB rows written once (#1160)
- `assets(id, type, hash → blobs.hash, original_path)`: logical asset records

A file from before #1160 (`user_version = 1`, the bytes in a `blobs.data` column) is migrated when it is opened for writing and read as it is when opened read-only.

Assets are stored by SHA-256 hash. Two assets holding identical bytes share a single blob row. Refcounts GC orphan blobs the moment nothing references them. See `src/core/storage/README.md` for the C++/SQL layer.

## Key Types

```typescript
interface MagerieDocument {
    schemaVersion: SchemaVersion  // CURRENT_SCHEMA_VERSION, "2.8.0"
    meta: DocumentMeta            // name, author, timestamps; picturesStoredOnce (store-once compaction ran)
    graph: DocumentGraph          // nodes and connections
    assets: AssetReference[]      // reconstituted from the assets table on load
    workspace?: DocumentWorkspace // brush slots, Action Bar, the saved view and subgraph path (optional)
}

interface AssetReference {
    id: string               // stable identifier, used as the key for read/write
    type: AssetType          // "canvasData" | "importedImage" | "layerData" | "thumbnail" | "timelapse" | "timelapseSegment" | "canvasDataRef" | "timelapseRef" (autosave archives only, #778)
    hash: string             // SHA-256 hex: identical bytes share a hash
    size: number             // byte size of the blob
    originalPath?: string    // reimport hint: the file a person chose; absent for a file Magerie wrote (a render or bake, a proxy, a pasted image)
}

interface DocumentNode<T extends NodeType> {
    id: string
    type: T
    x: number
    y: number
    label: string
    inputs: Port[]
    outputs: Port[]
    params: NodeParamsMap[T]  // Type-safe params per node type
}
```

## Usage

Both open entry points share one internal core (`openDocumentCore` in `io.ts`): the SQLite store is opened once, the manifest parsed/validated/migrated, and then `openDocument` closes the store while `openDocumentForEdit` hands the same open store to the returned handle - no close + re-open on the edit path (AGR P1.6). `openDocumentReadOnly` is the exception: the immutable open mode needs a different native call, so it still re-opens.

```typescript
import { createDocument, openDocument, openDocumentForEdit } from "./document"

// Create new document
const result = createDocument("/path/to/doc.mage", "My Project")
if (result.ok) {
    const handle = result.value
    handle.updateGraph(graph)
    handle.writeAsset("canvas.png", "canvasData", pngData)  // CAS-backed write
    handle.save()
    handle.close()
}

// Open existing document
const result = openDocument("/path/to/doc.mage")
if (result.ok) {
    const { document, warnings } = result.value
    // Use document.graph, document.meta, etc.
}

// Open for editing
const result = openDocumentForEdit("/path/to/doc.mage")
if (result.ok) {
    const handle = result.value
    handle.updateMeta({ description: "Updated" })
    handle.save()
    handle.close()
}
```

### Asset GC on save

`DocumentHandle.save()` is intentionally a pure persistence step: it does not
delete asset blobs the graph no longer references. Call
`handle.gcOrphanAssets()` *before* `save()` in any flow where the user expects
"removed nodes ⇒ smaller file." The application's save flow wires this up
automatically (see `app/useDocumentSave.ts`; the open/new/save orchestration lives in `app/`, not here, because it value-imports node-graph/pipeline, #316).

### Embeds wait for the next save (#1068, #1081)

Every embed stages: a render's output, a drop, a paste, a video proxy, a
`.mage` dropped as a subgraph (its recordings excepted), nodes pasted from
another document (`landCarriedAssets`), a library clone
(`copyAssetTransfers` in `node-graph`: the Omni add, a library asset dropped
on the board, a User Library brush on the Action Bar), a brush's preview
thumbnail (`useBrushThumbnailCapture`) and the Frame Baker's
frames go through `embedFileToHandle` / `embedGeneratedFileToHandle` /
`embedBufferToHandle` (or straight to `handle.stageAsset`) into a BlobStore
file of the handle's own, in the instance's `staging/` folder beside
`backups/`, `layers/` and `timelapse/`; never into the document.
`hasAsset` / `readAsset` / `locateAsset` look there first, so the asset
shows at once under its `assets/<id>` ref. `save()` copies the staged
assets the saved graph references into the file inside its one transaction
(`copyAssetFrom`, which streams 4 MB at a time) and drops them from staging
after the commit; the rest stay staged while the handle lives (an undo can
bring them back). A direct write or delete of the same id supersedes the
staged copy. `close()` deletes the staging file, so Don't Save and a
document switch leave the file as it was saved. Save As (`copyAssetBlobs`)
copies them all, its GC dropping the rest. Before a person's save into the
open document, `prepareSave(graph)` copies those bytes in on a worker
(`AssetStaging.precopyInto`, the store's `precopyBlobsFrom`, #1084), so the
save's transaction moves no bytes and the board stays live; the title shows
"Saving N%" for a large one. Bytes no save names afterwards are swept by the
next save.

A crash backup's archive names the staged assets its graph references
(`nameStagedIn`: a `stagedRef` row holding the staging file's name)
instead of copying them. A crash never runs `close()`, so the staging file
waits in the crashed instance's folder, which the session keeps while the
crash is offered and removes once it is resolved. `openRecoveredArchive`
copies each named asset into the recovering document's own staging
(`adoptStagedRefs`), so a second crash keeps it too; a staging file that is
gone or damaged leaves the asset missing and counts it in
`RecoveredArchive.missing.assets`. Without a staging folder (no session)
an embed goes into the document at once.

### One save, one transaction (#791)

A save that writes assets into a document that already holds a save (the
person's Save, Save As over an existing file) passes those writes to
`handle.save(writes)`: the asset writes, the GC and the manifest then commit
as ONE SQLite transaction. A kill or a power cut before the commit leaves the
file as the last save left it (SQLite rolls the journal back on the next
open). Asset writes made outside `save(writes)` commit one by one, so a kill
before the manifest leaves the old manifest over the new bytes, without what
the GC already deleted: asset ids are not content addresses, a layer keeps
its id from save to save. A throw from `writes` rolls everything back, and
`handle.onSaveRollback(undo)` registers the undo of a mark that says the
store holds something (a layer's clean stamp, a recording's written
revision), so the next save writes it again.

`gcOrphanAssets()` walks node params recursively for `assets/<id>` refs and
keeps `canvas-<nodeId>.png` paint canvases pinned by node id. Returns the
list of asset ids it deleted. Without this step, deleting an Image node
leaves its bytes inside the BlobStore and `incremental_vacuum` (run after
every commit) has no freelist pages to reclaim: the `.mage` file never
shrinks. (#105)

The save passes `retainedGraphs`, the graphs its undo history can still
restore, and the same walk visits them: a node found there counts as live,
so a deleted node keeps its refs, layers, frames and recording while an undo
can bring it back (#78, #804, #766 P2-8). Nothing else reaches a deleted
node's assets: a document switch clears the history (navigation keeps it,
#823), and a paste carries what it copied under new ids. One walk since #821.

## Schema Versioning

Documents include a `schemaVersion` field for forward compatibility:
- Major version: Breaking changes (field renames, type changes)
- Minor version: Additive changes (new optional fields)
- Patch version: Bug fixes in serialization

The migration system (`migrations.ts`) automatically upgrades older documents.

## Per-Node Migration

Separate from document-level schema versioning, each **node type** can version its own params independently via `paramsVersion` and `migrateParams()` on its `NodeDefinition`. See `js/src/nodes/README.md` for usage.

On load:
1. Saved `paramsVersion` is read (defaults to 1 if missing)
2. If saved < definition's current version, `migrateParams()` runs
3. Migrated params are merged with defaults: `{ ...defaults, ...migratedParams }`
4. First of all: a node saved under a type folded into another (`NodeDefinition.formerTypes`) becomes the survivor, its wire ends on the survivor's port ids and its params mapped at the survivor's current `paramsVersion`, with a load warning (`formerNodeTypes.ts`). Same levels and packages as the next step
5. Before the params: a wire end that names a port by an id it had before a rename (`PortDefinition.formerIds`) moves to its id now, in the form it was saved in (`formerPortIds.ts`). It runs at every level (sidecars too) and in `importPackage`, so an old board and an old package keep their wires
6. If the definition declares `migrateWiredParams()` and a wire drives one of the node's params (an aligned input port, declared or the registry's synthesized `in-param-<key>`), the loader inserts the Math nodes it asks for on that wire (`wiredParamMigration.ts`): a wired param ignores its saved value, so step 2 alone would change how an old board looks (#719). The same step runs for subgraph sidecars (converters get a place in the sidecar's `layout`) and for node packages (`importPackage`, before ids are regenerated)

A node type this build does not register (a document from a newer build, or a removed node) is not migrated and not rebuilt: the runtime bridge (`js/src/node-graph/documentBridge.ts`) carries it verbatim, including its stored `paramsVersion`, ports and size, so a save by a build that lacks the type writes back exactly what it read (#607, #615). The registry is the authority only for types it knows.

## Crash Recovery / Session System

The session system provides auto-backup and crash detection independent of NSDocument.

**How it works:**
1. `SessionManager` creates a lock file when a document is tracked
2. Every `autoSaveInterval` ms (default `DEFAULT_AUTOSAVE_INTERVAL` = 30s; the app reads it from Settings), the current graph state is backed up to this instance's `~/.magerie/session/instances/<id>/backups/` (#734, out of the temp dir since #956; layout in `src/core/session/README.md`)
   - Backups defer while the user is interacting (`shouldDeferBackup`, `BACKUP_QUIET_MS`, `MAX_CONSECUTIVE_BACKUP_DEFERS`) so a stroke never stalls (#311/#488); `createBackupCallback` is the production factory and the integration suite drives it directly
3. On clean close, the instance's dir is removed
4. On next launch, an instance dir whose OS lock can be taken (its process is gone) with a readable session.json is a crash: its backups are offered, and no two instances offer the same one. A window offers one crashed window's work; when more are waiting, `useSession` opens another window for them (#955)

**Integration** (in `app/App.tsx`):
```typescript
const session = useSession({ autoSaveInterval, bakeBackupArchive, getLastInteractionAt, isStrokeInFlight })

// Track the open document (returns the session id); a backup calls buildDocument as it runs
const sessionId = session.trackDocument({ sessionId, buildDocument, name, filePath, isDirty: false, viewport })

// Dirty flag, path and name as they change; nothing builds per edit
session.updateDocument(sessionId, { isDirty: true })

// Crash recovery UI via session.crashInfo
if (session.crashInfo?.crashed) {
    // Offer to restore (app/App.tsx's crash-recovery ConfirmDialog)
}
```

## Unknown Node Types

If a document contains a node type not in the registry (removed plugin, newer file format):
- The node is preserved with its original type, params, and `_unknownType: true`
- Its stored ports and size are kept as read (#615); they are not rebuilt from the registry
- A warning is added to the load result
- Re-saving preserves the unknown node's data (no data loss)
