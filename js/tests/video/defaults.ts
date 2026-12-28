// Shared recording defaults: the look every clip inherits unless it says
// otherwise. Anything here is a decision about the SERIES, not about one shot,
// so a new Handbook clip gets it for free by leaving the field off.
//
// See ./README.md for the shot system, docs/video-demos/README.md for the
// editorial standard.

import { initializeLayers, setLayerIdSource } from "../../src/nodes"

/** Canvas seed a shot gets when it declares no `rgba`.
 *
 *  White. A painting app demoed on a black canvas reads as a novelty; on white
 *  it reads as paper, which is what the strokes are meant to look like they
 *  are on. This is the DEFAULT rather than a per-shot choice so the Handbook
 *  clips are consistent without each one restating it. */
export const CANVAS_WHITE: [number, number, number, number] = [1, 1, 1, 1]

/** The old seed, kept for the shots whose SUBJECT needs a dark ground: a glow
 *  only reads bright-on-dark, so those clips opt back in by name rather than
 *  carrying a bare tuple nobody can explain later. */
export const CANVAS_DARK: [number, number, number, number] = [0.055, 0.055, 0.070, 1]

/** `initializeLayers()` for a shot's canvas, with a TAKE-STABLE layer id (#673).
 *
 *  Shots build their graph at import time, long before the recorder installs
 *  its layer-id seam, so a bare `initializeLayers()` mints Date.now() + random.
 *  That id reaches the screen through hidden debug-state Text, whose glyphs
 *  pack into the SHARED glyph atlas: a different suffix moved the caption's
 *  's' to another atlas cell, and a glyph does not sample bit-identically at
 *  every cell (42 frames of stroke-feel, two AA pixels on "cross flick"). The
 *  counter is module-wide so ids stay unique across shots; it depends only on
 *  bundle import order, which is fixed. */
let shotLayerSeq = 0
export function shotLayers(): ReturnType<typeof initializeLayers> {
    setLayerIdSource(() => `layer-shot-${++shotLayerSeq}`)
    try {
        return initializeLayers()
    } finally {
        setLayerIdSource(null)
    }
}
