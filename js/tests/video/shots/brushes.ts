// Handbook Tier 1: the Brushes page hero.
//
// A Brush node in Simple mode beside a canvas. Click Pencil, paint. Ink,
// paint. Watercolor, paint. Drag Wetness to Soaked, paint once more. Four
// strokes stacked like a swatch sheet, so the four brushes read against each
// other rather than one at a time.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=brushes ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh brushes 60
//
// The subject is the Brush NODE, so the strokes take their brush FROM it
// (`fromBrushNode`, ../brushNode.ts) rather than from a brush authored here:
// the chip clicked before each reach is what the stroke paints, resolved off
// the live node the way the app resolves a `node:<id>` preset. A click that
// missed would paint the previous brush and lead the take with
// BRUSH-MISMATCH. The shot authors only what the app keeps on the paint TOOL -
// size, colour, opacity - which a real category switch does not touch either.
//
// This clip was blocked (docs/video-demos/BATCH-PAINT-HANDOVER.md) on the
// fear that Watercolor and Wetness would render like Ink on a seeded canvas.
// Measured before recording rather than assumed: they do not. The numbers
// are in docs/video-demos/brushes.md, and `inspect` below re-measures every
// take.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { categoryParams, getBrushCategory } from "../../../src/brush-simple"
import { shotLayers } from "../defaults"
import type { Shot, Target, PointerStep } from "../types"

// Graph
// The Brush node on the left, the canvas on the right, tops aligned. Sizes
// come from createGraphNode (calculateNodeMinSize), never authored.

/** The node opens on Marker, not the fresh-node Pencil, so the FIRST click
 *  visibly moves the chip highlight instead of clicking what is already
 *  selected. */
const START = getBrushCategory("marker")
if (!START) throw new Error("brushes shot: no marker category")

/** Sized in its STARTING state, with the params passed in rather than
 *  spread on afterwards: the node's height follows its category's macro
 *  count, and a fresh Pencil has three where Marker and Watercolor have four.
 *  Sized as a Pencil, the camera cut the node's last slider off. */
const BRUSH: GraphNode = {
    ...createGraphNode({ type: "brush", x: 0, y: 0, id: "brush", params: categoryParams(START) }),
    label: "Brush",
}
const BRUSH_W = BRUSH.width ?? 320
const BRUSH_H = BRUSH.height ?? 0

const GAP = 60
const layerInit = shotLayers()
const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: BRUSH_W + GAP, y: 0, id: "canvas" }),
    width: 880,
    height: 560,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

/** Captions draw at the bottom-left of the frame, which is where the node's
 *  last sliders sit. A box under the node keeps that strip empty: layout
 *  entries are only boxes for the camera, they do not have to be nodes. */
const CAPTION_ROOM = Math.round(BRUSH_H * 0.2)

const LAYOUT: Shot["layout"] = {
    brush: { x: BRUSH.x, y: BRUSH.y, w: BRUSH_W, h: BRUSH_H },
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
    captionRoom: { x: BRUSH.x, y: BRUSH.y + BRUSH_H, w: BRUSH_W, h: CAPTION_ROOM },
}

const HOME: Target = { kind: "xy", x: 1200, y: 670 }
const chip = (id: string): Target => ({ kind: "testId", testId: `brush-cat-${id}-brush` })
/** Wetness opens at its 0.5 default, so the press lands on the handle. */
const WETNESS_HANDLE: Target = { kind: "testId", testId: "brush-macro-wetness-brush", u: 0.5, v: 0.5 }
/** Past the track's end, so the release clamps to Soaked exactly. */
const WETNESS_SOAKED: Target = { kind: "testId", testId: "brush-macro-wetness-brush", u: 1.06, v: 0.5 }

// The paint tool
// Tool state, not brush state: a category pick keeps these, in the app and
// here. One colour for all four strokes, so the only difference between them
// is the brush.

const TOOL: BrushSettings = {
    size: 30,
    color: { r: 0.13, g: 0.20, b: 0.42 },
    opacity: 1,
    blendMode: "normal",
    // Required by the type, never painted with: every stroke's spacing comes
    // from the node's category.
    spacing: 0.05,
}

// Stroke geometry
// Four bands down the canvas. Pure geometry: the speed along each comes from
// the submovement model (../human.ts).

const BANDS = [0.14, 0.38, 0.62, 0.86] as const
const band = (v: number) => (s: number) => ({ u: 0.08 + 0.84 * s, v: v + 0.03 * Math.sin(s * Math.PI) })
const bandStart = (v: number): Target => ({ kind: "canvas", nodeId: "canvas", u: 0.08, v })

// Shot

