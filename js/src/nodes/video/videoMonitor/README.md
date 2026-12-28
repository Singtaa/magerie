# videoMonitor (Video Monitor)

Preview player for any video composition. Shared design: [`../README.md`](../README.md).

- **Ports:** `in-video` -> `out-video` pass-through (pure JSON descriptor, so deliberately NOT `isPassThrough`: that flag is about GPU handle refcounts).
- **Params** (category OUTPUT, `paramsVersion: 1`, custom body): `loop` (the transport's loop toggle, next to play: native gapless auto-loop via `setLooping`, applied live), `volume`, `muted`. Transport state is local to the body, not params.
- **Executor:** forwards the input composition unchanged.
- **Body:** `node-graph/video/VideoMonitorNode.tsx` owns the native playback session (`magerie.video.*`, via the shared `useVideoPlaybackSession` hook), binds its output texture, and renders the floating transport pill. Search aliases: player, playback, viewer, preview.
- **Files:** `definition.ts` only.
