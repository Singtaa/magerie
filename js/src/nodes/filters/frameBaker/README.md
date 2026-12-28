# frameBaker

For-Each Apply over an `imageArray`. Alt-drag chain entries onto the node
to build an ordered list; Bake materializes each input frame, runs the
chain, encodes each result to PNG, embeds it as a document asset, and
persists the refs. The pure
executor then serves an `imageArray` descriptor over the baked assets, with
input holds carried through.

Two chain-entry kinds, one general contract:

- **Filter subgraphs** (1 image out) run through the native per-frame
  `runFilterGraph` path - fast, synchronous.
- **`imageOp` nodes** (any definition declaring the `imageOp` capability in
  `nodes/types.ts`: the on-device addon models)
  run directly in the bake loop, which awaits their real async work - a
  `runFilterGraph` interior cannot park on async I/O (#438 tripwire).
  Declaring `imageOp` is the single thing that makes a node
  baker-droppable, per-frame runnable, and counted by the pre-bake time
  estimate (`estimate.secondsPerRun`).

- Ports: `in-frames` -> `out-frames` (`imageArray`). No panel params; the
  body is fully custom. `agentSurface` exposes the `filters` list (ordered
  subgraph node ids) and a `Bake` button that completes on `lastBakeAt`.
- Files: `definition.ts` (pure executor + agentSurface), `index.ts`.
- Bake loop: `js/src/app/useFrameBake.ts` (button routed through
  useGraphPipelineSync).
- Body: `node-graph/FrameBakerNode.tsx` (`frame-baker-*` testIDs); its
  height follows the filter count (`frameBakerHeight`).
- Staleness: `computeFilterBakeHash` (upstream feed + filter interiors) vs
  `bakeGraphHash`.
- Old result assets orphan on re-bake and are collected by save-time GC
  (params-ref reachability).