const pointer: PointerStep[] = [
    // 1. Pencil.
    { kind: "move", at: 0.3, dur: 0.5, to: chip("pencil"), ease: "outCubic" },
    { kind: "click", at: 0.9, target: chip("pencil") },
    { kind: "move", at: 1.05, dur: 0.45, to: bandStart(BANDS[0]), ease: "outCubic" },
    { kind: "paint", at: 1.55, dur: 1.0, node: "canvas", path: band(BANDS[0]), brush: TOOL,
        fromBrushNode: { nodeId: "brush", category: "pencil" }, motion: { feel: "flick", seed: 901 } },

    // 2. Ink.
    { kind: "move", at: 2.7, dur: 0.45, to: chip("ink"), ease: "outCubic" },
    { kind: "click", at: 3.25, target: chip("ink") },
    { kind: "move", at: 3.4, dur: 0.45, to: bandStart(BANDS[1]), ease: "outCubic" },
    { kind: "paint", at: 3.9, dur: 1.0, node: "canvas", path: band(BANDS[1]), brush: TOOL,
        fromBrushNode: { nodeId: "brush", category: "ink" }, motion: { feel: "flick", seed: 902 } },

    // 3. Watercolor, at its default Wetness.
    { kind: "move", at: 5.05, dur: 0.45, to: chip("watercolor"), ease: "outCubic" },
    { kind: "click", at: 5.6, target: chip("watercolor") },
    { kind: "move", at: 5.75, dur: 0.45, to: bandStart(BANDS[2]), ease: "outCubic" },
    { kind: "paint", at: 6.25, dur: 1.1, node: "canvas", path: band(BANDS[2]), brush: TOOL,
        fromBrushNode: { nodeId: "brush", category: "watercolor" }, motion: { feel: "draw", seed: 903 } },

    // 4. Wetness to Soaked, then the same brush once more.
    { kind: "move", at: 7.5, dur: 0.45, to: WETNESS_HANDLE, ease: "outCubic" },
    { kind: "drag", at: 8.05, dur: 0.7, from: WETNESS_HANDLE, to: WETNESS_SOAKED, ease: "outCubic" },
    { kind: "move", at: 8.9, dur: 0.45, to: bandStart(BANDS[3]), ease: "outCubic" },
    { kind: "paint", at: 9.4, dur: 1.1, node: "canvas", path: band(BANDS[3]), brush: TOOL,
        fromBrushNode: { nodeId: "brush", category: "watercolor" }, motion: { feel: "draw", seed: 904 } },

    // Out of the way for the held end frame.
    { kind: "move", at: 10.65, dur: 0.5, to: HOME, ease: "outCubic" },
]

/** Four 13x13 patches along a band's body, in TEXTURE space: the paint path's
 *  [0,1] maps inside `paintInset`, so a band at path-v sits at texture-v
 *  inset + (1 - 2 inset) * v (+ half the sine bow). */
const INSET = 0.12
const patchesFor = (name: string, v: number) => [0.3, 0.45, 0.6, 0.75].map((u, i) =>
    ({ name: `${name}${i}`, nodeId: "canvas", u, v: INSET + (1 - 2 * INSET) * v + 0.02 }))

export const brushesShot: Shot = {
    name: "brushes",
    fps: 60,
    duration: 12,

    brush: TOOL,
    paintInset: INSET,
    verifyOutputs: ["canvas"],
    // Where the last two beats must leave the node: on Watercolor, with
    // Wetness at Soaked (dilution is the param that macro owns, 0.55 at t=1).
    verifyParams: { brush: { simpleCategory: "watercolor", dilution: 0.55 } },
    // Measured off the take: ink[canvas=0.16,0.21-0.85,0.85 frac=0.174],
    // identical across three takes (one of them 4x slower). The box is printed
    // to 2 decimals, so the spans read 0.69 x 0.64 but are 0.68 x 0.63: the
    // RED check at minSpanV 0.67 reported `INK-SHORTFALL(canvas: spanV=0.63<0.67)`.
    // Spans sit ~0.03 under that, the margin the other paint clips use,
    // because a lost tail shows in the span while frac barely moves; frac
    // stays loose.
    verifyInk: { canvas: { minFrac: 0.160, minSpanU: 0.65, minSpanV: 0.60 } },
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,

    // The node's own aspect (880 x 560), so the seed fills the layer.
    canvasSeed: { nodeId: "canvas", width: 1024, height: 652 },

    // The clip's claim is that the four brushes paint four different things,
    // so it is measured every take, not looked at. See brushes.md.
    inspect: [
        { name: "paper", nodeId: "canvas", u: 0.5, v: 0.03 },
        ...patchesFor("pencil", BANDS[0]),
        ...patchesFor("ink", BANDS[1]),
        ...patchesFor("water", BANDS[2]),
        ...patchesFor("soaked", BANDS[3]),
    ],

    setup: c => {
        c.dispatch({ type: "addNode", node: BRUSH })
        c.dispatch({ type: "addNode", node: CANVAS })
    },
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["brush", "canvas", "captionRoom"], pad: 0.04 }],

    captions: [
        { at: 0.8, until: 2.6, text: "Pencil" },
        { at: 3.15, until: 4.95, text: "Ink" },
        { at: 5.5, until: 7.4, text: "Watercolor" },
        { at: 7.95, until: 10.55, text: "Wetness: Soaked" },
    ],

    pointerHome: { x: 1200, y: 670 },
    pointer,
}
