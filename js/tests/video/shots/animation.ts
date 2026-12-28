// Shot data for the "Animation" Handbook clip (`animation`).
//
// Beat sheet: docs/video-demos/animation.md
//
// The shot list's beat: "Time wired into a Transform node's Rotation. Press
// Play in the title bar; the image spins. Pause. On a Blur node downstream,
// Alt-click the Radius slider; an Animation Curve appears already wired.
// Click the curve twice to add points. Play."
//
// What it proves (gap F): the title bar is the app's own, and its Play button
// runs the BOARD CLOCK in shot time. Before gap F the recorder had no title
// bar at all, and `playWindows` - the only "play" it had - never moved a Time
// node: it raises NodeGraph's isPlaying prop and nothing else. It also
// exercises the created-node target: the Curve the Alt-click makes has an id
// generated during the take, and the two clicks land on ITS editor.

import { createGraphNode } from "../../../src/node-graph"
import type { ConnectionData, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Shot, Target } from "../types"

// Board

const NODE_W = 300
const STEP = 380

const place = (id: string, type: string, x: number, y: number, params: Record<string, unknown> = {}, w = NODE_W): GraphNode => {
    const n = createGraphNode({ type, x, y, id })
    return { ...n, width: w, params: { ...n.params, ...params } }
}

/** A heart, because a spinning circle does not visibly spin and the SDF set
 *  has no star. It has one axis of symmetry and no rotational one, so every
 *  degree of the turn reads - and the clock below turns it 45 degrees a
 *  second. */
/** Transparent background, so the HEART turns and not a black square with a
 *  heart on it: the first take rotated the whole opaque tile, and its corners
 *  swinging through the frame read as the subject. Coral rather than the
 *  default white, which vanished into the light checks of a transparent
 *  preview on the second take. */
const SHAPE = place("shape", "sdfShape", 0, 0, {
    shape: "heart", size: 1.3, transparentBackground: true, fillColor: "#ff5a5f",
})
const XFORM = place("xform", "transform", STEP, 0)
/** Under Transform, whose Rotation it drives, and clear of the lower-left
 *  corner, where the captions sit. */
const TIME = place("time", "time", STEP + 20, 590, { speed: 45 }, 260)
/** A gap wide enough to take the Curve. The Alt-click drops it
 *  `CURVE_NODE_GAP` (60) plus its own width (260) to the LEFT of Blur, at
 *  Blur's y - so Blur sits 320 past where Transform ends plus a margin, and
 *  the Curve lands in the slot between them instead of on Transform. */
const BLUR = place("blur", "blur", STEP + NODE_W + 60 + 320, 0, { radius: 4 })

const wire = (id: string, from: string, fromPort: string, to: string, toPort: string): ConnectionData =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

const WIRES: ConnectionData[] = [
    wire("w1", "shape", "out-image", "xform", "in-image"),
    wire("w2", "time", "out-value", "xform", "in-param-rotation"),
    wire("w3", "xform", "out-image", "blur", "in-image"),
]

/** One row plus Time under it: 16:9 as it stands, so the whole clip holds
 *  one frame and the only camera move is a push in for the small targets.
 *  `keys` includes the slot the Curve drops into (Blur's x minus 320), framed
 *  before the node exists: camera keys read `layout`, never the live graph. */
const LAYOUT: Shot["layout"] = {
    all: { x: 0, y: 0, w: BLUR.x + NODE_W, h: 760 },
    keys: { x: XFORM.x, y: 0, w: BLUR.x + NODE_W - XFORM.x, h: 560 },
}

// Targets

const PLAY: Target = { kind: "testId", testId: "titlebar-playback-button" }
/** The whole Radius track. Alt on the press means NumberControl hands the
 *  gesture to `onAltClick` before it starts a drag, so where on the track the
 *  press lands does not matter - the centre is as good as anywhere. */
const RADIUS: Target = { kind: "testId", testId: "param-track-blur-radius" }

/** The Curve's points editor. `{id}` is the Curve the Alt-click made. The
 *  window is 0..100 px of radius over 5 s (the sugar seeds it from the
 *  param's own range and the playhead), so `u` is time and `1 - v` is radius. */
const curveAt = (u: number, v: number): Target => ({
    kind: "testId", testId: "curve-editor-{id}-points-canvas", node: { created: "curve" }, u, v,
})
const PT_1 = curveAt(0.12, 0.62)
const PT_2 = curveAt(0.9, 0.5)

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

export const animationShot: Shot = {
    name: "animation",
    fps: 60,
    duration: 15.0,
    titleBar: true,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: ["xform", "blur"],
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },

    setup: c => {
        for (const n of [SHAPE, TIME, XFORM, BLUR]) c.dispatch({ type: "addNode", node: n })
        for (const w of WIRES) c.dispatch({ type: "addConnection", connection: w })
    },

    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        // Beat 1 - Play in the title bar. The star turns.
        { kind: "move", at: 0.3, dur: 0.8, to: PLAY, ease: "outCubic" },
        { kind: "click", at: 1.3, target: PLAY },
        // Pause, three seconds of board time later.
        { kind: "click", at: 4.3, target: PLAY },

        // Beat 2 - Alt-click Blur's Radius. A Curve appears, already wired.
        { kind: "move", at: 5.9, dur: 0.7, to: RADIUS, ease: "outCubic" },
        { kind: "click", at: 6.8, target: RADIUS, mods: { alt: true } },

        // Beat 3 - two clicks on the new curve, two new keyframes.
        { kind: "move", at: 7.9, dur: 0.6, to: PT_1, ease: "outCubic" },
        { kind: "click", at: 8.7, target: PT_1 },
        { kind: "move", at: 9.1, dur: 0.6, to: PT_2, ease: "outCubic" },
        { kind: "click", at: 9.9, target: PT_2 },

        // Beat 4 - Play again: the star keeps turning and the blur swells.
        { kind: "move", at: 10.4, dur: 0.7, to: PLAY, ease: "outCubic" },
        { kind: "click", at: 11.3, target: PLAY },
        { kind: "move", at: 11.7, dur: 0.7, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0, dur: 0.0, frame: ["all"], pad: 0.03 },
        // In on Transform, the Curve's slot and Blur after the pause: the
        // Radius track and the curve editor are small targets at full width.
        { at: 4.7, dur: 1.0, frame: ["keys"], pad: 0.03, ease: "inOut" },
        // Back out to everything for the payoff.
        { at: 11.3, dur: 1.0, frame: ["all"], pad: 0.03, ease: "inOut" },
    ],

    captions: [
        { at: 0.5, until: 2.8, text: "Play runs the clock" },
        { at: 5.9, until: 7.7, text: "Alt-click a slider" },
        { at: 7.9, until: 10.2, text: "Click to add keys" },
    ],
}
