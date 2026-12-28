// Output is checked in at docs/script-api.md: run `npm run docs:scriptapi`
// (in js/) after changing specs or node schemas.

import { describeScriptAPI } from "./describe"
import type { ScriptOpDoc } from "./types"

/** Served via MCP `magerie://docs/script-api`, ahead of the generated
 *  reference. The grammar must track `sourceDirectives.ts` and the JavaScript
 *  node README. */
export function generateAgentScriptGuide(): string {
    return `# Writing JavaScript Node Code

## Execution model

- Execution is MANUAL: nothing runs on load or after a code edit. Trigger the
  node's \`run\` button (MCP: graph_action triggerButton, buttonKey "run",
  optionally awaitCompletion: true), or the user presses Run / global Play.
- The setup body runs once per run. A \`renderer2d\` draw recipe receives the
  live \`time\` every frame afterwards, so pure-time motion needs nothing else.
- \`onFrame((time, dt) => { ... })\` registers a per-frame callback for
  stateful motion (dt integration). Prefer pure functions of \`time\` where
  possible - they bake to video exactly.

## Directives - tweakable controls

Declare inputs/outputs at the top of the code. Every \`//@input\` becomes an
input PORT with an auto-generated control (slider, color picker, ...) that the
user tweaks WITHOUT editing code - always prefer an \`//@input\` over a
hard-coded constant for anything worth adjusting. Each name becomes a
top-level handle in the script (read inputs as \`name.value\`).

\`\`\`
//@input float speed 0..5 = 1      -> slider min..max with default; speed.value is a number
//@input float count = 3           -> number field (no slider bounds)
//@input color tint = #ff8800      -> color picker; tint.value = { r, g, b, a } in 0..1
//@input vec2 offset = (10, 20)    -> offset.value = { x, y }; vec3 / vec4 similarly
//@input image source              -> image port; source.value = { textureId, width, height }
//@input frames clip               -> frames port (a Flipbook's Frames); clip.value = { count, width,
                                      height, holds, frame(i) }; frame(i) = { textureId, width, height },
                                      good until the call that read it ends (setup, onFrame, a draw):
                                      read it again in each draw, never keep it
//@output renderer2d out 640x360   -> canvas draw output: out.draw(...), out.width / out.height
//@output image result             -> set result.value = { textureId, width, height }
//@output number phase             -> set phase.value = 0.5 (also vec2/3/4, color, text)
//@resolution 512x512              -> declared raster size for image work
//@duration 4                      -> intended animation length in seconds; the Image to Video
                                      node offers it as the bake duration
\`\`\`

## Drawing and determinism

- \`out.draw((ctx, time) => { ... })\` - \`ctx\` is a canvas2d-style context:
  \`fillRect\`, \`fillText\` (set \`ctx.font = "bold 64px sans-serif"\`),
  \`measureText\`, \`drawImage\`, paths, transforms, gradients, \`save/restore\`.
- DETERMINISM RULE: never use \`Math.random()\` or \`Date.now()\`. Baking to
  video re-runs the script with \`time\` stepped at i/fps; bake == Play only
  when the animation is a pure function of the clock. Use \`magerie.anim\`
  (seeded, pure) for jitter/easing/typewriter effects.
- \`magerie.generators\` / \`magerie.ops\` expose the node library as functions
  (see the API reference below). Results are \`{ textureId, width, height }\`.

## Performance - prebake shapes, blit in the frame loop

The draw recipe runs EVERY frame, and per-call ctx costs are wildly
non-uniform (macOS lowering path):

- EXPENSIVE per call: every path op (\`stroke\`, \`arc\`+\`fill\`, \`clip\`)
  and every gradient/pattern fill - each one rasterizes a CANVAS-SIZED CPU
  mask. A few dozen per frame lags the whole app.
- \`drawImage\` allocates a resize texture whenever the drawn size in DEVICE
  pixels (2x the user-space width/height you pass) differs from the source
  texture's pixel size.
- CHEAP: solid-color \`fillRect\`, \`drawImage\` at an exactly size-matched
  destination, \`fillText\` (rasters are cached).

Fast recipe shape: generate every shape ONCE in the setup body
(\`sdfShape\` for rotated capsules/circles/rings, \`blur\` on a circle for
soft glows, \`noise\` at full device resolution) at the exact device size it
will be drawn at - quantize animated sizes to a few buckets and pick a
bucket per frame. Keep the frame loop to solid fillRects, size-matched
drawImage blits, fillText, and numeric \`globalAlpha\`; precompute per-item
constants and color strings at setup, and never build strings or gradient
objects inside the draw callback.

## Worked example - tweakable animated text (bakes to video)

\`\`\`js
//@input float speed 0.2..3 = 1
//@input float size 16..200 = 64
//@input color textColor = #ffffff
//@input color bg = #101828
//@output renderer2d out 640x360
//@duration 4

const MESSAGE = "MAGERIE"

out.draw((ctx, time) => {
    const t = time * speed.value
    const { r, g, b } = bg.value
    ctx.fillStyle = \`rgba(\${r * 255}, \${g * 255}, \${b * 255}, 1)\`
    ctx.fillRect(0, 0, out.width, out.height)

    // Fade in over 0.5s, hold, fade out over the last 0.8s of the 4s clip
    const alpha = magerie.anim.envelope(t, { fadeIn: 0.5, fadeOut: 0.8, duration: 4 })
    // Typewriter reveal + a slide eased over the first second
    const text = magerie.anim.typewriter(MESSAGE, t, { cps: 12 })
    const slide = 40 * (1 - magerie.anim.ease.outCubic(Math.min(t / 1, 1)))

    const c = textColor.value
    ctx.fillStyle = \`rgba(\${c.r * 255}, \${c.g * 255}, \${c.b * 255}, \${alpha})\`
    ctx.font = \`bold \${size.value}px sans-serif\`
    const w = ctx.measureText(text).width
    ctx.fillText(text, (out.width - w) / 2, out.height / 2 + slide)
})
\`\`\`

Wire the \`out\` port to a Renderer 2D node for a live view (or read it
directly with the MCP read_output tool at any \`time\`), and Renderer 2D's
image output into an Image to Video node to bake the clip for the Video
Timeline.

## Text-effects toolkit

The per-unit primitives: \`magerie.text.layout\` measures and places each
char/word as slots; \`magerie.anim.stagger\` gives each slot's eased progress;
\`magerie.anim.cueAt\` + \`spreadCues\` drive time-synced word highlights.

Karaoke / word-highlight subtitles:

\`\`\`js
//@input color highlight = #ffd400
//@output renderer2d out 1280x240
//@duration 4
const LINE = "WE ARE LAUNCHING EARLY ACCESS"
const CUES = magerie.anim.spreadCues(LINE, { start: 0.4, duration: 3.2 })
// (for real speech timing, hand-author CUES as [{ start, end }] per word)

out.draw((ctx, time) => {
    ctx.fillStyle = "rgba(10, 12, 20, 1)"
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.font = "bold 64px sans-serif"
    const words = magerie.text.layout(ctx, LINE, { x: out.width / 2, y: 140, by: "word", align: "center" })
    const active = magerie.anim.cueAt(time, CUES)
    const h = highlight.value
    for (const w of words) {
        const on = w.index === active.index
        ctx.fillStyle = on ? \`rgba(\${h.r * 255}, \${h.g * 255}, \${h.b * 255}, 1)\` : "rgba(255,255,255,0.85)"
        ctx.fillText(w.text, w.x, w.y - (on ? 6 : 0))
    }
})
\`\`\`

Wrapped subtitle blocks: pass \`maxWidth\` and the block wraps at word
boundaries with per-line alignment; \`slot.line\` drives line-by-line reveals.

\`\`\`js
ctx.font = "bold 44px sans-serif"
const slots = magerie.text.layout(ctx, CAPTION, {
    x: out.width / 2, y: out.height - 140, by: "word",
    align: "center", maxWidth: out.width - 160,
})
for (const s of slots) {
    ctx.globalAlpha = magerie.anim.stagger(time, s.line, { each: 0.3, duration: 0.4 })
    ctx.fillText(s.text, s.x, s.y)
}
ctx.globalAlpha = 1
\`\`\`

Per-character rise-in reveal (any "popular JS text effect" reduces to a
per-slot transform of stagger progress - fade/slide/scale/blur-by-alpha):

\`\`\`js
out.draw((ctx, time) => {
    ctx.font = "bold 72px sans-serif"
    const slots = magerie.text.layout(ctx, "EARLY ACCESS", { x: out.width / 2, y: 200, align: "center" })
    for (const s of slots) {
        const p = magerie.anim.stagger(time, s.index, { each: 0.06, duration: 0.45, ease: "outBack" })
        ctx.globalAlpha = p
        ctx.fillText(s.text, s.x, s.y + 30 * (1 - p))
    }
    ctx.globalAlpha = 1
})
\`\`\`

Lower-third title panel (speaker intro) - the panel springs open, the text
staggers in behind it:

\`\`\`js
//@input float start 0..2 = 0.3
out.draw((ctx, time) => {
    const p = magerie.anim.spring(time - start.value, { frequency: 2.2, damping: 0.65 })
    const panelW = Math.max(0, 460 * p)
    ctx.fillStyle = "rgba(16, 24, 40, 0.88)"
    ctx.fillRect(48, out.height - 150, panelW, 96)
    ctx.fillStyle = "#ffd400"
    ctx.fillRect(48, out.height - 150, Math.min(8, panelW), 96)   // accent bar
    ctx.font = "bold 40px sans-serif"
    const name = magerie.text.layout(ctx, "JANE DOE", { x: 76, y: out.height - 108 })
    for (const s of name) {
        const sp = magerie.anim.stagger(time - start.value - 0.15, s.index, { each: 0.03, duration: 0.3 })
        ctx.globalAlpha = sp
        ctx.fillText(s.text, s.x, s.y)
    }
    ctx.globalAlpha = 1
})
\`\`\`

## Transport

The \`transport\` MCP tool drives the board playback clock (play / pause /
seek / step / status). \`seek\` and \`step\` re-execute the pipeline
deterministically at the new time (Time nodes sample the clock) and park
live Video Monitor sessions at the same t; \`read_output\` with \`time\`
then captures a matching video frame. onFrame-stateful scripts re-run at
the new time but do not replay their tick history - keep motion a pure
function of \`time\` when you need frame-exact scrubbing.

## Errors

- Compile/directive errors come back in the MCP codeSync result when you write
  \`code\`.
- RUNTIME errors (a throw in the setup body, \`onFrame\`, or inside a draw
  recipe) surface as \`runtimeError\` on the node's MCP snapshot, on an awaited
  \`run\` result, and as \`error\` on a failed read_output render. A later
  successful run/paint clears them. Check for them after every run.
`
}

