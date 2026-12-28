# js/src/node-graph/video/

node-graph's video domain (#926 A10): the board UI of the video and audio
nodes. The model and logic they draw on (timeline edits, wiring rules, signal
channels, clip raster maths, media probing) are the video engine's,
`js/src/video/`.

## Contents

- Node bodies: `VideoProxyNode.tsx`, `AudioSourceNode.tsx`,
  `VideoRenderNode.tsx`, `VideoTimelapseNode.tsx`, `VideoMonitorNode.tsx`
  (with `MonitorGizmoOverlay.tsx`), `VideoTimelineNode.tsx`.
- The Timeline's chrome: `timelineChrome.tsx` (ruler, lanes, clip pills),
  `timelineView.ts`, `TimelineInspector.tsx`,
  `TimelineSettingsPanel.tsx`.
- `videoFilmstrip.ts`: the clip pills' filmstrip texture cache.
- `useVideoPlaybackSession.ts`: the native playback session a body runs
  (descriptor-gated create/destroy, the status poll, the transport). Its
  `status` (playing, duration) re-renders the owner only on play, pause or
  a new duration; the per-poll time is `clock`, a `LiveValue`.
- `liveValue.ts`: `LiveValue`, a value that changes several times a
  second (a session's time, the Timeline's playhead). Only the small leaves
  that show it follow it (`useLiveValue`), so a playing Monitor's poll never
  re-renders a Monitor or Timeline body (#1056).
- `FrameFailureNote.tsx`: over a preview whose session gave up on a frame
  (`frameFailure`, #1476); every body with a session shows it.
- `SessionTimeScrub.tsx`: a session's scrub slider and timecode, the leaf
  the Monitor and the Proxy preview bar share.

## Boundary

The rest of node-graph reaches this folder only through `index.ts`:
- `registerVideoNodeBodies()`, which `nodeBodies.ts` calls. Each body
  registers with its size where the definition's sizing is `{ kind: "body" }`
  (the Video Timeline: its height follows its tracks).
- `useVideoPlaybackSession`, which node-graph's entry re-exports.

node-graph's `testing.ts` re-exports the filmstrip's `_xForTests` hooks
directly. The layers gate (`scripts/check-module-dag.mjs`, `SUBMODULES` and
`CORE_TO_DOMAIN`) fails an import past `index.ts` and counts the core's
imports here, shrink-only. `node-body-sizes.test` pins every body-sized
definition's size on the app's boot path.

Shared with other domains, so kept in node-graph core:
`videoNodeShared.ts` (the Timeline chrome sizes, the drop plan, stale-wire
check), `controls/AudioAuditionStrip.tsx` with `videoWaveform.tsx` (the
generic node body's audio strip), `hooks/useTimelineWiring.ts` (port layout
reads it), `hooks/useTimelineWheel.ts` and `hooks/useTimelineMiddlePan.ts`
(the Frame's keyframe sheet zooms and pans with them too) and `screenRect.ts`.

## Dependencies

node-graph core (hooks, controls, `videoNodeShared`, `nodeBodyRegistry`), the
video engine, pipeline, components, theme.
