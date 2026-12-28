// Handbook Tier 1: Selection & Transform. The proof clip for gap J.
//
// Its beats are exactly the ones gap J was blocking: `L` selects the lasso and
// `Cmd+T` toggles transform, and both are CommandRegistry bindings that the
// harness used to swallow. Everything else - the marquee, the gizmo handle,
// the Enter commit - already lived inside NodeGraph.
//
// The checkerboard this clip used to show in its lift was NOT a seeding defect.
// Measured on real GPU: the seeded bottom layer's native texture is opaque
// white, a lift off it carries white paper, and the hole is only inside the
// selection. The seed is the same call at the same key the image node's own
// bottom-layer bootstrap makes. So the hole is REAL - it is what the app shows
// any user who lifts from a single layer, where the paint and the paper are
// the same pixels and lifting takes both.
//
// Which makes it a shot-authoring problem, and the fix is two layers: white
// paper on the bottom, the marks on a layer above it. Now the hole a lift
// leaves is a hole in the ART, with paper still showing through.
//
// One order constraint is real and load-bearing: seeding AFTER anything has
// brought the native session up is display-only. This clip is safe because
// `seedCanvas` runs before frame 0, which is where the recorder puts it.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=selection ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh selection 60

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Layer } from "../../../src/nodes"
import type { Shot, Target, PointerStep } from "../types"

// Two layers, and that IS the fix for the checkerboard (see the header).
// `seedCanvas` writes the white paper into `layers[0]`, so the marks go on the
// layer above it and a lift reveals paper instead of nothing. Layer ids are
// written out rather than taken from `createDefaultLayer`, whose generator is
// `Date.now()` + `Math.random()` - a take names everything it depends on
// (#672).
const PAPER: Layer = {
    id: "paper", name: "Paper", visible: true, opacity: 1,
    blendMode: "normal", locked: false, alphaLock: false, clippingMask: false,
}
const ART: Layer = { ...PAPER, id: "art", name: "Art" }

const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 720,
    height: 420,
    label: "Canvas",
    params: { layers: [PAPER, ART], activeLayerId: ART.id },
}

const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
}

const HOME: Target = { kind: "xy", x: 1180, y: 660 }

const INK: BrushSettings = {
    size: 19,
    color: { r: 0.12, g: 0.13, b: 0.16 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.25, max: 1.0, curve: 0.8 } },
}

const TEAL: BrushSettings = { ...INK, size: 24, color: { r: 0.11, g: 0.55, b: 0.55 } }

/** Left-hand mark - the one that gets selected and transformed. */
const markA = (s: number) => ({ u: 0.16 + 0.20 * s, v: 0.62 - 0.34 * Math.sin(s * Math.PI * 0.85) })
/** Right-hand mark - stays put, so the transform is visibly LOCAL to the
 *  selection rather than something that moved the whole canvas. */
const markB = (s: number) => ({ u: 0.60 + 0.24 * s, v: 0.30 + 0.34 * Math.sin(s * Math.PI * 0.85) })

