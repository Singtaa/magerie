// Shot data for the "Add a glow" Handbook clip.
//
// This file is the single source of truth for the shot: every timing, caption,
// camera move and param ramp lives here and nowhere else. The recorder
// (video-recorder.test.tsx) is generic and reads this.
//
// Beat sheet: docs/video-demos/add-a-glow.md
// Types

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { Shot, Target } from "../types"
import { CANVAS_DARK, shotLayers } from "../defaults"

// Node construction
// Sizes come from createGraphNode (which applies calculateNodeMinSize), never
// from hand-authored numbers. Authoring sizes by hand desynced the camera from
// what actually rendered: the node drew larger than the box the camera framed.

const GAP = 90

function place(id: string, type: string, x: number, params?: Record<string, unknown>): GraphNode {
    const n = createGraphNode({ type, x, y: 0, id })
    return params ? { ...n, params: { ...n.params, ...params } } : n
}

/** createGraphNode always sets width/height, but GraphNode types them
 *  optional; read them through this so the strict tests config is satisfied. */
const W = (n: GraphNode): number => n.width ?? 0
const H = (n: GraphNode): number => n.height ?? 0

// A real paintable Image node, not a Text node standing in for one.
const layerInit = shotLayers()
const CANVAS: GraphNode = {
    ...place("canvas", "image", 0),
    width: 320,
    height: 320,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}
const BLUR = place("blur", "blur", W(CANVAS) + GAP, { radius: 0 })
const BLEND = place("blend", "blend", W(CANVAS) + GAP + W(BLUR) + GAP)

// Vertically centre every node on a common axis so the camera never tilts.
const TALLEST = Math.max(H(CANVAS), H(BLUR), H(BLEND))
const centred = (n: GraphNode): GraphNode => ({ ...n, y: (TALLEST - H(n)) / 2 })

const NODES = [centred(CANVAS), centred(BLUR), centred(BLEND)]
const [canvasN, blurN, blendN] = NODES

const LAYOUT: Shot["layout"] = Object.fromEntries(
    NODES.map(n => [n.id, { x: n.x, y: n.y, w: W(n), h: H(n) }])
)

/** Port refs. The id is the node-prefixed port id createGraphNode assigns, and
 *  the element testID is `port-{nodeId}-{portId}`. */
const port = (nodeId: string, portId: string): Target =>
    ({ kind: "port", nodeId, portId: `${nodeId}-${portId}` })

const PORT = {
    canvasOut: port("canvas", "out-image"),
    blurIn:    port("blur", "in-image"),
    blurOut:   port("blur", "out-image"),
    blendA:    port("blend", "in-a"),
    blendB:    port("blend", "in-b"),
}

const HOME: Target = { kind: "xy", x: 1060, y: 630 }

/** The Blend node's mode dropdown. NodeParameters names every param control
 *  `select-control-<nodeId>-<paramKey>`, and SelectControl suffixes `-toggle`.
 *  The id is node-scoped, so two Blend nodes on one board stay distinguishable.
 *
 *  The OPEN menu is NOT inside the control: node dropdowns are portaled to the
 *  graph level for z-index (`onOpenDropdown`), where the rows are named
 *  `node-dropdown-option-<value>`. The inline `-menu-option-` ids the control
 *  would emit never exist on the board. Only the Blend node has a `mode` param
 *  in this shot, so the toggle id is unambiguous. */
const MODE_TOGGLE: Target = { kind: "testId", testId: "select-control-blend-mode-toggle" }
const MODE_SCREEN: Target = { kind: "testId", testId: "node-dropdown-option-screen" }

/** The neon stroke: a hand-drawn lemniscate (figure eight).
 *
 *  A mathematically exact curve does not read as drawn by a person: the first
 *  take produced a flawless symmetrical figure eight that looked generated.
 *  Four deviations fix that, all deterministic (no Math.random, so a re-shoot
 *  is byte-identical):
 *
 *    1. Non-uniform speed. A hand accelerates on the long sweeps and slows
 *       through tight curvature; constant angular speed is the giveaway.
 *    2. Asymmetric lobes. Nobody draws the second loop the same size as the
 *       first.
 *    3. Low-frequency tremor, ~2-3 cycles over the stroke. Not white noise:
 *       hand tremor is slow and smooth, and per-sample jitter reads as a
 *       glitch rather than as a person.
 *    4. Pressure envelope. Real strokes start light, build, and taper out.
 *
 *  It also runs slightly past a full period so the ends overlap rather than
 *  meeting exactly, which is what a real closed loop does. */
const wobble = (s: number, freq: number, phase: number) =>
    Math.sin(s * freq * Math.PI * 2 + phase)

const neonLoop = (s: number) => {
    // 1. Speed warp: lingers near the lobes, quicker through the crossing.
    const w = s + 0.038 * Math.sin(s * Math.PI * 4)
    const a = w * 1.06 * Math.PI * 2
    // 2. Lobes drift in size across the stroke.
    const rx = 0.40 * (1 + 0.055 * Math.sin(a * 0.5 + 0.6))
    const ry = 0.25 * (1 + 0.11 * Math.sin(a + 1.2))
    // 4. Light in, full through the body, tapering out.
    const ramp = Math.min(1, s / 0.10) * Math.min(1, (1 - s) / 0.12)
    return {
        // 3. Tremor.
        u: 0.5 + rx * Math.sin(a) + 0.013 * wobble(s, 2.7, 0.7),
        v: 0.5 + ry * Math.sin(2 * a) + 0.011 * wobble(s, 3.4, 2.4),
        pressure: 0.35 + 0.65 * Math.pow(ramp, 0.6),
    }
}

