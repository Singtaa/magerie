# scriptapi/ - The Node Library as Functions

The JavaScript node's injected scripting surface. Inside a JS node, `magerie.ops` and `magerie.generators` expose engine image operations as plain synchronous functions:

```js
//@output image out
let { noise } = magerie.generators
let { mul, blur } = magerie.ops

let a = noise("voronoi", 234234)
let b = noise("simplex", { scale: 2.4 })
out.value = blur(mul(a, b), 6)
```

This is the programmatic twin of the node graph: the same registry definitions that drive node UI drive these functions, so defaults, ranges, and enum options cannot drift between the two surfaces.

## Architecture

| File | Role |
|------|------|
| `types.ts` | Shape file: `ScriptImage`, `ScriptAPI`, `OpSpec` |
| `specs.ts` | The op table. One `OpSpec` per exposed node type |
| `textureSpecs.ts` | The texture-recipe ops: each dispatches through its node's sync core (`run<Node>GPU`), the path its executor runs; `material` returns a `ScriptMaterial` value for `materialLight` (a Material Preview node since the fold) |
| `emitOJPlay.ts` | Copy as OJPlay Code: a board or a selection as one OJPlay `tex` module in this API's spelling (one const per node, Edges resolved, `OpSpec.derived` / `emitResolve` so the code draws what the board does). Every call is checked against tex's own table (`texNodeTable.ts`): an option is left out only where it equals both the node's default and tex's; a node tex lacks, an option it has no key for, more images than it takes, a Shape kind it does not draw, and a wire from an output it does not return are comments with the reason (#1196). Pinned by a byte-exact round trip (`js/tests/ojplay-emit.test.tsx`) and by a real game's boards against a stand-in tex built from the table (`js/tests/ojplay-tex-table.test.tsx`) |
| `texNodeTable.ts` | Generated: OJPlay tex's node table (onejs-play's tex-nodes.json: per op its images, kind, options with tex's defaults, outputs; the canvas's defaults; `material`'s maps). Bump it with `node scripts/vendor-tex-nodes.mjs <tex-nodes.json> --from "<branch sha>"`, then run the two OJPlay emitter tests |
| `params.ts` | Schema-driven normalization (defaults, select validation, the limits) from the node definition |
| `limits.ts` | Where a script's number is refused, each with why: a divisor at 0, a texture size, an unmeasured cost cap. Everything else passes past the slider, as the node draws it (#1191) |
| `api.ts` | Builds the callable namespaces from the spec table; scoped `magerie` proxy |
| `arena.ts` | `ScriptResourceArena`: ownership, memoization, byte/entry caps |
| `anim.ts` | `magerie.anim`: pure clock-driven motion helpers (#422 P3); math lives in `pipeline-core/anim` so bake == Play |
| `text.ts` | `magerie.text`: per-char / per-word layout + measurement slots that plug into `anim.stagger` / `anim.cueAt` |
| `describe.ts` | `describeScriptAPI()`: signatures + param docs derived from specs + registry schemas (feeds completions and docs) |
| `docs.ts` | Markdown generators (`generateScriptAPIDocs`, plus the agent-guide variant) behind `npm run docs:scriptapi` |

**Why synchronous, not executor reuse:** node executors are `async`, but user script runs in synchronous contexts (setup body, `onFrame`, `draw` recipes), and a Promise cannot be unwrapped synchronously. So ops dispatch through the same low-level `gpu.*` bindings the executors use, sharing the massaging layer (mode maps, type maps, cores like `generators/noise/core.ts`) so semantics agree by construction. Parity is pinned by real-GPU tests in `js/tests/script-api.test.tsx`.

## Call convention

Generated per spec from the node's parameter schemas:

1. Leading **image arguments** (`imageArity` of them). Anything shaped `{ textureId, width, height }` works: op results, `//@input image` handles. With `restImages` the op takes any number after those: `composite(base, layer1, layer2)` stacks them in order, as the node's connected ports.
2. An optional **kind string** for the discriminating select param: `noise("voronoi")`, `blend(a, b, "screen")`.
3. An optional **primary scalar** number: `noise("voronoi", seed)`, `blur(img, radius)`, `mul(a, b, opacity)`.
4. An optional **options object** validated against the schemas: unknown keys throw with the valid set listed, selects validate against options. A number passes as given, past the node's slider too, because the slider is the panel's range and the executor draws any value; `limits.ts` (and a slider's `entryMax`) refuse the few it cannot, with why.

Results are `ScriptImage` values: structurally `{ textureId, width, height, tiles? }`, so they flow into other ops, `out.value =` image outputs, and `ctx.drawImage(img, x, y)` without conversion.

**Multi-output ops** (`outputs` set on the spec) return a plain record of `ScriptImage`s keyed by the node's output port names without the `out-` prefix: `channelSplit(img)` returns `{ r, g, b, a }`, `colorSpaceDecompose(img, "lab")` returns `{ c1, c2, c3, a }`, `scatter(stamp, ...)` returns `{ image, id, random }`. Destructure what you need; each member disposes independently. The memo entry is all-or-nothing: disposing (or LRU-evicting) any member drops the cached call, so the next identical call re-dispatches the whole kernel while surviving siblings stay valid.

## Coverage

| Namespace | Functions |
|-----------|-----------|
| `generators` | `noise`, `gradient`, `solidColor`, `sdfShape -> image with .image, .sdf`, `pattern`, `scatter -> { image, id, random }`, `tileGrid -> { image, random, uv }` |
| `ops` (blend) | `blend(a, b, mode, opacity?)` + aliases `mul`, `add`, `sub`, `screen`, `overlay`, `darken`, `lighten`, `difference` |
| `ops` (filters) | `blur`, `levels`, `colorAdjust`, `sharpen`, `transform`, `invert`, `threshold`, `gradientMap`, `hslAdjust`, `tile`, `crop` |
| `ops` (two-image) | `warp(src, displacement, strength?)`, `mask(image, mask, { invert? })` |
| `ops` (multi-output) | `channelSplit(img) -> { r, g, b, a }`, `colorSpaceDecompose(img, colorSpace?) -> { c1, c2, c3, a }` |
| `ops` (texture recipes, `textureSpecs.ts`) | `normalMap`, `curvature`, `ambientOcclusion`, `histogramScan`, `autoLevels`, `pixelate`, `slopeBlur(src, slope)`, `directionalWarp(src, intensityMap)`, `channelMath(a, b)`, `material({ albedo, normal, ... }) -> material`, `materialLight(mat, lightAngle?)` |

**The one exception, `sdfShape`:** it was published returning an image, so it still does, and that image also carries both of the node's ports as members: `img.image` (itself) and `img.sdf` (the node's Distance port, `out-distance`: not `.distance`, which would shadow OJPlay tex's `img.distance()` filter; `SDF_SHAPE_DISTANCE`; it is the exact signed distance in pixels, positive inside, 16F, what Bevel's in-distance reads). Old code that passes it as an image keeps working; OJPlay tex's `sdfShape` has the same shape, so a script moves between the two unchanged. A new multi-output op is a record (`OpSpec.imageWithMembers` is for an op first published as an image, #1191 row 5).

## Lifetime

Every texture an op creates is owned by the arming node's `ScriptResourceArena`:

- **Memoized**: op + params + input ids key the result, so a `draw` recipe calling `noise("voronoi", 5)` every frame dispatches once. Changing params each frame allocates each time; the arena warns past a soft byte budget and LRU-evicts past hard caps.
- **Released on re-arm**: the executor's arm lifecycle (Run, Stop then Play, node delete, graph swap prune) calls `releaseAll()`. Nothing a script creates outlives its arm.
- **Output handoff is safe**: assigning to an image output goes through `retainAndWrapGPUTexture`, so the pipeline holds its own refcount and arena release cannot free a texture downstream still uses.
- `img.dispose()` releases eagerly; a disposed (or evicted) image used in an op throws a clear error instead of sampling a freed texture.

## Adding an op

1. If the node executor has inline GPU massaging (enum maps, arg marshalling), extract it to a shared core next to the node (`generators/noise/core.ts` is the template) and re-point the executor at it.
2. Add an `OpSpec` entry in `specs.ts` referencing the node type. Defaults/validation come from the registry definition automatically, and the op appears in editor completions (`editor/completions/jsProvider.ts`) and the generated reference with no extra work.
3. Add an arg-pinning test plus a real-GPU parity test (script op vs node executor, byte-equal readback) in `js/tests/script-api.test.tsx`.
4. Regenerate the reference: `npm run docs:scriptapi` (from `js/`) rewrites [docs/script-api.md](../../../../docs/script-api.md).

## Dependencies

`../registry` (definition lookup at call time), `../../pipeline` (GPUContext type), shared cores under the node folders. Consumed by `../generators/javascript/executor.ts`, which injects the scoped `magerie` as a compiled-function parameter (see its arm lifecycle).
