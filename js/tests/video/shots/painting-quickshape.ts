// Shot data for the "Painting (QuickShape)" Handbook clip
// (`painting-quickshape`, Tier 2).
//
// Beat sheet: docs/video-demos/painting-quickshape.md
//
// The shot list's beat: "Draw a wobbly circle, hold at the end, it snaps
// round. Draw a shaky line, hold, it snaps straight."
//
// What it proves (gap D): a paint step's `hold` keeps the pen down and STILL
// after its path ends, and QuickShape - which recognizes a shape once the
// pointer has been still for `quickShapeDwellMs` (750 by default) while
// pressed - measures that on the take clock (`paintClock`), so the snap lands
// on the same frame on every machine. Before `hold`, a paint step lifted the
// moment its path ended, so no take could ever snap.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target } from "../types"

const layerInit = shotLayers()

const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 720,
    height: 420,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

const SEED_W = 1024
const SEED_H = 600

const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
}

const HOME: Target = { kind: "xy", x: 1180, y: 660 }

const INK: BrushSettings = {
    size: 9,
    color: { r: 0.11, g: 0.12, b: 0.15 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.55, max: 1.0, curve: 0.8 } },
}

// Paths

/** A circle drawn by hand: the radius drifts a few percent, the start and the
 *  end do not quite meet, and it runs a little past the start the way a hand
 *  closing a loop does. `u` is scaled by the canvas aspect so it is round in
 *  pixels, not in normalized units. */
const CX = 0.3, CY = 0.5, R = 0.3
const ASPECT = SEED_H / SEED_W
const circle = (s: number) => {
    const a = -Math.PI / 2 + s * Math.PI * 2 * 1.04
    const r = R * (1 + 0.045 * Math.sin(s * Math.PI * 6 + 0.7) + 0.025 * Math.sin(s * Math.PI * 14))
    return { u: CX + r * ASPECT * Math.cos(a), v: CY + r * Math.sin(a) }
}

/** A line with a tremor across it, rising left to right. Small on purpose:
 *  the first take's tremor (0.018 + 0.01) read as a squiggle, the recognizer
 *  agreed, and the line never snapped - and the `draw` motion adds its own
 *  hand tremor on top of whatever the path carries. */
const U0 = 0.6, V0 = 0.78, U1 = 0.9, V1 = 0.24
const shaky = (s: number) => {
    const wob = 0.006 * Math.sin(s * Math.PI * 3 + 0.3) + 0.003 * Math.sin(s * Math.PI * 9)
    return { u: U0 + (U1 - U0) * s + wob * 0.6, v: V0 + (V1 - V0) * s + wob }
}

/** Past the 750ms dwell with room to spare: the snap lands about 0.75s into
 *  the hold, and the rest is the snapped shape on screen before the lift. */
const HOLD = 1.2

export const paintingQuickshapeShot: Shot = {
    name: "painting-quickshape",
    fps: 60,
    duration: 8.0,

    brush: INK,
    paintInset: 0.12,
    verifyOutputs: ["canvas"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,
    canvasSeed: { nodeId: "canvas", width: SEED_W, height: SEED_H },
    // Measured off the take that snapped both (frac 0.035, ink 0.20-0.81 x
    // 0.25-0.73), with a margin under each. A take whose hold was too short
    // to snap measures about the same - snapping REPLACES the stroke rather
    // than adding ink - so this guards truncation, not the snap; the snap is
    // judged on the frames (see the beat sheet's hold 0.5 vs 1.2 A/B).
    verifyInk: { canvas: { minFrac: 0.03, minSpanU: 0.55, minSpanV: 0.42 } },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["canvas"], pad: 0.06 }],

    captions: [
        { at: 0.9, until: 3.4, text: "Draw it, then hold" },
        { at: 4.2, until: 6.4, text: "Lines snap too" },
    ],

    pointerHome: { x: 1180, y: 660 },
    pointer: [
        { kind: "move", at: 0.2, dur: 0.5, to: { kind: "canvas", nodeId: "canvas", ...circle(0) }, ease: "outCubic" },
        { kind: "paint", at: 0.9, dur: 1.5, node: "canvas", path: circle, hold: HOLD,
            motion: { feel: "draw", seed: 411 } },

        { kind: "move", at: 3.8, dur: 0.5, to: { kind: "canvas", nodeId: "canvas", ...shaky(0) }, ease: "outCubic" },
        { kind: "paint", at: 4.4, dur: 0.9, node: "canvas", path: shaky, hold: HOLD,
            motion: { feel: "draw", seed: 412 } },

        { kind: "move", at: 6.8, dur: 0.6, to: HOME, ease: "outCubic" },
    ],
}
