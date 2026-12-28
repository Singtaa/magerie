// Which TOOL the shot has in hand at time t, derived from its own pointer
// steps. Pure data: the recorder applies it, this decides it.
//
// The recorder draws the pointer itself (a captured framebuffer contains no OS
// cursor), and the app's brush ring only exists while a brush-like tool is
// active - so "is the brush in hand?" is what decides whether a frame shows
// the brush indicator or an arrow.

import type { Shot, PointerStep, PaintTool, FromBrushNode } from "./types"

/** Tools whose gesture INCLUDES a click: an Alt-click sets the source anchor
 *  and deliberately paints nothing (`useNodeGraphPointerHandlers`). For every
 *  other paint tool a click would leave a stray dab, so it ends the window and
 *  the reach. */
const ANCHOR_TOOLS: ReadonlySet<PaintTool> = new Set<PaintTool>(["clone", "heal"])
import type { BrushSettings } from "../../src/brush"
import { PAINT_TOOL_BLEND } from "../../src/paint-tool-contract"

/** Windows during which the shot has a BRUSH in hand, in shot time.
 *
 *  A person presses B once and keeps painting. They do not re-pick the tool
 *  between strokes, and the ring stays on screen while they reach for the next
 *  one - so a window opens at the REACH into a paint step (the `move` right
 *  before it) and does not close until a step needs a different tool. Only two
 *  kinds do: a `drag`, which would start a stroke instead of a wire, and a
 *  `click`, which would leave a stray dab on whatever is under it.
 *
 *  This is what puts the app's brush cursor on camera rather than the arrow:
 *  BrushCursor only draws while a brush-like tool is active. It is derived
 *  from the shot's own steps, so a clip declares nothing extra to get it.
 *
 *  Windows are half-open, `[from, to)`, and the tool is applied BEFORE the
 *  frame's pointer steps run - so on the exact frame a drag begins the tool is
 *  already back to `select`. */
/** The reach INTO step `i`: the nearest preceding `move`, looking past any
 *  instantaneous steps on the way.
 *
 *  Looking only one step back was wrong the moment a shot put a key between
 *  the reach and the stroke, which is what "`]` twice, one fatter stroke"
 *  is - the reach was not found, the arm fell back to the paint step's own
 *  time, and because step 0 arms before the frame's keys run, the arm
 *  overwrote what the keys had just done. The third stroke came out the same
 *  width as the first two. `click` is deliberately NOT skipped: it needs the
 *  select tool, so a click between a move and a paint means the reach is
 *  over - EXCEPT for heal and clone, whose Alt-click is part of the same
 *  gesture (it sets the source anchor and paints nothing), so for those the
 *  reach carries on past it. */
function reachBefore(steps: PointerStep[], i: number, tool: PaintTool): PointerStep | undefined {
    const anchor = ANCHOR_TOOLS.has(tool)
    let earliestMove: PointerStep | undefined
    for (let j = i - 1; j >= 0; j--) {
        const st = steps[j]
        if (st.kind === "key") continue
        if (st.kind === "move") {
            earliestMove = st
            // A brush reaches in once; an anchor tool's gesture is a whole run
            // of move-click-move, and the tool has to be in hand for ALL of it
            // or the Alt-click lands with `select` and sets no anchor. So keep
            // walking back through the run and take the FIRST move of it.
            if (!anchor) break
            continue
        }
        if (st.kind === "click" && anchor) continue
        // A double-click (gap E) is never part of a paint gesture: it needs
        // the select tool, like a plain click does for a brush.
        break
    }
    return earliestMove
}

/** How long a durational step keeps the pointer busy: its `dur`, plus a paint
 *  step's `hold` (gap D), during which the pen is still down. */
export function stepSpan(st: Exclude<PointerStep, { kind: "click" } | { kind: "doubleClick" } | { kind: "key" }>): number {
    return st.dur + (st.kind === "paint" ? (st.hold ?? 0) : 0)
}

