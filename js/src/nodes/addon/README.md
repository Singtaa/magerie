# js/src/nodes/addon/

Nodes contributed by **addons** (on-device AI), not statically registered like
built-in nodes. See `docs/archive/design/addon-nodes-design.md`, #359, and #361.

This is the ONLY AI in the product: three on-device models (`js/src/inference`:
CoreML `.mlpackage` on Mac, ONNX Runtime + DirectML `.onnx` on Windows via
`modelFileWindows`), downloaded from the signed R2 registry. No hosted model is
called, no provider keys exist; the cloud-AI nodes were removed in 2026-08 and
must not return.

`makeAddonModelNode(config)` builds a generic image -> image `NodeDefinition`
backed by an on-device model. Ports: `in-image`, `in-mask`
(inpaint only) and `out-image`; until port review B8 they were `in`, `mask` and
`out`, kept in `formerIds` so older boards load with their wires and bakes:

```ts
const node = makeAddonModelNode({ addonId: "esrgan-upscale", op: "upscale",
    displayName: "Upscale (Real-ESRGAN)", modelPath })
nodeRegistry.register(node) // dynamic; type is `addon:<addonId>`
```

- The addon ships **data** (a model + declarative spec), never executable code.
  This module holds the built-in generic executors keyed by `op`: `upscale`,
  `background-removal`, and `inpaint`.
- **Explicit-Run gate**: the node carries a Run button (`statusParam:
  "genStatus"`, so the generic press handler + busy/Cancel button state apply)
  and the executor runs the model ONLY when the press armed `pendingGenerate`.
  Idle executes are a free input pass-through, so wiring an image and upstream
  edits stay instant; model-missing errors also only surface on a press.
- On Run, the executor reads the input texture, runs the op
  (`js/src/inference/ops`), emits the result, and caches the raw RGBA bytes in
  instance state tagged with the input identity (raw, not PNG - a PNG
  round-trip color-shifts). Same-identity re-executes re-emit the cache; a
  changed input reverts to pass-through (never a stale result) until the next
  press.

The node `type` is `addon:<addonId>` - outside the static `NodeType` union, so
it flows through the registry's raw-string lookup path.

## Registration: the installed-addon bridge (#361)

`knownAddons.ts` is the single source of truth for first-party addons (id, op,
label, model file per platform, download size): `esrgan-upscale`,
`u2net-bgremove`, `lama-inpaint`. `addonNodeBridge.ts` (`initAddonNodes()`, called once from
`nodes/index.ts`) registers a node per known addon and **re-points it live** when
the AddonsManager fires an install/remove.

`resolveAddonModel(addon, cacheDir)` decides where a model loads from, preferring
a **downloaded install** over the **in-package bundle**
(`<bundleResourceDir>/assets/models/<modelFile>`), via the synchronous native
`magerie.fs.exists`. The downloaded location comes from the AddonsManager's
recorded inventory: the bridge pushes a snapshot via `setInstalledSnapshot`, and
the resolver loads the model from that record's `files[]` relative to its
`installRoot`. This is decoupled from the hardcoded `modelFile`, so a model whose
registry path differs (or whose cache dir moved) still resolves (the #361 P4
fix). It falls back to the legacy `<cacheDir>/<id>/<modelFile>` path for records
predating `files[]` or before the snapshot is pushed at startup. It returns
`{ path, present, source }`:

- `path` is the load path (a present install, else a present bundle, else the
  nominal bundle path so the node still registers and fails cleanly when run).
- `present` gates UI affordances (the node itself always registers, so it stays
  discoverable).
- `source` is `"installed"`, `"bundled"`, or `"none"` (`AddonModelSource`).

