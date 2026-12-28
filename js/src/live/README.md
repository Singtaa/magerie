# live/

A listener set with a live mode (#1321). While a gesture is on, a subscriber that can write its own native element does so (`setTextureId`, `setText`, a style), and its React update waits; when the gesture ends, each waiting update runs once, in one batch, so React's state matches what the elements show. Subscribers without a writer are notified as always.

Why: a drag notifies on every move or pipeline flush. A React render for each costs allocations, and through them the collector's pauses: on the paint board, the previews' renders were about 950 allocations a move. A native write costs a handful.

`createLiveCell(initial)` is one value a gesture holds, on such a set (`get`, `set`, `subscribe`, `setLive`). `useLiveValue(subscribe, read, write, key?)` is the React side: it returns React's value, writes through `write` during a gesture, and keeps what the element shows apart from React's value (the second rule below).

**Dependencies:** React (`useLiveValue` only).

**Usage:**

```ts
const listeners = createLiveListeners(() => batchFn)     // batchFn may be set later
const off = listeners.subscribe(() => setValue(read()), () => {
    const el = findMyElement()
    if (!el) return false                                // no element yet: React now
    el.setTextureId(read())
    return true
})
listeners.setLive(true)                                  // a gesture starts
listeners.notify()                                       // writers run, their React waits
listeners.setLive(false)                                 // one React update each
```

**Users:**
- the `PlaybackStore`'s main listeners (`js/src/pipeline/PlaybackStore.ts`), live while the pipeline's gesture flag is on (the gesture fast lane holds it, `js/src/app/gestureFastLane.ts`). NodePreview's and MaterialPreviewNode's texture subscriptions bring a writer (`useNodeOutputTexture`, on `useLiveValue`);
- `NodeSliderRow`'s drag value (`js/src/components/nodes/sliderLive.tsx`, a live cell), live from pointer down to the drag's end; the value text and the track's fill and handle write themselves;
- `NumberControl`'s bar (`js/src/node-graph/controls/NumberControl.tsx`, a live cell): the value text and the fill;
- `ToneCurveEditor`'s point drag (a live cell): the curve's `d` and the dragged point.

**Rules:**
- A writer writes only its own subscriber's elements. When it writes, the subscriber's React state is stale until live ends. The stale prop is unchanged, so a re-render does not write it back (`prepareUpdate` sees no change).
- A subscriber keeps what its element shows apart from its React value. A value that comes back to React's mid-gesture must be written again, as must one that equals it when live ends: React sees no change and would leave the writer's last value on screen (`useLiveValue`'s `shownRef`).
- Every path that ends a gesture must call `setLive(false)`, a cancelled one included. For the pipeline that is the fast lane's `restore()`: a commit, its watchdog, or dispose. For a slider row: release, lost capture (a release outside the window, focus loss) and unmount.
- `useLiveValue`'s `subscribe` must be stable (one per source), or it re-subscribes every render.
