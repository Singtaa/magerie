# progress/: JS Side of the Progress System

UI + ergonomic helpers around `magerie.progress.*` (the native registry: see `src/core/progress/README.md`).

## Files

- `types.ts` - shape file: `ProgressEntry`, `ProgressOptions`, `ProgressHandle`, `ChunkOptions`
- `runWithProgress.ts`, `runChunked.ts` - helpers below
- `useProgressEntries.ts`, `ProgressToasts.tsx` - React side

## Pieces

### Helpers (no React)

**`runWithProgress(options, body)`**: wraps an async op in a registry entry. Handles `start` + `done` (success) / `fail` (thrown) automatically. The body receives a `ProgressHandle` with `update(current)` and `cancelled()`. Use for any op where you control the loop and want progress.

```ts
await runWithProgress({ label: "Importing", total: files.length }, async (h) => {
    for (let i = 0; i < files.length; i++) {
        if (h.cancelled()) break
        await processFile(files[i])
        h.update(i + 1)
    }
})
```

**`runChunked(items, fn, options)`**: convenience for iterating a collection. Internally calls `runWithProgress`. Chunks items by `chunkSize` (default 1) and yields to the event loop between chunks (via `setTimeout(0)`, deliberately not `requestAnimationFrame`: it yields to whatever is queued now instead of waiting for the next paint tick) so the UI paints progress. Returns the array of results.

```ts
const refs = await runChunked(files, async (f, i) => embedFile(f),
                              { label: "Embedding images" })
```

**Cancellation** is cooperative: `magerie.progress.cancel(id)` flips a flag; the body has to check `cancelled()` and break. `runChunked` checks between chunks; partial results are returned.

### React

**`useProgressEntries()`**: hook that subscribes to the registry on mount and returns the current entries snapshot. Re-renders on every change.

**`<ProgressToasts />`**: bottom-right toast stack, mount once at the app root. Each entry renders as one toast:

- **500 ms grace** before first appearance (brief ops never flash).
- **Hold + fade** on terminal: done holds 1.5 s, failed 4 s, cancelled 1 s, then fades out and calls `magerie.progress.clear()`.
- **Indeterminate** entries (`total === 0`) render with a static partial fill: no marquee animation in v1.
- **Error** state shows the error message + red border.

The container sets `pointerEvents: "box-none"`: the container itself is click-through, the toasts inside stay hittable (implemented natively since #630; before that it degraded to `"auto"`).

App mounts it in the notice layer of `APP_LAYERS` (`styles/appLayers.ts`, #1044): above the dialogs, so a dialog's own action shows its toast (About's Check for Updates, `app-layers.test`), and below what the person opened: the title bar's menu and popovers, dropdowns, right-click menus and tooltips draw and take clicks above it (`titlebar-menu.test`).

## When to use what

- One-off blocking op with known total → `runWithProgress`
- Iterating a collection → `runChunked`
- Long-running native op that just needs reporting → call `magerie.progress.*` directly from native (the JS side never sees it; the toast renders from the snapshot)
- A status badge / footer counter showing "3 ops in progress" → `useProgressEntries`

## Threading note

Native producers on worker threads must marshal mutations to the main thread before calling `Update`: same convention as `WebSocketBindings`. The native registry is thread-safe but bindings' subscriber callbacks fire on whichever thread mutated, and JS isn't safe to call off the main thread. The JS-side helpers here all run on the main thread already, so this only matters when future C++ subsystems wire up progress reporting from worker threads.
