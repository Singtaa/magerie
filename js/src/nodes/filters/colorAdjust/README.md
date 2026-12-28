# Brightness/Contrast Node

Adjusts brightness and contrast. Type id stays `colorAdjust` for saved documents; the display name is "Brightness/Contrast" since the #509 consolidation (hue/saturation duplicated HSL Adjust without its hue-band targeting).

- **Type:** `colorAdjust` (displayName "Brightness/Contrast", search aliases "color adjust", "hue", "saturation")
- **Category:** FILTERS

## Files

- `definition.ts` - schema; GPU path `gpu.applyColorAdjust` (native), CPU fallback via the `utils` HSL conversions (`rgbToHsl` / `hslToRgb` into one scratch object per run)

## Gotchas

- The `Legacy` group ships collapsed. Saved docs keep their hue/saturation values and render identically, but those two params are no longer `animatable` (aligned drive ports cannot live in a collapsed group). Wires into `in-param-hue` / `in-param-saturation` from the brief window after #505 dangle; drive hue/sat on HSL Adjust instead.
