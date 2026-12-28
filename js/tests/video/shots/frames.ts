// Handbook Tier 1: the Frames page hero.
//
// An empty Frame on the board. R: drag a rectangle. O: drag an ellipse. V,
// click the ellipse, then a swatch in the Fill of the inspector right of the
// Frame. T: click, type a word, Escape.
//
// The row goes straight from the ellipse to the swatch. In the app the
// shape tools stay in hand after a draw and the inspector only exists in
// Pointer mode (VectorEditOverlay is `active` only for "pointer"), so a user
// presses V and clicks the shape first. The clip does what the app needs.
//
// The artboard is DARK on purpose. The default text ink is near-white
// (DEFAULT_TEXT_TOOL_DEFAULTS), and so was the Stage's shape ink, so on a white
// Frame the first take drew two shapes and a word nobody could see. A dark
// artboard is a real Frame colour and keeps the text default honest; the
// shapes draw in the app's default currentColor (INK below).
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=frames ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh frames 60
//
// Gaps J and B carry it: R / O / T are CommandRegistry bindings the recorder
// context serves (`setToolRect` / `setToolEllipse` / `setToolText`), and the
// word is a `type` step into the text editor the click opens and focuses.
//
// `designTool` is left OFF on purpose. It pins the design tool for the whole
// take, which is what `frames-states` needs to drag members; this clip picks
// its tools by key, so the tool has to follow the keys.

import { createGraphNode, injectFrameMembers } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { GraphNode } from "../../../src/node-graph"
import type { Shot, Target } from "../types"

// The subject

const FRAME_W = 560
const FRAME_H = 380

const base = createGraphNode({ type: "vectorFrame", x: 0, y: 0, id: "frame" })
const FRAME: GraphNode = {
    ...base,
    width: FRAME_W,
    height: FRAME_H,
    label: "Frame",
    params: {
        ...(base.params as Record<string, unknown>),
        width: FRAME_W,
        height: FRAME_H,
        backgroundColor: "#1f2229",
        clipContents: true,
    },
}
// An empty membership list, written the way the app writes it, so the frame
// rasters as a white artboard rather than as an error.
injectFrameMembers([FRAME], [], [], [], [])

/** A side panel and its gap at 100% (FRAME_INSPECTOR_WIDTH, VectorFrameNode's
 *  POPOVER_GAP): the inspector east of the Frame, Contents west of it once the
 *  Frame has members. */
const SIDE_W = 256 + 6
/** FRAME_INSPECTOR_MAX_HEIGHT, the inspector's top at the Frame's. */
const INSPECTOR_H = 600

/** The frame, both side panels and the pill below it. The side panels never
 *  draw larger on screen than at 100%, so the stage frames the take at about
 *  100%: the Frame and its panels at one scale, as in the app. A stage the
 *  Frame's width zooms past 100%, where the inspector meets the board's right
 *  edge and is pushed back over the Frame. */
const LAYOUT: Shot["layout"] = {
    stage: { x: -SIDE_W - 20, y: -20, w: FRAME_W + 2 * SIDE_W + 40, h: INSPECTOR_H },
}

// Targets
// Aimed through the frame node's rect: members are world-space vectors, so a
// fraction of the frame rect is an exact position on the artboard (see
// ../frameFixture).

const at = (u: number, v: number): Target => ({ kind: "testId", testId: "node-frame", u, v })

const RECT_FROM = at(0.10, 0.16)
const RECT_TO = at(0.44, 0.58)
const ELLIPSE_FROM = at(0.54, 0.22)
const ELLIPSE_TO = at(0.88, 0.74)
/** The ellipse's right edge. An unfilled path hit-tests on its STROKE only
 *  (PathHitTest), so its centre is empty space. */
const ELLIPSE_EDGE = at(0.88, 0.48)
const RED: Target = { kind: "testId", testId: "vector-fill-swatch-#ef4444" }
const TEXT_AT = at(0.10, 0.70)
const HOME: Target = { kind: "xy", x: 1150, y: 660 }

/** Nothing is painted, but the colour matters: the Stage draws shapes in the
 *  brush colour, the way the app's shape stroke follows the title-bar
 *  currentColor. This is the app's own default currentColor (#7c3aed). */
const INK: BrushSettings = {
    size: 20,
    color: { r: 0x7c / 255, g: 0x3a / 255, b: 0xed / 255 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

// The shot

export const framesShot: Shot = {
    name: "frames",
    fps: 60,
    duration: 13.5,

    brush: INK,
    paintInset: 0.2,
    // The frame's raster carries every member the take draws: the Stage's
    // pipeline mirror re-rasters Frames on vector / group / text member
    // actions (#688). Without that, the raster stayed the bare artboard while
    // the board drew every member, and this reads frame=1 (uniform).
    verifyOutputs: ["frame"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] },

    setup: c => c.dispatch({ type: "addNode", node: FRAME }),

    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        // R, and drag a rectangle.
        { kind: "key", at: 0.5, key: "r" },
        { kind: "move", at: 0.6, dur: 0.55, to: RECT_FROM, ease: "outCubic" },
        { kind: "drag", at: 1.35, dur: 1.0, from: RECT_FROM, to: RECT_TO, ease: "inOut" },

        // O, and drag an ellipse.
        { kind: "key", at: 2.9, key: "o" },
        { kind: "move", at: 3.0, dur: 0.5, to: ELLIPSE_FROM, ease: "outCubic" },
        { kind: "drag", at: 3.7, dur: 1.0, from: ELLIPSE_FROM, to: ELLIPSE_TO, ease: "inOut" },

        // V, select the ellipse: the inspector opens right of the Frame.
        { kind: "key", at: 5.0, key: "v" },
        { kind: "move", at: 5.1, dur: 0.45, to: ELLIPSE_EDGE, ease: "outCubic" },
        { kind: "click", at: 5.75, target: ELLIPSE_EDGE },

        // A swatch in the inspector's Fill.
        { kind: "move", at: 6.0, dur: 0.9, to: RED, ease: "outCubic" },
        { kind: "click", at: 7.55, target: RED },

        // T: click, type a word, Escape commits it.
        { kind: "key", at: 8.3, key: "t" },
        { kind: "move", at: 8.4, dur: 0.5, to: TEXT_AT, ease: "outCubic" },
        { kind: "click", at: 9.1, target: TEXT_AT },
        { kind: "type", at: 9.5, dur: 1.4, text: "Hello" },
        { kind: "key", at: 11.3, key: "Escape" },
        { kind: "move", at: 11.5, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0, dur: 0.0, frame: ["stage"], pad: 0.02 },
    ],

    captions: [
        { at: 0.5, until: 2.5, text: "R: rectangle" },
        { at: 2.9, until: 4.9, text: "O: ellipse" },
        { at: 5.0, until: 8.0, text: "V, select it, fill" },
        { at: 8.3, until: 11.3, text: "T: text" },
    ],
}
