# Boolean Node

Outputs a boolean value as a number (0 or 1). Useful for toggling effects on/off in subgraphs.

## Gotchas

- `in-value`: when connected, the upstream number passes through unchanged and overrides the toggle
- `exported: true`: acts as a subgraph I/O port (`getExportablePortInfo`)

## Files

- `definition.ts`: node definition + executor
