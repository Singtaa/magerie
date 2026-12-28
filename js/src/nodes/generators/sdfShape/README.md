# SDF Shape Generator Node

Generates a signed distance field (SDF) shape, rendered as a colored image with configurable fill, edge, and background colors. Source of truth for the shape list is `SHAPE_TYPES` in [`sdf.ts`](./sdf.ts).

## Alpha (#427 Phase 2)

Fill / edge / background colors carry alpha: an 8-digit `#rrggbbaa` hex flows through to the premultiplied image output. The color-picker param has no alpha slider, so the **Transparent BG** checkbox forces the background fully transparent (alpha 0) - the common "cut the shape out for compositing" case. The `out-distance` output is geometry-only and unaffected by any color alpha. Note: feeding a transparent-background image into a luma-mask consumer (e.g. Bevel's `in-image`) shifts the anti-aliased edge slightly, because premultiply darkens the transparent fringe; use `out-distance` -> Bevel `in-distance` (or Alpha Merge) for a clean silhouette.

## Gotchas

- `out-image` uses RGBA8 or RGBA32F according to `bitDepth`.
- **Shape space** (#1213, paramsVersion 3): one isotropic space, the long side spanning -1..1, so a circle stays round and a corner radius is the same both ways on any canvas. Offset X / Y stay fractions of each side. A node saved before carries a hidden `stretch` flag that keeps the old per-axis space (each side -1..1); on a square canvas the two are the same.
- `out-distance`: exact analytic SDF (#430 Part 3): signed distance in pixels, positive inside, R channel, RGBA16Float (RGB carry the same value); wire into Bevel's `in-distance` for a seed-noise-free bevel with no raster JFA; the GPU kernel writes `-d * (max(w,h)/2)` (shape-space `d` is negative-inside, 1 unit = max/2 px, exact both ways); the HLSL port (`GenerateSDFShapeTexture` in `D2DRenderer.cpp`, #162) is byte-exact with the Metal kernel

## Angle is the sweep (#719, `paramsVersion` 2)

Pie, Arc and Ring all cover `angle` degrees, centred on +y (the bottom, at Rotation 0); 360 is the whole circle. Arc has round caps at its ends, Ring is cut flat. Before v2 the Arc and Ring kernels drew the complement (Angle was the gap, the drawn part centred on the top), and the JS reference's Arc was the pie's outline. `migrateParams` rewrites a v1 Arc or Ring as `360 - angle` at `rotation + 180`, which draws the same pixels; a v1 Ring at 360 (the full annulus) stays as it is. A wired Angle or Rotation ignores its saved value, so `migrateWiredParams` puts the same change on the wire instead: the loader inserts labelled Math nodes (Angle `360 - x`, Rotation `x + 180`; a Ring's Angle is first held to 360 and wrapped, since v1 drew the full annulus at 360 and over). With Angle wired, a static Rotation always takes its + 180.

## Architecture

- `sdf.ts` - Pure TypeScript SDF functions (CPU fallback), `SHAPE_TYPES` / `SHAPE_TYPE_MAP`, `evaluateSDF`, `packShapeParams` (per-shape param packing shared by GPU + CPU paths)
- `definition.ts` - Node definition with parameters, ports, and execute()
- GPU path uses a compute shader via `gpu.createSDFShapeTexture()` (Metal on macOS, HLSL on Windows)

## Shape Types (19)

Circle, Box, Rounded Box, Ellipse, Capsule, Trapezoid, Parallelogram, Equilateral Triangle, Pentagon, Hexagon, Octagon, Pie, Arc, Ring, Heart, Cross, Moon, Egg, Vesica.

## Dependencies

- `../../types` - NodeDefinition, PortOutput, ExecutionContext
- `../../../node-types` - SDFShapeParams
