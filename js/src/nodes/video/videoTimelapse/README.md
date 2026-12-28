# videoTimelapse (Timelapse)

Bakes the connected Image node's paint history into an in-document timelapse video, then behaves as a video source (#458 P1, extended by the #461 recording log). Shared design: [`../README.md`](../README.md).

- **Ports:** `in-image` (must be an Image node) -> `out-video`.
- **Params** (category INPUT): `targetDurationSec` 30, `holdLastSec` 2, `pacing` (`fit` resamples history onto the duration; `asDrawn` replays at drawn speed and needs the recording log's timing, else bakes as fit), `maxGapSec` 3 (asDrawn pause trim), Render button; bake metadata `assetRef`, `sourceGuid`, `width`/`height`, `bakeDurationSec`, `bakeFps`, `bakeFrameCount`, `bakePacing`, `bakeMaxGapSec`, `bakeUpstreamId`, `bakeHistoryHash`, `lastBakeAt`.
- **Executor:** pure; single-clip descriptor over the extracted baked asset; until rendered, a video with no tracks that names the node (`pendingVideo`, #1060), so a Monitor it feeds offers its Render. The bake runs app-side (`app/useTimelapseBake.ts` reads the recording log, or the undo history through one native history walk (`beginHistoryWalk` / `historyWalkFrame`, `renderHistoryFrame` as the fallback, #766 P2-3), into the frameExport API; pacing math in `js/src/video/timelapsePlan.ts`).
- **Body:** `node-graph/video/VideoTimelapseNode.tsx` (fixed-size stack: preview, duration, hints, button).
- **Files:** `definition.ts`, `index.ts`.
