# Particles

A procedural spray of analytic shapes: discs, rings, or streaks, each with its own size, softness, opacity and rotation. Built for brush tips (Paint, Airbrush, Spray) and any dot / spatter / bokeh texture, and, with **Motion**, for rain, snow, sparks, dust and bubbles (design: docs/archive/design/particles-motion-design.md).

- **Type:** `particles`
- **Category:** GENERATORS

## Why not Scatter?

Scatter composites copies of a *bitmap* stamp, so per-instance blur means sampling that bitmap's mip chain and past mid-range the box-filtered levels turn blocky. Particles are analytic: every pixel evaluates a smoothstep falloff against the shape's true geometry, so softness is exact at any level and any size. The instance list is a GPU storage buffer (not a constant buffer), so thousands of particles are fine; the kernel tile-culls the list per 16x16 threadgroup.

## Gotchas

- `out-image`: straight RGB + alpha, like Scatter
- `out-id`: same contract as FloodFill / Scatter `out-id`, so the Flood Fill consumer family chains directly; background = transparent black
- `falloff`: radius is `u^(0.5 + 2.5 * falloff)`
- `sizeMin` / `sizeMax`: a radius, not a diameter
- `streakLength` / `ringThickness`: relative to the radius (length a multiple, thickness a fraction)
- `speedMin` / `speedMax` / `gravity` / `sway`: shares of the shorter side (per second, per second squared, plain)
- `bgColor`: black since 8 Oct 2026; it was transparent, and `getMigrationDefaults()` keeps a saved node without the key transparent

## Coverage contract

`particleCoverage` in `core.ts` is the single source of truth the two GPU kernels reproduce:

```
dist = distance from the shape's core (disc centre / ring mid-circle / streak segment)
band = disc: r, ring: half thickness, streak: r
cov  = 1 - smoothstep(band * (1 - softness), band, dist)   // ramp never narrower than 1 px
```

Composite per particle: `srcA = cov * opacity`; `over` does straight alpha compositing with coverage union, `max` keeps the brighter RGB with alpha union, `add` accumulates. The ID buffer takes the particle's colour wherever `cov >= 0.5` (later particles win).

## Determinism

Every particle draws exactly six random values in a fixed order from `mulberry32(seed)`, whatever the params, so changing a range, the shape, or the distribution never reshuffles the other particles. IDs hash `(seed, index)` the same way Scatter does.

## Motion

Closed-form in time, no simulation state: `computeParticles(params, w, h, time)` returns the particle list AT `time`, so scrub, Play and an Image to Video bake agree frame for frame.

- **Still** ignores time and is the pre-motion placement byte for byte (pinned against reference values in `particles-motion.test.tsx`).
- **Flow** reuses each particle's placement draws as coordinates in a domain rotated to the Direction and padded by the largest particle plus the sway, then wraps: `u = wrap(u0 + vu t)`, `w = wrap(w0 + vw t) + sway`. The domain is larger than the frame, so Flow places proportionally more particles (Count reads as "about this many on screen").
- **Burst** gives each particle a life, a random phase (prewarmed: frame 0 is a full stream), and a new birth position per life from the Layout: `p = birth + v age + g age^2 / 2`, fading in over 5% and out over the last 40% of life.
- **Loop**: Flow rounds each particle's travel per loop to whole domain lengths on each axis (sign kept; a moving particle never rounds to a standstill); Burst rounds each life to `loop / n` and repeats birth positions every n lives. Sway frequency rounds to whole cycles per loop.
- Motion draws come from `mulberry32(hash3(seed, index, salt))`, never from placement's six draws, so motion never changes a particle's size / softness / opacity, and animating Count keeps the other particles where they are. IDs are per index, so they are stable as particles move.

**Time-dependence is per node.** `capabilities.timeDependent` is a function of params (`isParticleMotionOn`): a Still Particles never re-runs on a playback tick and nothing downstream re-keys; Flow / Burst re-run each tick. The engine re-decides membership on add, on every param change and inside filter interiors (`isTimeDependentNode`).

## GPU path

`gpu.applyParticles(outW, outH, flat, shapeType, color, bg, blendMode)` -> `{ imageId, idId }`. Flat layout is 12 floats per particle (48-byte stride): `cx, cy, radius_px, softness, opacity, rotation_rad, extra, idR, idG, idB, pad, pad`. The binding reads a Float32Array in place and a plain Array per element.

A playback tick changes only the time, so the executor does not rebuild the field: `particlesFlatAt` keeps the last few fields it built (keyed on every placement param and the size; colours and blend mode are not placement), each with its Float32Array flat list and ID colours, and per tick runs only the field's `move(t)` and rewrites the four floats that move (`cx, cy, opacity, rotation`). Its list equals `flattenParticles(computeParticles(...))` as float32, bit for bit (#1055, pinned in `particles-motion.test.tsx`). The CPU fallback still calls `computeParticles`. Kernels: `applyParticles` in `MetalRenderer.mm` and `csApplyParticles` in `D2DRenderer.cpp`, both 16x16 threadgroups with a cooperative tile cull (order-preserving, so the ID map's later-wins rule holds). Pinned byte-exact by `kernel-parity.test.tsx` (`particles/*`), behaviourally by `particles.test.tsx`.

## Files

- `definition.ts`: params, ports (`out-image`, `out-id`), GPU execute via `gpu.applyParticles`, CPU fallback
- `types.ts`: `Particle`, `ParticlePlacementParams`, `ParticleShape`, `ParticleMotion`
- `core.ts`: `computeParticles` (Still / Flow / Burst at a time), `particlesFlatAt` (the cached GPU list), `isParticleMotionOn`, `flattenParticles`, `particleCoverage`, `particleExtent`, `PARTICLE_FLOATS`, `PARTICLE_SHAPE_INDEX`, `PARTICLE_BLEND_INDEX`
