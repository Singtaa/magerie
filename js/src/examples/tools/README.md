# examples/tools

Developer tools. Each file is a standalone demo app: `./run.sh <name>` (auto-found by basename).

## Files

- `debug-visualization.tsx` - Renderer batch debug colours (regular / SDF / gradient batches)
- `frame-debugger.tsx` - Frame debugger snapshot / diff over a mutable UI
- `icon-audit.tsx` - Visual comparison of every registered icon bundle
- `native-icons.tsx` - Native `IconRegistry` / `IconElement`
- `terminal.tsx` - Live login shell in a PTY bound to a `<magerie-terminal>` element (#561)
- `visual-inspection-demo.tsx` - Testing APIs: `getStyle`, `readPixel`, `captureScreenshot`

Keep this list and the table in [`../README.md`](../README.md) updated when adding a demo here.
