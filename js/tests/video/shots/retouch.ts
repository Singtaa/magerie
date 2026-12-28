// Shot data for the "Retouch & AI" Handbook clip - the heal beat.
//
// Beat sheet: docs/video-demos/retouch.md
//
// Recorded as the take-level proof for shot-code gap C (modifiers on a click),
// and it is a good one because the outcome is BINARY rather than cosmetic.
// `useNodeGraphPointerHandlers` gives heal and clone two branches: an Alt-click
// sets the source anchor and paints nothing, and a plain press with no anchor
// set returns early. So if `altKey` does not reach the handler, the anchor is
// never set and the heal stroke paints ABSOLUTELY NOTHING. There is no subtle
// version of this failing.
//
// The AI half of the page (Remove Background) is deliberately not here: it
// needs an installed on-device model, which a take cannot assume.

import { createGraphNode } from "../../../src/node-graph"
import type { GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target } from "../types"

const layerInit = shotLayers()

const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 460,
    height: 340,
    label: "Photo",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
}

const HOME: Target = { kind: "xy", x: 1080, y: 640 }

/** Where the blemish goes, and where the clean skin is sampled from. Kept well
 *  apart so "it healed" is not confusable with "the stroke missed". */
const BLEMISH = { u: 0.62, v: 0.44 }
const CLEAN = { u: 0.3, v: 0.44 }

/** The mark to remove. Small, dark and deliberate - a dust speck, not a
 *  drawing. */
const SPECK: BrushSettings = {
    size: 13,
    color: { r: 0.18, g: 0.14, b: 0.13 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.8, max: 1.0, curve: 1.0 } },
}

/** The heal brush, MUCH wider than the speck on purpose. A heal is
 *  tone-preserving - `healed = sharp(src) - blur(src) + blur(dest)`, see
 *  ../../healing-brush.test.tsx - so it takes the DESTINATION's low-frequency
 *  tone. With a speck as wide as the brush, that low frequency IS the speck
 *  and it heals to itself: measured, the patch came back 98.8 either way and
 *  the clip proved nothing. The blur has to reach past the speck into the
 *  paper around it, which means a small mark and a wide brush. */
const HEAL: BrushSettings = { ...SPECK, size: 22, opacity: 1 }

/** A short dab in place: a speck is a blot, not a line. */
const speck = (s: number) => ({
    u: BLEMISH.u + 0.012 * Math.sin(s * Math.PI * 2),
    v: BLEMISH.v + 0.010 * Math.cos(s * Math.PI * 2),
    pressure: 0.9,
})

/** The heal pass: a short scrub across the speck, the way a hand covers one. */
const scrub = (s: number) => ({
    u: BLEMISH.u - 0.05 + 0.1 * s,
    v: BLEMISH.v + 0.008 * Math.sin(s * Math.PI * 3),
    pressure: 0.55 + 0.45 * Math.min(1, s / 0.2) * Math.min(1, (1 - s) / 0.2),
})

export const retouchShot: Shot = {
    name: "retouch",
    fps: 60,
    duration: 12.0,
    layout: LAYOUT,

    brush: SPECK,
    paintInset: 0.2,
    verifyOutputs: ["canvas"],

    initialGraph: { nodes: [], connections: [] },
    canvasSeed: { nodeId: "canvas", width: 1024, height: 768 },
    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),

    events: [],
    tracks: [],

    /** The two numbers the clip is FOR, both off the final frame. `healed` is
     *  the speck's own centre: it has to come back near the clean paper the
     *  anchor sampled. `source` is the clean spot, which must be untouched -
     *  an Alt-click that painted instead of anchoring would show up here. */
    inspect: [
        { name: "healed", nodeId: "canvas", u: BLEMISH.u, v: BLEMISH.v },
        { name: "source", nodeId: "canvas", u: CLEAN.u, v: CLEAN.v },
    ],

    pointerHome: { x: 1080, y: 640 },
    pointer: [
        // 1. Put a speck on the photo, with the ordinary brush.
        { kind: "move",  at: 0.4, dur: 0.6, to: { kind: "canvas", nodeId: "canvas", ...BLEMISH }, ease: "outCubic" },
        { kind: "paint", at: 1.1, dur: 0.5, node: "canvas", path: speck },
        { kind: "move",  at: 1.9, dur: 0.5, to: HOME, ease: "outCubic" },

        // 2. H for the heal tool. A registry command (gap J).
        { kind: "key", at: 3.0, key: "h", code: "KeyH" },

        // 3. Alt-click a clean patch: this sets the source anchor and paints
        //    nothing. GAP C. Without `mods`, the handler takes the "no anchor
        //    set" branch on the next press and the heal stroke paints nothing.
        { kind: "move",  at: 3.4, dur: 0.7, to: { kind: "canvas", nodeId: "canvas", ...CLEAN }, ease: "outCubic" },
        { kind: "click", at: 4.4, target: { kind: "canvas", nodeId: "canvas", ...CLEAN }, mods: { alt: true } },

        // 4. Scrub over the speck. `tool: "heal"` keeps the tool in hand: the
        //    recorder forces the tool from these steps every frame, so without
        //    it the `H` above is yanked back to the brush and this records as
        //    a brush stroke that paints the speck darker instead of removing it.
        { kind: "move",  at: 5.2, dur: 0.6, to: { kind: "canvas", nodeId: "canvas", u: BLEMISH.u - 0.05, v: BLEMISH.v }, ease: "outCubic" },
        { kind: "paint", at: 6.0, dur: 1.4, node: "canvas", path: scrub, brush: HEAL, tool: "heal" },

        { kind: "move",  at: 7.8, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0, dur: 0.0, frame: ["canvas"], pad: 0.1 },
    ],

    captions: [
        { at: 0.5, until: 1.9, text: "A speck on the photo" },
        { at: 3.0, until: 4.0, text: "H for heal" },
        { at: 4.1, until: 5.2, text: "Alt-click clean skin" },
        { at: 6.0, until: 7.6, text: "Paint over it. It samples from there." },
    ],
}
