// Shot data for the "Filters & Adjustments" Handbook clip (`filters`).
//
// Beat sheet: docs/video-demos/filters.md
//
// The idea the page opens with: "chain them to build a look, then re-tune any
// one whenever you like". So the chain is already built at frame 0 and the
// whole clip is re-tuning it - a tone curve bent into an S, then a midtone
// push - with the node downstream of each change updating in the same frame.
//
// WHY THE SOURCE IS A NOISE NODE, not the Image node the shot list names:
// Curves needs MIDTONES. The recorder seeds an Image canvas only with a flat
// fill (`seedCanvas` -> `createBlankTexture`), and a stroke on that is a
// two-tone histogram (ink and paper), so an S-curve would move almost
// nothing and the payoff would be a cursor dragging a line over still
// previews. A Simplex field is a continuous tonal ramp, what a grade wants
// and what makes the downstream update legible.

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { Shot, Target } from "../types"

// Node construction

const GAP = 80
const NODE_W = 300

function place(id: string, type: string, x: number, params?: Record<string, unknown>): GraphNode {
    const n = createGraphNode({ type, x, y: 0, id })
    return { ...n, width: NODE_W, ...(params ? { params: { ...n.params, ...params } } : {}) }
}

// Scale 3.5: a few big soft lobes, so the field carries a full tonal ramp
// rather than texture. A grade needs somewhere to move tones TO.
const SRC = place("src", "noise", 0, { type: "simplex", scale: 3.5, scaleY: 3.5 })
// `preset: "custom"` is REQUIRED, not cosmetic: the tone-curve editor is
// `visibleWhen: { param: "preset", values: ["custom"] }`, so on any other
// preset the node renders a dropdown where this clip expects a curve.
const CURVES = place("curves", "curves", NODE_W + GAP, { preset: "custom" })
const GRADE = place("grade", "colorBalance", 2 * (NODE_W + GAP))

// Top-aligned, NOT centred on a common axis. The three nodes are very
// different heights (the Color Balance stack alone is nine sliders), so
// centring them would stagger the previews - and the previews, side by side,
// are what carries "the change flowed downstream".
const NODES = [SRC, CURVES, GRADE]

/** Camera boxes, authored as SUB-BOXES of the row rather than as the nodes.
 *
 *  `boundsOf` expands whatever it is given to 16:9 before fitting, so framing
 *  three full nodes - the tallest is around 850 world units against 300 wide -
 *  fits on height and leaves each node under 200px inside a 1280px frame.
 *  Framing the band the clip actually uses keeps them near 300px.
 *
 *  `chain` is the three previews in a row: the establishing frame and the
 *  frame the clip returns to. `tune` is Curves plus Color Balance, deep
 *  enough to hold the tone-curve editor, which is where both gestures happen.
 *  Heights are in world units. */
const LAYOUT: Shot["layout"] = {
    chain: { x: 0, y: 0, w: 2 * (NODE_W + GAP) + NODE_W, h: 460 },
    tune: { x: NODE_W + GAP, y: 0, w: NODE_W + GAP + NODE_W, h: 620 },
}

// Targets

/** The tone curve. NodeParameters names the editor
 *  `tone-curve-<nodeId>-<paramKey>`; ToneCurveEditor names its square
 *  `<that>-canvas` and each control point `<that>-point-<i>`.
 *
 *  The Curves node ships five points on the diagonal at 0, 0.25, 0.5, 0.75
 *  and 1, so the S is two drags on points 1 and 3 - no insertion needed. A
 *  point drag is delta-based from the press, and pressing the handle itself
 *  means the press carries no jump.
 *
 *  Release targets are fractions of the CANVAS element, which is 150 logical
 *  units tall with 6 of padding: v 0.87 is a tone of about 0.1, v 0.13 about
 *  0.9. Exact landing does not matter here - the shape does - and the take
 *  reports where it actually landed. */
const CURVE = "tone-curve-curves-points"
const SHADOW_PT: Target = { kind: "testId", testId: `${CURVE}-point-1` }
const SHADOW_TO: Target = { kind: "testId", testId: `${CURVE}-canvas`, u: 0.25, v: 0.87 }
const HIGHLIGHT_PT: Target = { kind: "testId", testId: `${CURVE}-point-3` }
const HIGHLIGHT_TO: Target = { kind: "testId", testId: `${CURVE}-canvas`, u: 0.75, v: 0.13 }

