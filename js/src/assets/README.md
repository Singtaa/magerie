# Assets

Typed references to asset bytes: one name for "where the bytes live", its string form, and the id of a new asset.

## What's here

| File | Purpose |
|------|---------|
| `types.ts` | `AssetRefExtractors` (shape file); re-exports the `AssetRef` union, which graph-model owns |
| (graph-model) | The ref union and its string grammar live in `graph-model/assetRef.ts` (node params store refs, so they are data-model vocabulary, #926 A3); `index.ts` re-exports `refToString`, `parseRef`, `assetIdFromRef` and the rest |
| `refResolution.ts` | `resolveAssetRefToPath`: string-based path resolver for legacy `gpu.loadImageFromFile` callers (MAL + raw external paths) |
| `ids.ts` | `generateAssetId(type, ...)`: mints `${prefix}-${random8}.${ext}` ids (prefix per `AssetType`: `canvas`, `layers`, `import`, `timelapse`, `thumb`). `document/` re-exports it for back-compat |

## Ref kinds

| kind | carries | availability |
|------|---------|--------------|
| `embedded` | `id` in the current document | always (by definition of "this doc") |
| `external` | absolute filesystem `path` | machine-local, fragile |
| `mal` | well-known `id` in the Magerie Asset Library | always (ships with the app) |
| `userLib` | `libId` + `id` inside a user library file | this machine only |
| `proxy` | `path` + stable `guid` | this machine only: points at a big external file |

## Serialization format

URI-ish, readable, round-trip stable:

```
embedded:<id>
external:<absolute-path>
mal:<id>
userLib:<libId>|<id>
proxy:<path>|<guid>
```

`|` separates structured fields because it's very unlikely to appear in IDs or filesystem paths. If that collides later we can escape: keeping the format plaintext-readable is worth more than bullet-proofing against a hypothetical collision today.

## Migration policy

**Existing `assetRef: string` sites** (`ImageParams.assetRef` in `node-types/types/paramsIO.ts`, `BrushDefinition.shapeAssetPath`) stay string-typed. Their migrations are separate milestones so they can be scoped, tested, and shipped without blocking other work. When we do migrate them, the params-version migration paths (`migrateParams` on each node definition) are the enforcement points.

## Reading a ref

An embedded ref is read with `DocumentHandle.readAsset`; `library/access.ts` walks every registry (MAL and the loaded user libraries) for a library ref. Video media is the video domain's (descriptor ports and GUID relink).

## What this module does NOT do

- Does not migrate or wrap existing `ImageParams.assetRef` / `BrushDefinition.shapeAssetPath`. Those stay string-typed until their own milestones.
