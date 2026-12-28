// Handbook Tier 1: the History & Timelapse page hero.
//
// A small drawing goes down stroke by stroke, so the history has steps worth
// scrubbing. Then the node's settings popover: drag the scrubber back to a
// blank canvas, forward again, and press Play to watch it rebuild.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=timelapse ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh timelapse 60
//
// The row as written opens the popover with Cmd+Shift+T. That binding IS in
// the recorder's registry, but its factory resolves `ctx.toggleNodeHistory`,
// which the recorder's AppCommandContext does not serve (../commands.ts), so
// the keystroke would arrive and run nothing - the `]` trap. The gear badge
// on the node's title pill opens the same popover with a click, which is the
// route the `painting` clip proved on the Layers badge.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target, PointerStep } from "../types"

// Graph

const layerInit = shotLayers()

const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 560,
    height: 330,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

// The popover opens under the node, so the camera frames both. A layout entry
// is only a box for the camera, not a node.
//
// The canvas is SMALLER than the other paint clips' on purpose: the popover
// is a fixed 440 wide, and against a 720 canvas its scrubber read as a thin
// strip. The box also runs well below the popover, because the caption sits
// in the bottom band of the composition and the first take put it squarely
// over the scrubber.
const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
    panel: { x: CANVAS.x, y: CANVAS.y - 10, w: CANVAS.width ?? 0, h: (CANVAS.height ?? 0) + 140 },
}

const SETTINGS_BADGE: Target = { kind: "testId", testId: "node-timelapse-badge-canvas" }
const PLAY: Target = { kind: "testId", testId: "history-play" }
/** The scrubber's two ends. The slider's handle sits at the right end once
 *  every stroke is down, so the first drag presses where the handle already
 *  is and pulls it to zero. */
const SCRUB_END: Target = { kind: "testId", testId: "history-scrubber", u: 0.97, v: 0.5 }
const SCRUB_START: Target = { kind: "testId", testId: "history-scrubber", u: 0.02, v: 0.5 }

// Brushes

const INK: BrushSettings = {
    size: 15,
    color: { r: 0.12, g: 0.13, b: 0.16 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.3, max: 1.0, curve: 0.8 } },
}

const SUN: BrushSettings = { ...INK, size: 20, color: { r: 0.93, g: 0.52, b: 0.18 } }

/** Thinner: at INK's size a gull is a blob (measured on the first take). */
const GULL: BrushSettings = { ...INK, size: 6 }

// Stroke geometry
// A landscape in seven strokes: horizon, two peaks, the sun, three birds. Each
// is one history step, so Play rebuilds it in seven visible frames.

/** Piecewise-linear path through `pts`, evenly split by segment. */
const poly = (pts: Array<[number, number]>) => (s: number) => {
    const n = pts.length - 1
    const i = Math.min(n - 1, Math.floor(s * n))
    const t = s * n - i
    return { u: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, v: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t }
}

const horizon = (s: number) => ({ u: 0.08 + 0.84 * s, v: 0.76 + 0.015 * Math.sin(s * Math.PI * 3) })
const peakA = poly([[0.12, 0.76], [0.34, 0.32], [0.56, 0.76]])
const peakB = poly([[0.44, 0.76], [0.62, 0.48], [0.82, 0.76]])

// The canvas is ~16:9, so a circle needs a taller v radius than u radius.
const SUN_C = { u: 0.78, v: 0.28 }
const sun = (s: number) => ({
    u: SUN_C.u + 0.065 * Math.cos(Math.PI * 0.5 + s * Math.PI * 2.08),
    v: SUN_C.v - 0.11 * Math.sin(Math.PI * 0.5 + s * Math.PI * 2.08),
})

/** A gull: two arcs meeting at a low point, an "m" seen from far off. The v
 *  lift is scaled by the canvas aspect so the wings do not read flattened. */
const bird = (cu: number, cv: number, w: number) => (s: number) => {
    const x = -1 + 2 * s
    return { u: cu + w * x, v: cv - 0.9 * w * Math.sin(Math.PI * Math.abs(x)) }
}
const birdA = bird(0.21, 0.20, 0.05)
const birdB = bird(0.33, 0.27, 0.04)
const birdC = bird(0.28, 0.12, 0.032)

// Shot

const at = (u: number, v: number): Target => ({ kind: "canvas", nodeId: "canvas", u, v })

