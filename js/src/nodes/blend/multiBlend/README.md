# MultiBlend

Blends 2-8 image layers with per-layer mode and opacity. Layers 1-2 show; the rest grow as they are wired (`capabilities.growingInputs`), one spare past the highest wired, with their `mode<i>` / `opacity<i>` rows. `layerCount` is the hidden count (a number, absent at 2); before port review B6 it was a `"2"`..`"8"` dropdown, which a load replaces with the wires' count.

- **Type:** `multiBlend`
- **Category:** BLEND

## Gotchas

- `mode<i>` / `opacity<i>` (`i >= 3`): gated by the `values` form of `visibleWhen` (`layerCount` in `[i..8]`, numbers); ports `in-layer3` .. `in-layer8` use the `min` form (`{ param: "layerCount", min: i }`). A hidden layer keeps its values, so it gets them back when wired again
- `in-layer<i>`: in the ports section, not on its Mode row (port review B3)
- The executor blends every wired layer; the count never hides a wired one

## Files

- `definition.ts`: ports, per-layer param generation (`makeInputPorts` / `makeLayerParams`), GPU + CPU execute

See [`../blendUtils.ts`](../blendUtils.ts) for the shared `BLEND_MODE_MAP`.
