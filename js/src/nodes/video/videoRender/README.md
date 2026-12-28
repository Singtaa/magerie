# videoRender (Image to Video)

Bakes the upstream IMAGE graph over a duration into an in-document video, then behaves as a video source (#419 V2). Shared design: [`../README.md`](../README.md).

- **Ports:** `in-image` -> `out-video`.
- **Params** (category INPUT): `durationSec` 3, `fps` 30, Render button (a bake with any frame that is not opaque also writes a luma-matte asset, `bakeMatteRef`, so our compositors reconstruct transparency, #1066; see `docs/archive/reviews/alpha-spike-419.md`); bake metadata `assetRef`, `sourceGuid`, `width`/`height`, `bakeDurationSec`, `bakeFps`, `bakeUpstreamId`, `bakeGraphHash`, `lastBakeAt` (the MCP completion signal).
- **Executor:** pure; single-clip descriptor over the extracted baked asset; until rendered, a video with no tracks that names the node (`pendingVideo`, #1060), so a Monitor it feeds offers its Render. The bake runs app-side (`app/useVideoRender.ts` drives the native frameExport loop, stepping the script clock at i/fps so bake == Play only for clock-pure scripts).
- **Body:** `node-graph/video/VideoRenderNode.tsx` (preview plays the node's own baked descriptor). Under Duration, a chip offers the length the feed has by itself (`bakeFeedNaturalSec`, the Timeline drop's rule: a script's //@duration, a Particles Loop, a Frame's animation) when it differs.
- **Files:** `definition.ts`, `index.ts`.
