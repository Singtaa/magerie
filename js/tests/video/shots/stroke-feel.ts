// Stroke-feel A/B: the sample clip for judging demo stroke motion.
//
// Not a Handbook clip. This exists so a human can compare the old recorder
// motion against ../human.ts side by side on the same four strokes, on the
// same canvas, at the same timings. Automation can measure velocity; only a
// person can say whether a line looks drawn.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=stroke-feel ./test.sh --filter "video recorder"
//   MAGERIE_STROKE_MOTION=legacy   # same shot, pre-human motion
//
// The four strokes are chosen to exercise the parts that broke differently:
//
//   1. flick      - short, committed, lifts at speed. The end-taper gate wants
//                   80 brush-diameters/sec; this is the one that should reach
//                   it and come to a point.
//   2. squiggle   - a scribble. Chained submovements; the tell for machine
//                   motion is a perfectly even zigzag.
//   3. slow + fat - deliberate, loaded, fully settled. Should end BLUNT, and
//                   should show low-frequency tremor because the hand is
//                   holding a line rather than throwing through it.
//   4. cross flick - a second fast one at a different angle, to check the
//                   motion is not tuned to a single direction.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target, PointerStep } from "../types"
import type { Motion } from "../human"

// A/B switch
// Read once at module load. `legacy` strips every `motion` field, which drops
// each paint step back onto the old single-sample-per-frame, no-timestamp path
// in the recorder. Nothing else about the shot changes, so the two takes are
// frame-aligned and can be compared directly.

const LEGACY = (typeof magerie !== "undefined" && magerie.getenv
    ? magerie.getenv("MAGERIE_STROKE_MOTION")
    : "") === "legacy"

/** Apply a motion spec unless the legacy A/B side is selected. */
const m = (spec: Motion): Motion | undefined => (LEGACY ? undefined : spec)

// Graph

const layerInit = shotLayers()
const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 420,
    height: 420,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
}

const HOME: Target = { kind: "xy", x: 1120, y: 640 }

// Brushes
// `dynamics` is REQUIRED for any of this to be visible: without it pressure is
// inert and every dab is the same width, so a pressure envelope renders as a
// uniform line no matter how good the motion model is.

const INK: BrushSettings = {
    size: 15,
    // Dark on white. The pair below was near-white and pale amber when the
    // canvas was near-black; on the white seed that is now the recorder
    // default (../defaults.ts) both would be invisible.
    color: { r: 0.10, g: 0.11, b: 0.14 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.18, max: 1.0, curve: 0.75 } },
}

/** The fat one. Bigger radius and a narrower size range, so the stroke reads
 *  as a loaded brush being pushed rather than a pen being flicked. */
const FAT: BrushSettings = {
    ...INK,
    size: 34,
    color: { r: 0.84, g: 0.40, b: 0.11 },
    dynamics: { size: { min: 0.45, max: 1.0, curve: 0.9 } },
}

// Stroke geometry
// With `motion` set, these are PURE GEOMETRY: the speed along them comes from
// the submovement decomposition, not from the parameterization. That is the
// point of the change, so none of them encodes a speed warp.

/** A committed diagonal dash with a little bow in it. Nobody flicks straight. */
const flick = (s: number) => ({
    u: 0.16 + 0.62 * s,
    v: 0.74 - 0.46 * s + 0.055 * Math.sin(s * Math.PI),
})

/** A scribble: five lobes across the canvas, descending slightly. */
const squiggle = (s: number) => ({
    u: 0.14 + 0.70 * s,
    v: 0.34 + 0.15 * Math.sin(s * Math.PI * 5.4) + 0.10 * s,
})

/** A long gentle S. The classic "show me the brush" stroke. */
const fatS = (s: number) => ({
    u: 0.18 + 0.64 * s,
    v: 0.50 + 0.22 * Math.sin(s * Math.PI * 1.6 - 0.5),
})

/** Cross flick, roughly perpendicular to the first. */
const crossFlick = (s: number) => ({
    u: 0.80 - 0.50 * s,
    v: 0.20 + 0.52 * s - 0.05 * Math.sin(s * Math.PI),
})

// Shot

const canvasMid: Target = { kind: "canvas", nodeId: "canvas", u: 0.16, v: 0.74 }

