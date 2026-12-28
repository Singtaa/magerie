# Library

Polymorphic surface for curated asset collections that live outside any single document but are referenced by many. Two concrete implementations ship today: **MAL** (Magerie Asset Library, bundled read-only, see [`../mal/README.md`](../mal/README.md)) and **User Library** (per-user `.mage` files in `~/.magerie/user-library/`, see [`../user-library/README.md`](../user-library/README.md)). A third, `buildDocumentAssetRegistry`, wraps the live working document's exported assets. Origin: #75 (closed).

## What lives here

- `types.ts`: shape file. Every library implements `LibraryRegistry` so callers (resolvers, cross-doc instancing) don't know which library they hold.
- `access.ts` - polymorphic accessors: `resolveLibraryRef(ref)` picks the library that owns a `mal:` / `userLib:` `AssetRef`, `resolveInstanceSource(instanceOf)` resolves a cross-doc `instanceOf` to its source node (null when the library no longer holds it, #77), and `notifyLibrariesChanged()` / `subscribeToLibraries(listener)` tell consumers that a library reset may have changed what resolves (the MAL and User Library resets fire it; the node link badge listens). Providers self-register at import time via `registerLibraryProviders(partial)` (`mal/index.ts`, `user-library/index.ts`); this module never value-imports them, which keeps `library/` below both in the import DAG (#316).
- `paths.ts` - central registry of on-disk locations (`LIBRARY_PATH_PATTERNS`, `detectLibraryFromPath`; the `LibraryKind` union is in `types.ts`).
- `blobExtraction.ts` - shared registry plumbing: `extractBlobToTemp` (disk-write + cache for lazy image / shape / grain bytes) and the brush -> in-shape -> Image graph walks (`findBrushShapeBlobId`, `findBrushGrainBlobId`, `findBrushInputBlobId`). MAL and User Library registries both route through these.
- `documentRegistry.ts` - `buildDocumentAssetRegistry(board, handle)`: a `LibraryRegistry` over the live working document's exported assets (Omni "Library" tab, brush picker). Mirrors mutable editor state, so callers rebuild it when the asset surface changes; `close()` is a no-op.

## Adding a library

1. Implement `LibraryRegistry` (read-only) or `LibraryRegistry` + writable extensions.
2. Add a `LibraryKind` value (`types.ts`) and a `LibraryPathPattern` entry to `LIBRARY_PATH_PATTERNS` (`paths.ts`).
3. Add a getter to `LibraryProviders` (`types.ts`; today `getMal`, `getUserLibraryByLibId`) and consult it in `resolveLibraryRef()`; the slots are fixed, not an open list.
4. Call `registerLibraryProviders({...})` from your module's `index.ts` at import time. Do not import your module from `access.ts`.

The library kind is a small string union; adding to it forces the path detection table to stay in sync.

## What does NOT live here

- The MAL **provider** (open/close lifecycle, file detection, document-handle ownership) lives in `js/src/mal/`. This module only exposes the cross-library contract.
- User-document writes: that's `document/`, not a library.

## Contracts

- `LibraryAssetType`: `"brush" | "image" | "subgraph"`. Libraries are publishing surfaces; non-asset node types stay in user documents.
- `LibraryAssetMeta`: cheap to enumerate at startup; full nodes load lazily through `getNode()`.
- Eager loads only `getAllBrushes()` (the brush picker mounts the full set immediately). Everything else is lazy.

See `types.ts` for the full interface and the rationale behind each method.