const pointer: PointerStep[] = [
    { kind: "move", at: 0.2, dur: 0.45, to: at(0.08, 0.76), ease: "outCubic" },
    { kind: "paint", at: 0.7, dur: 0.9, node: "canvas", path: horizon, brush: INK, motion: { feel: "draw", seed: 701 } },
    { kind: "move", at: 1.75, dur: 0.25, to: at(0.12, 0.76), ease: "outCubic" },
    { kind: "paint", at: 2.05, dur: 0.8, node: "canvas", path: peakA, brush: INK, motion: { feel: "draw", seed: 702 } },
    { kind: "move", at: 3.0, dur: 0.25, to: at(0.44, 0.76), ease: "outCubic" },
    { kind: "paint", at: 3.3, dur: 0.7, node: "canvas", path: peakB, brush: INK, motion: { feel: "draw", seed: 703 } },
    { kind: "move", at: 4.15, dur: 0.3, to: at(sun(0).u, sun(0).v), ease: "outCubic" },
    { kind: "paint", at: 4.5, dur: 0.8, node: "canvas", path: sun, brush: SUN, motion: { feel: "draw", seed: 704 } },
    { kind: "move", at: 5.45, dur: 0.25, to: at(birdA(0).u, birdA(0).v), ease: "outCubic" },
    { kind: "paint", at: 5.75, dur: 0.35, node: "canvas", path: birdA, brush: GULL, motion: { feel: "draw", seed: 705 } },
    { kind: "move", at: 6.2, dur: 0.2, to: at(birdB(0).u, birdB(0).v), ease: "outCubic" },
    { kind: "paint", at: 6.45, dur: 0.3, node: "canvas", path: birdB, brush: GULL, motion: { feel: "draw", seed: 706 } },
    { kind: "move", at: 6.85, dur: 0.2, to: at(birdC(0).u, birdC(0).v), ease: "outCubic" },
    { kind: "paint", at: 7.1, dur: 0.3, node: "canvas", path: birdC, brush: GULL, motion: { feel: "draw", seed: 707 } },

    // SELECT the node: the title pill, and the settings badge on it, only
    // render for a singly-selected source image. The click also closes the
    // brush window (../tool.ts).
    { kind: "move", at: 7.6, dur: 0.4, to: at(0.5, 0.9), ease: "outCubic" },
    { kind: "click", at: 8.1, target: at(0.5, 0.9) },

    { kind: "move", at: 8.3, dur: 0.45, to: SETTINGS_BADGE, ease: "outCubic" },
    { kind: "click", at: 8.9, target: SETTINGS_BADGE },

    // Back to a blank canvas. Dragging previews each step; the release commits.
    { kind: "move", at: 9.1, dur: 0.45, to: SCRUB_END, ease: "outCubic" },
    { kind: "drag", at: 9.7, dur: 1.4, from: SCRUB_END, to: SCRUB_START, ease: "inOut" },
    // And forward again.
    { kind: "drag", at: 11.5, dur: 1.4, from: SCRUB_START, to: SCRUB_END, ease: "inOut" },

    { kind: "move", at: 13.1, dur: 0.4, to: PLAY, ease: "outCubic" },
    { kind: "click", at: 13.7, target: PLAY },
]

export const timelapseShot: Shot = {
    name: "timelapse",
    fps: 60,
    duration: 15.5,

    brush: INK,
    paintInset: 0.12,
    verifyOutputs: ["canvas"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,
    canvasSeed: { nodeId: "canvas", width: 1024, height: 600 },

    // Measured: `ink[canvas=0.17,0.18-0.84,0.74 frac=0.117]`, identical across
    // two takes (settle 8 and 24). Read at the END, so it also guards the
    // forward scrub: one that never reaches the slider leaves the canvas
    // blank and frac at 0. The first take did exactly that - its press
    // landed on the caption, which then sat over the scrubber's left end and
    // takes pointer events - and every other number in its report was green.
    verifyInk: { canvas: { minFrac: 0.105, minSpanU: 0.63, minSpanV: 0.53 } },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["canvas", "panel"], pad: 0.02 }],

    captions: [
        { at: 0.7, until: 7.4, text: "every stroke is a step" },
        { at: 9.7, until: 12.9, text: "scrub back to blank, and forward" },
        { at: 13.7, until: 15.2, text: "play it back" },
    ],

    pointerHome: { x: 1180, y: 660 },
    pointer,
}

