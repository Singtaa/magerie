# Noise Node

Generates procedural noise textures using various algorithms.

- **Type:** `noise`
- **Category:** GENERATORS

## Files

- `definition.ts`: params (`Detail` and `Output` groups ship collapsed; `offsetX` / `offsetY` / `scale` stay top-level because their ports use `alignWithParam`), execute
- `types.ts`: `NoiseGPUOpts`, `runNoiseGPU`'s options
- `core.ts`: `NOISE_TYPE_MAP`, `VORONOI_MODE_MAP`, `FRACTAL_MAP`, `NOISE_KIND_PRESETS` + `resolveNoisePreset`, `DEFAULT_LACUNARITY`, `runNoiseGPU` (the one dispatch used by the node and the brush-grain / script callers)

## Gotchas

- **Native twin.** Production runs `ExecuteNoise` in `src/core/pipeline/ExecutorRegistry.cpp`; the JS `execute()` is the unit-test / CPU path. A new or re-semanticized param must be read there in the same commit and pinned by `js/tests/noise-native-executor.test.tsx` (the #588 fractal / warp / lacunarity params shipped as no-ops for weeks because they were not).
- Port ids: `in-param-offsetX`, `in-param-offsetY`, `in-param-scale` (declared in this order, first; formerly `in-offset-x`, `in-offset-y`, `in-scale`), `out-image`. A wire into one arrives in the params (the native merge, `PipelineDrivenParams.cpp`): neither twin reads the ports.
- `type`: `turbulence` sums the absolute value of each simplex octave, `ridged` is `(1-|s|)^2`; both are the simplex kernel with a forced Fractal fold (billow / ridged; `resolveNoisePreset` in core.ts), match OneJS `Noise2D.cginc` `onejsTurbulence` / `onejsRidged` (fx kinds 2 / 3), and keep the Detail sliders as ordinary params
- `scaleY`: while locked, a drag on it writes Scale X
- `scaleLock`: true ignores `scaleY` (Aspect applies); absent (pre-lock docs) = locked iff `scaleY` equals `scale`
- `aspect`: the spec default `stretch` is for keyless saved nodes; new nodes get `square`
- `tile`: the warp field tiles too; off = byte-identical to the untiled kernel; brush grains rely on it (the native grain sampler wraps with `fract`). On, the output handle says `tiles` (native sidecar `"tiles":true`), and every Edges Auto filter after it wraps
