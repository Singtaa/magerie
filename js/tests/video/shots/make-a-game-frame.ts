// Shot data for the "Make a game-style avatar frame" recipe clip
// (`make-a-game-frame`).
//
// Beat sheet: docs/video-demos/make-a-game-frame.md
//
// The only clip in this batch that edits nothing structural: the recipe's
// seven-node chain is already built and lit at frame 0, and the clip is the
// two knobs that decide how the finished frame LOOKS - where the light comes
// from, and where the shadow falls. That is the shot list's brief exactly
// ("the finished chain, zoomed so Material Preview, Drop Shadow and the final
// ring are in view").
//
// The four nodes upstream of Material Preview exist and are wired; they are
// simply off camera. The recipe page is where the build is explained, and a
// clip that re-explained it would be a different, longer clip.

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
// `Connection` in node-graph's surface is the WIRE COMPONENT; the data type
// is re-exported as `ConnectionData`.
import type { ConnectionData, GraphNode } from "../../../src/node-graph"
import type { Shot, StepMods, Target } from "../types"

// The recipe's chain
// Shape --Distance--> Bevel --height--> Gradient Map --> Material (Albedo)
//                           --Normal--------------------> Material (Normal)
// Material -> Material Preview -> Alpha Merge (RGB) -> Drop Shadow
// Shape    --Image----------------------> Alpha Merge (Alpha)

const NODE_W = 280
const GAP = 70
const STEP = NODE_W + GAP

function place(id: string, type: string, slot: number, params?: Record<string, unknown>): GraphNode {
    const n = createGraphNode({ type, x: slot * STEP, y: 0, id })
    return { ...n, width: NODE_W, ...(params ? { params: { ...n.params, ...params } } : {}) }
}

const NODES: GraphNode[] = [
    // A full ring (angle 360; less is an open arc), cut out of nothing so the
    // frame has no square of background behind it.
    place("shape", "sdfShape", 0, {
        shape: "ring", angle: 360, thickness: 0.12, size: 1.5,
        transparentBackground: true,
    }),
    // Fed from the shape's DISTANCE output, which is what gives a smooth
    // rounded edge instead of a stair-stepped one. Normal Intensity up, so the
    // bevel catches the light hard enough to read as metal.
    place("bevel", "bevel", 1, { distance: 48, normalIntensity: 3 / 48, profile: "rounded" }),
    // Bright gold into deep bronze, the recipe's ramp.
    place("gold", "gradientMap", 2, {
        colors: [
            { position: 0.0, color: "#2a1a06" },
            { position: 0.45, color: "#9c6a1e" },
            { position: 0.78, color: "#f0c15c" },
            { position: 1.0, color: "#fff3cf" },
        ],
    }),
    place("material", "material", 3, { metallic: 1, roughness: 0.28 }),
    // Ambient up from the default so the shaded side still reads as gold
    // rather than as black, which is the recipe's own advice and the reason
    // the light swing reads all the way round. Square, as its picture is.
    { ...place("light", "materialPreview", 4, { lightElevation: 38, ambient: 0.35 }), height: NODE_W },
    place("cut", "alphaMerge", 5),
    place("shadow", "dropShadow", 6, { offsetX: 4, offsetY: 10, blur: 26, opacity: 0.65 }),
]

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): ConnectionData =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

const WIRES: ConnectionData[] = [
    wire("w1", "shape", "out-distance", "bevel", "in-distance"),
    wire("w2", "bevel", "out-image", "gold", "in-image"),
    wire("w3", "gold", "out-image", "material", "in-albedo"),
    wire("w4", "bevel", "out-normal", "material", "in-normal"),
    wire("w5", "material", "out-material", "light", "in-material"),
    wire("w6", "light", "out-image", "cut", "in-rgb"),
    wire("w7", "shape", "out-image", "cut", "in-alpha"),
    wire("w8", "cut", "out-image", "shadow", "in-image"),
]

/** Camera boxes, authored as SUB-BOXES of the row (see the same note in
 *  ./filters.ts): `boundsOf` expands whatever it is given to 16:9 before
 *  fitting, so framing whole nodes - the Drop Shadow stack is six rows under a
 *  square preview - fits on height and leaves each node small.
 *
 *  `payoff` is the three nodes the shot list names, deep enough to hold the
 *  first slider row of each. `ring` is the cut-out and the shadowed frame, for
 *  the hold. */
