# examples/node-graph

Node graph (core domain). Each file is a standalone demo app: `./run.sh <name>` (auto-found by basename).

## Files

- `animated-panel.tsx` - JavaScript node driving a motion-graphics panel with `magerie.anim` into Renderer2D and Image to Video (#422)
- `canvas2d-renderer2d.tsx` - Text node in JavaScript mode feeding a Renderer2D: the Canvas2D ctx path
- `node-content-demo.tsx` - Node content rendering with parameter controls
- `node-graph.tsx` - Draggable nodes, connections and undo/redo via the action-based hook
- `pipeline-demo.tsx` - Processing pipeline on a Noise -> Blur -> Export chain
- `quick-add-demo.tsx` - Omni Menu: adding nodes and running commands
- `time-noise.tsx` - Time node driving a Noise offset (scrolling noise)

Keep this list and the table in [`../README.md`](../README.md) updated when adding a demo here.