function formatDefault(v: unknown): string {
    if (v === null) return "auto"
    if (v === undefined) return ""
    if (typeof v === "string") return `"${v}"`
    if (Array.isArray(v)) return "stops"
    return String(v)
}

function renderOp(doc: ScriptOpDoc): string {
    const lines: string[] = []
    lines.push(`### \`${doc.signature}\``)
    lines.push("")
    let summary = doc.summary
    if (doc.pinned) {
        const pin = Object.entries(doc.pinned).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")
        summary += ` (fixed: ${pin})`
    }
    lines.push(summary)
    if (doc.params.length > 0) {
        lines.push("")
        lines.push("| option | type | default | slider / options | notes |")
        lines.push("|--------|------|---------|------------------|-------|")
        for (const p of doc.params) {
            const range = p.options ? p.options.join(", ") : (p.range ?? "")
            const desc = (p.description ?? "").trim()
            const limit = p.limit ? `${desc === "" || /[.!?)]$/.test(desc) ? "" : "."} Script limit: ${p.limit}.` : ""
            const notes = (desc + limit).replace(/\|/g, "\\|").replace(/\n/g, " ")
            lines.push(`| \`${p.name}\` | ${p.type} | ${formatDefault(p.default)} | ${range} | ${notes} |`)
        }
    }
    lines.push("")
    return lines.join("\n")
}

