// Shot data for the "The Board" Handbook clip (`node-graph`).
//
// Beat sheet: docs/video-demos/node-graph.md
//
// The idea: the board is a live graph. A wire out of a canvas, a param on the
// node it feeds, a wire onward, and the picture updates under the cursor the
// whole way.
//
// IT OPENS ON A STROKE: the recorder seeds a FLAT fill (`seedCanvas` ->
// `createBlankTexture`), and a blur of a flat fill shows nothing moving, so
// the clip draws its own subject first, inside two seconds.
//
// THE SUBJECT IS AN ICON: the clip ends on an Image Exporter, so the canvas
// must hold something a person would write out as a PNG (nobody exports a
// random strike). A line-drawn house with one lit window: unmistakable at
// any size, seven straight runs a hand lays down in about a second.
//
// The subject is still the wiring, not painting. Legibility at THUMBNAIL size
// decides the rest (the payoff is read off the Blur node's few-hundred-pixel
// preview): a thin line for the canvas, a composition that fills the frame,
// and one warm mark to carry the read where line weight cannot.

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { GraphNode } from "../../../src/node-graph"
import { shotLayers } from "../defaults"
import type { Shot, Target } from "../types"

// Node construction
// Sizes come from createGraphNode (which applies calculateNodeMinSize), never
// from hand-authored numbers: authoring them by hand desyncs the camera from
// what actually renders.

const GAP = 90

function place(id: string, type: string, x: number, params?: Record<string, unknown>): GraphNode {
    const n = createGraphNode({ type, x, y: 0, id })
    return params ? { ...n, params: { ...n.params, ...params } } : n
}

const W = (n: GraphNode): number => n.width ?? 0
const H = (n: GraphNode): number => n.height ?? 0

