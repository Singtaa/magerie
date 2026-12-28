# Pipeline Hooks

React hooks for integrating the processing pipeline with UI components. Provides reactive state, automatic execution, animation playback, and throttled texture updates.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `UsePipelineOptions`, `UsePipelineResult`, `GraphNodesListener`, `GraphNodesTarget` |
| `graphNodesListener.ts` | `setGraphNodesListener`: hears the node ids each `setGraph` / `addNode` gives the pipeline (the App's #804 eviction persister stages a returning node's saved layers there) |
| `usePipeline.ts` | Main pipeline hook, playback display hook, state subscription hooks, node output hook, `swapRetainedTextureSet` |
| `useFedFilterFrame.ts` | The board preview of a filter fed a video (#1060): the frame at its source's position (a Flipbook's selected frame, a Monitor's or Timeline's paused playhead, else the board clock), decoded once and kept, with the video's region steps run on it; an edit re-runs the steps on the kept frame |

## Hooks

| Hook | Purpose |
|------|---------|
| `usePipeline(options?)` | Full pipeline integration: graph management, execution, animation, cache |
| `usePlaybackDisplay(subscribe)` | Subscribe to playback-hot values (currentTime, textures, driven params) in a child component |
| `useFedFilterFrame(store, nodeId, maxDim, fed, position?, readoutPort?)` | A filter fed a video (`fed` and `position`, from the board's slot facts; video/fedPosition.ts): its filtered kept frame (owned by the hook), or undefined; re-runs on the store's live revision. Rendered, its video has no steps and the render's own frame shows. `readoutPort`: the input the node's readout shows, probed on each run into `store.setFedInput` |
| `readFedPosition(store, position, guid)` | The time a fed position names now, and whether its playhead plays (undefined while there is no playhead to read). The preview above and the step into a Subgraph (app/seedEnteredInputs) both read the moment through it |
| `swapRetainedTextureSet(gpu, held, nodeId, ids?)` | Plain function: retain the new display-layer texture set, then release the old one (retain-before-release so a shared id never hits zero); ids are an array because one handle wired to two ports must be counted twice |

## Usage

```tsx
import { usePipeline, usePlaybackDisplay } from "../pipeline"

// In the App component: controls the engine, no hot re-renders
const {
    setGraph,
    updateNodeParams,
    play, pause,
    isPlaying,
    subscribePlayback,  // Pass to child component
} = usePipeline({ autoExecute: true, debounceMs: 100 })

// In a child component: only this subtree re-renders on playback ticks
const { currentTime, drivenParamValues, nodeOutputTextures } = usePlaybackDisplay(subscribePlayback)
```

## Playback Architecture

The playback system is designed to avoid re-rendering the entire App tree on every animation tick (~30fps). Hot values (`currentTime`, `drivenParamValues`, `nodeOutputTextures`) are stored in refs inside `usePipeline` plus a `PlaybackStore` (`../PlaybackStore.ts`, which lets registered native callbacks mutate elements directly during playback) and delivered to subscribers via a callback pattern:

1. `usePipeline` manages the animation loop (chained `setTimeout(tick, 32)`)
2. Each tick updates refs and schedules a throttled flush
3. The flush notifies subscribers via `subscribePlayback` callbacks
4. Subscriber components (via `usePlaybackDisplay`) hold their own React state
5. Only the subscriber subtree re-renders: App, titlebar, tabs, sidebar stay untouched

GPU texture lifecycle: the flush moves each texture from a pending to a committed display-layer retain, and releases the previously committed ids only AFTER the store update delivers the new IDs, so the native `ImageElement` never holds an evicted texture.

## Dependencies

- `../NativePipelineEngine` -- JS shim over the native scheduler (post-#141 P5)
- `../types` -- Pipeline state, output, and error types
- `../PlaybackStore` -- external store for playback-hot values
- `../../graph-model` -- Connection type
- `../../document` -- NodeType, NodeParamsMap
- `../../nodes` -- node registry for per-frame driven-param resolution
- `../../reconciler` -- `flushSync` for the stop-playback sync
