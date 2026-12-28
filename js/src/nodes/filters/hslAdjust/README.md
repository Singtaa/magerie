# HSL Adjust

Adjusts hue, saturation, and lightness, optionally limited to a hue band.

- **Type:** `hslAdjust`
- **Category:** FILTERS

## Gotchas

- `capabilities.hueBand` (#508) maps the three targeting params to the hue-spectrum strip with draggable centre/range handles rendered in the node body.
- GPU only: `gpu.applyHSLAdjust` native kernel. `hue = saturation = lightness = 0` short-circuits to an owned copy (`blendTextures` dup on GPU, `cloneHandle` on CPU); any other CPU-handle input returns an error.
- `targetRange`: half-width of the band (degrees either side of `targetHue`), not full width

## Files

- `definition.ts` - schema + executor