/** Midtones / Cyan-Red on the Color Balance node. Its nine sliders sit in
 *  flat, always-open sections (colorBalance declares no `parameterGroups`),
 *  so the row is on screen with nothing to expand first.
 *
 *  Press the HANDLE: the row is an absolute-position slider and the param
 *  starts at 0, dead centre, so a press anywhere else would snap the value
 *  before the hand had moved. */
const MID_R_HANDLE: Target = { kind: "testId", testId: "param-track-grade-midtoneR-handle" }
const MID_R_TO: Target = { kind: "testId", testId: "param-track-grade-midtoneR", u: 0.80, v: 0.5 }

const HOME: Target = { kind: "xy", x: 1140, y: 660 }

/** Nothing is painted; `Shot` requires a brush and no `canvasSeed` goes with
 *  it. */
const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

/** The chain exists at frame 0, so the connections are part of the opening
 *  state rather than something the clip builds. This is the one clip in the
 *  batch whose subject is re-tuning rather than wiring. */
const INITIAL: Graph = { nodes: [], connections: [] }

// The shot

export const filtersShot: Shot = {
    name: "filters",
    fps: 60,
    duration: 11.6,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: ["src", "curves", "grade"],
    // Both beats are a value landing, and both are gestures that can resolve
    // their target and still change nothing (see ../ink.ts). `midtoneR` starts
    // at 0, so a 0 here would mean the slider was never touched; 0.64 is the
    // number the reviewed take produced, and takes are deterministic. The
    // curve is judged on its SHAPE, which is a frame to look at rather than a
    // value to pin.
    verifyParams: { grade: { midtoneR: 0.64 } },
    layout: LAYOUT,

    initialGraph: INITIAL,

    setup: c => {
        for (const n of NODES) c.dispatch({ type: "addNode", node: n })
        // Wired in setup, before the pre-roll: this clip's subject is the
        // re-tune, and a viewer should not spend its first beats watching a
        // chain get built that the page has already described.
        c.dispatch({
            type: "addConnection",
            connection: {
                id: "c-src-curves",
                fromNodeId: "src", fromPortId: "src-out-image",
                toNodeId: "curves", toPortId: "curves-in-image",
            },
        })
        c.dispatch({
            type: "addConnection",
            connection: {
                id: "c-curves-grade",
                fromNodeId: "curves", fromPortId: "curves-out-image",
                toNodeId: "grade", toPortId: "grade-in-image",
            },
        })
    },

    events: [],
    tracks: [],

    pointerHome: { x: 1140, y: 660 },
    pointer: [
        // Beat 1 — the S. Shadows down first, then highlights up, because that
        // is the order a hand does it in and because the first drag on its own
        // already changes both previews downstream.
        { kind: "move", at: 1.45, dur: 0.65, to: SHADOW_PT, ease: "outCubic" },
        { kind: "drag", at: 2.35, dur: 1.0, from: SHADOW_PT, to: SHADOW_TO, ease: "outCubic" },
        { kind: "move", at: 3.65, dur: 0.5, to: HIGHLIGHT_PT, ease: "outCubic" },
        { kind: "drag", at: 4.40, dur: 1.0, from: HIGHLIGHT_PT, to: HIGHLIGHT_TO, ease: "outCubic" },

        // Beat 2 — a midtone push on the node after it.
        { kind: "move", at: 6.05, dur: 0.65, to: MID_R_HANDLE, ease: "outCubic" },
        { kind: "drag", at: 7.05, dur: 1.3, from: MID_R_HANDLE, to: MID_R_TO, ease: "outCubic" },
        { kind: "move", at: 8.75, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        // Establish the chain, then move in on the two nodes being tuned, then
        // pull back to it: the last frame is the whole chain carrying the look
        // that was just built. Both moves sit between gestures, never under
        // one.
        { at: 0.0, dur: 0.0, frame: ["chain"], pad: 0 },
        // Leaves at 0.20. The first cut held the wide for 1.2s before anything
        // moved and review-demo.py called it dead air, correctly: the chain is
        // an establishing GLANCE, not a beat, and the pull-back at the end is
        // where it gets looked at.
        { at: 0.20, dur: 1.0, frame: ["tune"], pad: 0, ease: "inOut" },
        { at: 9.45, dur: 1.1, frame: ["chain"], pad: 0, ease: "inOut" },
    ],

    captions: [
        { at: 1.35, until: 5.55, text: "1. Drag the curve into an S" },
        { at: 6.15, until: 8.75, text: "2. Push the midtones warm" },
    ],
}
