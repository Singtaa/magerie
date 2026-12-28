// Shot data for the "Files & Library" Handbook clip (`files`).
//
// Beat sheet: docs/video-demos/files.md
//
// The shot list's beat: "Shift+Tab for the Library. Click a brush from the
// Magerie Library; it lands on the board. Press B; it is in the picker."
// (The Omni menu has no tabs since 4 Dec: Shift+Tab, the Library command's
// key, opens the Library panel.)
//
// What it proves (gap G): the Stage mounts the libraries the app mounts.
// MalProvider is the bundled Magerie Library - read-only, the same file on
// every machine - so the Library panel has real tiles behind it. The USER
// library is pointed at an empty directory for the take, because the
// operator's own ~/.magerie folder is machine state.
//
// What it does NOT reach: the last beat. "It is in the picker" is the brush
// PICKER, which PaintToolbar renders and GraphContentArea mounts; the
// recorder mounts NodeGraph, so there is no picker to show. The clip stops
// on the brush landing on the board.

import type { BrushSettings } from "../../../src/brush"
import type { Shot, Target } from "../types"

/** The empty board the clip opens on. A Library drop lands at the viewport
 *  centre, which is this box's centre while the camera holds it. */
const BOARD_BOX = { x: 0, y: 0, w: 1200, h: 675 }
/** Room for what lands: a Library brush brings its Shape and Grain images
 *  with it, wired, and the three together overran `board` at the top on the
 *  first take. Centred on the same point, so the drop stays put while the
 *  camera pulls back. */
const LANDED_BOX = { x: -250, y: -300, w: 1700, h: 1275 }
const LAYOUT: Shot["layout"] = { board: BOARD_BOX, landed: LANDED_BOX }

/** A Magerie Library brush tile. MAL ids are fixed forever (user files refer
 *  to them verbatim, js/src/mal/README.md), so this testID is stable. */
const CHARCOAL: Target = { kind: "testId", testId: "omni-asset-brush-mal-mal-charcoal-brush" }

const REST: Target = { kind: "xy", x: 640, y: 380 }
const HOME: Target = { kind: "xy", x: 1080, y: 620 }

/** Nothing is painted; `Shot` requires a brush and no `canvasSeed` goes with
 *  it. */
const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

export const filesShot: Shot = {
    name: "files",
    fps: 60,
    duration: 8.0,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: [],
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },
    setup: () => {},
    events: [],
    tracks: [],

    pointerHome: { x: 1080, y: 620 },
    pointer: [
        { kind: "move", at: 0.3, dur: 0.7, to: REST, ease: "outCubic" },
        // Shift+Tab on the board opens the Library panel.
        { kind: "key", at: 1.3, key: "Tab", code: "Tab", mods: { shift: true } },
        // A beat on the grid, then the Charcoal tile.
        { kind: "move", at: 3.0, dur: 0.8, to: CHARCOAL, ease: "outCubic" },
        { kind: "click", at: 4.2, target: CHARCOAL },
        { kind: "move", at: 4.8, dur: 0.8, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0, dur: 0, frame: ["board"], pad: 0 },
        // Pull back once the brush has landed, never before: the drop point
        // is the viewport centre at the moment of the click.
        { at: 4.5, dur: 1.0, frame: ["landed"], pad: 0, ease: "inOut" },
    ],

    captions: [
        { at: 0.5, until: 4.0, text: "Shift+Tab: the Library" },
        { at: 4.4, until: 6.4, text: "Click a brush. It's yours." },
    ],
}
