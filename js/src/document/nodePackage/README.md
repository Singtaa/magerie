# NodePackage

Portable, content-addressed serialization for graph fragments and documents.

## Purpose

`NodePackage` is the canonical wire format for transmitting nodes between contexts:

| Use case | `kind` | What's in the package |
|---|---|---|
| Copy/paste (`node-graph/hooks/useClipboard.ts`) | `"fragment"` | N nodes, internal connections; subgraph interiors ride along as `PackagedSubgraph`. The bytes of every `assets/` ref (Action Bars included) are carried beside the package in memory and land on a paste into another document (`document/assetCarry.ts`, #707) |
| Paste of package JSON from the OS clipboard (`usePasteNodes` -> `usePackageImport`) | `"fragment"` | Same; `{ $asset: hash }` markers are fetched and embedded |
| Publish bundle (`app/publishBake.ts`) | `"fragment"` | One node + its one-hop upstream; assets uploaded to the share bucket |
| MCP duplicate (`mcp/createContext.ts`) | `"fragment"` | Package + immediate import for fresh ids |
| Whole-document package | `"document"` | Whole graph + meta + layout (declared in the type; no in-app producer today) |

The format is JSON-shaped, mirrors the existing `.mage` data model
(`MageGraph`), and uses **content-addressed asset references** instead of
string IDs or file paths. Two users sharing the same texture store one R2 blob (the `api/` asset-storage backend).

## Architecture

```
runtime GraphNode[]
       │
       ▼ packageFromNodes()
   NodePackage  ──── JSON ────►  wire / disk / R2
       │
       ▼ importPackage()
runtime GraphNode[]
```

The translation layer reuses the same instance/managed/subgraph handling rules
as `useClipboard.ts` (the existing copy/paste system already has the correct
semantics for these: we just promote them to a portable format).

## Usage

```typescript
import { packageFromNodes, importPackage } from "../document/nodePackage"

// Serialize a selection
const pkg = packageFromNodes({
    nodes: graph.nodes,
    connections: graph.connections,
    selectedNodeIds: ["node-abc", "node-def"],
})

// Send across the wire (JSON.stringify), then on the receiving side:
const result = importPackage(pkg, { dropPosition: { x: 100, y: 200 } })
// result.nodes: runtime GraphNodes ready to insert
// result.connections: runtime Connections ready to insert
// result.idMap: old ID → new ID, the package's own (top-level) nodes
// result.cloneIdMap: old ID → new ID for every node renamed, inside
//   Subgraphs too: the paste→texture clone's map (#894)
// result.layerIdMaps: old layer ID → new layer ID per node, any depth
// result.frameIds: old Flipbook ID → its frame ids (kept), any depth
```

## Behavior

- **Internal connections only**: connections with one endpoint outside the
  selection are dropped.
- **`managedBy` / `instanceOf`**: retained only when the referent is also in
  the selection. Otherwise dropped (the receiver gets a standalone copy).
- **Subgraph sidecars**: deep-cloned recursively. Linking an instance of a
  subgraph still produces a working copy on the receiver because the source's
  internal graph is captured.
- **Layer IDs**: regenerated on import to prevent collisions when the same
  package is imported multiple times.
- **References to other nodes** (a layer filter, a clip's signal graph or
  filters, a Baker's filter list, an Action Bar group): `remapNodeIdValues`
  walks the whole stored params, keys included, at every depth. A string that
  IS the old id of a node in the package becomes its new id; one naming a node
  outside the package is kept, the rule internal connections follow (#894).
  Whole values only: text that merely contains an id is left alone.
- **Port arrays**: not stored in the package: rebuilt from the registered
  node definition on import. This means port shape changes (e.g., adding a
  new input) work correctly across versions.
- **`paramsVersion`**: stored per-node, migrated on import via the existing
  `migrateParams` system.

## Asset Transport (Phase 1)

The client-side asset helpers (`assets.ts`) provide the upload/fetch layer
for content-addressed blobs:

- **`base64Encode`**: binary to string for JSON-wrapped upload. A thin
  wrapper over native `magerie.crypto.base64Encode` (#606): ~6 ms/MB against
  ~180 ms/MB for the chunked JS encoder it replaced, and 52 s/2 MB for the
  quadratic one before that. Its async twin `base64EncodeAsync` went with its
  last caller, the chat send-time capture (2026-10-13). Accepts `Uint8Array` as well as `ArrayBuffer`, honouring a view's byteOffset.
- **`base64Decode`**: string back to binary, still pure JS, deliberately:
  going native would change the return type to `ArrayBuffer | null`, since the
  binding rejects input it dislikes. Takes PRE-CLEANED input only; whitespace,
  a data-URL prefix or a stray character give wrong bytes with no signal.
  Untrusted input decodes through the binding instead.
  `crypto-base64.test.tsx` pins the known answers, the view seam, the decoder
  contract, and a ceiling on each path.
- **`fetchAsset(hash, cb)`**: GETs the blob (uses local cache, ~64 entry LRU)
- **`clearAssetCache()`**: resets the in-memory cache

The server side (`api/src/routes/assets.ts`) implements four endpoints:

```
POST /v1/assets/check      (auth)   { hashes } → { needsUpload }
PUT  /v1/assets/{hash}     (auth)   upload blob, server verifies hash
GET  /v1/assets/{hash}     (public) blob, edge-cached (immutable)
GET  /v1/assets/{hash}/thumb (public) thumbnail blob
```

Blobs live in R2 at `sha256/{hash}` (and `sha256/{hash}.thumb` for thumbnails).
Metadata lives in D1 table `assets`. Since the URL is the content hash, GET
responses are cached at the edge with `max-age=31536000, immutable`.

## Asset Marker Plumbing (Phase 2)

The package format uses `{ $asset: hash }` markers to reference binary blobs
stored in R2. Phase 2 adds the plumbing to populate and resolve these markers,
without coupling `nodePackage` to any specific node type.

**Outbound (serialization):**

1. Caller knows which params hold asset data (e.g., image node texture refs)
2. Caller uploads each asset (publish uses the share bucket, see
   `app/publishBake.ts`) and receives a hash for each
3. Caller rewrites the relevant `params` fields as `{ $asset: hash }` markers
4. Caller passes an `assetsByHash: Map<string, PackagedAssetRef>` option to
   `packageFromNodes` with the full metadata for each uploaded asset
5. `packageFromNodes` walks the packaged nodes for markers, builds `pkg.assets`
   from the entries that actually appear. Unused entries are dropped.

**Inbound (deserialization):**

1. Caller collects every hash the nodes reference (`walkNodeMarkers`)
2. Caller fetches each missing hash via `fetchAsset(hash, cb)`
3. Caller rewrites `{ $asset: hash }` markers in the imported nodes back to
   their runtime form (e.g., file paths, texture IDs) before inserting into
   the graph
4. `importPackage` itself ignores markers: it just preserves them in params,
   letting the caller handle the asset resolution

This split keeps `nodePackage` pure (no I/O, no node-type knowledge) and makes
the caller responsible for the node-specific extraction and resolution logic.

## Asset markers on import

`usePackageImport` resolves `{ $asset: hash }` markers via `fetchAsset(hash, cb)`:
cache hits return synchronously; misses round-trip to `/v1/assets/<hash>` and
back-fill the 64-entry LRU. The chat client's send-time capture (copy recorded
`pendingCaptures`, send exported, hashed and uploaded them) was removed on
2026-10-13 with the rest of that dead plumbing (HEALTH_REPORT.md item 17).

## Not yet produced

- **Inline base64 assets**: small-asset inlining via `PackagedAssetRef.inline` is
  declared in the type but not yet produced. Currently every asset rides
  through R2, however small.

## Limits

- `MAX_FRAGMENT_NODES = 100`: top-level nodes per package (`packageFromNodes`
  throws above it).

No byte limit bounds an untrusted package (pasted or downloaded) yet; only
the node count is checked.

## Versioning

`version: 1` at the top level. Increment when the format itself changes
(not just per-node migrations). The receiver throws on unsupported versions.

Per-node migrations continue to use the existing `paramsVersion` +
`migrateParams` system: they run automatically inside `importPackage`.

## Files

| File | Purpose |
|---|---|
| `types.ts` | Shape file: all public types and constants |
| `package.ts` | `packageFromNodes` + `importPackage` translation logic; `genericInlineSummary` builds the chat-facing params summary |
| `walk.ts` | Asset marker traversal (`isAssetMarker`, `walkAssetMarkers`, `walkNodeMarkers`, `walkSubgraphMarkers`) |
| `assets.ts` | Asset transport: SHA-256, base64, upload/fetch helpers, 64-entry local LRU |

## Relationship to other formats

- **`.mage`**: local file format (SQLite blobstore, graph as a JSON
  manifest; see `../README.md`). NodePackage is its portable,
  content-addressed cousin.
- **`useClipboard` (in-memory)**: local-process copy/paste. Already builds
  its payload with `packageFromNodes` / `importPackage` from `../../document`.
- **Subgraph sidecar (`node.subgraph`)**: runtime structure. NodePackage
  embeds it via `PackagedSubgraph` (recursive).
