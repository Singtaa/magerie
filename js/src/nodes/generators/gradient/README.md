# Gradient Node

Generates color gradients in linear, radial, or angular styles.

- **Type:** `gradient`
- **Category:** GENERATORS

## Gotchas

- `colors`: `maxStops` from #575; packed as flat `[pos, r, g, b, a] x N`, sorted by position, interpolated premultiplied

## Implementation

- GPU: `gpu.createGradientTexture` (native twin in `ExecutorRegistry.cpp`: a new param must be read there too)
- Files: `definition.ts` (params, `DEFAULT_STOPS`, `MAX_GRADIENT_STOPS`, execute), `index.ts` (also re-exports `GRADIENT_TYPE_MAP` + `packGradientStops` for the script API, `magerie.generators.gradient`)
