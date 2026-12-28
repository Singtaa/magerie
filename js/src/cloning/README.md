# Cloning

Pure structural clone helpers for moving graph subtrees between documents (or duplicating within one).

## What lives here

- `cloneBrushWithDeps` materializes a brush node plus the upstream Image nodes wired into its `in-shape` / `in-grain` ports, plus the connections between them. The **Brush node itself is always cloned** (a fresh, local, editable, rewireable copy with no `instanceOf`; its previewThumbnail bytes are copied in). What varies is how the Image deps are materialized:
  - **Clone deps** (default): a self-contained deep copy. The Image deps embed copied bytes; `BrushCloneResult.assetTransfers` lists the blobs the caller copies between blobstores. Used for User Library / in-doc drops (saved docs must not depend on a per-machine library file).
  - **Instance deps** (`options.instanceRef` set): the Image deps keep `instanceOf` back-refs into the source library and point their texture refs at the library blobs (`mal:<id>`), so they stay out of `assetTransfers`. Used for MAL brush drops so docs stay small and inherit MAL texture updates (MAL ships on every install, so the refs always resolve). Only the brush's previewThumbnail can appear in `assetTransfers` for a MAL drop. The clone-vs-instance-deps policy lives in `node-graph/addMalAsset.ts`; this helper just honors the flag.
  - Every clone's port ids come out prefixed (`<newId>-<portKey>`), even from a bare source port, because the dependency wires are written prefixed.

- `cloneSubgraphPortable` (`cloneSubgraph.ts`) is the User Library subgraph clone: deep-copies the wrapper's `subgraph` sidecar, regenerates every interior node / port / connection id, and rewrites every asset ref the interior carries (params at any depth, nested sidecars and each level's Action Bar, through `document`'s `mapNodeAssetRefs`, #707) and `instanceOf` so the result is self-contained. `assets: "keep"` is the in-document copy (Make Unique on a clip's signal graph): refs already resolve and are kept, nothing is queued. Rule: a saved `.mage` must not depend on anything except `mal:` refs, so `userLib:` refs become `assets/<freshId>` plus an `assetTransfers` entry and `userLib:` `instanceOf` is dropped; `mal:` passes through verbatim. Options / result types: `SubgraphPortableCloneOptions`, `SubgraphPortableCloneResult`, `CloneNodeCreationOptions`, `SubgraphSidecar`.
- `processPortableAssetRef` (`portable.ts`) is the single source of truth for "what does an asset ref become when cloned into a self-contained document" (`assets/<id>` and `userLib:<libId>|<id>` -> fresh `assets/` id + transfer with `sourceLibId`; `mal:` / external pass through). Both clone helpers route through it.
- `deepClone.ts` - `deepCloneJson`: JSON-safe deep clone for the params and sidecars both helpers copy.
- `ids.ts` - `replacePortNodeIdPrefix` / `remapPortIdViaMap`: port ids are `<nodeId>-<portKey>`, so regenerating a node id must rewrite its port ids; the format invariant lives here only.

## Why it's its own module

The clone helpers are pure (no GPU, no React, no DocumentHandle). They produce new graph data and a side-channel `assetTransfers` list; the caller does the actual byte copy. This keeps the helpers cheap to unit-test and reusable across the Omni Assets grid, in-doc duplication, package import, and future "Add to Library" flows.

Originally lived under `js/src/brush/cloneBrush.ts`, but it has nothing to do with the brush dynamics layer; moved here so the dependency direction is unambiguous.
