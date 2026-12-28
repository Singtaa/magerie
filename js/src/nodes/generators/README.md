# Generator Nodes

Generator nodes that create images, numeric values, or live renders from parameters or code.

- **Category:** `GENERATORS`

## Nodes

| Node | Type | Description |
|------|------|-------------|
| [Gradient](./gradient/) | `gradient` | Linear, radial, or angular color gradients; up to 16 positioned stops (#575) |
| [Noise](./noise/) | `noise` | 2D procedural noise textures (Perlin, Simplex, Voronoi, White, Turbulence, Ridged) with fractal shaping, domain warp, and a tileable mode |
| [SDF Shape](./sdfShape/) | `sdfShape` | Signed distance field shapes (19 shape types, `SHAPE_TYPES` in `sdfShape/sdf.ts`) plus an analytic `out-distance` field |
| [Solid Color](./solidColor/) | `solidColor` | Uniform solid color fill |
| [Pattern](./pattern/) | `pattern` | Stripes / dots / checker patterns |
| [Scatter](./scatter/) | `scatter` | Random instance scatter of a stamp image |
| [Tile Grid](./tileGrid/) | `tileGrid` | Bricks, tiles, slabs, planks: a seamless grid of bevelled faces with per-cell Random and UV outputs |
| [Particles](./particles/) | `particles` | Procedural spray of analytic discs / rings / streaks with per-particle size, softness, opacity (thousands; exact softness) |
| [Splatter Circular](./splatterCircular/) | `splatterCircular` | Stamps an input image N times around a circle, with jitters, distribution modes, and arcs |
| [Text Image](./textImage/) | `textImage` | Renders text as a transparent-background image |
| [JavaScript](./javascript/) | `javascript` | Runs user JavaScript with typed inputs/outputs: render, compute, or drive data on the board |
| [Shader](./sl/) | `sl` | A shader in SL, the OneJS shader language; its uniforms and textures are the ports; outputs an image |
| [Plot](./plot/) | `plot` | Live math grapher: equations like `y = sin(x)` rendered to a `renderer2d` output |
| [Chart](./chart/) | `chart` | A Spreadsheet's numbers as columns, bars, stacked columns, lines or a ring |
| [Renderer 2D](./renderer2d/) | `renderer2d` | Live render boundary: passes a `renderer2d` texture through as an image |
| [Math](./math/) | `math` | Arithmetic and trigonometric ops on numeric values |
| [Remap](./remap/) | `remap` | Map a numeric value from one range to another |
| [Smooth](./smooth/) | `smooth` | Exponential smoothing across frames |
| [Time](./time/) | `time` | Outputs `time * speed` during playback, `value` when paused |
| [Animation Curve](./curve/) | `curve` | Keyframe curve over time; drives numeric params through their input ports |
| [Audio Level](./audioLevel/) | `audioLevel` | Audio of a video/audio composition -> a `signal` loudness envelope |
| [Gate](./gate/) | `gate` | Signal threshold with hysteresis / attack / release / hold -> 0..1 signal |
| [Sample Signal](./sampleSignal/) | `sampleSignal` | Samples a `signal` at the driving clock -> number |
| [Switch](./switch/) | `switch` | Pass-through one of N inputs based on `selection` |

## Node Types

Generators (24 registered in `index.ts`) fall into six groups:
- **Image generators** (Gradient, Noise, SDF Shape, Solid Color, Pattern, Scatter, Particles, Splatter Circular, Text Image) produce image outputs with configurable dimensions
- **Value generators** (Math, Remap, Smooth, Time, Animation Curve) produce numeric outputs for driving parameters or other nodes
- **Signal** (Audio Level, Gate, Sample Signal; [docs/signal-design.md](../../../../docs/signal-design.md)) produce or consume baked `signal` channels; Animation Curve, Remap and Smooth also carry a signal output / overload
- **Chart** draws a `table` input as an image
- **Code-source** (JavaScript, Plot, Shader, Renderer 2D) run user-authored code; JavaScript and Plot emit `renderer2d` recipes, Renderer 2D passes a recipe through as an image, and Shader outputs an image directly
- **Pass-through** (Switch) routes whichever image input is selected; `selection` is a numeric, drivable slider (#506)

## Files

- `index.ts`: registers every generator and re-exports the shared helpers: noise maps + `runNoiseGPU`, particle / scatter placement math, `parseDirectives` (from `../sourceDirectives`), `renderRenderableToTexture`, the JavaScript arm / trust / error-sink API, the Plot build/probe helpers, and the `generationStatus` surface
- Each node folder has its own README

## Gotchas

- Noise and Gradient have a NATIVE executor twin in `src/core/pipeline/ExecutorRegistry.cpp`; a param added to the JS definition alone is a dead control on the board.
- Most image generators take `width` / `height` as `stepped` params where `null` = Auto (document default); Gradient and Solid Color use plain `number` params defaulting to 1024.
