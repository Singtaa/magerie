# Reconciler

Connects React to native Magerie elements. This is the bridge between the React component tree and the C++ element system rendered via Metal/DirectX.

## Architecture

```
React props -> hostConfig.ts -> styleApply/ -> native element methods
                                     |
                              enumResolvers.ts
                              (string -> native enum)
```

1. **React reconciler** calls into `hostConfig.ts` to create, update, and remove elements
2. **hostConfig** delegates style application to `styleApply/`
3. **styleApply/** converts TypeScript style objects to native element method calls, using `enumResolvers.ts` to map string values (e.g., `"center"`) to native enum constants
4. **transitions/** applies CSS-like transition animations when style properties change

## Files

| File | Description |
|------|-------------|
| `renderer.ts` | React reconciler instance, `render()`, `unmount()`, `createApp()`, `flushSync`, `batchedUpdates`, `flushPassiveEffects`, `getFiberRoot`, the input dispatch runner (below) |
| `hostConfig.ts` | React reconciler host configuration (element creation, prop updates, tree operations) |
| `styleApply/` | Per-element style application modules (view.ts, text.ts, path.ts, image.ts, icon.ts, grid.ts, terminal.ts, shared.ts) |
| `enumResolvers.ts` | Resolves string style values to native enum constants |
| `transitions/` | CSS-like transition system for animating style property changes |
| `types.ts` | Shape file: `CreateAppOptions`, `ParsedTransition`, etc. |

## Public API

```tsx
import { createApp } from "../reconciler"

createApp(<App />)
createApp(<App />, { nativeTitlebar: true })
```

| Export | Description |
|--------|-------------|
| `createApp(element, options?)` | Mount app with optional native titlebar |
| `render(element, container)` | Render React element into a native container element (one root per container) |
| `unmount(container)` | Tear down the React tree rendered into `container` |
| `flushSync(fn)` | Execute callback synchronously and flush updates |
| `batchedUpdates(fn)` | Run `fn` as one batch: its setStates render once, at the end (a timer or rAF otherwise renders each on its own) |
| `flushPassiveEffects()` | Flush pending passive effects (useEffect) |
| `getFiberRoot()` | Returns the current FiberRoot (used by Inspector) |
| `getCommitCount()` | Commits since launch; tests read it around one injected event to pin one render per dispatch |
| `resolveFontWeight` / `resolveFontStyle` / `parseAngle` / `parseTransformOrigin` | Style enum / value resolvers (re-exported from `enumResolvers`) |

## One React batch per input dispatch (#784)

The root is a LegacyRoot, where a `setState` outside React's own batching renders and commits on its own, before it returns. Native input therefore runs each dispatch step inside one `reconciler.batchedUpdates`: at load, `renderer.ts` registers `runInputDispatch` with `magerie.setInputDispatchRunner`, and native (`App::RunInputDispatch`, kinds in `src/core/input/InputDispatch.h`) calls it around each step.

- Every `setState` made by the handlers one dispatch reaches (the target, its ancestors while bubbling, a global key handler) renders once, at the end of the dispatch, still inside the native call. This is how ReactDOM batches one dispatched event.
- Inside a handler, a `setState` has not rendered yet. Later handlers in the same bubble run the closures they had before the event, as in ReactDOM. Code that really needs the render before it continues calls `flushSync`.
- The steps a browser dispatches as separate events stay separate batches: hover enter/leave, focus, the pointer event, the click after an up (`onClick` / `onPress` on a box), the capture loss. So a click still sees what its pointer-up rendered.
- A discrete dispatch (key, text input, pointer down / up / cancel, click, focus, modifier, menu command, file drop) also runs the passive effects still pending when it starts (a timer's, a promise's) before its handlers, and its own batch's effects before it returns, as React 18 does for a discrete event. So its handlers see every earlier commit's effects, and the next event's handlers see its own. The continuous kinds (hover, pointer move, capture loss, scroll, pinch; `InputDispatchDefersEffects`) leave their effects to the next render, as before, so a drag or a stroke gains no render per move. Without this a LegacyRoot ran key N's effects only in key N+1's batch, after key N+1's handlers: `useTextEditModel`'s external-change effect then reset the caret to 0 from the third fast key on (tree i6).
- A handler that calls a state-changing helper twice (Settings' Reset all looping `removeUserOverride`) gets no render in between: a helper that reads a render-synced ref has to advance the ref itself (`KeybindingsProvider`).
- A dispatch inside another (`setFocusByTestId` from a handler, say) joins the outer batch.
- An agent server request (MCP, the `magerie` command) is one dispatch too (`AgentRequest`, #712): a `graph_action` of N edits renders the board once, at the end of the request, not once per edit. Its synchronous part is covered; a deferred tool call (an awaited button press) continues in promise continuations, outside the batch.
- Injected input is the exception to joining: every `inject*` binding holds `InjectedInputScope`, so each dispatch it makes runs as its own step that commits before the next (the runner's `nested` argument), even inside an agent request. A `ui_*` drag's down, moves and up are then three kinds of step, as a person's are, and its release sees what the down rendered. Before this, a ui drag inside one request was one batch: a Slider's release put the old value back and a wire drop found no drag. Dispatches inside an injected step still join it. No layout pass runs between steps (none runs between injected events at depth 0 either), and `MAGERIE_INPUT_STATS` counts the nested steps per kind (`nested=`).
- Timers, rAF, MainThreadQueue callbacks, promise continuations and effects are not input dispatches and are unchanged.
- `inputDispatchOrigin()` says whose input the code running now answers, by the outermost dispatch's kind: `"agent"` inside an agent request (its injected ui_* steps included), `"person"` inside any other, `null` outside every dispatch. `mcp/agentSession.ts` tells who made a history step by it.
- `MAGERIE_INPUT_BATCH=0` runs every dispatch unbatched (A/B runs). `MAGERIE_INPUT_STATS=<file>` appends, at exit, one line per kind: dispatches, those with 1+ and 2+ commits, the most in one.

Pinned by `js/tests/pen-down-render-isolation.test.tsx` and, for agent requests, `js/tests/mcp-graph-action-one-render.test.tsx`.

## Dependencies

- `styles/` - Style type definitions
- React reconciler (`react-reconciler` package)
- Native `magerie` global for element creation
