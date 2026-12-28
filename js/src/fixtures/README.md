# fixtures/: Reproducible `.mage` artifact builders

Build authoritative `.mage` document fixtures by running pure JS builders inside the engine's headless boot mode. The pattern exists because:

- `.mage` files are SQLite databases (schema `user_version = 2`, #1160) and writes go through `magerie.blobstore`, a native C++ binding only available inside the running Magerie binary. There is no path to producing a valid `.mage` from a plain Node script without reverse-engineering the schema (drift-prone, brittle, ruled out).
- AI agents and human developers both benefit from being able to lay down a known-good document as a testable artifact: a starting point for SD-parity walk-throughs, a regression target, a demo for new features.
- The engine already supports a headless test-mode boot with a configurable JS bundle path (`magerie::g_testConfig.testMode + headless`, `ScriptLoader::SetScriptPath`). Reusing that machinery means zero new C++ surface: fixtures are a JS-side concern layered on top of an entry point that already exists.

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  make-fixture.sh <name> [--out <path>]                               │
│   ├─ npm run build:fixture -- <name> [--out <path>]                  │
│   │    → esbuild bundles src/fixtures/index.ts with two defines:     │
│   │      __FIXTURE_NAME__         = "<name>"                         │
│   │      __FIXTURE_OUTPUT_PATH__  = "<path>"  (or "" if no override) │
│   │    → dist/fixtures-bundle.js                                     │
│   │                                                                  │
│   ├─ cmake --build                                                   │
│   │    → build/Magerie.app/Contents/MacOS/Magerie                    │
│   │                                                                  │
│   └─ Magerie --test=…/fixtures-bundle.js --headless                  │
│        → engine boots headlessly, loads bundle                       │
│        → index.ts looks up __FIXTURE_NAME__ in fixtureRegistry       │
│          and applies __FIXTURE_OUTPUT_PATH__ as a spec override      │
│        → runFixture(spec):                                           │
│            let graph = spec.build()                                  │
│            createDocument(spec.outputPath, spec.name)                │
│            graph = (await spec.embedAssets?.(handle)) ?? graph       │
│            handle.updateGraph(graph)                                 │
│            handle.save() + handle.close()                            │
│            magerie.exitApp(0)                                        │
│        → fixture .mage written to spec.outputPath (override wins)    │
└──────────────────────────────────────────────────────────────────────┘
```

### Output path override

By default the .mage lands at the spec's `outputPath` (typically `fixtures/<name>.mage` relative to the repo root). For ad-hoc placement, pass `--out`:

```bash
./make-fixture.sh dirt-texture --out ~/Documents/Mage\ files/
./make-fixture.sh dirt-texture --out ~/Desktop/my-dirt.mage
```

The override accepts a full file path or a directory (with or without trailing slash; if it's an existing directory or ends with `/`, `<name>.mage` is appended). `~` is expanded; the parent directory is created if missing.

## Available fixtures

| Slug | What it demonstrates | Phase (#173) |
|------|----------------------|---|
| `dirt-texture` | Two-octave FBM Perlin → multiply → SlopeBlur (self-slope) → GradientMap + NormalMap → Material → Material Preview. Validates Phase 1's natural-organic toolkit. | P1 |
| `grass-texture` | Single anisotropic noise (perlin with `scaleY != scale`) → green ramp → normal → Material. Anisotropic-noise demo; the full SD-canonical grass recipe needs Phase 2 (Tile Sampler + Flood Fill) which the brick-wall fixture exercises. | P1 |
| `brick-wall` | sdfShape brick stamp → Scatter (grid layout) → FloodFillToRandomGrayscale → Blend(multiply) → GradientMap → Material; sidecar NormalMap from scatter's heightfield. The first Phase 2 demo: validates Shape + Tile Sampler + Flood Fill chain end-to-end. | P2 |
| `cobblestone-path` | voronoi(F2-F1) → HistogramScan → stone mask, split: [FloodFill → FloodFillToRandomColor → albedo] + [Bevel → NormalMap → normal] → Material. The second Phase 2 demo: exercises Cells + FloodFill chain + Bevel together. | P2 |
| `marble` | noise(perlin) → DirectionalWarp → MultiDirectionalWarp → AutoLevels → HistogramScan → [GradientMap albedo] + [Blur → NormalMap → normal] → Material. The first Phase 3 demo: exercises DirectionalWarp + MultiDirectionalWarp + AutoLevels for veined-marble bifurcation. | P3 |
| `painted-metal-rivets` | sdfShape(disc) → Scatter(grid) → split: [Bevel → NormalMap base] + [GradientMap albedo]; noise → NormalMap detail; NormalCombine(base, detail, weight=0.4) → final normal. The NormalCombine showcase. | P3 |
| `glacial-ice` | voronoi(F2-F1) cracks + perlin radius map → NonUniformBlur (variable-softness cracks) → AutoLevels → HistogramScan → [GradientMap ice albedo] + [Blur → NormalMap]. The NonUniformBlur showcase. | P3 |
| `paint-brush-textures` | The Paint brush category's tip + grain, authored from scratch: a TILEABLE cloud x tooth grain (Noise `tile`, contrast Levels, multiply, lift Levels) and a dot-spray tip from ONE Particles node (analytic discs, radial layout, per-particle softness), each ending in an Export node. The `bake-paint-brush-textures` populator runs the same graph headlessly and writes the PNGs under `assets/mine/`. | #552 |
| `fantasy-button` | A single ornate button as a procedural MATERIAL, not stacked UI layers. Two roundedBox SDFs carve a raised frame + recessed face via bevel-subtract; warped noise + AutoLevels + HistogramScan + curvature drive a rust mask; gloss is a roughness map (polished band / matte face / matte rust) rather than a painted highlight. Drives six Material inputs including AO (#586). Companion to `examples/rendering/fantasy-buttons.tsx`, which fakes the same look in UI layers. | #576 |
| `fire` | Tutorial fire: two scrolling Turbulence noise fields multiplied (Blend), masked by a blurred egg x an up gradient, thresholded, through an ember Gradient Map keyed by the ramp's foot alpha. Mirrors the play.onejs.com fx fire example. | tutorial |
| `ground-grass` | A tiling game ground at 256 px (an OJPlay cart's `ground/grass.jpg`): two Noises with Tile on, Warp, multiply, Slope Blur, green Gradient Map + Normal Map, Material, Material Preview at a high soft light, an Image Exporter (JPEG 85) and a 3x3 Tile to check the seam. Every neighbour filter is on Edges Auto, so the tile survives the graph. | game textures |
| `avatar-frame` | SDF ring -> Bevel (distance gold path) -> gold albedo -> Material Preview -> Alpha Merge -> Drop Shadow. The #427 dogfood: a transparent, shadowed, lit-gold game-UI frame with no NormalMap in the chain. | #427 |
| `health-globe` | Diablo-style glossy glass globe over glowing red liquid whose level is one number, in a burnished-gold frame with embossed rivets. The #436 dogfood; shipped nodes only. | #436 |
| `cast-scene` | A caster casting a fireball at a dummy, from two body files on disk: `CAST_BODY=<caster> CAST_DUMMY=<dummy> ./make-fixture.sh cast-scene --out <folder>/` (a rigged `.glb` or a `.mmesh` each; optional `CAST_BODY_PICTURE` / `CAST_DUMMY_PICTURE`, `CAST_RELEASE` (4); each clip and the hand socket by its role, `CAST_CLIP`, `CAST_IDLE`, `CAST_READY` (the wind-up), `CAST_DUMMY_IDLE`, `CAST_DUMMY_HIT`, `CAST_SOCKET`, else found by the names game exports use (`CAST_ROLES`: Cast or SpellCastDirected, Idle or Stand, and so on), the run saying which it took; `CAST_FILM=<folder>` also writes the film there, every frame through the shot's camera as `frame_NNN.png`, 960 x 540 at 30 fps). A Mesh node each, brought in as a board drop brings a `.glb` (its slot pictures as Image and Material nodes), a dirt ground (Noise, Gradient Map, Material), one Scene node at dusk: the clips, events, keys and effects of the cast. A clip the body lacks is a note; a missing file, Cast clip or socket says what to set. The bodies are the person's own, so the fixture is never built in the repo: `js/tests/cast-scene-fixture.test.tsx` builds it from made stand-ins. | scene |
| `weapons-board` | Nine Weapon nodes, each connected to a Mesh. Requires painted textures absent from this checkout. |
| `villagers-board` | With `MAGERIE_BODY_PARTS=1` only (`body-parts/`): the weapons board, and each kind in a villager's fist at its grip | body |
| `hold-board` | With `MAGERIE_BODY_PARTS=1` only (`body-parts/`): the rig hold, open and play (a try board): a woman's body built by the body parts' executors at bake time (no part nodes), put on the humanoid skeleton as Use Template Skeleton does, her left hand's middle, ring and little fingers held where a full curl puts them, and a keyed clip, Wave, that opens the hand and swings the arm. The body sits in a Mesh node (a flat skin tone) wired into Mesh 1 of a Skeleton node, Rig, which holds the rig (adoptRig) so its Animate bends the body; both meshes are saved as the nodes' assets. A Text node beside them carries the five steps to try. | body |
| `subgraph-min` | Smallest document exercising one subgraph boundary each way: SDF circle -> [subgraph: invert] -> blur. Debug the subgraph tech here. | subgraph |
| `painted-image-stress` | 12 standalone 2048² Image nodes, each with a distinct embedded asset. Not a material recipe: a perf fixture for the AGR P4.4b async-decode open-doc spike check (`MAGERIE_UPDATE_SPIKE_US`, #319). Embeds its PNG blobs via `embedAssets`, the handle-threaded hook on `FixtureSpec`. | #319 |
| `steam-showcase` | The showcase board includes a painted image and filter chain, a poster Frame, stained glass, a Timeline with two external clips, a Flipbook and a Remove Background node. Action Bar keys 1 through 0 recall each shot. See [Showcase clips](#showcase-clips). | video |
| `triangle-timeline` | Five timeline cards (1963 to 1980) and a rasterization diagram, each a Frame, on a spine drawn loose on the board with an arrowhead into the diagram. The board for the Frame glide: Right steps through its Frames in year order, and F's fit with nothing selected takes in the loose spine. Built for the Zero to Hero Triangle video. | #848 |
| `text-stress` | 30 parameter-rich filter/generator nodes in a 6x5 grid, chained head-to-tail. Not a material recipe: the reproducible board for the #561 W1 text-cost measurement (`MAGERIE_FRAME_LOG=1`, the `text=<calls>x/<us>us` bucket). | #561 |

## Showcase clips

The builder records absolute paths to `balloon-clip.mp4` and `festival-clip.mp4`
in `Movies/Magerie Steam/` under your home directory. Neither clip is included.
You can supply your own. The board assumes H.264 video with audio at 1920 × 1080
and 30 fps, at least eight seconds per clip. If you built the board under a
different home directory, rebuild it to update the paths.

Run `./make-fixture.sh steam-showcase` or `.\make-fixture.ps1 steam-showcase`
from the repository root. The golden path skips its idle check if the board or
either clip is missing.

## Files

| File | Purpose |
|------|---------|
| `steam-showcase-art.ts` | Stroke scripts + palette for the `steam-showcase` painted layers. |
| `headlessPainter.ts` | `HeadlessPainter`: scripted strokes through the live StrokeCoordinator + `CanvasHandle.renderDabs` with the shipped MAL brushes, one PNG per layer, for fixtures that need hand-painted pixels (`steam-showcase-art.ts` holds the stroke scripts). |
| `helpers.ts` | `FixtureBuilder` class: deterministic node + connection IDs, ports resolved from the registry, params merge over defaults. |
| `runner.ts` | `runFixture(spec)`: createDocument → save → close → exit. Owns all boilerplate so each fixture file is just a spec + builder. |
| `index.ts` | Bundle entry. Reads `__FIXTURE_NAME__` (injected by `build.js`), dispatches to the matching spec in `fixtureRegistry`. |
| `<name>.ts` | One per fixture or populator. Exports a pure `build<Name>()` function and a `<name>Spec: FixtureSpec`. Module is side-effect-free so tests can import it. |
| `README.md` | This file. |

Round-trip test lives at `js/tests/fixtures-roundtrip.test.tsx`: for every registered fixture it builds the graph in-memory, writes to a temp `.mage`, reopens it, and asserts the graph survived intact (node count, connection count, all IDs + types + ports, plus a per-fixture params spot-check). This catches schema drift on every suite run: if a node's params interface changes and the migration runner can't roll the fixture forward, the test fails before anyone reaches for `make-fixture.sh`.

## Adding a new fixture

1. **Create `src/fixtures/<name>.ts`**: pure module, no side effects on import:

    ```ts
    import { FixtureBuilder } from "./helpers"
    import type { FixtureSpec } from "./runner"
    import type { DocumentGraph } from "../document"

    export function buildGrassTexture(): DocumentGraph {
        const g = new FixtureBuilder()
        const noise = g.addNode({
            type: "noise",
            x: 100, y: 100,
            params: { type: "voronoi", scale: 12, seed: 3 },
        })
        // …
        return g.build()
    }

    export const grassTextureSpec: FixtureSpec = {
        name: "Grass Texture",
        description: "…",
        outputPath: "fixtures/grass-texture.mage",
        build: buildGrassTexture,
    }
    ```

2. **Register in `src/fixtures/index.ts`**: add an entry to `fixtureRegistry`:

    ```ts
    import { grassTextureSpec } from "./grass-texture"

    export const fixtureRegistry: Record<string, FixtureSpec> = {
        "dirt-texture": dirtTextureSpec,
        "grass-texture": grassTextureSpec,
    }
    ```

3. **Add a round-trip case** in `js/tests/fixtures-roundtrip.test.tsx`:

    ```ts
    import { grassTextureSpec } from "../src/fixtures/grass-texture"

    const REGISTERED: FixtureSpec[] = [dirtTextureSpec, grassTextureSpec]
    ```

   The generic structural assertions automatically apply. Add a fixture-specific params spot-check below if there are non-default params worth defending against silent drift.

4. **Build it**:

    ```bash
    ./make-fixture.sh grass-texture
    # → fixtures/grass-texture.mage
    ```

5. **Open it in the app** to verify the result reads as intended.

## Authoring conventions

- **Node IDs are counter-based** (`n001-<type>`, `n002-<type>`, …) so the same builder produces the same graph every run. Round-trip tests rely on this stability.
- **Pull params from the registry default and override sparingly.** `addNode({ type, params: { … } })` merges over `getDefaultParams()`; spell out only the parameters the fixture wants to fix. Keeps fixtures resilient to default-value tweaks.
- **Pass bare port IDs to `connect`**, the way the node registry defines them (`"out-image"`, `"in-a"`). The helper handles port-ID prefixing internally; see the "Port ID prefix convention" gotcha below.
- **Position nodes in a left-to-right reading order** so the graph opens visually parseable. Generators on the left, generators-of-generators in the middle, Material / Export on the right.
- **Embed assets with `embedAssets(handle)`.** The runner awaits this optional hook before calling `updateGraph` and `save`. Return a graph to replace the one from `build()`, or return nothing to keep it. See `painted-image-stress` for asset writes and `cast-scene` for a replacement graph.

### Port ID prefix convention (silent-failure gotcha)

At runtime, `createGraphNode` prefixes every port ID with the node ID (`out-image` becomes `n001-noise-out-image`), and the GUI's `graphToDocumentGraph` persists the prefixed form back into the saved document. If a tool that emits a `.mage` saves bare port IDs in connections, the pipeline executor still runs (it matches connections by node + bare port name), but the wire layers (`DragConnectionsLayer.tsx`) look up ports by their runtime ID and silently skip drawing any wire whose endpoint can't be found. The result is a document that renders the right texture but has invisible connections.

`FixtureBuilder` mints the prefixed form internally. Caller stays clean: `g.connect(from, "out-image", to, "in-a")` works as expected. If you write a new helper or roll your own builder, replicate that pattern. 

## Populators: editing an existing `.mage` in place

Fixtures *create* a fresh `.mage` from a pure graph. **Populators** instead
*open an existing* `.mage`, embed assets, append nodes, and save. Use one to
add content to a curated document without clobbering what's already there.

| | Fixture | Populator |
|---|---|---|
| Entry | `createDocument(outputPath)` | `openDocumentForEdit(path)` |
| Graph | uses the graph from `embedAssets` if present, otherwise `build()` | reads current, appends |
| Assets | optional `embedAssets(handle)` | `handle.writeAsset(...)`, e.g. shape textures |
| Lifecycle | `runFixture(spec)` | owns its own run + `magerie.exitApp` |
| Registry | `fixtureRegistry` | `populatorRegistry` |

Invoke the same way: `./make-fixture.sh <name>`. The dispatch in `index.ts`
checks `populatorRegistry` first.

**`rebuild-mal`** is the canonical MAL populator (the earlier
`mal-builtin-brushes` is retired). It wipes every brush + shape/grain Image
node from `assets/mal/library.mage` and rebuilds exactly the default
brushes (every Simple-mode category plus a round Pen and a Chalk): each brush
is an exported Brush node fed by an embedded shape Image node on its `in-shape`
port, which is how MAL's picker resolves the shape (see `getBrushShapePath`).
Around it: **`slim-mal`**
(strips app-written `canvasData` after an in-app edit), **`strip-mal-simple-state`**
(strips leaked Simple-mode bookkeeping and `*AssetPath` params, #690), and
**`verify-mal-brushes`** (loads the library through the real app loader and
prints each resolved definition). All are headless and doc-as-source.

**Changing a brush's picture** (a tip or a grain): `python3
scripts/brush-textures/swap_library.py` puts today's files in place of the ones
the library holds, then bake the thumbnails.

**Changing one shipped brush** (a recipe's new value, a new label, one more
brush): `rebuild-mal` would reset everything tuned on-device, so write a small
populator that patches the library by node id, run it once, commit the
`library.mage` and drop the script. Node ids are the MAL GUIDs that user
`.mage` files reference, so they never change, a renamed brush's included. A new
brush is laid out with `malBrushNodes.ts`.

**`bake-paint-brush-textures`** runs the `paint-brush-textures` graph and
writes each Export node's image to its stored `filePath` under `assets/mine/`
(the Paint tip + grain PNGs). It walks the graph with a small topological
executor over the node definitions' own `execute()` rather than through
`NativePipelineEngine` (the scheduler's completion events ride the app frame
loop, which never ticks here). Two boot facts any *async* populator must
respect, learned the hard way: `App::LoadScript` RESETS the JS runtime when
the bundle exports no global `bootstrap`, and promise continuations only
drain from the host's timer pass. So an async populator sets
`globalThis.bootstrap` at eval time and starts its work from there; a
synchronous one (the MAL populators) does not need to.

**`bake-mal-thumbnails`** bakes a `previewThumbnail` PNG blob into every
exported MAL brush. The Library panel prefers a baked thumbnail and only
falls back to live stroke-replay rendering without one: shipping MAL
thumb-less made every Library entry pay that live path (the ~1s entry lag).
Renders through the same `renderRegistryBrushPreview` seam the live fallback
uses, so baked pixels match what the tab would have rendered. Idempotent and
refreshable (stable `malthumb-<nodeId>.png` asset ids, overwritten in place;
foreign-id thumbnails GC'd): re-run after any MAL brush-tuning session. A
branch that tunes some brushes re-bakes only those:
`MAGERIE_MAL_BAKE_ONLY=mal-pencil-brush,mal-chalk-brush ./make-fixture.sh bake-mal-thumbnails`
(PowerShell: set `$env:MAGERIE_MAL_BAKE_ONLY` first). Every other thumbnail
keeps its bytes, since the engine's rendering drifts between bakes and a full
bake rewrites all of them; an id that is not a MAL brush fails the run. The
data ratchet in `js/tests/omni-library-preview-cache.test.tsx` fails the
suite if a MAL brush ever ships thumb-less again.

## Why not …

- **… reverse-engineer the SQLite schema in Node?** Drift-prone: the engine owns the canonical schema and changes (new asset types, new blob mime types, refcount semantics) would silently break a JS-side writer.
- **… use the test bundle?** Tests aren't supposed to write to disk as a side effect. Gating it behind an env flag (say `BUILD_FIXTURES=1`) would work but rots if the test harness is sandboxed/parallelized differently.
- **… add a `--build-fixture <name>` CLI flag on the binary?** Pushes a fixture-specific concept into C++ argv parsing for what's really a JS concern. The engine already provides the right primitives (`--test <bundle>` + `--headless`); fixtures sit cleanly on top.

## Limitations

- Cross-platform: `make-fixture.sh` (macOS) and `make-fixture.ps1` (Windows) drive the same headless boot (`--test=<fixtures-bundle> --headless`; see the bundle-resolution comment in `WinMain.cpp`). GPU-using populators (e.g. `bake-mal-thumbnails`) work on both: the renderer initializes in headless mode.
- One fixture per bundle build. `make-fixture.sh dirt-texture && make-fixture.sh grass-texture` works; a future enhancement could bundle all fixtures into one bundle and let an env var pick at runtime, but the current setup is intentional: one fixture at a time keeps the bundle small and the failure surface obvious.
- A fixture spec runs from the bundle's `bootstrap`, which the host calls with the app up, so the frame loop pumps a spec that awaits (`cast-scene` runs the board's pipeline). A populator still runs at load, so it must finish synchronously: the bundle then has no `bootstrap`, the host prints `bootstrap function not found in JS bundle` and tears its JS down, an await in flight with it.

## Related

- `js/src/document/io.ts`: the `createDocument` / `DocumentHandle` API used by `runner.ts`.
- `js/src/document/README.md`: `.mage` format, schema, asset-ref invariant.
- #146 - Material SD-parity tracker (closed; 3D Geometry scope dropped); fixtures were the validation surface for that work.
- #173: Filter library SD-parity roadmap; each fixture validates a phase (dirt/grass = P1, brick-wall = P2).
- #176: `outputSizeMode` opt-out for stamp-input generators; introduced because the brick-wall fixture's `scatter` was inheriting its stamp's tiny dimensions instead of the document canvas size.