const pointer: PointerStep[] = [
    // Reach in before the first stroke, so the flick does not teleport.
    { kind: "move", at: 0.25, dur: 0.5, to: canvasMid, ease: "outCubic" },

    // 1. Flick. Short and committed; the lift is what earns the taper.
    { kind: "paint", at: 0.95, dur: 0.42, node: "canvas", path: flick, brush: INK,
        motion: m({ feel: "flick", seed: 101 }) },

    // 2. Squiggle.
    { kind: "move", at: 1.75, dur: 0.4, to: { kind: "canvas", nodeId: "canvas", u: 0.14, v: 0.34 }, ease: "outCubic" },
    { kind: "paint", at: 2.35, dur: 1.05, node: "canvas", path: squiggle, brush: INK,
        motion: m({ feel: "squiggle", seed: 202 }) },

    // 3. The fat, slow, deliberate one. Longest beat in the clip: this is the
    //    stroke where tremor and a blunt end are supposed to be visible.
    { kind: "move", at: 3.75, dur: 0.5, to: { kind: "canvas", nodeId: "canvas", u: 0.18, v: 0.50 }, ease: "outCubic" },
    { kind: "paint", at: 4.5, dur: 1.9, node: "canvas", path: fatS, brush: FAT,
        motion: m({ feel: "deliberate", seed: 303 }) },

    // 4. Cross flick at a different angle.
    { kind: "move", at: 6.75, dur: 0.45, to: { kind: "canvas", nodeId: "canvas", u: 0.80, v: 0.20 }, ease: "outCubic" },
    { kind: "paint", at: 7.45, dur: 0.38, node: "canvas", path: crossFlick, brush: INK,
        motion: m({ feel: "flick", seed: 404 }) },

    // Pull the cursor out of the way so the held end frame is just the strokes.
    { kind: "move", at: 8.0, dur: 0.6, to: HOME, ease: "outCubic" },
]

export const strokeFeelShot: Shot = {
    name: "stroke-feel",
    fps: 60,
    duration: 10,

    brush: INK,
    // The canvas fills most of its node, so only a small margin is reserved.
    paintInset: 0.14,
    verifyOutputs: ["canvas"],
    // Measured off a full take that was looked at frame by frame, and
    // reproduced EXACTLY by a second take:
    // ink[canvas=0.23,0.27-0.79,0.71 frac=0.141]. A take is deterministic now
    // that painting reads the take's clock (#667), so these sit just under the
    // measured value rather than at a defensive distance from it - the point
    // is to catch the next thing that makes a take vary, while it is still
    // small. A 1500ms stall injected into a take costs frac 0.141 -> 0.126,
    // which is what minFrac is sized to catch; the BOX barely moves under the
    // same injury, so minFrac is the load-bearing bound and the spans only
    // catch the severe "every stroke is a stub" case.
    //
    // If a brush-engine change moves these legitimately, re-measure from a
    // take you have LOOKED at. Do not widen them to make a run go green.
    // Re-measured post-#672 off a deterministic take: `ink[canvas=0.23,0.27-
    // 0.79,0.71 frac=0.141]`, identical across three consecutive takes and
    // identical to what was declared before the fix - this shot's mouse was
    // never parked on its strokes. The SPANS are tightened to ~0.03 under the
    // measured value (about 5%, clear of the report's 2-decimal rounding)
    // because #672 proved they are the detector that works: the tail it lost
    // moved maxU 0.90 -> 0.74, an 18% span loss, while frac moved 0.088 ->
    // 0.082 and would have passed any sane threshold. frac stays where it was;
    // coverage is the noisy one.
    verifyInk: { canvas: { minFrac: 0.135, minSpanU: 0.53, minSpanV: 0.41 } },
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,

    // Square, matching the Image node's native canvas: a non-square seed only
    // fills its own fraction of the layer rather than stretching to fit.
    // No `rgba`: this clip takes the series default, which is white.
    canvasSeed: { nodeId: "canvas", width: 1024, height: 1024 },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    // One static key. Never overlap an interaction with a camera move: a
    // stroke whose canvas slides underneath it reads as a glitch, and this
    // clip exists specifically to judge the stroke.
    // `pad` is a FRACTION of the framed box, not world units: pad 70 frames a
    // box seventy times the node and renders it ~20px wide.
    camera: [{ at: 0, dur: 0, frame: ["canvas"], pad: 0.05 }],

    captions: [
        { at: 0.9, until: 1.7, text: LEGACY ? "flick (old)" : "flick" },
        { at: 2.3, until: 3.6, text: LEGACY ? "squiggle (old)" : "squiggle" },
        { at: 4.45, until: 6.5, text: LEGACY ? "slow, loaded (old)" : "slow, loaded" },
        { at: 7.4, until: 8.1, text: LEGACY ? "cross flick (old)" : "cross flick" },
    ],

    pointerHome: { x: 1120, y: 640 },
    pointer,
}
