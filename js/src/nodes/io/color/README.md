# Color Node

Outputs a color value. Distinct from `solidColor` which generates an image: this node outputs a `color` port type for feeding into other node parameters.

## Gotchas

- `in-color`: when connected, the upstream color overrides the `color` parameter
- `out-color`: r, g, b, a normalized to 0-1
- `exported: true`: acts as a subgraph I/O port

## Files

- `definition.ts`: node definition + executor (`hexToRgba` from `utils`)