/** By hand: the helpers have no registry definition to generate from. Shared
 *  with the website page. */
function animSection(): string[] {
    return [
        "## magerie.anim",
        "",
        "Pure motion helpers for scripted animation. Every function is a pure function of the stepped clock, so an Image to Video bake reproduces Play exactly (no `Math.random` / `Date.now`). Read the clock from a draw recipe's `time` argument.",
        "",
        "### `ease.<curve>(t)`",
        "",
        "Easing curves, each mapping a clamped `0..1` progress to an eased value: `linear`, `inQuad`, `outQuad`, `inOutQuad`, `inCubic`, `outCubic`, `inOutCubic`, `outBack`, `outElastic` (the last two overshoot within a bounded range).",
        "",
        "```javascript",
        "const p = magerie.anim.ease.outCubic(time / 0.5)   // ease in over the first 0.5s",
        "```",
        "",
        "### `envelope(t, { fadeIn?, fadeOut?, duration }) -> 0..1`",
        "",
        "An opacity ramp: fades up from 0 over `fadeIn` seconds, holds at 1, then fades back to 0 over the last `fadeOut` seconds ending at `duration`. `fadeIn` and `fadeOut` default to 0 (no ramp on that side).",
        "",
        "### `shake(t, { freq?, amp?, seed? }) -> { x, y }`",
        "",
        "Deterministic 2D jitter: per axis, the mean of three seeded, incommensurate sinusoids. Bounded by `amp` (default 1); `freq` sets the rate (default 15); distinct `seed`s stay out of phase so parallel shakes do not sync.",
        "",
        "### `typewriter(text, t, { cps?, delay? }) -> string`",
        "",
        "The leading substring of `text` visible at time `t`, revealing `cps` characters per second (default 20) after `delay` seconds (default 0).",
        "",
        "### `spring(t, { frequency?, damping? }) -> number`",
        "",
        "Analytic damped-spring step response: 0 at `t <= 0`, settling at 1. `damping` (default 0.55) below 1 overshoots and rings (bouncy entrances); 1 or above is critically damped (no overshoot). `frequency` (default 3) sets the oscillation rate in Hz. Closed-form, so it is a pure function of `t`.",
        "",
        "```javascript",
        "const p = magerie.anim.spring(time - 0.2, { frequency: 2.2, damping: 0.5 })",
        "ctx.fillRect(40, 240, 420 * Math.max(0, p), 90)   // panel boings open at t=0.2",
        "```",
        "",
        "### `stagger(t, index, { each?, duration?, delay?, ease? }) -> 0..1`",
        "",
        "Eased progress of item `index` in a staggered sequence: item `i` starts at `delay + i * each` (each default 0.06) and animates over `duration` (default 0.35) with `ease` (a curve name like `\"outBack\"`, default `\"outCubic\"`, or a custom `(t) => number`). THE primitive for per-char / per-word / per-line reveals - pair it with `magerie.text.layout` slot indices.",
        "",
        "### `cycle(t, { period, mode? }) -> 0..1`",
        "",
        "Normalized phase of a repeating cycle: `\"loop\"` (sawtooth, default), `\"pingpong\"` (triangle 0->1->0), `\"sine\"` (smooth 0->1->0). For pulsing underlines, looping accents, breathing panels.",
        "",
        "### `cueAt(t, cues) -> { index, progress }`",
        "",
        "The active cue at time `t` from an array of `{ start, end, ... }` spans: `index` into the array (-1 when no cue covers `t` - gaps count) and `progress` 0..1 inside the cue. The karaoke primitive: highlight word `cues[index]` while drawing all words.",
        "",
        "### `spreadCues(text, { start?, duration, by? }) -> [{ start, end, text }]`",
        "",
        "Split `text` into word (default) or char cues spread across `duration` seconds from `start`, each unit's share proportional to its character count (longer words hold longer). Word indices line up with `magerie.text.layout(..., { by: \"word\" })` slot indices, so `cueAt(...).index` maps straight onto layout slots. For real speech timing, pass hand-timed cues to `cueAt` instead.",
        "",
        "## magerie.text",
        "",
        "Measurement/layout helpers for text effects. Positions are computed with the ctx's CURRENT font - set `ctx.font` before calling. Per-unit widths ignore kerning between neighbours (each unit measured alone); use `letterSpacing` to tune rhythm.",
        "",
        "### `layout(ctx, text, { x, y, by?, align?, letterSpacing?, wordSpacing?, maxWidth?, lineHeight? }) -> slots`",
        "",
        "Measures and places each char (`by: \"char\"`, default) or word (`by: \"word\"`) of `text`, returning `{ text, x, y, width, index, line }` slots. Explicit `\\n` breaks lines and `maxWidth` word-wraps (an over-wide single word keeps its own line; wrapping collapses runs of spaces). `x`,`y` anchor the FIRST line's baseline per `align` (`\"left\"` default, `\"center\"`, `\"right\"`, applied per line); further lines step by `lineHeight` (default 1.25x the px size parsed from `ctx.font`). Whitespace advances the cursor but produces no slot, so `index` is contiguous across the whole block and feeds `anim.stagger` / `anim.cueAt` directly; use `line` to stagger line-by-line (`anim.stagger(t, slot.line, { each: 0.25 })`). Draw a slot with `ctx.fillText(slot.text, slot.x + dx, slot.y + dy)`.",
        "",
        "```javascript",
        "ctx.font = \"bold 56px sans-serif\"",
        "const slots = magerie.text.layout(ctx, \"HELLO WORLD\", { x: out.width / 2, y: 200, align: \"center\" })",
        "for (const s of slots) {",
        "    const p = magerie.anim.stagger(time, s.index, { each: 0.05, duration: 0.4, ease: \"outBack\" })",
        "    ctx.globalAlpha = p",
        "    ctx.fillText(s.text, s.x, s.y + 24 * (1 - p))   // rise-in, char by char",
        "}",
        "ctx.globalAlpha = 1",
        "```",
        "",
    ]
}

