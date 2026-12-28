# Magerie Asset Library (MAL)

A curated, **read-only** set of assets (brushes, images, and subgraphs) that ships bundled with the app. Every install has the same MAL at the same well-known IDs, so a `.mage` file authored on one machine resolves the MAL refs cleanly on every other.

## Why this module exists

A user's brush library used to live inside whichever `.mage` file they happened to be editing. That made "use my charcoal brush across all my docs" a manual copy-paste exercise. MAL is the first half of the answer: a system-provided pool of curated assets. The second half is the User Library (shipped, [`user-library/README.md`](../user-library/README.md)): the same `LibraryRegistry` contract, scoped to `~/.magerie/user-library/`. Both sit behind the polymorphic [`library/`](../library/README.md) access layer; `mal/index.ts` self-registers there at import time (`registerLibraryProviders({ getMal })`).

## File layout

| Path | Purpose |
|------|---------|
| `assets/mal/library.mage` | The source of truth: a real `.mage` we (the devs) maintain |
| `build/Magerie.app/Contents/Resources/assets/mal/library.mage` | CMake-copied runtime location: what the bundled app loads |
| `js/src/mal/types.ts` | `MalAssetMeta`, `MalAssetType`, `MalRegistry`: aliases of `library/`'s `LibraryAssetMeta` / `LibraryAssetType` / `LibraryRegistry` |
| `js/src/mal/loader.ts` | `loadMal()` locates the bundled file (`MAL_SEARCH_PATHS`, `resolveMalPath`), opens it, returns a registry; `resolveMalWritePath` for seeding. A file found outside the app bundle (a checkout's `assets/mal/library.mage`, a test fixture) opens as a copy in this process's cache folder (`processCacheDir("magerie-mal-source")`), so a pull can replace the source while the app runs (#1061); loads of an unchanged source share one copy, deleted when the last of their registries closes (#1158) |
| `js/src/mal/registry.ts` | `buildMalRegistry(handle, sourcePath)`: in-memory index over the opened handle (`extractBlobToTemp`, `getBrushShapePath`, `getBrushGrainPath` route through `library/blobExtraction`) |
| `js/src/mal/seed.ts` | `seedMal` / `seedMalIfMissing`: bootstrap that materializes a fresh empty `library.mage` |
| `js/src/mal/brushes.ts` | `MAL_PRESET_PREFIX` / `MAL_BRUSH_CATEGORY`: MAL's preset naming. The adapter to BrushPreset rows is `brush-library/malPresets.ts` (#926 A3) |
| `js/src/mal/singleton.ts` | `getMalSingleton()` / `getMalSingletonError()`: module-level lazy registry shared by both `MalProvider` and the pipeline wiring |
| `js/src/mal/MalProvider.tsx` | React context that surfaces the singleton to components via `useMalOptional` |

## Editing MAL

The MAL **is** a `.mage` and is the **sole source of truth** for its assets (doc-as-source). There is no code "recipe" that regenerates it. Two ways to edit:

- **In-app (humans):** open `assets/mal/library.mage` in Magerie like any other document (`./run.sh --mal`), add or modify exported brushes / images / subgraphs (tweak params via the node UI), save. The document edits the source itself; the read-only registry a checkout run loads is a copy taken at launch (#1061), so the brush picker of another running app shows the edits from its next launch.
- **Programmatically (scripts / agents):** open it with `openDocumentForEdit`, mutate, `save()`, `close()`. Run inside the app via a one-off fixture populator (`./make-fixture.sh <name>`; see `js/src/fixtures/`). The whole graph goes back through `handle.updateGraph(...)`; for asset bytes use `handle.writeAsset(...)`. Always `git checkout assets/mal/library.mage` first to drop any in-app paint drift before editing.

**Inspect** the built-in brushes (ids + every param) with `./make-fixture.sh verify-mal-brushes`. Because the `.mage` is binary, that dump (not a git diff) is how you review what's inside.

CMake copies the result into the app bundle on the next build. The `.mage` is **checked into the repo** (git is its version control + reproducibility; there is no `.ts` recipe to re-run). End users only see the bundled copy inside `.app/Contents/Resources`.

If `assets/mal/library.mage` is missing (e.g. a fresh clone before the first build, or someone deleted it), the loader test in `js/tests/mal-loader.test.tsx` calls `seedMalIfMissing()` to recreate a minimal seed.

> History: built-in brushes were once defined by a `mal-builtin-brushes.ts` populator (a code recipe that stripped + re-appended them on each run). It was retired 2026-06-06 in favor of doc-as-source: the `.mage` holds the brushes; edits go through the paths above.

## Identity

`AssetRef.kind === "mal"` carries an `id` field that is the GraphNode UUID inside `library.mage`. There is **no separate GUID layer**: the node ID is the GUID. We hand-pick UUIDs once and never change them, because user `.mage` files refer to them verbatim.

## Loading policy

| Asset type | When loaded |
|------------|-------------|
| Brush | Eagerly, at registry build time. BrushPicker can list MAL brushes immediately. |
| Image | Lazily: `registry.extractBlobToTemp(id)` writes the bytes to the temp dir on first access; the resulting path feeds `magerie.gpu.loadImageFromFile`. |
| Subgraph | Lazily, via the wrapper node returned by `getNode(id)`. MAL subgraphs spawn as live instances (`instanceOf: "mal:<sourceId>"`); the executor resolves the interior at runtime via `resolveCrossDocSource` in `app/App.tsx`. See [Live subgraph instances](#live-subgraph-instances). |

This means the cost of MAL at startup is `O(brushes)`, not `O(everything)`.

## Live subgraph instances

**Today a MAL subgraph is cloned, not instanced (#880).** The native scheduler runs a Subgraph instance through its source's child graph, and only a source on the same board has one (the child-graph shadow, #877), so a `mal:` instance would output nothing. `buildSubgraphPayload` therefore clones every source the way it clones a User Library one. The shipped library has no subgraphs yet, so nothing changes for anyone. The design below comes back when #880 gives a cross-document source its own child graph.

MAL subgraphs are meant to be inserted as **live instances**, not deep clones. When the user clicks a subgraph tile in the Omni Assets tab, `addMalAsset.ts::buildSubgraphPayload` builds a wrapper node with `instanceOf: "mal:<sourceId>"`. The interior is **not** cloned into the parent document; it lives in `library.mage` and the parent doc carries only the reference.

At execute time, `resolveCrossDocSource(instanceOf)` (`app/App.tsx`, shared with `pipeline/instanceStateSync.ts`) parses the ref, looks up the MAL registry, and returns the source wrapper node. The subgraph executor then runs the interior nodes as if they were attached locally.

Consequences:

- Saving a doc that uses an MAL subgraph saves only the ref, not the interior. Files stay small, and any update to MAL automatically updates every doc that uses it.
- If a user upgrades and the referenced MAL id no longer exists, `resolveCrossDocSource` (`library/resolveInstanceSource`) returns `null` and the wrapper renders as a placeholder. Same behavior as a missing MAL brush or image. The node says so: its link badge turns into a red, slashed link with a "Source missing" tooltip (`InstanceLinkBadge`, `node-graph/NodeBadges.tsx`, #77), and goes back to a plain link when a library reset brings the source back.

**User Library subgraphs are different.** They always deep-clone on drop via `cloneSubgraphPortable`. The architectural rule is that saved boards may carry `mal:` refs (always resolvable, because MAL ships with the app) but never `userLib:` refs (which break when the file is renamed, shared, or deleted). `scrubUserLibRefs.ts` enforces this on save by clearing any stray `userLib:` `instanceOf` it finds. See [`user-library/README.md`](../user-library/README.md) for the full rationale.

Policy summary:

| Source library | Insertion semantics | Reasoning |
|----------------|---------------------|-----------|
| MAL | Live instance (`instanceOf: "mal:<id>"`); a subgraph is cloned until #880 | Always resolvable on every install; doc shares MAL updates |
| User Library | Deep clone (no `instanceOf`) | Portability; saved docs must not depend on per-machine files |

## Resolver wiring

For legacy `loadImageFromFile` callers that still hold `params.assetRef: string` and need a real disk path. Embedded `assets/<id>` refs are now read straight as bytes via `handle.readAsset` + `gpu.loadImageFromBytes` (see the Image executor and `ImageControl`); this resolver only handles `mal:<id>` and raw external paths now.

```ts
import { resolveAssetRefToPath } from "../assets"
const path = resolveAssetRefToPath(ref, {
    extractMalBlob: mal.registry?.extractBlobToTemp.bind(mal.registry),
})
```

The main app (`app/App.tsx`) wires this into `usePipeline({ resolveAssetPath })` so the Image executor's `gpu.loadImageFromFile(path)` call gets a real disk path when `params.assetRef === "mal:foo"`.

## Singleton vs. provider

`MalProvider` is React-friendly but mounts as a child of `App`, after `App` renders. The pipeline-side asset-path resolver runs at the top of `App()` (before any of its children), so it can't read MAL through the React context. Both code paths therefore share a module-level singleton (`getMalSingleton()`); the provider is a passive wrapper that exposes the same instance to components via `useMalOptional()`.

## Brush surfacing

`getMalBrushPresets(registry)` (brush-library: MAL is one of the picker's sources) walks the registry's eagerly-loaded brush nodes and returns `BrushPreset` rows. The id prefix (`mal:<nodeId>`) and the `category: "Library"` / `isBuiltIn: true` / `source: "builtin"` overrides distinguish MAL presets from in-graph (`node:<nodeId>`) and library (`brushLibrary.state.presets`) presets in the picker.

## Versioning (deferred)

There is no MAL schema-version field yet. If a user upgrades from an older Magerie that referenced an MAL asset that no longer exists in the new install, the resolver returns `null` and the consumer renders a placeholder. A version stamp + per-version migration scaffolding can land later additively without breaking existing files.

## Dependencies

`mal/` depends on `library/` (contract + blob extraction + provider registration), `document/` (DocumentHandle, openDocumentForEdit), `nodes/` (registry lookups), `brush-library/` (BrushPreset), `graph-model/` (GraphNode), and `fs/` (existence probe). No module outside of `mal/` should reach into `assets/mal/library.mage` directly: go through `loadMal()`.
