// Handbook Tier 1: the Animation page's Flipbook section.
//
// Draw a ball. `.` for a new frame, draw it lower. `.` again, lower still and
// squashed on the ground. `O` turns on onion skin, so the two earlier balls
// ghost in behind the third. `Enter` plays the three frames.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=animation-flipbook ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh animation-flipbook 60
//
// No gap: `.`, `O` and `Enter` are `useShortcut` registrations inside
// FlipbookNode, gated on the node being SELECTED, and they route through the
// KeybindingsProvider the recorder mounts. So the take opens with a click that
// selects the node - which is also what a user does before drawing into it.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { FLIPBOOK_CHROME_HEIGHT } from "../../../src/graph-model"
import type { Shot, Target, PointerStep } from "../types"

// Graph
// A 16:9 canvas, not the fresh-node square: a square Flipbook sits in the
// middle of a 16:9 composition with two thirds of the frame empty board
// either side (measured on the first take). The node is the canvas area PLUS
// the transport and frame strip at the bottom, sized so the 1024x576 frame
// fits its canvas area exactly.

const CANVAS_W = 1024
const CANVAS_H = 576
const AREA_W = 720
const AREA_H = Math.round(AREA_W * CANVAS_H / CANVAS_W)
const FB_W = AREA_W
const FB_H = AREA_H + FLIPBOOK_CHROME_HEIGHT

const base = createGraphNode({ type: "flipbook", x: 0, y: 0, id: "fb" })
const FLIPBOOK: GraphNode = {
    ...base,
    width: FB_W,
    height: FB_H,
    label: "Flipbook",
    params: {
        ...(base.params as Record<string, unknown>),
        // Onion skin OFF to start, so `O` is the beat that turns it on. The
        // fresh-node default is on.
        onionEnabled: false,
        // Three frames at the default 12 fps is a quarter-second loop, too
        // fast to read as a bounce on a page.
        fps: 6,
        width: CANVAS_W,
        height: CANVAS_H,
        // A frame id the take names itself (the default mints Date.now() +
        // random, #672).
        frames: [{ id: "frame-shot-1", hold: 1 }],
        activeFrame: 0,
    },
}

const LAYOUT: Shot["layout"] = {
    fb: { x: FLIPBOOK.x, y: FLIPBOOK.y, w: FB_W, h: FB_H },
}

const HOME: Target = { kind: "xy", x: 1180, y: 660 }

// Brush

const INK: BrushSettings = {
    size: 14,
    color: { r: 0.12, g: 0.13, b: 0.16 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.45, max: 1.0, curve: 0.8 } },
}

// Geometry
// Paths are in CANVAS coords (the band above the chrome). `canvasPoint` maps a
// paint path over the whole node rect, so v is scaled into the canvas band
// here, with `paintInset` 0.

const V_SCALE = AREA_H / FB_H
/** A circle in u needs this much more in v on a 16:9 canvas. */
const ASPECT = CANVAS_W / CANVAS_H
const onCanvas = (u: number, v: number) => ({ u, v: v * V_SCALE })

/** An ellipse starting at its top, drawn a little past closed so the ends
 *  overlap the way a quick hand-drawn circle does. */
const ball = (cu: number, cv: number, ru: number, rv: number) => (s: number) => {
    const a = -Math.PI / 2 + s * Math.PI * 2.1
    return onCanvas(cu + ru * Math.cos(a), cv + rv * Math.sin(a))
}

// The ball travels right as it falls, so the three frames read as one arc.
const R = 0.055
const BALL_1 = ball(0.30, 0.22, R, R * ASPECT)
const BALL_2 = ball(0.45, 0.50, R, R * ASPECT)
/** On the ground: squashed wide and short. */
const BALL_3 = ball(0.60, 0.80, R * 1.3, R * ASPECT * 0.7)

const at = (p: { u: number; v: number }): Target => ({ kind: "canvas", nodeId: "fb", u: p.u, v: p.v })

// Shot

const pointer: PointerStep[] = [
    // Select the node: its shortcuts only listen while it is selected.
    { kind: "move", at: 0.15, dur: 0.35, to: at(onCanvas(0.5, 0.5)), ease: "outCubic" },
    { kind: "click", at: 0.55, target: at(onCanvas(0.5, 0.5)) },

    { kind: "move", at: 0.75, dur: 0.35, to: at(BALL_1(0)), ease: "outCubic" },
    { kind: "paint", at: 1.2, dur: 0.9, node: "fb", path: BALL_1, brush: INK, motion: { feel: "draw", seed: 801 } },

    { kind: "key", at: 2.5, key: "." },
    { kind: "move", at: 2.65, dur: 0.35, to: at(BALL_2(0)), ease: "outCubic" },
    { kind: "paint", at: 3.1, dur: 0.9, node: "fb", path: BALL_2, brush: INK, motion: { feel: "draw", seed: 802 } },

    { kind: "key", at: 4.4, key: "." },
    { kind: "move", at: 4.55, dur: 0.35, to: at(BALL_3(0)), ease: "outCubic" },
    { kind: "paint", at: 5.0, dur: 0.95, node: "fb", path: BALL_3, brush: INK, motion: { feel: "draw", seed: 803 } },

    // Onion skin on: the two earlier balls ghost in behind this one.
    { kind: "key", at: 6.4, key: "o" },

    // Play.
    { kind: "key", at: 7.8, key: "Enter" },
    { kind: "move", at: 8.0, dur: 0.6, to: HOME, ease: "outCubic" },
]

export const flipbookShot: Shot = {
    name: "animation-flipbook",
    fps: 60,
    duration: 11,

    brush: INK,
    paintInset: 0,
    // A Flipbook's output is a frame ARRAY, not an image, so neither the
    // uniform-output check nor `verifyInk` (both read an out-image) apply.
    verifyOutputs: [],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,
    // Declared because every painting shot must (video-shot-tool.test.tsx).
    // A Flipbook's frames carry no `layers`, so the seed finds none to write
    // and the take reports `seeded=false`; its paper is the node's own.
    canvasSeed: { nodeId: "fb", width: CANVAS_W, height: CANVAS_H },

    setup: c => c.dispatch({ type: "addNode", node: FLIPBOOK }),
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["fb"], pad: 0.05 }],

    captions: [
        { at: 1.2, until: 2.3, text: "draw a ball" },
        { at: 2.5, until: 4.2, text: ". for a new frame, draw it lower" },
        { at: 4.4, until: 6.2, text: "and again" },
        { at: 6.4, until: 7.6, text: "O for onion skin" },
        { at: 7.8, until: 10.6, text: "Enter plays it" },
    ],

    pointerHome: { x: 1180, y: 660 },
    pointer,
}