Since the zero-bundle flip (#343/#473) ALL first-party models are
`delivery:"download"` - a fresh install bundles nothing and the bundle branch of
the resolver is a legacy/dev fallback (e.g. a model dropped into
`assets/models/` locally).

This is what lets a model shipped via R2 download (#361) power its node without a
restart, and is the installed -> node step #362 builds on. An addon that is
known but not ENABLED registers `makeAddonPlaceholderNode` instead (#372): same
type + ports + label so saved instances keep their wiring, hidden from the
create menu, and swapped for the real definition live when enabled.

`runAddonOpForBake(nodeType, rgba)` runs an op over raw pixels for app-side bake
loops (Frame Baker chains), where awaiting real inference is fine; it returns
null for non-addon types and passes inpaint through (no mask in a chain).

The executor re-resolves at run time, so:
- a known addon with **no model present** returns an actionable error
  ("<name> model not installed. Get it in Settings > Addons.") rather
  than a cryptic load failure;
- a model downloaded **after** the node registered is picked up on the next run
  even before the manager's subscribe re-points it;
- a successful run on a **downloaded** model calls `markAddonUsed` (LRU bump) so
  the cache GC never evicts an in-use model. Bundled models are skipped (they're
  not in the manager's installed set).

## Inpaint (`op: "inpaint"`): image + mask -> image

The one two-input op (#360): a second `in-mask` image port marks the fill region
(white/bright = fill; nearest-resampled to the image). With no mask connected the
node passes the image through unchanged.

The op (`inference/ops/inpaint.ts`) is **model-agnostic**: it detects the loaded
model's input signature via `describeModel` and feeds it accordingly, so the
model swaps cleanly:
- **Big-LaMa** (EA default, ~99 MB CoreML, Apache-2.0; download-on-demand, not
  bundled - delivery:"download" in scripts/models.config.json, #364): two inputs,
  image [1,3,S,S] in [0,1] + mask [1,1,S,S] (1 = hole), output [0,1]. Strong at
  structure continuation (Fourier convolutions). Converts via coremltools 9.0's
  native `torch.fft` support (the original TorchScript, not the matrix-DFT ONNX,
  which tripped coremltools' einsum/shape inference - see #360).
- **MI-GAN** (smaller fallback, MIT): one input `cat([known-0.5, image*known])`
  -> [1,4,S,S], output [-1,1].

The op dilates the hole before inpainting (drops the contaminated selection-edge
ring), crops a context window around the mask, predicts, and composites the hole
plus a feathered seam back at full res.

`bundledInpaint.ts` exposes the resolved model (downloaded install preferred, else
the in-package bundle - via the same `resolveAddonModel` above) to the **zero-wiring
Content-Aware Fill action** (no graph node): `isInpaintAvailable()` gates the UI
affordance on the model actually being present and `runBundledInpaint(src, fillMask)`
runs it, sharing `getCachedModel` with the node so one instance is loaded. The
action reads the global lasso/brush selection as the fill region and commits the
result as one undoable paint step (`usePaintingImageActions`,
`ImageAction { type: "contentAwareFill" }`). Two UI entry points, both gated on
`isInpaintAvailable()`: the layer-row context menu (`useImageLayerSession`) and
the dedicated right-click menu on an active lasso selection
(`node-graph/selectionContextMenu.ts` + `useLassoSelectionOps`). While a fill
runs (seconds at large canvas sizes; no per-step progress callback exists) the
target ImageNode shows an indeterminate busy pill driven by the
`node-graph/inpaintStatus.ts` in-flight registry, which also swallows repeat
triggers.

## Files

- `types.ts`: `AddonModelOp`, `AddonModelNodeConfig`, `AddonBakeRGBA`, `KnownAddon`, `ResolvedAddonModel`, `AddonModelSource`
- `modelNode.ts`: `makeAddonModelNode`, `makeAddonPlaceholderNode`, `getCachedModel`, `runAddonOpForBake`, `ADDON_NODE_PREFIX`
- `knownAddons.ts`: `KNOWN_ADDONS`, `findKnownAddon`, `modelFileFor` (the platform's file), `resolveAddonModel`, cache-dir + installed-snapshot setters, `markAddonUsed`
- `addonNodeBridge.ts`: `initAddonNodes` / `reconcileAddonNodes`
- `bundledInpaint.ts`: `isInpaintAvailable`, `runBundledInpaint`, `bundledInpaintModelPath` (Content-Aware Fill action)