export function generateScriptAPIDocs(): string {
    const docs = describeScriptAPI()
    const generators = docs.filter(d => d.namespace === "generators")
    const ops = docs.filter(d => d.namespace === "ops")

    const out: string[] = []
    out.push("# JavaScript Node Script API")
    out.push("")
    out.push("<!-- GENERATED FILE - do not edit. Regenerate with `npm run docs:scriptapi` (from js/). -->")
    out.push("")
    out.push("Inside a JavaScript node, `magerie.generators` and `magerie.ops` expose engine")
    out.push("image operations as synchronous functions. Results are plain")
    out.push("`{ textureId, width, height }` images: pass them to other ops, assign them to")
    out.push("an `image` output, or `ctx.drawImage(img, x, y)` them in a draw recipe.")
    out.push("")
    out.push("Call convention: leading image arguments, then an optional kind string, an")
    out.push("optional primary scalar, and an options object validated against the node's")
    out.push("parameter schemas (unknown keys throw, selects validate). A number is drawn as")
    out.push("given, past the node's slider too, as the node draws it; only a script limit")
    out.push("(listed under the option, with why) throws.")
    out.push("Multi-output ops (signatures ending in `-> { ... }`) return one image per")
    out.push("output name; destructure the record (`let { r, g, b, a } = channelSplit(img)`).")
    out.push("Calls are memoized per node and every created texture is freed when the arm")
    out.push("ends (next Run, Stop then Play, node delete). Model details:")
    out.push("`js/src/nodes/scriptapi/README.md`.")
    out.push("")
    out.push("## magerie.generators")
    out.push("")
    for (const d of generators) out.push(renderOp(d))
    out.push("## magerie.ops")
    out.push("")
    for (const d of ops) out.push(renderOp(d))
    for (const line of animSection()) out.push(line)
    return out.join("\n")
}
