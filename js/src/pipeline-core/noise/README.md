# Noise Algorithms

CPU implementations of procedural noise functions for image generation.

## Algorithms

### Perlin Noise (`perlin.ts`)
Classic gradient noise algorithm by Ken Perlin (2002 improved version).
- Smooth, natural-looking noise
- Output range: [-1, 1]
- Good for clouds, terrain, organic textures

### Simplex Noise (`simplex.ts`)
Ken Perlin's improved algorithm that's faster and has fewer directional artifacts.
- Uses triangular grid instead of square grid
- Output range: [-1, 1]
- Preferred over Perlin for most use cases

### Voronoi Noise (`voronoi.ts`)
Cell-based noise (also known as Worley noise).
- Creates cell/bubble-like patterns
- Output range: [0, 1]
- Good for cellular textures, scales, cobblestones, cracked surfaces
- Four sub-modes: `voronoi2D` (F1, distance to the nearest cell point),
  `voronoi2DF2` (second-nearest), `voronoi2DEdges` (F2-F1, the cracks pattern),
  and `voronoi2DCell` (the nearest cell's own value, giving flat facets)

### White Noise (`noise.ts`)
Per-cell hash noise - no spatial coherence, deterministic in the seed.
- Each pixel is independently random
- Output range: [0, 1]
- Good for static, grain, dithering base
- `noise.ts` also hosts the `noiseToGray()` utility; `index.ts` is just a barrel; `types.ts` holds `NoiseType`, `FractalMode`, `VoronoiMode` and `NoiseShapingOpts`. `voronoi2DFbm` is the octave-summed form.

### Shaping (`shaping.ts`)
Fractal shaping, lacunarity and domain warp (#588). This is the CPU twin of the
`noiseOctave` / `shapeOctave` / `warpPosition` / `fbm` block in the
`generateNoise` kernel (`MetalRenderer.mm` + `D2DRenderer.cpp`).

The GPU path is the production one. This module exists so the Noise node still
produces the same KIND of image when `context.gpu` is absent (unit tests, a
failed dispatch) instead of silently dropping back to plain fBm. Exact byte
parity across CPU and GPU is not a goal - matching the contract is.

- `shapedNoise2D(type, x, y, seed, opts)` - the Noise node's CPU sampler.
  Always returns [0, 1]; the bases keep their own signed or unsigned range.
- `shapeOctave(n, mode)` - `"standard"` (identity), `"ridged"` (`(1-|2n-1|)^2`,
  creases at the base's zero crossings: veins, fibres, cracked rock), `"billow"`
  (`|2n-1|`, puffed lobes: clouds, blotches, rust). Applied PER OCTAVE, which is
  what makes these read as their own families rather than as a curve on the
  summed result - and why a downstream Levels/Curves node cannot reproduce them.
- `warpPosition(x, y, seed, strength)` - displaces a sample by a second noise
  field before evaluating. `strength <= 0` is an exact no-op, matching the
  shader's early-out.
- `tilePeriod` / `wrapInt` - seamless-tile helpers (integer lattice wrap so the
  CPU path tiles the same way the kernel does).

Shaping is orthogonal to the base, so four bases x three fractal modes come out
of one small block rather than three more entries in the Type list.

## Usage

```typescript
import { perlin2D, simplex2DFbm, noiseToGray } from "../pipeline-core"

// Basic usage
const value = perlin2D(x, y, seed)

// With octaves (fBm - fractal Brownian motion)
const value = simplex2DFbm(x, y, seed, octaves, persistence)

// Convert to grayscale byte
const gray = noiseToGray(value, signed)

// Shaped sampling (#588) - always 0..1, so pass `signed: false`
import { shapedNoise2D } from "../pipeline-core"
const shaped = shapedNoise2D("simplex", x, y, seed, {
    octaves: 5, persistence: 0.5, lacunarity: 2.5, warp: 0.6, fractal: "ridged",
})
```

## Parameters

- **scale**: Frequency multiplier. Higher = more detail/smaller features
- **seed**: Random seed for reproducibility
- **octaves**: Number of noise layers (1-8 typical). More octaves = more detail
- **persistence**: Amplitude decay per octave (0-1). Lower = smoother
- **lacunarity**: Frequency multiplier per octave. 2 is the classic value (and
  what every pre-#588 caller baked in). Below ~1.7 the octaves overlap into soft
  cloud; above ~2.5 they separate into distinct scales. Values <= 1 fall back to
  2 - the sum stops converging below that
- **warp**: Domain-warp strength in noise-space units. 0 is off
