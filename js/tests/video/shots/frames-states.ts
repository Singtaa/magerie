// Shot data for the "Frames (States section)" Handbook clip (`frames-states`).
//
// Beat sheet: docs/video-demos/frames-states.md
//
// The page's own sentence is the clip: "Open the States tab. The strip shows
// state 1 and a +. Press +: state 2 is a copy. Move, scale, fade, or hide
// members. Every edit lands in the selected state. Click thumbnails to flip
// between them."
//
// The Frame and its two members come from ../frameFixture, which exists
// because building them is the bulk of this clip and outlives it: any second
// vector-frame shot starts from the same call.
//
// The clip ends on Play, which is what the section is for. That beat was cut
// from the first cut and is back: the states preview measured elapsed time
// with `Date.now()`, so in a take - where a frame costs ~100ms of wall for
// 16.7ms of virtual time - the glide ran some 7x fast and landed differently
// on every machine. #670 gave the ticker the same clock seam #667 gave
// painting, and the recorder feeds it take time.
//
// The thumbnail flip stays. It is a different fact - the arrangements are
// STATES you can select, not just frames of an animation - and the page
// describes both.

import { buildFrameFixture } from "../frameFixture"
import type { BrushSettings } from "../../../src/brush"
import type { FrameState } from "../../../src/node-types"
import type { Shot, Target } from "../types"

// The subject

const FRAME_W = 560
const FRAME_H = 380

const FX = buildFrameFixture({ id: "frame", x: 0, y: 0, width: FRAME_W, height: FRAME_H })

/** One base state, seeded, so the panel opens on what the page describes -
 *  "the strip shows state 1 and a +" - rather than on the mode chooser.
 *
 *  A frame that has never been animated shows `frame-animate-choice-<id>`
 *  first and needs a click on `frame-animate-mode-states-<id>` to write
 *  `animationMode`. That is a real beat, but it is the FRAMES page's beat, not
 *  this section's: the shot list line starts at the States tab. Seeding
 *  `animationMode` and one state starts the clip where the section does. */
const BASE_STATE: FrameState = { id: "state-1", holdSec: 0.5, overrides: {} }

const FRAME_NODE = {
    ...FX.node,
    params: {
        ...(FX.node.params as Record<string, unknown>),
        animationMode: "states",
        states: [BASE_STATE],
        activeState: 0,
        transitions: [],
    },
}

/** The camera frames the FRAME plus the band under it that the pill and its
 *  popover occupy. Same sub-box rule as the other clips in this batch:
 *  `boundsOf` expands to 16:9 before fitting, so handing it a box that is only
 *  the frame leaves the popover - which is where two of the four beats happen
 *  - hanging off the bottom of the composition. Measured on the first take. */
const LAYOUT: Shot["layout"] = {
    stage: { x: 0, y: 0, w: FRAME_W, h: FRAME_H + 230 },
}

// Targets

/** The bottom-pill tabs. `vector-frame-tab-<panel>-<nodeId>`; the panel is a
 *  toggle, so a second click would close it. */
const STATES_TAB: Target = { kind: "testId", testId: "vector-frame-tab-states-frame" }

/** StateStrip is mounted with `testIDPrefix="frame-states"`, so its add button
 *  is `frame-states-add-<nodeId>` and its thumbnails are
 *  `frame-states-thumb-<nodeId>-<i>`, 0-based. */
const ADD_STATE: Target = { kind: "testId", testId: "frame-states-add-frame" }
const THUMB_1: Target = { kind: "testId", testId: "frame-states-thumb-frame-0" }
const THUMB_2: Target = { kind: "testId", testId: "frame-states-thumb-frame-1" }

/** The panel's OWN transport, which appears once there are two states. Not the
 *  title bar's Play: this one previews the frame's states in place on the
 *  board. It reads the clock NodeGraph's `previewClock` supplies (#670), so in
 *  a take it advances on the take's clock and two takes match. */
const PLAY: Target = { kind: "testId", testId: "frame-play-frame" }

/** Members are aimed at through the FRAME's rect, not through their own
 *  element.
 *
 *  `vector-path-<id>` is the member's testID and it resolves - but its screen
 *  rect is the whole vector LAYER (measured: 515x349 for a member 124
 *  across), so the recorder's centre-of-rect landed on empty frame, the press
 *  went to the node underneath, and the first take dragged the whole Frame off
 *  camera. The frame node's rect IS the frame's coordinate extent, so a
 *  fraction of it is an exact world position. See ../frameFixture.
 *
 *  Destinations stay well inside the rect: `clipContents` is on, so a member
 *  dragged past an edge is simply gone from the raster. They are also FAR:
 *  the first cut moved the text about 46px on screen, which at the zoom one
 *  frame plus its popover fits at is a nudge rather than a move, and the
 *  filmstrip could not show it had happened at all. */
