// Shot data for the "Subgraphs" Handbook clip (`subgraphs`).
//
// Beat sheet: docs/video-demos/subgraphs.md
//
// The shot list's beat: "Select three wired nodes. Cmd+G. Double-click the
// Subgraph to enter. Click the breadcrumb to come back out."
//
// What it proves: gap E (the `doubleClick` step) and the title-bar half of
// gap F (the breadcrumb). The Subgraph Cmd+G makes gets an id generated
// during the take, so the double-click aims at `{ created: "subgraph" }`.
// Navigation is the app's own `useSubgraphNavigation`, mounted in the Stage:
// entering swaps the board to the interior and remounts NodeGraph, exactly as
// the app does.

import { createGraphNode } from "../../../src/node-graph"
import type { ConnectionData, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Shot, Target } from "../types"

// Board

const NODE_W = 260
const STEP = 340

const place = (id: string, type: string, i: number, params: Record<string, unknown> = {}): GraphNode => {
    const n = createGraphNode({ type, x: i * STEP, y: 0, id })
    return { ...n, width: NODE_W, params: { ...n.params, ...params } }
}

/** A small look-development chain. The three in the middle are one idea -
 *  "soften, band, colour" - which is exactly what a subgraph is for: one node
 *  on the board, the recipe inside it. */
const NODES: GraphNode[] = [
    place("noise", "noise", 0, { type: "voronoi", scale: 6 }),
    place("soften", "blur", 1, { radius: 6 }),
    place("bands", "posterize", 2),
    place("tint", "gradientMap", 3),
    place("out", "export", 4),
]

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): ConnectionData =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

const WIRES: ConnectionData[] = [
    wire("w1", "noise", "out-image", "soften", "in-image"),
    wire("w2", "soften", "out-image", "bands", "in-image"),
    wire("w3", "bands", "out-image", "tint", "in-image"),
    wire("w4", "tint", "out-image", "out", "in-image"),
]

/** Camera boxes. `board` is the whole chain. `inside` is the interior after
 *  Cmd+G: the three nodes keep their positions, and the In / Out proxies sit
 *  a column either side of them (`PROXY_COLUMN_CLEARANCE` 60 plus their own
 *  width), so the box is the three plus a margin each side. */
const LAYOUT: Shot["layout"] = {
    board: { x: 0, y: 0, w: 4 * STEP + NODE_W, h: 460 },
    inside: { x: STEP - 330, y: 0, w: 2 * STEP + NODE_W + 660, h: 460 },
}

// Targets

/** Marquee corners, just outside the three middle nodes: above-left of Blur,
 *  below-right of Gradient Map. Fractions of each node's own rect, so they
 *  are resolved live and never learn the camera's zoom. Box-select takes
 *  anything the box INTERSECTS, so the far corner stops short of Export. */
const MARQUEE_FROM: Target = { kind: "node", nodeId: "soften", u: -0.1, v: -0.12 }
const MARQUEE_TO: Target = { kind: "node", nodeId: "tint", u: 1.08, v: 1.05 }

/** The Subgraph Cmd+G made. Its header, not its centre: the body of a
 *  subgraph node carries its port rows. */
const SUBGRAPH: Target = { kind: "node", nodeId: { created: "subgraph" }, u: 0.5, v: 0.15 }

const BACK: Target = { kind: "testId", testId: "titlebar-breadcrumb-0" }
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

export const subgraphsShot: Shot = {
    name: "subgraphs",
    fps: 60,
    duration: 12.0,
    titleBar: true,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: ["noise"],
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
        // Beat 1 - drag a box around the middle three.
        { kind: "move", at: 0.3, dur: 0.7, to: MARQUEE_FROM, ease: "outCubic" },
        { kind: "drag", at: 1.2, dur: 1.2, from: MARQUEE_FROM, to: MARQUEE_TO, ease: "inOut" },

        // Beat 2 - Cmd+G. Three nodes become one.
        { kind: "key", at: 3.0, key: "g", mods: { cmd: true } },

        // Beat 3 - double-click it to go inside.
        { kind: "move", at: 4.0, dur: 0.7, to: SUBGRAPH, ease: "outCubic" },
        { kind: "doubleClick", at: 5.0, target: SUBGRAPH },

        // Beat 4 - the breadcrumb brings the board back.
        { kind: "move", at: 7.4, dur: 0.8, to: BACK, ease: "outCubic" },
        { kind: "click", at: 8.5, target: BACK },
        { kind: "move", at: 9.0, dur: 0.8, to: HOME, ease: "outCubic" },
    ],

    // Cuts, not moves, at the two level changes: the board itself changes
    // under the camera there, and a glide from one level's frame to the
    // other's would travel across a board that no longer exists.
    camera: [
        { at: 0.0, dur: 0.0, frame: ["board"], pad: 0.04 },
        { at: 5.0, dur: 0.0, frame: ["inside"], pad: 0.04 },
        { at: 8.5, dur: 0.0, frame: ["board"], pad: 0.04 },
    ],

    captions: [
        { at: 0.5, until: 2.6, text: "Select a few nodes" },
        { at: 3.0, until: 4.6, text: "Cmd+G makes a Subgraph" },
        { at: 5.2, until: 7.2, text: "Double-click to go inside" },
        { at: 7.6, until: 9.6, text: "The breadcrumb brings you back" },
    ],
}
