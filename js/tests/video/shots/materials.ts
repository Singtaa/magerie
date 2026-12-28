// Handbook Tier 1: the Materials & Lighting page hero.
//
// Shape, Bevel, Material and Material Preview, already chained. The camera
// opens on the chain, pushes in to the preview, and a Shift+Alt+drag on the
// preview swings the light round the beveled ring: across, then back.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=materials ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh materials 60
//
// The gesture is gap C's: `mods` on a `drag` step is held on the press, every
// move and the release, and MaterialPreviewNode only takes the drag when the
// PRESS carries both altKey and shiftKey. Without them the press bubbles to
// the node shell and the drag moves the node instead.

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { ConnectionData, GraphNode } from "../../../src/node-graph"
import type { Shot, Target, StepMods } from "../types"

// The chain
// Shape --Image----> Material (Albedo)
//       --Distance-> Bevel --Normal--> Material (Normal)
// Material --> Material Preview

const NODE_W = 280
const GAP = 70
const STEP = NODE_W + GAP

function place(id: string, type: string, slot: number, params?: Record<string, unknown>, w = NODE_W): GraphNode {
    const n = createGraphNode({ type, x: slot * STEP, y: 0, id })
    return { ...n, width: w, ...(params ? { params: { ...n.params, ...params } } : {}) }
}

const PREVIEW_SIZE = 420

const NODES: GraphNode[] = [
    // A slim ring, warm fill on a dark ground. Material Preview shades the
    // bevel's NORMAL, and that normal's tilt is gradD / distance x intensity
    // (BEVEL_DIST_NORMAL_KERNEL): a long ramp is a shallow one. The first
    // takes (distance 56-90, intensity 3) tilted the surface two or three
    // degrees and recorded a ring that looked flat whichever way the light
    // pointed. A 30px ramp at intensity 10 tilts it about 20 degrees, and the
    // slim ring keeps those ramps most of its width.
    place("shape", "sdfShape", 0, {
        shape: "ring", angle: 360, thickness: 0.06, size: 1.4,
        fillColor: "#d9a441", backgroundColor: "#1c1a22",
    }),
    // Fed the shape's analytic distance, so the edge is smooth rather than
    // stair-stepped.
    //
    // LINEAR profile, not rounded: "rounded" is a true dome, whose slope is
    // bunched at the rim with a flat top, so the preview showed a flat ring
    // with a hairline glint at its edge (third take). Linear tilts every pixel
    // of the ramp equally, so the inner and outer slopes face opposite ways -
    // one side catches the light, the other falls into shade - and that
    // pattern is what turns as the light swings.
    place("bevel", "bevel", 1, { distance: 30, normalIntensity: 1 / 3, profile: "linear" }),
    // Half-metal, medium rough: enough diffuse that the lit and shaded slopes
    // read as gold and bronze, and a highlight broad enough to see travel.
    // Fully metallic (take three) went dark everywhere the highlight was not.
    place("material", "material", 2, { metallic: 0.5, roughness: 0.45 }),
    // A lower light than the default 45 degrees: grazing light is what makes
    // a bevel read as relief rather than as a flat disc with a lit rim.
    { ...place("preview", "materialPreview", 3, { lightElevation: 0.55 }, PREVIEW_SIZE), height: PREVIEW_SIZE },
]

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): ConnectionData =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

const WIRES: ConnectionData[] = [
    wire("w1", "shape", "out-distance", "bevel", "in-distance"),
    wire("w2", "shape", "out-image", "material", "in-albedo"),
    wire("w3", "bevel", "out-normal", "material", "in-normal"),
    wire("w4", "material", "out-material", "preview", "in-material"),
]

/** `chain` is the whole row, for the opening; `preview` is the payoff node
 *  with the Material node's edge beside it, so the push-in lands on the
 *  thing being dragged. */
const LAYOUT: Shot["layout"] = {
    chain: { x: 0, y: 0, w: 3 * STEP + PREVIEW_SIZE, h: PREVIEW_SIZE },
    preview: { x: 3 * STEP - 30, y: 0, w: PREVIEW_SIZE + 60, h: PREVIEW_SIZE },
}

// Targets

const VIEWPORT = "material-preview-viewport-preview"
const LEFT: Target = { kind: "testId", testId: VIEWPORT, u: 0.14, v: 0.5 }
const RIGHT: Target = { kind: "testId", testId: VIEWPORT, u: 0.86, v: 0.5 }
const BACK: Target = { kind: "testId", testId: VIEWPORT, u: 0.42, v: 0.5 }
const HOME: Target = { kind: "xy", x: 1150, y: 660 }

const LIGHT: StepMods = { shift: true, alt: true }

/** Nothing is painted; `Shot` requires a brush. */
const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

// The shot

export const materialsShot: Shot = {
    name: "materials",
    fps: 60,
    duration: 10,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    // `material` outputs a bundle on `out-material`, not an image, so the
    // uniform-output check would read -1 for a node that is working.
    verifyOutputs: ["shape", "bevel", "preview"],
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
        { kind: "move", at: 2.1, dur: 0.6, to: LEFT, ease: "outCubic" },
        // Across: the highlight travels round the ring.
        { kind: "drag", at: 3.0, dur: 2.2, from: LEFT, to: RIGHT, ease: "inOut", mods: LIGHT },
        // And part of the way back.
        { kind: "drag", at: 5.6, dur: 1.6, from: RIGHT, to: BACK, ease: "inOut", mods: LIGHT },
        { kind: "move", at: 7.6, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0, dur: 0.0, frame: ["chain"], pad: 0.04 },
        { at: 0.9, dur: 1.1, frame: ["preview"], pad: 0.04, ease: "inOut" },
    ],

    captions: [
        { at: 0.2, until: 1.9, text: "Shape, Bevel, Material, Preview" },
        { at: 3.0, until: 7.3, text: "Shift+Alt+drag swings the light" },
    ],
}