const FRAME_EL = "node-frame"
const ELLIPSE: Target = { kind: "testId", testId: FRAME_EL, ...FX.at.ellipse }
const TEXT: Target = { kind: "testId", testId: FRAME_EL, ...FX.at.text }
const ELLIPSE_TO: Target = { kind: "testId", testId: FRAME_EL, u: 0.72, v: 0.34 }
const TEXT_TO: Target = { kind: "testId", testId: FRAME_EL, u: 0.58, v: 0.82 }

const HOME: Target = { kind: "xy", x: 1150, y: 660 }

/** Empty board, left of the frame. A click here drops the selection before
 *  Play. Without it the member that was dragged stays selected, and its
 *  selection rectangle stays at the member's BASE position while the member
 *  itself animates away from it - a dashed empty box sitting in the middle of
 *  the payoff, which reads as a bug to anyone who does not know the chrome. */
const DESELECT: Target = { kind: "xy", x: 175, y: 615 }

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

export const framesStatesShot: Shot = {
    name: "frames-states",
    fps: 60,
    duration: 14.6,

    brush: UNUSED_BRUSH,
    // Members only take pointer events when the board vector layer is
    // interactive, which NodeGraph gates on this exactly. Without it the two
    // drag beats record a cursor sliding over a member that does not move.
    designTool: "pointer",
    paintInset: 0.2,
    verifyOutputs: ["frame"],
    // `activeState` is 0 at frame 0 and `addFrameState` sets it to the index
    // of the new state, so a 0 here means the "+" never landed - the same
    // silent failure the generators take hit. The member drags are judged on
    // the frames and on the two thumbnails differing; their override lives in
    // a `states` array, which is not a value worth freezing as a string.
    verifyParams: { frame: { activeState: 1 } },
    layout: LAYOUT,

    // The MEMBERS ride in the initial graph: they are document annotations,
    // not node params, and nothing in the pipeline owns them. The frame NODE
    // is dispatched in setup so the pipeline learns about it the same way it
    // learns about every other node. See ../frameFixture.
    initialGraph: FX.graph,

    setup: c => c.dispatch({ type: "addNode", node: FRAME_NODE }),

    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        // Beat 1 — open the States tab. The strip shows state 1 and a +.
        { kind: "move", at: 0.25, dur: 0.65, to: STATES_TAB, ease: "outCubic" },
        { kind: "click", at: 1.00, target: STATES_TAB },

        // Beat 2 — press +. State 2 is a copy, and it becomes the active one.
        { kind: "move", at: 1.45, dur: 0.55, to: ADD_STATE, ease: "outCubic" },
        { kind: "click", at: 2.20, target: ADD_STATE },

        // Beat 3 — move two members. Every edit lands in the SELECTED state,
        // which is state 2, so state 1 keeps the arrangement it had.
        { kind: "move", at: 2.85, dur: 0.6, to: ELLIPSE, ease: "outCubic" },
        { kind: "drag", at: 3.65, dur: 1.15, from: ELLIPSE, to: ELLIPSE_TO, ease: "outCubic" },
        { kind: "move", at: 5.10, dur: 0.5, to: TEXT, ease: "outCubic" },
        { kind: "drag", at: 5.80, dur: 1.0, from: TEXT, to: TEXT_TO, ease: "outCubic" },

        // Beat 4 — flip between the thumbnails. The payoff: one frame, two
        // arrangements, and the board snaps between them under the cursor.
        { kind: "move", at: 7.20, dur: 0.6, to: THUMB_1, ease: "outCubic" },
        { kind: "click", at: 8.00, target: THUMB_1 },
        { kind: "move", at: 8.35, dur: 0.45, to: THUMB_2, ease: "outCubic" },
        { kind: "click", at: 9.10, target: THUMB_2 },

        // Beat 5 — press Play and let it run. The members glide between the
        // two arrangements on the board, which is the thing the section is
        // for and what the clip was asked to end on.
        { kind: "move", at: 9.40, dur: 0.45, to: DESELECT, ease: "outCubic" },
        { kind: "click", at: 10.05, target: DESELECT },
        { kind: "move", at: 10.35, dur: 0.5, to: PLAY, ease: "outCubic" },
        { kind: "click", at: 11.15, target: PLAY },
        { kind: "move", at: 11.45, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    // One subject and no camera move: every change in the frame is a change
    // the cursor made, and both the board and the popover have to stay in
    // shot the whole time.
    camera: [
        { at: 0.0, dur: 0.0, frame: ["stage"], pad: 0 },
    ],

    captions: [
        { at: 0.5, until: 2.6, text: "1. Open States, press +" },
        { at: 3.1, until: 6.9, text: "2. Move them; the edit lands in state 2" },
        { at: 7.4, until: 9.4, text: "3. Flip between them" },
        { at: 10.9, until: 13.4, text: "4. Play it" },
    ],
}
