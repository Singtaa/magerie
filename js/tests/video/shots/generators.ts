// Shot data for the "Generators" Handbook clip (`generators`).
//
// Beat sheet: docs/video-demos/generators.md
//
// The idea: one generator node is three different textures away from itself.
// Open its Type, pick another kind, pick another again, then drag the Scale.
// Nothing is added to the board and nothing is wired - the whole clip happens
// inside one node's parameter stack, which is what the page is about.
//
// The board is already set up at frame 0 (the recording rules), so the Noise
// node is dispatched in `setup` rather than popping in on camera: "Add Noise"
// in the shot list is the omni menu, and the omni menu is a separate clip
// (`getting-started`).

import { createGraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { GraphNode } from "../../../src/node-graph"
import type { Shot, Target } from "../types"

// Node construction

/** Wider than the default. A single node is the whole composition here, and
 *  the width buys two things at once: a preview big enough to read the cell
 *  structure, and a Scale X track long enough that a drag along it is a
 *  gesture rather than a twitch. The HEIGHT still comes from createGraphNode
 *  (calculateNodeMinSize), because that is what the camera frames. */
const NODE_W = 340

const NOISE: GraphNode = (() => {
    const n = createGraphNode({ type: "noise", x: 0, y: 0, id: "noise" })
    return {
        ...n,
        width: NODE_W,
        label: "Noise",
        // Simplex is the node default and the right place to start: soft
        // clouds read as "noise" instantly, so the two swaps after it land as
        // changes rather than as the first thing the viewer has to decode.
        // Scale 8 is also the default; the drag takes it up from there.
        params: { ...n.params, type: "simplex", scale: 8 },
    }
})()

/** Two SUB-BOXES of the node, not the node.
 *
 *  Framing the whole node makes a bad frame: the parameter stack is ~780
 *  world units tall against 340 wide, and `boundsOf` expands that 1:2.3 box
 *  to 16:9 before fitting, so the node rendered 274px wide in a 1280px frame
 *  (measured on the first take). So the camera frames the preview and the
 *  rows this clip touches and lets the rest run off the bottom, as a person
 *  zooming in to record this would. `h` is in WORLD units, read off that
 *  take (screen distance / its 0.806 zoom).
 *
 *  TWO boxes because the open Type menu drops DOWN from the control: on the
 *  tight box its lower rows fell past the composition, `findElementByTestId`
 *  still resolved them, the click was injected off-frame and hit nothing, and
 *  the take reported `unresolvedTargets=0` with the menu still open, which
 *  then swallowed the press meant to start the Scale drag. `verifyParams`
 *  below now catches that too, but the fix is the frame: `noiseMenu` holds
 *  the open list for beats 1 and 2, and the camera pushes in to
 *  `noiseScale` for the payoff once the menu is closed. */
const LAYOUT: Shot["layout"] = {
    noiseMenu: { x: NOISE.x, y: NOISE.y, w: NODE_W, h: 520 },
    noiseScale: { x: NOISE.x, y: NOISE.y, w: NODE_W, h: 420 },
}

/** Param controls. NodeParameters names a select `select-control-<nodeId>-
 *  <paramKey>`, SelectControl suffixes `-toggle`, and the OPEN menu is
 *  portaled to the graph level where its rows are `node-dropdown-option-
 *  <value>` (the inline `-menu-option-` ids never exist on the board). */
const TYPE_TOGGLE: Target = { kind: "testId", testId: "select-control-noise-type-toggle" }
const OPT_VORONOI: Target = { kind: "testId", testId: "node-dropdown-option-voronoi" }
const OPT_TURBULENCE: Target = { kind: "testId", testId: "node-dropdown-option-turbulence" }

/** Scale X, dragged out and then back.
 *
 *  Press the HANDLE: its centre is the current value, so the press does not
 *  snap the slider before the hand moves.
 *
 *  `scale` runs 0.1 to 512, and the legible zone in a preview this size is
 *  its first tenth (0.22 of the track measured 104 on the first take: a 4px
 *  cell, grey static). A drag that stops inside it is 6% of the track, 25px
 *  on screen, not a gesture. So the hand overshoots and corrects, as a hand
 *  hunting for a value does ("nothing perfect", docs/video-demos/README.md):
 *  out to a third of the track, far enough to read as a pull, the preview
 *  shredding into grain on the way, then back to a value worth stopping on.
 *  The return leg presses the handle again where the first left it, so
 *  neither press jumps. */
const SCALE_HANDLE: Target = { kind: "testId", testId: "param-track-noise-scale-handle" }
const SCALE_FAR: Target = { kind: "testId", testId: "param-track-noise-scale", u: 0.34, v: 0.5 }
const SCALE_BACK: Target = { kind: "testId", testId: "param-track-noise-scale", u: 0.125, v: 0.5 }

const HOME: Target = { kind: "xy", x: 1130, y: 655 }

/** The shot paints nothing, so this is only the fallback a `paint` step would
 *  read. Declared because `Shot` requires it; no `canvasSeed` accompanies it. */
const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

// The shot

export const generatorsShot: Shot = {
    name: "generators",
    fps: 60,
    duration: 11.9,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: ["noise"],
    // Every beat in this clip IS a param landing, and each one is a click or a
    // drag that can resolve its target and still change nothing. `scale` is
    // not pinned to an exact number - it is where a hand stopped - so it is
    // checked by eye on the frames and by `type` being the thing it was
    // dragged on. See ../ink.ts.
    verifyParams: { noise: { type: "turbulence" } },
    // No canvasSeed: nothing is painted, so there is no canvas to anchor a
    // stroke to. See ../types.ts.
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },

    setup: c => c.dispatch({ type: "addNode", node: NOISE }),

    events: [],
    tracks: [],

    pointerHome: { x: 1130, y: 655 },
    pointer: [
        // Beat 1 — open Type, pick Voronoi. Clouds become cells.
        { kind: "move", at: 0.20, dur: 0.65, to: TYPE_TOGGLE, ease: "outCubic" },
        { kind: "click", at: 1.10, target: TYPE_TOGGLE },
        // Dwell with the menu open: long enough to read the list, which is
        // half the point of the beat.
        { kind: "move", at: 1.55, dur: 0.5, to: OPT_VORONOI, ease: "outCubic" },
        { kind: "click", at: 2.45, target: OPT_VORONOI },

        // Beat 2 — the same control again, a different answer.
        { kind: "move", at: 3.30, dur: 0.55, to: TYPE_TOGGLE, ease: "outCubic" },
        { kind: "click", at: 4.20, target: TYPE_TOGGLE },
        { kind: "move", at: 4.65, dur: 0.5, to: OPT_TURBULENCE, ease: "outCubic" },
        { kind: "click", at: 5.55, target: OPT_TURBULENCE },

        // Beat 3 — the Scale, dragged on the node's own slider.
        { kind: "move", at: 6.80, dur: 0.55, to: SCALE_HANDLE, ease: "outCubic" },
        { kind: "drag", at: 7.55, dur: 1.1, from: SCALE_HANDLE, to: SCALE_FAR, ease: "outCubic" },
        { kind: "drag", at: 8.95, dur: 0.7, from: SCALE_HANDLE, to: SCALE_BACK, ease: "outCubic" },
        { kind: "move", at: 10.00, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    // One subject and one move: a push-in onto the slider for the payoff,
    // between beats and never under a gesture. No pad - both boxes are already
    // deliberate crops (see LAYOUT) and frameToBounds adds 50 world units of
    // its own. The rows Type adds and removes below Scale X (Voronoi mints a
    // Cells row) sit outside both frames, so the stack growing and shrinking
    // never moves anything on camera.
    camera: [
        { at: 0.0, dur: 0.0, frame: ["noiseMenu"], pad: 0 },
        // Settles at 6.70, before the reach at 6.80 and well before the drag.
        { at: 5.75, dur: 0.95, frame: ["noiseScale"], pad: 0, ease: "inOut" },
    ],

    captions: [
        { at: 0.6, until: 2.9, text: "1. Open Type, pick Voronoi" },
        { at: 3.9, until: 6.0, text: "2. Or Turbulence" },
        { at: 7.0, until: 9.8, text: "3. Drag the Scale" },
    ],
}
