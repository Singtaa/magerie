# JavaScript Node

A general-purpose script node. You declare typed inputs and outputs in the
source, write a setup body that wires them up, and optionally register an
`onFrame` callback that the playback clock drives. Outputs can be any port
type, including `renderer2d` (a deferred paint, consumed by a Renderer2D node),
`image`, `number`/`vector*`/`color`, and `text` - so the node is equally a live
renderer, a data/compute node, or a side-effect script.

## Execution model

Execution is **manual**. Nothing runs on load or on a code edit. The setup body
runs when you:

- press **Run** on the node's pill (runs that one node once), or
- press global **Play** (runs every JavaScript node's setup, then drives their
  `onFrame` callbacks each frame).

The setup body runs **once per run**. A `draw` recipe gets the live `time` each
frame (so pure-time motion needs nothing else - the downstream Renderer2D
re-runs the recipe). Use `onFrame((time, dt) => …)` when you need to advance
state with `dt` (physics, accumulation) or update a data output over time.

Every `//@input` / `//@output` name becomes a top-level **handle** in your code
(no `inputs.` / `outputs.` namespace), plus an injected `onFrame(cb)`:

```js
//@input  float speed 0..5 = 1
//@output renderer2d preview 480x360
//@output float      phase

// setup: runs once on Run / Play
let angle = 0

// renderer2d output: configure the paint recipe. `time` is the live clock;
// `angle` is state advanced by onFrame below.
preview.draw((ctx, time) => {
    ctx.fillStyle = `hsl(${time * 40}, 60%, 12%)`
    ctx.fillRect(0, 0, preview.width, preview.height)
    ctx.translate(preview.width / 2, preview.height / 2)
    ctx.rotate(angle)
    ctx.fillRect(-20, -20, 40, 40)
})

// onFrame: advance state with dt (speed-driven) and write a data output
onFrame((time, dt) => {
    angle += dt * speed.value      // inputs are read live via .value
    phase.value = Math.sin(angle)
})
```

### Injected API

- **inputs** - each `//@input` is a handle; `speed.value` reads the live
  connected value (refreshed each execute). Image inputs are
  `{ textureId, width, height }`; `float` is a number; `vec2/3/4` are
  `{x,y[,z[,w]]}`; `color` is `{r,g,b,a}`.
- **renderer2d output** - `out.draw((ctx, time, opts) => {…})` registers a
  deferred paint recipe (the downstream Renderer2D re-runs it each frame, so
  using `time` here animates with no onFrame). `out.width` / `out.height` carry
  the declared size; `opts` is the full DrawOpts (viewport, pixelRatio, …).
- **data / image output** - write `out.value = …`. Data takes the value; image
  takes `{ textureId, width, height }` produced via `gpu.*`. (A bare
  `out = …` can't work - it wouldn't escape the script - so outputs are handles.)
- **`onFrame(cb)`** - register a per-frame callback `(time, dt) => {…}`. Driven
  by the global playback clock. A node with an active `onFrame` is dynamically
  time-dependent (it re-executes each frame while playing).
- **`magerie.ops` / `magerie.generators`** - the node library as functions:

  ```js
  let { noise } = magerie.generators
  let { mul, blur } = magerie.ops
  out.value = blur(mul(noise("voronoi", 7), noise("simplex", 2)), 4)
  ```

  Results are plain `{ textureId, width, height }` images: pass them to other
  ops, assign to an `image` output, or `ctx.drawImage(img, x, y)` them inside
  a draw recipe. Calls are memoized per node (same params = same texture, no
  re-dispatch) and every script-created texture is freed when the arm ends
  (next Run, Stop -> Play, node delete). The rest of the global `magerie`
  namespace is reachable through the same object. Full model + call
  convention: [`../../scriptapi/README.md`](../../scriptapi/README.md).

A node with no `//@output` and no `onFrame` is a one-shot side-effect script
(it runs its body on Run / Play and produces nothing).

## Directives

Declared as line comments, parsed statically (so the node's ports are known
without running the code):

```
//@input  <type> <name> [<min>..<max>] [= <default>]
//@output <type> <name> [<width>x<height>]
```

- `//@input` types: `image | frames | float | vec2 | vec3 | vec4 | color`. A `frames` input is an `imageArray` port (a Flipbook's Frames): its value is the list (`count`, `width`, `height`, `holds`, `revision`) and `frame(i)`, which decodes one saved frame on demand and releases it on a microtask after the call that read it, so a recorded draw still has it when Renderer2D replays (`framesBinding` in `executor.ts`). Pinned by `js/tests/javascript-node-frames.test.tsx`.
- `//@output` types are `renderer2d | image | float | vec2 | vec3 | vec4 | color | text`. Use `frames` only for inputs.
- A `renderer2d` output takes an optional inline render size
  (`//@output renderer2d preview 800x600`); omit it to fall back to the default
  (480x360). The size is per output, so multiple `renderer2d` outputs can each
  have their own.

Reserved names: `onFrame`, `magerie`, and anything starting with `_` (`RESERVED_NAMES` in `js/src/nodes/sourceDirectives.ts`).

## Notes

- Connect a `renderer2d` output to a **Renderer2D** node to bring the live
  canvas into the image graph. `image` outputs connect straight to image inputs.
- **Baking to video is a fresh deterministic run (#422).** An Image to Video node
  bake re-arms the node (setup re-runs, onFrame state resets), steps the clock
  at exactly `i / fps`, and pins onFrame's `dt` to `1 / fps` (bypassing the
  wall-clock dt clamp). Same graph + same settings = the same video, and
  bake == Play as long as the animation is a pure function of the stepped
  clock: `draw(time)` or onFrame integrating `dt`. Wall-clock reads
  (`Date.now()`) in scripts break that contract.
- Per-pixel work belongs on the GPU (`gpu.*`), not in a JS loop - QuickJS is
  10-50x slower than V8 on numeric loops.
- User code runs in the QuickJS global scope with access to the native API; a
  shared `.mage` only executes it on explicit Run / Play, never on load. A Run
  arms through the Run button's runtime request (`requestJavaScriptRun`), never
  through params: a saved `_runNonce` (in a file, a library item, a paste, an
  agent's write) arms nothing (#1383).

## Files

- `definition.ts` - node definition (`code` param only; ports are entirely directive-driven). Agent buttons: **Run** (`completion: pipeline-idle`) and **Sync Ports**.
- `executor.ts` - `executeJavaScript`, `probeJSCompile`, arm lifecycle (`requestJavaScriptRun`, `clearJavaScriptArm`, `clearAllJavaScriptArms`, `pruneJavaScriptArms`, `bumpJavaScriptPlayEpoch`), onFrame registry (`hasActiveOnFrame`, `getActiveOnFrameNodeIds`), runtime-error sink (`setJavaScriptRuntimeErrorSink`, `getJavaScriptRuntimeError`), document-trust gate (`setJavaScriptDocumentTrusted`, `isJavaScriptDocumentTrusted`, `setJavaScriptTrustBlockedHandler`), `DEFAULT_JS_CODE`
- `playback.ts` - `armJavaScriptNodesForPlay` / `resetJavaScriptArmingForStop` (global Play / Stop hooks)
- Directive parsing: `js/src/nodes/sourceDirectives.ts`; op library: `../../scriptapi/`
