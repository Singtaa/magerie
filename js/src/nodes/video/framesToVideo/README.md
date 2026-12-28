# framesToVideo

Assembles an `imageArray` into an in-document H.264 video (imageArray
Phase 3): the missing bridge from processed frame sets (Frame Baker output,
Flipbook `out-frames`) into the shipped video domain (Monitor / Timeline /
Exporter).

- Ports: `in-frames` (imageArray) -> `out-video` (video). Category FILTERS.
- Render (`app/useFramesToVideo.ts`, app-side): materialize each entry one at a time,
  composite over the `backgroundColor` paper (frames are often transparent
  stroke layers), append to the native frame-export writer times the entry's
  hold, embed the result, persist bake metadata.
- Executor: pure + instant; serves a single-clip `VideoCompositionDesc` over
  the baked asset (the Flipbook source shape); until rendered, a video with no tracks that names the node (`pendingVideo`, #1060), so a Monitor it feeds offers its Render.
- Standard auto-generated body: `fps` (12), `backgroundColor` (paper, `#ffffff`),
  `renderButton` (MCP completion = `lastBakeAt` param change).
- Files: `definition.ts`, `index.ts`.