const LAYOUT: Shot["layout"] = {
    payoff: { x: 4 * STEP, y: 0, w: 2 * STEP + NODE_W, h: 470 },
    // Both of the recipe's last two steps, not just the last: framing the Drop
    // Shadow alone is geometrically centred but READS off-centre, because the
    // node beside it fills the left half of the frame and the right half is
    // empty board. Side by side they are the before and after of the shadow.
    ring: { x: 5 * STEP, y: 0, w: STEP + NODE_W, h: 430 },
}

// Targets

/** Shift+Alt+drag across Material Preview's picture swings the light round
 *  (the Materials clip's gesture): left to right is a long sweep of the
 *  angle, so the highlight travels round the ring. */
const VIEWPORT = "material-preview-viewport-light"
const ANGLE_FROM: Target = { kind: "testId", testId: VIEWPORT, u: 0.14, v: 0.5 }
const ANGLE_TO: Target = { kind: "testId", testId: VIEWPORT, u: 0.86, v: 0.5 }
const LIGHT: StepMods = { shift: true, alt: true }

/** Drop Shadow Offset X runs -100..100 from a default of 4, so the handle sits
 *  just past centre and the pull is a clean push to one side. */
const OFFSET_HANDLE: Target = { kind: "testId", testId: "param-track-shadow-offsetX-handle" }
const OFFSET_TO: Target = { kind: "testId", testId: "param-track-shadow-offsetX", u: 0.82, v: 0.5 }

const HOME: Target = { kind: "xy", x: 1150, y: 660 }

/** Nothing is painted; `Shot` requires a brush and no `canvasSeed` goes with
 *  it. */
const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

// The shot

export const gameFrameShot: Shot = {
    name: "make-a-game-frame",
    fps: 60,
    duration: 10.5,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    // The three that carry the picture. `material` is skipped: it outputs on
    // `out-material`, not `out-image`, so outputVariance reads -1 for a node
    // that is working.
    verifyOutputs: ["shape", "light", "shadow"],
    // Both beats are a drag landing somewhere, and a drag can resolve its
    // target and still change nothing. The numbers come from the reviewed
    // take; takes are deterministic. A `4` would mean the hand never touched
    // it. See ../ink.ts. The light's number waits for the take with Material
    // Preview's Shift+Alt swing (Material Light, whose slider row the old
    // take dragged, was folded into it).
    verifyParams: { shadow: { offsetX: 69 } },
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },

    setup: c => {
        for (const n of NODES) c.dispatch({ type: "addNode", node: n })
        for (const w of WIRES) c.dispatch({ type: "addConnection", connection: w })
    },

    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        // Beat 1 — swing the light. The highlight travels round the bevel and
        // the shaded side follows it.
        { kind: "move", at: 0.25, dur: 0.7, to: ANGLE_FROM, ease: "outCubic" },
        { kind: "drag", at: 1.20, dur: 1.9, from: ANGLE_FROM, to: ANGLE_TO, ease: "outCubic", mods: LIGHT },

        // Beat 2 — push the shadow out from under the frame.
        { kind: "move", at: 4.05, dur: 0.7, to: OFFSET_HANDLE, ease: "outCubic" },
        { kind: "drag", at: 5.05, dur: 1.4, from: OFFSET_HANDLE, to: OFFSET_TO, ease: "outCubic" },
        { kind: "move", at: 6.95, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        // Sits on the three nodes for both gestures, then pushes in to the
        // finished frame for the hold. The move is between beats, never under
        // one.
        { at: 0.0, dur: 0.0, frame: ["payoff"], pad: 0 },
        // Settles at 9.35, so the payoff holds for about a second. The first
        // cut ran to 11.8 and review-demo.py called the last 2.0s dead, which
        // it was: a hold is the first thing to cut.
        { at: 7.95, dur: 1.4, frame: ["ring"], pad: 0, ease: "inOut" },
    ],

    captions: [
        { at: 0.4, until: 3.4, text: "1. Swing the light" },
        { at: 4.15, until: 6.75, text: "2. Push the shadow out" },
    ],
}