const pointer: PointerStep[] = [
    { kind: "move", at: 0.2, dur: 0.45, to: { kind: "canvas", nodeId: "canvas", u: 0.16, v: 0.62 }, ease: "outCubic" },
    { kind: "paint", at: 0.8, dur: 1.1, node: "canvas", path: markA, brush: INK,
        motion: { feel: "draw", seed: 401 } },
    { kind: "move", at: 2.1, dur: 0.4, to: { kind: "canvas", nodeId: "canvas", u: 0.60, v: 0.30 }, ease: "outCubic" },
    { kind: "paint", at: 2.6, dur: 1.0, node: "canvas", path: markB, brush: TEAL,
        motion: { feel: "draw", seed: 402 } },

    // A click, and it is load-bearing for two reasons: it selects the node,
    // and it CLOSES the brush window (../tool.ts). Without it the window would
    // still be open when `L` fires and the recorder's own tool control would
    // clobber the lasso on the next frame.
    { kind: "move", at: 3.9, dur: 0.4, to: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.85 }, ease: "outCubic" },
    { kind: "click", at: 4.4, target: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.85 } },

    // L - the lasso tool. A CommandRegistry binding; this is the beat that
    // did nothing at all before gap J.
    { kind: "key", at: 4.8, key: "l" },

    // Marquee around the left-hand mark only.
    { kind: "move", at: 5.1, dur: 0.4, to: { kind: "canvas", nodeId: "canvas", u: 0.10, v: 0.16 }, ease: "outCubic" },
    { kind: "drag", at: 5.7, dur: 1.2,
        from: { kind: "canvas", nodeId: "canvas", u: 0.10, v: 0.16 },
        to: { kind: "canvas", nodeId: "canvas", u: 0.44, v: 0.80 }, ease: "inOut" },

    // Cmd+T - transform. The other binding gap J was swallowing.
    { kind: "key", at: 7.3, key: "t", mods: { cmd: true } },

    // Drag the bottom-right corner in: the selected mark scales, the teal one
    // does not.
    { kind: "move", at: 7.7, dur: 0.45, to: { kind: "testId", testId: "lasso-transform-handle-corner-br" }, ease: "outCubic" },
    { kind: "drag", at: 8.4, dur: 1.3,
        from: { kind: "testId", testId: "lasso-transform-handle-corner-br" },
        to: { kind: "canvas", nodeId: "canvas", u: 0.33, v: 0.60 }, ease: "inOut" },

    // Then the rotation stem: swing the handle right, about 30 degrees. The
    // Tier 1 row asks for both, a corner and the stem.
    { kind: "move", at: 9.9, dur: 0.4, to: { kind: "testId", testId: "lasso-transform-handle-rotate" }, ease: "outCubic" },
    { kind: "drag", at: 10.5, dur: 1.1,
        from: { kind: "testId", testId: "lasso-transform-handle-rotate" },
        to: { kind: "canvas", nodeId: "canvas", u: 0.31, v: 0.12 }, ease: "inOut" },

    // Enter commits. Handled by useLassoTransformLifecycle INSIDE NodeGraph,
    // so this one always worked - it just had nothing to commit.
    { kind: "key", at: 12.0, key: "Enter" },

    { kind: "move", at: 12.4, dur: 0.6, to: HOME, ease: "outCubic" },
]

export const selectionShot: Shot = {
    name: "selection",
    fps: 60,
    duration: 13.5,

    brush: INK,
    paintInset: 0.12,
    verifyOutputs: ["canvas"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,
    canvasSeed: { nodeId: "canvas", width: 1024, height: 600 },
    lassoMode: "rect",

    // Re-measured once Enter really COMMITS: `ink[canvas=0.21,0.30-0.78,0.63
    // frac=0.032]`, identical across two takes (settle 8 and 24).
    //
    // The previous numbers (0.23,0.30-0.78,0.63 frac=0.041) were measured on
    // takes where Enter did nothing: the recorder never wired
    // onLassoTransformCommit, so the transform was still floating at the end
    // and the canvas held the UNSCALED mark. Committed, the scaled-down,
    // rotated mark is less ink, which is the clip working. Spans ~0.03 under
    // measured; frac ~10% under, per the margin note in stroke-feel.ts.
    //
    // Before that, frac 0.151 was measured when the lift still left a
    // CHECKERBOARD hole, and `inkExtent` counted the hole as ink.
    verifyInk: { canvas: { minFrac: 0.029, minSpanU: 0.54, minSpanV: 0.30 } },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["canvas"], pad: 0.06 }],

    captions: [
        { at: 0.8, until: 3.7, text: "two marks" },
        { at: 4.8, until: 7.1, text: "L, and a selection around one of them" },
        { at: 7.3, until: 9.8, text: "Cmd+T, then scale it" },
        { at: 10.3, until: 11.8, text: "and rotate it" },
        { at: 12.0, until: 13.3, text: "Enter commits" },
    ],

    pointerHome: { x: 1180, y: 660 },
    pointer,
}
