# share/

Client-side half of the **magerie.com/share** publishing space (#566).
Scope, phases, and the reasoning behind the gates: `docs/archive/design/sharing-space-design.md`.

The server half is `api/src/routes/share.ts` + `api/src/lib/publications.ts`.

## Purpose

Turn something the current document has marked for export into a published item
at `magerie.com/s/{id}`. That id is assigned by the api and is stable across
renames and republishes, so the Publish node can hand the link out once.

## Files

| File | Purpose |
|---|---|
| `types.ts` | Shape file. Publication kinds, visibilities, licenses, `PublishSource`, `PublishTarget`. |
| `publishSource.ts` | What this document can publish: the provider bridge (`setPublishSourceProvider`, `listPublishSources`, `subscribePublishSources`, `notifyPublishSourcesChanged`), kind mapping (`kindFromAssetType`, `kindLabel`), select options (`buildSourceOptions`, `NO_SOURCE`), target resolution (`findPublishSource`, `resolvePublishTarget`), `nextAutofillTitle`, and `_resetPublishSourcesForTests`. |
| `client.ts` | The `/v1/share` HTTP client: `uploadBlob` (check + PUT), `createPublication`, `normalizeTags`, and `publish` (cover + bundle + row in one call). Auth token via `setShareAuthToken` / `isShareAuthed`; tests swap the transport with `_setShareHttpForTests` (live network is refused under tests unless `_allowShareLiveNetworkForTests(true)`). |
| `paused.ts` | `SHARE_PAUSED` (on at launch, docs/share-hidden-at-launch.md) and `SHARE_PAUSED_MESSAGE`. While paused, `publish` / `uploadBlob` / `createPublication` fail with `SHARE_PAUSED` before any request, and the Publish node is out of the menus. `_setSharePausedForTests` (via `testing.ts`) pins either state; a suite global restores it. The website and the api carry the same switch; `scripts/check-share-paused.mjs` keeps the three equal. |
| `index.ts` | Re-exports only. Also re-exports `API_TARGET` / `API_BASE` / `isProductionApi` / `apiTargetLabel` from `js/src/api-target.ts` so publish consumers read the backend target from one place. |

The bake itself (cover PNG at `BRUSH_COVER_SIZE`, NodePackage with textures
rewritten to `{ $asset: hash }`) lives in `js/src/app/publishBake.ts`, and the
button handler in `js/src/app/usePublishNode.ts`.

**Test builds.** `js/build.js` defines `__TEST_BUNDLE__` (declared in `magerie.d.ts`): `true` in the test bundle, `false` in the app bundle. `client.ts` is its only reader: under tests, `http()` refuses a non-local share backend unless a test stubs the transport (`_setShareHttpForTests`) or opts in (`_allowShareLiveNetworkForTests(true)`). `publish-bake.test.tsx` pins the flag. (`__TEST_FILTER__` is a different define: the `--filter` title match that the test runner reads, `js/tests/framework/runner.ts`. Nothing in `js/src` reads it.)

## The source list is the document asset registry

The Publish node's `source` select lists the document's **exported** assets, via
a provider the app registers over `buildDocumentAssetRegistry`
([`js/src/library`](../library)).

This is not a new concept. That registry is already export-gated and
subgraph-membrane-aware, its header already calls it *"the same 'what this
document publishes' rule"*, and `LIBRARY_ASSET_TYPES` is already
`["brush", "image", "subgraph"]`, which are the publication kinds. The
`exported` flag is the document's existing "I intend to share this" marker, so
Publish consumes it rather than inventing a second one.

## Why a select, not a wire

The original scope had the item kind derived from the node cone upstream of the
Publish node's `in-image` port. **That cannot work for brushes.**

`brushNode` is a sink: `outputs: []`, taking Shape and Grain images *in*. Its
stroke preview is baked outside the pipeline by `getBrushThumbnail` /
`previewThumbnail`, not produced by `execute()`. A brush can therefore never be
upstream of anything, and no wire can carry one.

The alternatives were:

1. Add an output port to `brushNode` plus a pipeline-produced preview. Touches a
   shipped node and its custom port renderer, and requires the executor to start
   producing an image it does not currently make.
2. Add a `brush` port type carrying a descriptor (as the video domain does).
   Widens the port-type system and still adds an output to `brushNode`.
3. Read the `exported` flag, which already records the intent. **Chosen.**

The node therefore ships with **no ports at all** (decided after the first
look at it): an `in-image` "Cover" input read as "wire what you want to publish
here", because that is what the sibling Image Exporter's `in-image` means. A
cover input returns in P2 for the `graph` kind, where a wired input genuinely
denotes the published cone.

**The user gesture** is the share badge on a node's title pill, which sets
`exported`. The board scanner gates on that flag, so ticking it is what puts an
asset in the dropdown.

## The provider bridge

A node definition is a static module and cannot hold React state, so the app
shell registers a provider and the definition reads it through the select's
`resolveOptions` / `subscribeOptions`. Same shape as
[`nodes/generationStatus.ts`](../nodes/generationStatus.ts), for the same reason.

```ts
// app shell
const unregister = setPublishSourceProvider(() => registry.list().map(toPublishSource))

// node definition
resolveOptions: (current) => buildSourceOptions(listPublishSources(), current)
subscribeOptions: subscribePublishSources
```

## Contract drift

`PUBLICATION_KINDS` and `ENABLED_PUBLICATION_KINDS` in `types.ts` mirror
`PUBLICATION_KINDS` / `ENABLED_KINDS` in `api/src/lib/publications.ts`. They
must move together, or the node offers a source the API rejects. Kinds outside
the enabled set are filtered **out** of the picker rather than offered and
refused: an option that always fails is worse than one that is not there yet.

## Dependencies

- `../library` for the document asset registry (via the app-registered provider; no direct import)
- `./types` shape file
