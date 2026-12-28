# User Library

A **folder** of `.mage` files that the user curates as a personal asset library, persisting curated brushes / images / subgraphs across documents: the user-owned counterpart to [MAL](../mal/README.md). Tracking issue: #75.

## File location

| OS | Path |
|----|------|
| macOS / Linux | `~/.magerie/user-library/` |
| Windows | `<homeDir>\.magerie\user-library\` (typically `%USERPROFILE%`) |

A dev launch (a dev build not staged for real use, `src/core/runtime/AppDataDir.h`) uses `.magerie-dev` in place of `.magerie`, so it never loads or edits the real library. A --test process gets its own, `<tempDir>/user-library` (#984). `resolveUserLibraryDir` reads `magerie.fs.userLibraryDir`; `isUserLibraryPath` (rule in `library/paths.ts`) accepts that folder and either data folder.

Every top-level `.mage` directly inside that folder is loaded as its own library on app boot. The folder is *not* auto-created: if it doesn't exist, the app simply finds no User Library content and uses MAL only. Curation is by file management:

- **Add** a library: drop a `.mage` into the folder (or "Save As" into it from any open document).
- **Rename** a library: rename the file. The new filename stem becomes the new `libId`.
- **Edit** a library: open the file as a regular document and save.
- **Remove** a library: delete the file.

Subdirectories are ignored in v1.

## File layout

| Path | Purpose |
|------|---------|
| `js/src/user-library/index.ts` | Entry point. Re-exports, plus ONE side effect: `registerLibraryProviders(...)` from `library/` so the polymorphic access layer can see user libraries without importing this module (#316 keeps `library/` below `user-library/` in the DAG). Importing `user-library` anywhere is what performs that registration |
| `js/src/user-library/types.ts` | `UserLibraryRegistry` (extends `LibraryRegistry` with `libId`), `UserLibraryAssetType`, `USER_LIBRARY_FILE_EXT` |
| `js/src/user-library/paths.ts` | `resolveUserLibraryDir`, `isUserLibraryPath`, `deriveLibIdFromPath` |
| `js/src/user-library/loader.ts` | `loadUserLibraries(options?)`: scans the folder, returns one `LoadUserLibrariesResult` (success or failure) per readable `.mage` |
| `js/src/user-library/registry.ts` | `buildUserLibraryRegistry`: in-memory read-only index over an opened User Library `.mage` (same shape as MAL) |
| `js/src/user-library/singleton.ts` | Module-level cache shared by provider + pipeline wiring: `getUserLibrarySingletons`, `getUserLibrarySingletonByLibId`, `getUserLibrarySingletonError`, `getUserLibrarySingletonsVersion` + `subscribeToUserLibrarySingletons` (change notification), `resetUserLibrarySingletons`, `setUserLibraryDirOverride` (tests), `getUserLibraryDir` (the folder it reads: the override, else the app's), `setUserLibrarySkipPath` (the edited-file exclusion below) |
| `js/src/user-library/UserLibraryProvider.tsx` | React context (`UserLibraryContextValue`) exposing the array via `useUserLibrary` / `useUserLibraryOptional` |

## Identity

`AssetRef.kind === "userLib"` carries `libId` + `id`. The `libId` is the source filename without the `.mage` extension (e.g. `~/.magerie/user-library/oil-paints.mage` → `libId = "oil-paints"`). `id` is the GraphNode UUID inside that file.

When the user renames a file, refs in other documents that pointed at the old `libId` stop resolving. That's the same trade-off MAL has when an asset id is removed: the resolver returns null and the consumer renders a placeholder.

## Loading policy

| Asset type | When loaded |
|------------|-------------|
| Brush | Eagerly, at registry build time. The Omni Library tab can list every library brush immediately. Library brushes are NOT auto-included in the paint brush picker (that lists only MAL + the document's own exported brushes); dragging one in from the Library tab makes it an in-doc brush node, a clone with its export badge off (`cloneBrushWithDeps`); turning the badge on puts it in the picker. |
| Image | Lazily: `registry.extractBlobToTemp(id)` writes the bytes to temp on first access; the resulting path feeds `magerie.gpu.loadImageFromFile`. |
| Subgraph | Lazily: `registry.getNode(id)` returns the wrapper node; instances clone its interior into the parent doc when spawned. |

Per-library cost at startup is `O(brushes_in_that_file)`, summed across files. Files that fail to open are skipped (the loader lists them in its result's `skipped`).

## Resolver wiring

User Library plugs into the same two surfaces MAL does:

- **Polymorphic library access**: `resolveLibraryRef({kind:"userLib", libId, id})` (`js/src/library/access.ts`) looks up the registry whose `libId` matches.
- **String-based pipeline path**: `resolveAssetRefToPath` accepts an `extractUserLibBlob(libId, id)` extractor alongside `extractMalBlob`. The main app wires both into `usePipeline({ resolveAssetPath })`.

## Editing a library file

If the user opens one of the User Library `.mage` files directly (Finder / Open Recent), `UserLibraryProvider` notices via `isUserLibraryPath(initialPath)` and tells the loader to *skip just that file*. Other libraries in the same folder still load through the singleton: the user can keep using their other curated sets while editing one of them. The live `DocumentHandle` on the edited file remains the source of truth; saving and re-launching picks up the changes.

## Dependencies

`user-library/` depends on `document/` (DocumentHandle, `openDocumentReadOnly`), `nodes/` (`getNodeRegistry()` passed to the open), `graph-model/` (GraphNode, Connection), `library/` (`LibraryRegistry`, `LibraryAssetType`, `registerLibraryProviders`), and `fs/` (`hasNativeFS`; the reads go through `magerie.fs`). No module outside `user-library/` should reach into the per-user folder directly: go through `loadUserLibraries()` or `getUserLibrarySingletons()`.

## Out of scope (v1)

- Cross-machine sync (cloud / Dropbox / iCloud): local folder only.
- Library versioning / history.
- Subdirectories inside the User Library folder.
- "Add to Library" right-click in the node graph (deferred: curation is file-level for now).
- Sharing / marketplace surface.
