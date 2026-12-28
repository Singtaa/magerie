// Shot data for the "Make a repeating pattern" Handbook clip.
//
// Beat sheet: docs/video-demos/make-a-repeating-pattern.md
//
// The payoff is beat 3: paint a second stroke on the SOURCE canvas and watch
// every tile update in the same frame. That is Magerie's differentiator on
// screen, so the camera deliberately does not move during it - cause and
// effect have to be visible together.

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { GraphNode } from "../../../src/node-graph"
import type { Shot, Target } from "../types"
import { CANVAS_DARK, shotLayers } from "../defaults"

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
    label: "Tile",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}
// Start at the default 2x2 so the first wired preview already reads as a
// repeat; the ramp then takes it to 4x4 (sixteen tiles).
const TILE = place("tile", "tile", W(CANVAS) + GAP, { repeatX: 2, repeatY: 2, mirror: false })

const TALLEST = Math.max(H(CANVAS), H(TILE))
const centred = (n: GraphNode): GraphNode => ({ ...n, y: (TALLEST - H(n)) / 2 })

const NODES = [centred(CANVAS), centred(TILE)]
const [canvasN, tileN] = NODES

const LAYOUT: Shot["layout"] = Object.fromEntries(
    NODES.map(n => [n.id, { x: n.x, y: n.y, w: W(n), h: H(n) }])
)

const port = (nodeId: string, portId: string): Target =>
    ({ kind: "port", nodeId, portId: `${nodeId}-${portId}` })

const PORT = {
    canvasOut: port("canvas", "out-image"),
    tileIn: port("tile", "in-image"),
}

const HOME: Target = { kind: "xy", x: 1080, y: 640 }

/** NodeParameters names checkbox/toggle rows `toggle-control-<paramKey>`. */
const MIRROR: Target = { kind: "testId", testId: "toggle-control-tile-mirror" }

const AMBER: BrushSettings = {
    size: 22,
    color: { r: 0.91, g: 0.63, b: 0.25 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
    dynamics: { size: { min: 0.45, max: 1.0, curve: 0.8 } },
}

/** The second stroke is a different colour on purpose: the payoff is "this NEW
 *  mark appeared in every tile", which reads instantly when the new mark is
 *  visually distinct from the motif already there. */
const CYAN: BrushSettings = { ...AMBER, size: 18, color: { r: 0.247, g: 0.780, b: 0.922 } }

const wobble = (s: number, freq: number, phase: number) =>
    Math.sin(s * freq * Math.PI * 2 + phase)

/** The motif: a crescent arc, kept well clear of the edges so the repeat lines
 *  up cleanly (the recipe's own advice). Abstract rather than a recognisable
 *  leaf: a scripted attempt at something representational reads as robotic.
 *  Same human treatment as the glow stroke - speed warp, tremor, pressure. */
const motif = (s: number) => {
    const w = s + 0.05 * Math.sin(s * Math.PI * 2)
    const a = -0.62 * Math.PI + w * 1.24 * Math.PI
    const ramp = Math.min(1, s / 0.12) * Math.min(1, (1 - s) / 0.14)
    return {
        u: 0.5 + 0.21 * Math.cos(a) + 0.012 * wobble(s, 2.3, 0.5),
        v: 0.46 + 0.21 * Math.sin(a) + 0.010 * wobble(s, 3.1, 2.0),
        pressure: 0.35 + 0.65 * Math.pow(ramp, 0.6),
    }
}

/** The second mark: a short dash below the motif, offset so it is obviously an
 *  addition rather than a retouch of the existing stroke. */
const dash = (s: number) => {
    const ramp = Math.min(1, s / 0.18) * Math.min(1, (1 - s) / 0.2)
    return {
        u: 0.34 + 0.32 * s + 0.010 * wobble(s, 2.7, 1.1),
        v: 0.74 + 0.020 * wobble(s, 1.9, 0.3),
        pressure: 0.4 + 0.6 * Math.pow(ramp, 0.6),
    }
}

export const repeatingPatternShot: Shot = {
    name: "make-a-repeating-pattern",
    fps: 60,
    duration: 21.0,
    layout: LAYOUT,

    brush: AMBER,
    paintInset: 0.22,
    verifyOutputs: ["canvas", "tile"],

    initialGraph: { nodes: [], connections: [] },
    // Opts OUT of the white series default (../defaults.ts): the tile's bright motif needs a dark ground to read at tile scale.
    canvasSeed: { nodeId: "canvas", width: 1024, height: 1024, rgba: CANVAS_DARK },
    setup: c => c.dispatch({ type: "addNode", node: canvasN }),

    events: [
        { at: 5.8, label: "add tile", run: c => c.dispatch({ type: "addNode", node: tileN }) },
    ],

    tracks: [
        // Grid ramps. interim:false so the on-screen slider moves with the
        // preview instead of freezing at its old value.
        {
            from: 7.6, to: 8.8, ease: "inOut",
            run: (c, u) => c.dispatch({
                type: "paramChange", nodeId: "tile", paramKey: "repeatX",
                value: 2 + Math.round(u * 2), interim: false,
            }),
        },
        {
            from: 8.9, to: 10.1, ease: "inOut",
            run: (c, u) => c.dispatch({
                type: "paramChange", nodeId: "tile", paramKey: "repeatY",
                value: 2 + Math.round(u * 2), interim: false,
            }),
        },
    ],

    pointerHome: { x: 1080, y: 640 },
    pointer: [
        // Beat 1 — paint one tile
        { kind: "move",  at: 0.4, dur: 0.6, to: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.5 }, ease: "outCubic" },
        { kind: "paint", at: 1.1, dur: 2.5, node: "canvas", path: motif },
        { kind: "move",  at: 3.8, dur: 0.6, to: HOME, ease: "outCubic" },

        // Beat 2 — wire it into Tile, grow the grid, mirror the seams
        { kind: "move",  at: 5.3,  dur: 0.6, to: PORT.canvasOut, ease: "outCubic" },
        { kind: "drag",  at: 6.2,  dur: 1.0, from: PORT.canvasOut, to: PORT.tileIn, ease: "outCubic" },
        { kind: "move",  at: 10.3, dur: 0.5, to: MIRROR, ease: "outCubic" },
        { kind: "click", at: 10.95, target: MIRROR },

        // Beat 3 — the payoff: paint the source, every tile follows
        { kind: "move",  at: 12.2, dur: 0.6, to: { kind: "canvas", nodeId: "canvas", u: 0.4, v: 0.72 }, ease: "outCubic" },
        { kind: "paint", at: 13.0, dur: 2.5, node: "canvas", path: dash, brush: CYAN },
        { kind: "move",  at: 15.8, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0,  dur: 0.0, frame: ["canvas"],         pad: 0.04 },
        { at: 5.0,  dur: 1.1, frame: ["canvas", "tile"], pad: 0.06, ease: "inOut" },
        // No key for beat 3 ON PURPOSE. The payoff depends on seeing the source
        // and the tiled output change together, so the camera must hold.
        { at: 18.0, dur: 1.6, frame: ["tile"],           pad: 0.02, ease: "inOut" },
    ],

    captions: [
        { at: 0.3,  until: 2.8,  text: "1. Paint one tile" },
        { at: 5.2,  until: 7.8,  text: "2. Repeat it" },
        { at: 12.2, until: 15.6, text: "Paint the source. Every tile follows." },
    ],
}