const layerInit = shotLayers()
const CANVAS: GraphNode = {
    ...place("canvas", "image", 0),
    width: 300,
    height: 300,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

// Radius 0, NOT the node's default 5: the payoff is the bloom, and it only
// reads as a bloom going from nothing to something.
const BLUR = place("blur", "blur", W(CANVAS) + GAP, { radius: 0 })
const EXPORT = place("export", "export", W(CANVAS) + GAP + W(BLUR) + GAP)

const TALLEST = Math.max(H(CANVAS), H(BLUR), H(EXPORT))
const centred = (n: GraphNode): GraphNode => ({ ...n, y: (TALLEST - H(n)) / 2 })

const NODES = [centred(CANVAS), centred(BLUR), centred(EXPORT)]
const [canvasN, blurN, exportN] = NODES

const LAYOUT: Shot["layout"] = Object.fromEntries(
    NODES.map(n => [n.id, { x: n.x, y: n.y, w: W(n), h: H(n) }])
)

const port = (nodeId: string, portId: string): Target =>
    ({ kind: "port", nodeId, portId: `${nodeId}-${portId}` })

const PORT = {
    canvasOut: port("canvas", "out-image"),
    blurIn: port("blur", "in-image"),
    blurOut: port("blur", "out-image"),
    exportIn: port("export", "in-image"),
}

const HOME: Target = { kind: "xy", x: 1080, y: 640 }

/** The Radius slider. NodeParameters names a slider row's track
 *  `param-track-<nodeId>-<paramKey>`, and NodeSliderRow names its thumb
 *  `<track>-handle`.
 *
 *  Press on the HANDLE, not the track: an absolute-position slider snaps to a
 *  press point before the drag moves, a jump the hand did not make. The handle
 *  has no pointer handlers, so the press bubbles to the track as a user's
 *  does, and its centre IS the current value, resolved live at any zoom.
 *  Release on a fraction of the track's width (`u`; see ../target.ts). */
const RADIUS_HANDLE: Target = { kind: "testId", testId: "param-track-blur-radius-handle" }
const RADIUS_RIGHT: Target = { kind: "testId", testId: "param-track-blur-radius", u: 0.40, v: 0.5 }

// The subject
// Ink on the white series seed, size 12: at 30 a line is a tenth of the
// canvas wide, any path closes into a mass, and the blur only softens a
// silhouette. At 12 the outline stays a line through a 39 px blur, so the
// payoff reads as "the same picture, softened". The window is a FILL (below),
// the one mark that wants to be a mass.

const INK: BrushSettings = {
    size: 12,
    color: { r: 0.13, g: 0.16, b: 0.30 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
    dynamics: { size: { min: 0.45, max: 1.0, curve: 0.8 } },
}

/** The lit window, in warm amber: the one FILLED mark. A line icon going soft
 *  while one warm square blooms reads as "the same picture, softened" at
 *  preview size, where two thin lines going fuzzier did not.
 *
 *  Size 16: a nib must be small against the shape it fills. At 30 the dab is
 *  60 px across a ~140 px window, and the passes came out a lumpy blob with
 *  scalloped edges (seen on the take; the mock and the stroke probe both
 *  missed it). At 16 the nib is a fifth of the block and seven passes give it
 *  edges. Still fuller than the outline's 12: same hand, one mark drawn and
 *  one filled.
 *
 *  Changing size mid-clip is safe: `brushArms` (../tool.ts) commits a paint
 *  step's brush at the REACH before it, so the ring changes on the way to the
 *  window, not under the first dab. */
const AMBER: BrushSettings = {
    ...INK,
    size: 16,
    color: { r: 0.95, g: 0.60, b: 0.20 },
}

/** Walk a polyline at constant parameter. Not constant speed, and it does not
 *  need to be: `motion` arc-length reparameterizes the path (../human.ts), so
 *  the hand moves at an even geometric speed and the house's 0.10 eave does
 *  not cost the same time as its 0.66 floor. */
const polyline = (pts: ReadonlyArray<{ u: number; v: number }>) => (s: number) => {
    const span = (pts.length - 1) * Math.min(Math.max(s, 0), 1)
    const i = Math.min(Math.floor(span), pts.length - 2)
    const f = span - i
    return {
        u: pts[i].u + (pts[i + 1].u - pts[i].u) * f,
        v: pts[i].v + (pts[i + 1].v - pts[i].v) * f,
    }
}

/** The house, in one continuous line, as a hand draws one: up the near wall,
 *  out to the eave, over the ridge, down to the far eave, in to the far wall,
 *  down it, and home along the floor to where the pen started.
 *
 *  THE EAVES OVERHANG: those two points make it a house, not an arrow or a
 *  tent.
 *
 *  It closes exactly on its start: `draw`'s 0.055 ballistic overshoot lives
 *  inside the arc profile (submovements normalized to sum to 1, `sAtArc`
 *  clamps), so the hand can overrun a corner mid-path but not the last point.
 *  The end taper thins the last dabs, so the ends overlap instead of butting:
 *  a drawn join, not a shape snapped shut. */
const house = polyline([
    { u: 0.17, v: 0.93 }, // near foot
    { u: 0.17, v: 0.46 }, // up the near wall
    { u: 0.07, v: 0.46 }, // out to the eave
    { u: 0.50, v: 0.13 }, // the ridge
    { u: 0.93, v: 0.46 }, // down to the far eave
    { u: 0.83, v: 0.46 }, // in to the far wall
    { u: 0.83, v: 0.93 }, // down it
    { u: 0.17, v: 0.93 }, // home along the floor
])

/** A serpentine fill: `rows` passes between `u0` and `u1`, `step` apart from
 *  `v0` down, turning at the edge it finished on so the pen never lifts. Out
 *  here rather than written as 14 literal points because the spacing is an
 *  argument (below) and an argument belongs next to the number it constrains,
 *  not spread across a list where a hand edit can break it silently. */
const serpentine = (u0: number, u1: number, v0: number, step: number, rows: number) => {
    const pts: Array<{ u: number; v: number }> = []
    for (let i = 0; i < rows; i++) {
        const v = v0 + i * step
        const near = i % 2 === 0 ? u0 : u1
        pts.push({ u: near, v }, { u: i % 2 === 0 ? u1 : u0, v })
    }
    // PARK IN THE MIDDLE of the last row: the end taper thins the final dabs,
    // so where the path stops the block loses a corner. Ending at the centre
    // puts the taper where the block is solid. Costs 0.07 of path, which the
    // step's duration carries.
    pts.push({ u: (u0 + u1) / 2, v: v0 + (rows - 1) * step })
    return pts
}

/** The lit window: seven passes of the amber nib, side by side until they
 *  close into a block.
 *
 *  0.017 apart, derived: `size` is a RADIUS (`StrokeCoordinator`: `diameter =
 *  settings.size * 2`) and the size dynamics scale it by 0.45-1.0, so the
 *  narrowest dab is 2 * 16 * 0.45 = 14.4 px, 0.0185 of the drawable box (1024
 *  canvas, inset 0.12). Passes 0.017 apart close at the lightest pressure the
 *  stroke reaches; spacing set against one take's painted width would stripe
 *  on other takes.
 *
 *  SEVEN passes give the block edges: a serpentine's vertical sides are its
 *  turns' round caps, so few fat passes scallop and many thin ones line up.
 *
 *  About 150 x 110 on the canvas, a third of its wall (half would be a garage
 *  door), in the wall's upper half, with a margin inside the outline on every
 *  side: the payoff blur is 39 px, and a mark against the outline would merge
 *  into it instead of blooming. */
const litWindow = polyline(serpentine(0.425, 0.575, 0.575, 0.017, 7))

// THE PATH RUNS TO ITS END, with no slack after it. Before #672's fix
// (cf314f1c) a long stroke could stop painting ~80% along: the take's
// timestamps sat outside the epoch the live-pointer age classifier assumed,
// and the catch-up swallowed the dabs as ancient replay.

// The shot

export const nodeGraphShot: Shot = {
    name: "node-graph",
    fps: 60,
    duration: 12.6,

    brush: INK,
    // 0.12, not 0.2: at 0.2 the drawable box is the middle 60% of the canvas
    // and the subject sits in a puddle of white, which at thumbnail size
    // reads as a small mark rather than a picture. 0.12 leaves a margin a
    // print would have.
    paintInset: 0.12,
    // NOT "export": the Image Exporter is a sink with no `out-image` port (its
    // executor emits on an internal `result` port), so outputVariance reads -1
    // there for a node that is working perfectly.
    verifyOutputs: ["canvas", "blur"],
    // Measured off the reviewed take (take B of the house cut, main 41fc6cdf):
    //
    //   ink[canvas=0.16,0.21-0.84,0.85 frac=0.106]   spans 0.68 x 0.64
    //
    // Spans sit ~0.03 under measured and frac ~7% under, the clip batches'
    // margins: clear of the report's 2-decimal rounding, tight enough that a
    // take losing a stroke trips. See ../ink.ts for what a shortfall means.
    //
    // RED-checked: at minSpanV 0.70 the recorder reports
    // `INK-SHORTFALL(canvas: spanV=0.64<0.7)`, so the marker is live on this
    // shot and 0.64 is the real figure.
    verifyInk: { canvas: { minFrac: 0.098, minSpanU: 0.65, minSpanV: 0.61 } },
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },

    // White, the series default (../defaults.ts): this clip is about the
    // board, and a painting app on white paper is the look every Handbook clip
    // shares unless its subject needs otherwise.
    canvasSeed: { nodeId: "canvas", width: 1024, height: 1024 },

    setup: c => {
        // Every node enters through the same addNode path, before the pre-roll,
        // so the board is already set up at frame 0 and the first frame is the
        // reach into the canvas rather than nodes popping in.
        c.dispatch({ type: "addNode", node: canvasN })
        c.dispatch({ type: "addNode", node: blurN })
        c.dispatch({ type: "addNode", node: exportN })
    },

    events: [],
    tracks: [],

    pointerHome: { x: 1080, y: 640 },
    pointer: [
        // Beat 0: something worth exporting, the clip's subject arriving (not
        // a beat on the page). The move between the two strokes keeps the pen
        // from lifting at the house's foot and landing inside the wall in the
        // same frame (a cut, not a hand), and is where the amber brush is
        // picked up (see AMBER above), so the ring grows on the way.
        { kind: "move", at: 0.15, dur: 0.45, to: { kind: "canvas", nodeId: "canvas", u: 0.17, v: 0.93 }, ease: "outCubic" },
        { kind: "paint", at: 0.68, dur: 1.26, node: "canvas", path: house, motion: { feel: "draw", seed: 31 } },
        { kind: "move", at: 2.00, dur: 0.26, to: { kind: "canvas", nodeId: "canvas", u: 0.425, v: 0.575 }, ease: "outCubic" },
        // `deliberate`, not `draw`: filling a block is a slow loaded stroke
        // that stops where it means to (press 0.94, the heaviest feel), and
        // its near-zero lift speed keeps the last pass from tapering to a hair
        // at the window's corner.
        //
        // Tremor 0.006, down from the feel's 0.013: tremor is in path units, so
        // 0.013 is ~10 px of wander against passes 13 px apart, enough to pinch
        // a pass into its neighbour and open a stripe.
        { kind: "paint", at: 2.32, dur: 0.54, node: "canvas", path: litWindow, brush: AMBER, motion: { feel: "deliberate", tremor: 0.006, seed: 32 } },

        // Beat 1 — the canvas output into Blur's input.
        { kind: "move", at: 3.15, dur: 0.65, to: PORT.canvasOut, ease: "outCubic" },
        { kind: "drag", at: 4.10, dur: 0.95, from: PORT.canvasOut, to: PORT.blurIn, ease: "outCubic" },

        // Beat 2 — the Radius, dragged for real on the node's own slider.
        // A track ramp dispatched behind the cursor would look identical and
        // be a lie; the editorial standard is that the cursor does the work.
        { kind: "move", at: 5.35, dur: 0.6, to: RADIUS_HANDLE, ease: "outCubic" },
        { kind: "drag", at: 6.20, dur: 1.35, from: RADIUS_HANDLE, to: RADIUS_RIGHT, ease: "outCubic" },

        // Beat 3 — onward, into the Image Exporter.
        { kind: "move", at: 8.60, dur: 0.6, to: PORT.blurOut, ease: "outCubic" },
        { kind: "drag", at: 9.40, dur: 1.05, from: PORT.blurOut, to: PORT.exportIn, ease: "outCubic" },
        { kind: "move", at: 10.75, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        // Pads are small: boundsOf aspect-expands the box and frameToBounds
        // adds 50 world units of its own.
        { at: 0.0, dur: 0.0, frame: ["canvas"], pad: 0.04 },
        // Settles at 3.95, before the wire drag at 4.10. A drag whose endpoints
        // slide under it while the board travels reads as a glitch.
        { at: 2.95, dur: 1.0, frame: ["canvas", "blur"], pad: 0.05, ease: "inOut" },
        { at: 8.15, dur: 1.1, frame: ["canvas", "blur", "export"], pad: 0.05, ease: "inOut" },
        // End on the result: the softened picture arriving at the exporter.
        { at: 11.0, dur: 1.2, frame: ["blur", "export"], pad: 0.03, ease: "inOut" },
    ],

    captions: [
        { at: 3.1, until: 5.1, text: "1. Wire the canvas into a Blur" },
        { at: 5.9, until: 7.9, text: "2. Drag the Radius" },
        { at: 8.6, until: 10.6, text: "3. Wire it onward" },
    ],
}
