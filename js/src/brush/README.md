# Brush (dynamics + interpolation layer)

JS-side brush math: stroke interpolation, pressure dynamics, input
smoothing, seeded randomness, brush definitions/preferences, and cursor
imagery. This module computes WHERE dabs land and HOW strong they are;
it does not own pixels. Stamping, layers, compositing, and undo/redo
history live in the native canvas (`src/core/canvas/`), reached through
`NativeStrokeSession` in `js/src/canvas/` (see issue #147).

> Historical note: the standalone JS `BrushEngine` class that used to
> live here (own canvas/stroke-layer/preview textures + a JS undo
> stack) was retired in #147 and deleted. If a doc or comment routes
> you to `BrushEngine` or `paintUndo()`, it is stale - the live flow
> is `StrokeCoordinator` -> `usePainting.handleWorldDab` ->
> `NativeStrokeSession.dab()` -> native stamp.

## Usage

`StrokeCoordinator` is the interpolation pipeline. It works in world
coordinates and fires a `DabCallback` per interpolated dab; the caller
routes each dab to the overlapping node's native session
(`js/src/node-graph/hooks/usePainting.ts` is the production caller).

```typescript
import { StrokeCoordinator } from "../brush"

const coordinator = new StrokeCoordinator((dab) => {
    // dab.x, dab.y are world-space; dab.radius/opacity/rotation/velocity
    // are fully resolved. Hit-test nodes, transform to texture coords,
    // forward to NativeStrokeSession.dab().
})

coordinator.beginStroke(worldX, worldY, pressure, settings)
coordinator.strokeTo(worldX2, worldY2, pressure2)
coordinator.endStroke()
```

The boundary is deliberate: dynamics math (pressure curves, jitter,
scatter, falloff, flow, wet-mix randomness) resolves in JS per dab;
the native canvas receives plain `(x, y, radius, opacity, rotation)`
plus stroke-level options built by
`brushSettingsToCanvasStrokeOpts` (`js/src/canvas/`). No dynamics
math crosses the boundary.

## Pressure Dynamics

Each dab gets its own effective size and opacity based on the interpolated pressure at that point. Transfer curves map pressure (0-1) to a parameter multiplier:

```
evaluate(mapping, pressure):
    t = pow(clamp(pressure, 0, 1), mapping.curve)
    multiplier = mapping.min + (mapping.max - mapping.min) * t
    return baseValue * multiplier
```

- **curve < 1** - concave (responsive to light touch)
- **curve = 1** - linear
- **curve > 1** - convex (responsive to heavy pressure)

Spacing tracks the effective size at each dab position, preventing gaps at high pressure and overdense dabs at low pressure.

This pressure-to-size mapping IS the brush's natural taper: as the pen eases off or flicks on lift, raw pressure falls toward 0, so the dab shrinks to a fine point live, with no snap. Verified on a Wacom Intuos Pro against a raw-dab prototype (#248). Pressure passes UNSMOOTHED for exactly this reason - see Input Smoothing.

## Velocity Signal

Every `Dab` carries `velocity`: the smoothed stroke speed (world units/sec) at that dab. `StrokeCoordinator` computes it per input sample in `strokeTo` (distance / dt between consecutive smoothed points, EMA-smoothed) and carries it to each dab emitted for that segment. `dt` uses the same time source as the 1-Euro filter: the optional `time` arg when supplied (deterministic replay), else the wall clock.

The velocity signal is **not** used to modulate size or opacity by default. An always-on velocity taper (speed to size / opacity) was tried as the lead-in / lift-off mechanism, but a direct on-device comparison vs Procreate (#248) disproved it: Procreate keeps a fast flick at full width, so the taper is **pressure-driven** (see Pressure Dynamics), not speed-driven. A speed taper also worsened the end-taper snap by filling the tail on a slow lift. See `docs/archive/reviews/procreate-taper-research-248.md` for the full investigation.

What the velocity signal still drives: the **end-taper velocity gate** (a fast lift tapers the tail toward a point, a paused lift stays blunt). In live painting the end taper is the **width catch-up** (`tickCatchup`/`freezeCatchup`); the geometric re-stamp twin (`renderResolved` in `StrokeCoordinator`) only runs when catch-up is off, i.e. for replay and auto-preview. It is not on the live path. `emitDab` also normalizes speed to brush diameters/sec against `VELOCITY_REFERENCE_DIAM_PER_SEC` and exposes it as the `velocity` dynamics **source**, so a future per-brush velocity dynamic can be added through `s.dynamics` like the pressure rows. There are no default velocity rows.

For faithful preview replay, recorded preview strokes store a per-sample timestamp (`StrokePoint.t`, ms, in `node-graph/brushAutoPreview.ts`) so the replayed velocity matches the live stroke. Legacy recordings without `t` fall back to a synthetic steady cadence.

## Input Smoothing

Uses the 1-Euro adaptive low-pass filter (Casiez et al., "1-Euro Filter: A Simple Speed-based Low-pass Filter for Noisy Input in Interactive Systems", CHI 2012) on **position only**. X and Y go through a single `OneEuroFilter2D` with one **shared** speed-driven cutoff - not two independent per-axis filters, which desync on curves and cause visible path waviness (#248). **Pressure is not filtered**; it passes raw, so the lift-off pressure ramp survives to drive the natural taper.

Unlike a fixed-alpha EMA, the 1-Euro filter adapts its cutoff frequency based on input speed:
- **Low speed** (careful drawing): heavy smoothing eliminates hand tremor/jitter
- **High speed** (fast strokes): minimal smoothing preserves responsiveness and reduces lag

The `smoothing` parameter (0-1) maps to the 1-Euro position-filter constants via `positionFilterParams`:
```
minCutoff = 3.5 - smoothing * 2.5     // lower = smoother at rest
beta      = 0.045 - smoothing * 0.035 // lower = laggier/smoother; higher = snappier
```

Note `beta` **decreases** with `smoothing`, so a higher `smoothing` reads as genuinely smoother (laggier, corners rounded more). `beta`'s magnitude is also the #38 lag fix: too small a `beta` makes the filter a near-fixed low-pass that trails the pen more the faster you draw. Pinned by `brush-smoothing-lag.test`.

On `beginStroke`, filter state initializes to the raw input value (no lag on the first point).

## Blend Modes

`BrushBlendMode` (shape file): `normal`, `erase`, `smudge`, `clone`,
`heal`, plus the compositing modes `multiply`, `screen`, `overlay`, `add`
(linear dodge, the Glow brush) and `colorDodge`. Native composites every
layer blend mode at the stroke commit, so a new one is a type entry here. The mode is resolved into native stroke options by
`brushSettingsToCanvasStrokeOpts`; the actual per-dab compositing
(including the watercolor rendering modes and smudge's read+write
clipping) happens in the native brush kernels
(`MetalRenderer.mm` / `D2DRenderer.cpp`).

## Determinism

Every randomness source on the dab path is driven by a per-stroke seeded PRNG (`Rng` - Mulberry32). The seed is derived from a `strokeId` string via FNV-1a (`hashStrokeId`). Same stroke ID + same input samples + same sample timestamps + same brush settings produce an identical dab sequence.

```typescript
coordinator.beginStroke(x, y, p, settings, "stroke-abc123")  // explicit ID
coordinator.beginStroke(x, y, p, settings)                   // auto-generated via generateStrokeId()
```

The wet stroke itself (`pull > 0` or `wetMixBlur > 0`) runs natively: a 16F `wetBase` copy of the layer, a dab-sized `wetPickup` buffer, one `BrushStampWet` / `csBrushStampWet` dispatch per dab. Native contract: `src/core/canvas/README.md` § Wet path; design record and status: `docs/archive/design/wet-mix-design.md`.

`resolveWetMix` / `applyWetMix` take a required `Rng` parameter - pass the per-stroke instance. They draw from it only when a jitter is set, so brushes without Wetness / Blur Jitter keep their sequence.

For brushes with `smoothing > 0`, the 1-Euro filter's behavior depends on the time deltas between samples. To get deterministic replay, `StrokeCoordinator.beginStroke` and `strokeTo` accept an optional `time` parameter (seconds): live painting omits it (defaults to `Date.now() / 1000`); replay passes the recorded `sample.t / 1000` so the filter sees identical deltas. Without that, replay's wall-clock differs from recording's and smoothed positions drift.

Strokes are not stored or replayed across versions: a timelapse captures frames and paint lives as pixels, so nothing versions the algorithm. Within one app, the seeded rng is what lets a stroke re-render identically (QuickShape's replay, the auto-preview), and what co-op editing would need. A brush node's params carry their own version (`paramsVersion`, migrated in `nodes/io/brush/definition.ts`).

## Other files

- `dynamics.ts` - `evalMapping` / `resolveMultiplier` / `buildDynamicsRows` plus the tilt path (`tiltSignal`, `applyTiltGradation`, `applyTiltToStrokeSettings`, `TILT_*` constants); `DeviceClass` (`pen` / `mouse` / `touch`) picks the input model.
- `StrokeCoordinator.ts` also holds `MOUSE_TAPER_*`: the synthetic start/end taper applied to pressureless (mouse) strokes, and `MOUSE_GRAIN_PRESSURE`: on a height-grain brush (`grainApply: "height"`) a mouse stroke resolves its opacity and flow at this pressure instead of the flat 1.0 a mouse reports, because there the dab opacity is the grain cut and 1.0 crushes every dab solid (#861). Size keeps the 1.0. The native twin (`src/core/stroke`) does the same.
- `nativeStrokeCoordinator.ts` - the native coordinator (#770, `magerie.stroke.Coordinator`) behind the JS class's surface (`StrokeCoordinatorLike` in the shape file): `NativeStrokeCoordinator`, and `createStrokeCoordinator`, which builds the native one while `setNativeStrokeCoordinator(true)` (on by default) and the JS one otherwise.
- `strokeEngineDefault.ts` - `NATIVE_STROKE_ENGINE_DEFAULT` and `STROKE_ROUTE_B_DEFAULT` (#770): the native stroke engine with route B's timing is the default, the values the coordinator, router, QuickShape replay and route B switches start from; `MAGERIE_STROKE_ENGINE=js` starts the app on today's whole engine, the JS coordinator with today's timing (the fallback for one release); `MAGERIE_STROKE_ROUTE=a|b` sets the timing alone, so a field report can be bisected. `strokeEngineDefaults(engine, route)` is the table. The facade keeps the stroke id -> seed hash and the default clock in JS.
- `interpolation.ts` - `OneEuroFilter` / `OneEuroFilter2D`, `positionFilterParams`, `smoothingFactor`, centripetal Catmull-Rom used by `StrokeCoordinator`.
- `thumbnailLook.ts` - `brushThumbnailLook(textureId)`, the Image style every brush-thumbnail draw site uses: a white silhouette (`luminanceAsAlpha` + white tint) for a mask, nothing for a picture. The renderers call `markPictureThumbnail` on the thumbnails of a brush with a non-Plain backdrop.
- `sizeNudge.ts` - `nextBrushSize` (adaptive `[` / `]` size step, clamped to `MIN_BRUSH_SIZE` / `MAX_BRUSH_SIZE`); shared by the app and the demo recorder.
- `curve.ts` - `CurvePoint` curve evaluation + LUT (`evalCurve`, `buildCurveLUT`, `sampleCurveLUT`) behind the per-brush pressure curve.
- `pressureCalibration.ts` - app-level pen calibration (`setPressureCalibration`, `calibratePressure`, `fitPressureCalibration`, `nudgePressureCalibration`; needs `MIN_CALIBRATION_SAMPLES` per fit). Applied to raw pressure before dynamics.
- `wetMix.ts` - per-dab wet-mix terms (`resolveWetMix`, `applyWetMix`, `isWetStroke`, `chargeLoad`, `scaleWetTerms`; `WetDabTerms` in the shape file).
- `createDefaultBrushDefinition()`, the baseline every preset / category recipe spreads from, is node-types' (`brushDefaults.ts`, beside the `BrushDefinition` type in `types/`; #926 A3); `index.ts` re-exports it.
- `useBrushPreferences.ts` - the one React hook (persisted brush preferences).
- `interimBrushSettings.ts` - module-level store for uncommitted slider values: the ring follows a drag without a board re-render, and the gesture's end commits through the normal settings path.
- `brushSettingsSource.ts` - `createBrushSettingsSource` / `useBrushSettingsSource`: the committed settings as a live source (`BrushSettingsSource`, #912). NodeGraph reads it when a stroke starts and the ring subscribes, so a [ / ] press re-renders the ring and the readout, not the board.
- `discoverBrushNodes.ts` - `resolveBrushShapeTextures`: walks a graph's `in-shape` / `in-grain` wiring to find texture sources.
- `bundledBrushAssets.ts` - `BUNDLED_BRUSH_SHAPES` / `BUNDLED_BRUSH_GRAINS` manifest; `scripts/check-bundled-assets.mjs` fails the suite if the list drifts from the shipped files.
- `cursorImage.ts` / `cursorShape.ts` - hardware brush cursor bitmaps (LRU-cached, clamped to `MIN/MAX_HARDWARE_CURSOR_SIZE`), the Alt-to-pick eyedropper bitmap, and shape outlines, cached per texture content (`shapeContentKey`: the id plus its canvas revision, since a painted Image repaints in place, #493).
- `quickshape/` - hold-to-snap shape recognizer (own README, imported directly as `brush/quickshape`, not through this index).

## Where the rest of painting lives

| Concern | Home |
|---------|------|
| Stamping, layers, composite, undo/redo history | native canvas (`src/core/canvas/`), via `NativeStrokeSession` in `js/src/canvas/` |
| Stroke routing, per-node sessions, lasso clip masks | `js/src/node-graph/hooks/usePainting.ts` |
| Settings-to-native-options translation, shape/grain textures | `js/src/canvas/brushSettingsToCanvasOpts.ts` |
| Brush definition hydration (presets, node params) | `js/src/brush-library/` |
| Architecture overview + gotchas | `docs/painting.md` |

## Dependencies

- No React dependency in the math layer (`StrokeCoordinator`, `dynamics`, `interpolation`, `Rng`); `useBrushPreferences` is the one React hook
- No file I/O
- No GPU calls: dabs are values, not pixels

## Shape File

`types.ts` - all public types (`BrushGPU`, `BrushBlendMode`, `BrushRenderingMode`, `BrushSettings`, `BrushDefinition`, `DynamicsMapping`, `BrushDynamics`, `DynamicsSource`, `DynamicsTarget`, `DynamicsRow`, `RotationMode`, `DeviceClass`, `CurvePoint`, `WetDabTerms`, `Dab`, `DabCallback`, the size limits, `BrushPreferences`, `BundledBrushAsset`, the cursor shape's footprint and outline). The stroke shapes native reads and builds are declared in the native contract (`magerie-stroke.d.ts`) and `BrushDefinition`, the persisted brush, in `node-types/types/paramsBrush.ts` (#926 A3); `types.ts` re-exports them