// The shot

export const addAGlowShot: Shot = {
    name: "add-a-glow",
    fps: 60,
    duration: 21.4,

    // Bold cyan. The seeded canvas is 1024 wide, so radius 26 gives a
    // ~5%-of-width stroke: thick enough to read as a neon tube once blurred.
    // Without `dynamics`, pressure is inert ("omitted = no pressure effect"),
    // so the stroke's pressure envelope would do nothing and every dab would
    // be the same width.
    brush: {
        size: 26,
        color: { r: 0.247, g: 0.780, b: 0.922 },
        opacity: 1,
        spacing: 0.06,
        blendMode: "normal",
        dynamics: { size: { min: 0.45, max: 1.0, curve: 0.8 } },
    },
    paintInset: 0.22,
    verifyOutputs: ["canvas", "blur", "blend"],
    layout: LAYOUT,

    // Empty at mount: every node enters through the same addNode path, so the
    // pipeline learns about all of them the same way.
    initialGraph: { nodes: [], connections: [] },

    // MUST match the Image node's native canvas dimensions (square). A
    // 1024x576 seed filled only the top 56% of the canvas and left the rest
    // transparent, because the seed is composited into the layer at its own
    // size rather than stretched to fit.
    // Opts OUT of the white series default (../defaults.ts): a glow only reads bright-on-dark; the recipe's own first line is "bright on dark glows best".
    canvasSeed: { nodeId: "canvas", width: 1024, height: 1024, rgba: CANVAS_DARK },

    // Runs before the pre-roll, so the canvas is settled by frame 0.
    setup: c => c.dispatch({ type: "addNode", node: canvasN }),

    events: [
        { at: 5.8,  label: "add blur",  run: c => c.dispatch({ type: "addNode", node: blurN }) },
        { at: 11.5, label: "add blend", run: c => c.dispatch({ type: "addNode", node: blendN }) },
    ],

    tracks: [
        // The Radius ramp: the money shot of beat 2. Blooms 0 -> 34px.
        {
            from: 8.1, to: 10.3, ease: "inOut",
            // interim MUST be false: an interim paramChange skips setNodes, so
            // the pipeline re-executes (the preview blurs) while the on-screen
            // slider stays frozen at its old value. On camera that reads as a
            // broken UI. Undo-history cost is irrelevant while recording.
            run: (c, u) => c.dispatch({
                type: "paramChange", nodeId: "blur", paramKey: "radius",
                value: Math.round(u * 34), interim: false,
            }),
        },
    ],

    // Every wire is made by a real injected pointer drag through the production
    // connection-drag path, and the stroke is a real brush stroke through the
    // production paint path. Simulate input and let the app respond.
    pointerHome: { x: 1060, y: 630 },
    pointer: [
        // Beat 1 — paint something bright
        { kind: "move",  at: 0.4, dur: 0.6, to: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.5 }, ease: "outCubic" },
        { kind: "paint", at: 1.1, dur: 3.0, node: "canvas", path: neonLoop },
        { kind: "move",  at: 4.3, dur: 0.6, to: HOME, ease: "outCubic" },

        // Beat 2 — reach for the canvas output, flick a wire into Blur
        { kind: "move", at: 5.3, dur: 0.7, to: PORT.canvasOut, ease: "outCubic" },
        { kind: "drag", at: 6.2, dur: 1.0, from: PORT.canvasOut, to: PORT.blurIn, ease: "outCubic" },
        { kind: "move", at: 7.4, dur: 0.6, to: HOME, ease: "outCubic" },

        // Beat 3 — Blur into B, then the fork: the canvas into A
        { kind: "move", at: 11.1, dur: 0.7,  to: PORT.blurOut, ease: "outCubic" },
        { kind: "drag", at: 12.0, dur: 0.95, from: PORT.blurOut, to: PORT.blendB, ease: "outCubic" },
        { kind: "move", at: 13.15, dur: 0.45, to: PORT.canvasOut, ease: "outCubic" },
        // Still the slowest drag in the clip: this wire IS the recipe.
        { kind: "drag", at: 13.7, dur: 1.2,  from: PORT.canvasOut, to: PORT.blendA, ease: "outCubic" },
        // Beat 3 end — open the Blend mode dropdown and pick Screen for real,
        // rather than dispatching the param behind the scenes.
        { kind: "move",  at: 15.2, dur: 0.6, to: MODE_TOGGLE, ease: "outCubic" },
        { kind: "click", at: 15.95, target: MODE_TOGGLE },
        // Dwell with the menu open: long enough to read the option list.
        { kind: "move",  at: 16.5, dur: 0.45, to: MODE_SCREEN, ease: "outCubic" },
        { kind: "click", at: 17.05, target: MODE_SCREEN },
        { kind: "move",  at: 17.4, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        // Pads are small because boundsOf aspect-expands the box afterwards,
        // and frameToBounds adds another 50 world units of its own.
        { at: 0.0,  dur: 0.0, frame: ["canvas"],                  pad: 0.04 },
        { at: 5.0,  dur: 1.1, frame: ["canvas", "blur"],          pad: 0.06, ease: "inOut" },
        { at: 10.8, dur: 1.3, frame: ["canvas", "blur", "blend"], pad: 0.06, ease: "inOut" },
        { at: 18.6, dur: 1.6, frame: ["blend"],                   pad: 0.02, ease: "inOut" },
    ],

    captions: [
        { at: 0.3,  until: 2.9,  text: "1. Paint something bright" },
        { at: 5.2,  until: 7.8,  text: "2. Blur a copy" },
        { at: 10.8, until: 13.4, text: "3. Screen it back" },
    ],
}
