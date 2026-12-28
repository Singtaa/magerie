# src/core/stroke: the native stroke engine (#770)

The stroke engine moving from JS to C++: the coordinator that turns pointer samples into world-space dabs (smoothing, the spacing walk, dynamics, the width catch-up, the settle, QuickShape's restamp) and the router that sends each dab to the canvases under it. Design and phases: docs/native-stroke-engine.md.

P1 is a byte-exact port of today's JS engine (`js/src/brush/StrokeCoordinator.ts`, the routing in `js/src/node-graph/hooks/usePainting.ts`), held to the dab-stream oracle's goldens (docs/dab-oracle.md). Each piece goes in behind a flag and proves against the goldens on its own.

## Files

| File | What |
|------|------|
| `StrokeTypes.h` | Shape file: `WorldDab` and `WetDabTerms`, the coordinator / router seam (mirrors `Dab` in `js/src/brush/types.ts`) |
| `StrokeSettings.h` | The `BrushSettings` fields the engine reads, `std::optional` wherever JS reads `?? x` |
| `StrokeCoordinator.h` | The coordinator class, every JS field under its JS name. `StrokeCoordinator.cpp` (begin / strokeTo / end, `emitDab`, the walk) and `StrokeCatchup.cpp` (the catch-up and the settle) implement it |
| `StrokeMath.h` | The coordinator's helpers, one block per JS module: `Rng`, the 1-Euro filter and Catmull-Rom (`interpolation.ts`), dynamics, the pressure LUT (`curve.ts`; a `Float32Array` in JS, so `float` entries), wet mix |
| `RouteB.h` | Route B's timing (P2), header-only templates ported from `js/src/brush/routeB/`: `RefireSchedule<P>` (the queue of births and release slices, the 60 Hz grid, the 12 ceil slices at 720 Hz) and `RouteBStroke<P>` (the input watermark, the cap below the oldest unrendered segment, the pause barrier). The coordinator holds one while a stroke runs on route B (`BeginStroke(..., routeB)`, which the JS facade passes from `isStrokeRouteB()`); its call sites and `R(k)` for the catch-up and the settle are in `StrokeCoordinator.cpp` and `StrokeCatchup.cpp` |
| `QuickShapeReplay.h` | QuickShape's replay (`replay.ts`, `shapePath.ts`): the dabs along a snapped shape, its random rotations from the seed the JS computes; `QuickShapeReplay.cpp`, bound as `magerie.stroke.replayQuickShape` |
| `DabRouter.h` / `.cpp` | The dab router (P1.4): `handleWorldDab` in `usePainting.ts` and the fast paths of its stamp helpers, with `dabRouting.ts`. `Route(WorldDab)` runs the solo-node fast path, the walk, the brush preview pad and the texture transform, and calls `Canvas::Dab` itself once a node's session is active; a node's first hit goes to JS hooks (the stamp plan, the full stamp path that begins the session). Bindings: `scripting/bindings/StrokeRouterBindings.cpp` (`magerie.stroke.createDabRouter`); JS side: `js/src/node-graph/hooks/nativeDabRouter.ts` |
| `../JsMath.h` (foundation, shared with Scatter's layout) | JavaScript's number semantics as QuickJS computes them: the C library's transcendentals out of line, `Math.round`, `min` / `max` (NaN, signed zero), `pow`, `ToInt32`, `imul` |

The JS facade passes the stroke's Rng seed (`hashStrokeId(id)`, computed in JS, where `charCodeAt` is UTF-16) rather than the id.

## Byte-exact rules

- Port every expression in the JS order: `a + b + c` is `(a + b) + c`, and a JS temporary is a `double`.
- Every `Math.*` call goes through `jsmath::` in `JsMath.h`, never `std::` directly. `sin`, `cos`, `atan2`, `hypot`, `exp`, `log` and `pow` are the C library functions QuickJS calls, kept out of line so an auto-vectorizer cannot swap a loop of them for a vector math library with different last bits (MSVC `/O2`). `round`, `min`, `max`, the edge of `pow` and the integer conversions differ from C++ and are reimplemented there.
- Bindings: get or create the shared `magerie.stroke` object, never replace it; declare your members in your own `js/src/magerie-stroke-<piece>.d.ts` by augmenting `MagerieStrokeNS` (`js/src/magerie-stroke.d.ts`).
- Sources here compile with floating-point contraction off (`-ffp-contract=off` on clang; MSVC x64 builds emit no FMA): JS never fuses `a * b + c`.
- A value JS leaves `undefined` and later reads with `?? x` keeps that distinction (an `optional`, or a `has` flag), never a sentinel number.

## Dependencies

`canvas/` (`Canvas::Dab` and `CanvasRegistry`, the stroke API the router calls).