export function brushWindows(shot: Shot): Array<{ from: number; to: number; tool: PaintTool }> {
    const steps = [...shot.pointer].sort((a, b) => a.at - b.at)
    // `click`, `doubleClick` and `key` are instantaneous: they carry no `dur`.
    const endOf = (st: PointerStep) =>
        (st.kind === "click" || st.kind === "doubleClick" || st.kind === "key" ? st.at : st.at + stepSpan(st))
    const out: Array<{ from: number; to: number; tool: PaintTool }> = []
    for (let i = 0; i < steps.length; i++) {
        const st = steps[i]
        if (st.kind !== "paint") continue
        const tool: PaintTool = st.tool ?? "brush"
        // Open at the reach in, when there is one; a paint with no preceding
        // move (a shot that opens mid-stroke) opens at itself.
        const prev = reachBefore(steps, i, tool)
        const from = prev ? prev.at : st.at
        let to = shot.duration
        for (let j = i + 1; j < steps.length; j++) {
            const nx = steps[j]
            // A click ends a BRUSH window (it would leave a stray dab) but is
            // part of a heal/clone gesture: Alt-click is how those set their
            // source anchor, and the tool has to still be in hand for the
            // handler to take that branch at all.
            if (nx.kind === "drag" || nx.kind === "doubleClick"
                || (nx.kind === "click" && !ANCHOR_TOOLS.has(tool))) { to = nx.at; break }
        }
        // A later paint inside this window is already covered by it.
        if (to <= endOf(st)) to = endOf(st)
        out.push({ from, to, tool })
    }
    // Merge: consecutive strokes share one window, so the tool is picked up
    // once rather than flickering between them. Only strokes with the SAME
    // tool merge - a heal after a brush is a real tool change.
    out.sort((a, b) => a.from - b.from)
    const merged: Array<{ from: number; to: number; tool: PaintTool }> = []
    for (const w of out) {
        const last = merged[merged.length - 1]
        if (last && last.tool === w.tool && w.from <= last.to) {
            last.to = Math.max(last.to, w.to)
        } else {
            // A window of a different tool truncates the one before it, so the
            // tool changes at the reach rather than overlapping.
            if (last && w.from < last.to) last.to = w.from
            merged.push({ ...w })
        }
    }
    return merged
}

/** When to load the brush for an upcoming stroke: at the start of the reach
 *  into it, not at the first dab.
 *
 *  The ring is sized from the COMMITTED brush, so arming it late makes the
 *  cursor jump from one size to the next at the moment the stroke starts -
 *  visible on the stroke-feel shot, where the fat brush is more than twice the
 *  ink one. A painter picks the brush up before reaching.
 *
 *  An arm carries the step's `fromBrushNode` through untouched: the recorder
 *  resolves that brush off the live node AT the arm, which is the whole point
 *  (./brushNode.ts), so it cannot be resolved here from the shot alone. */
export function brushArms(shot: Shot): Array<{ at: number; brush: BrushSettings; tool: PaintTool; fromBrushNode?: FromBrushNode }> {
    const steps = [...shot.pointer].sort((a, b) => a.at - b.at)
    const arms: Array<{ at: number; brush: BrushSettings; tool: PaintTool; fromBrushNode?: FromBrushNode }> = []
    for (let i = 0; i < steps.length; i++) {
        const st = steps[i]
        if (st.kind !== "paint") continue
        const prev = reachBefore(steps, i, st.tool ?? "brush")
        arms.push({
            at: prev ? prev.at : st.at,
            brush: st.brush ?? shot.brush,
            tool: st.tool ?? "brush",
            ...(st.fromBrushNode ? { fromBrushNode: st.fromBrushNode } : {}),
        })
    }
    return arms
}

/** The brush a paint tool actually holds: the armed brush with the tool's
 *  FORCED blend mode on top, which is what the app does on every tool change
 *  (`PAINT_TOOL_BLEND` in src/paint-tool-contract.ts: heal and spot run
 *  "heal", clone "clone", eraser "erase", smudge "smudge"; brush forces
 *  nothing). The recorder used to arm the shot's brush as given, so an `H`
 *  stroke with a "normal" brush painted the brush COLOUR under the heal
 *  cursor - flat brown discs on the first textured retouch take. Applied
 *  AFTER a node-bound brush is resolved, the way the app keeps the forced
 *  mode across a `node:<id>` re-hydrate. */
export function toolBrush(tool: PaintTool, brush: BrushSettings): BrushSettings {
    return { ...brush, ...PAINT_TOOL_BLEND[tool] }
}

/** Physical `code` for a `key` step that did not name one.
 *
 *  Covers the letters, digits and the named keys a board shortcut uses. A key
 *  whose code is not derivable this way (punctuation differs by layout) has to
 *  be named by the shot: `injectKeyboardEvent` carries both, and handlers are
 *  free to read either one. */
export function keyCode(key: string): string {
    if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`
    if (/^[0-9]$/.test(key)) return `Digit${key}`
    const named: Record<string, string> = {
        Enter: "Enter", Escape: "Escape", Tab: "Tab", " ": "Space",
        Backspace: "Backspace", Delete: "Delete",
        ArrowUp: "ArrowUp", ArrowDown: "ArrowDown",
        ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
        ".": "Period", ",": "Comma", "[": "BracketLeft", "]": "BracketRight",
        "-": "Minus", "=": "Equal", "/": "Slash", ";": "Semicolon",
    }
    return named[key] ?? key
}
