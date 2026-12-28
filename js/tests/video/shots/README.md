# Shots

One file per demo clip; each is the single source of truth for that clip's timings, captions, camera keys, param ramps and pointer choreography. The recorder (`js/tests/video-recorder.test.tsx`) reads a `Shot` and needs no changes per clip. Types and camera helpers: [`../README.md`](../README.md).

| File | Clip | Beat sheet |
|------|------|------------|
| `add-a-glow.ts` | "Add a glow" Handbook clip (default shot) | `docs/video-demos/add-a-glow.md` |
| `make-a-repeating-pattern.ts` | "Make a repeating pattern" Handbook clip | `docs/video-demos/make-a-repeating-pattern.md` |
| `node-graph.ts` | "The Board" Handbook clip | `docs/video-demos/node-graph.md` |
| `generators.ts` | "Generators" Handbook clip | `docs/video-demos/generators.md` |
| `filters.ts` | "Filters & Adjustments" Handbook clip (Recipes reuses it for `color-grade-a-photo`) | `docs/video-demos/filters.md` |
| `make-a-game-frame.ts` | "Make a game-style avatar frame" recipe clip | `docs/video-demos/make-a-game-frame.md` |
| `frames-states.ts` | "Frames (States section)" Handbook clip; builds its subject with `../frameFixture` | `docs/video-demos/frames-states.md` |
| `brushes.ts` | "Brushes" Handbook clip; its strokes take their brush from the Brush node (`fromBrushNode`, `../brushNode.ts`). Approved and published 2026-09-22 | `docs/video-demos/brushes.md` |
| `getting-started.ts` | "Getting Started" Handbook clip; paints on the node Enter makes (`{ created: "image" }`). Approved and published 2026-09-22 | `docs/video-demos/getting-started.md` |
| `animation.ts` | "Animation" Handbook clip; the title bar's Play runs the board clock (`titleBar`). Approved and published 2026-09-22 | `docs/video-demos/animation.md` |
| `subgraphs.ts` | "Subgraphs" Handbook clip; Cmd+G, a `doubleClick` in, the breadcrumb out. Approved and published 2026-09-22 | `docs/video-demos/subgraphs.md` |
| `code-nodes.ts` | "Code Nodes" Handbook clip; a Shader (SL) edit committed on the take clock (`codeEditClock`). Re-shot for SL stage 4 (the GLSL take was approved and published 2026-09-22); the SL take approved 2026-09-25 and published 2026-09-30 | `docs/video-demos/code-nodes.md` |
| `painting-quickshape.ts` | "Painting (QuickShape)" inline clip; paint steps with `hold`. Approved and published 2026-09-22 | `docs/video-demos/painting-quickshape.md` |
| `files.ts` | "Files & Library" Handbook clip; a Magerie Library brush dropped from the omni menu. Approved and published 2026-09-22 | `docs/video-demos/files.md` |
| `timelapse.ts` | "History & Timelapse" Handbook clip; the popover opens from the gear badge, not Cmd+Shift+T. Approved and published 2026-09-22 | `docs/video-demos/timelapse.md` |
| `animation-flipbook.ts` | "Animation (Flipbook section)" Handbook clip, on a 16:9 Flipbook canvas. Approved and published 2026-09-22 | `docs/video-demos/animation-flipbook.md` |
| `materials.ts` | "Materials & Lighting" Handbook clip; Shift+Alt+drag (gap C) on Material Preview. Approved and published 2026-09-22 | `docs/video-demos/materials.md` |
| `frames.ts` | "Frames" Handbook clip; R / O / V / T by key, a `type` step, a dark artboard. Approved and published 2026-09-22 | `docs/video-demos/frames.md` |
| `video.ts` | "Video" Handbook clip; two Magerie-made clips (`../footage.ts`), trim, Dissolve, Play across the cut. Approved 2026-09-23 | `docs/video-demos/video.md` |
| `painting.ts` | "Painting" Handbook hero clip: layers shown by use (paint, add a layer, paint on top, blink the layer under) | `docs/video-demos/painting.md` |
| `selection.ts` | "Selection & Transform" Handbook clip; `L` lasso + `Cmd+T` transform, the proof clip for gap J | `docs/video-demos/selection.md` |
| `retouch.ts` | "Retouch & AI" Handbook clip, the heal beat; Alt-click source anchor (gap C proof) | `docs/video-demos/retouch.md` |
| `paint-a-watercolor-wash.ts` | "Paint a watercolor wash" recipe clip: two wet strokes that bleed at the seam | `docs/video-demos/paint-a-watercolor-wash.md` |
| `stroke-feel.ts` | Not a Handbook clip: A/B sample for judging stroke motion (`../human.ts` vs `MAGERIE_STROKE_MOTION=legacy`) | none |
| `index.ts` | `SHOTS` registry keyed by `shot.name`, `DEFAULT_SHOT` |

## Adding a clip

1. Write `./<name>.ts` exporting a `Shot` whose `name` is the slug you will pass as `MAGERIE_SHOT`.
2. Build nodes with `createGraphNode` (sizes from `calculateNodeMinSize`) and derive `layout` from those nodes, never from hand-typed sizes.
3. Register it in `index.ts`.
4. Write the beat sheet under `docs/video-demos/<name>.md`, then record with `MAGERIE_RECORD=1 MAGERIE_SHOT=<name> ./test.sh --filter "video recorder"` and encode with `scripts/encode-demo.sh <name>`.
