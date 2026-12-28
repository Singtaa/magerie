// Handbook Tier 1: the Painting page hero.
//
// Layers, shown by using them rather than by pointing at them: paint, select
// the node, add a layer, paint again on top, then blink the layer underneath
// off and on. Every beat is a real control driven by a real pointer.
//
// Two beats from the page's shot list are NOT here, both blocked rather than
// dropped: the opacity drag (the slider is horizontal and the shot API can
// only target an element's CENTRE, so "drag to its left end" needs a
// hardcoded screen coordinate the camera would invalidate) and the eye toggle
// (fires, but the preview does not follow - see the beat sheet).
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=painting ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh painting 60

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target, PointerStep } from "../types"

// Graph
// WIDE, not square. The camera fits a box expanded to the 16:9 composition,
// so a square node fills the height and leaves a third of the frame empty on
// each side - which is what the wash clip did. A 16:9 canvas fills the frame.

const layerInit = shotLayers()

const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "canvas" }),
    width: 720,
    height: 420,
    label: "Canvas",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

// The popover opens beside the node, so the camera has to frame BOTH or the
// beat happens off-screen. A layout entry is just a box for the camera - it
// does not have to be a node.
const LAYOUT: Shot["layout"] = {
    canvas: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
    panel: { x: CANVAS.x - 40, y: CANVAS.y - 70, w: (CANVAS.width ?? 0) + 80, h: (CANVAS.height ?? 0) + 140 },
}

const HOME: Target = { kind: "xy", x: 1180, y: 660 }
const LAYERS_BADGE: Target = { kind: "testId", testId: "node-layers-badge-canvas" }
const ADD_LAYER: Target = { kind: "testId", testId: "layers-add" }

// Brushes

const INK: BrushSettings = {
    size: 17,
    color: { r: 0.11, g: 0.12, b: 0.15 },
    opacity: 1,
    spacing: 0.05,
    blendMode: "normal",
    dynamics: { size: { min: 0.2, max: 1.0, curve: 0.75 } },
}

/** The colour that lands on the NEW layer, so the opacity drag has something
 *  unmistakable to fade. */
const CORAL: BrushSettings = {
    ...INK,
    size: 26,
    color: { r: 0.91, g: 0.36, b: 0.24 },
    dynamics: { size: { min: 0.4, max: 1.0, curve: 0.85 } },
}

// Stroke geometry

/** The base drawing: a long arc across the canvas. */
const base = (s: number) => ({
    u: 0.10 + 0.80 * s,
    v: 0.62 - 0.30 * Math.sin(s * Math.PI * 0.9),
})

/** The overlay, crossing the base so the opacity change is visible ON it. */
const overlay = (s: number) => ({
    u: 0.20 + 0.60 * s,
    v: 0.24 + 0.46 * Math.sin(s * Math.PI * 0.8),
})

// Shot

const pointer: PointerStep[] = [
    { kind: "move", at: 0.2, dur: 0.5, to: { kind: "canvas", nodeId: "canvas", u: 0.10, v: 0.62 }, ease: "outCubic" },
    { kind: "paint", at: 0.9, dur: 1.5, node: "canvas", path: base, brush: INK,
        motion: { feel: "draw", seed: 301 } },

    // SELECT the node first. The title pill and its badges only render for a
    // singly-selected source image (showSourceTitlePill in GraphNodeSlot), so
    // without this the Layers badge does not exist to click - which is also
    // exactly what a user does, so the beat is honest rather than a workaround.
    { kind: "move", at: 2.6, dur: 0.45, to: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.5 }, ease: "outCubic" },
    { kind: "click", at: 3.2, target: { kind: "canvas", nodeId: "canvas", u: 0.5, v: 0.5 } },

    { kind: "move", at: 3.4, dur: 0.45, to: LAYERS_BADGE, ease: "outCubic" },
    { kind: "click", at: 4.0, target: LAYERS_BADGE },
    { kind: "move", at: 4.2, dur: 0.45, to: ADD_LAYER, ease: "outCubic" },
    { kind: "click", at: 4.9, target: ADD_LAYER },

    // Paint on the new layer.
    { kind: "move", at: 5.2, dur: 0.5, to: { kind: "canvas", nodeId: "canvas", u: 0.20, v: 0.24 }, ease: "outCubic" },
    { kind: "paint", at: 5.9, dur: 1.4, node: "canvas", path: overlay, brush: CORAL,
        motion: { feel: "draw", seed: 302 } },

    // NO eye-toggle beat - but the gap that blocked it is gone. Clicking
    // `layer-visible-<id>` resolved and fired while the base drawing stayed
    // on screen, because the Stage dropped the resulting `layerOp` and the
    // preview never followed the flag. The Stage carries `layerOp` now
    // (js/tests/video/pipelineBridge.ts), so the beat is available to
    // whoever next revises this clip; it is left out here only because
    // adding it means a re-record and a fresh review, not because it cannot
    // be driven.
    { kind: "move", at: 7.6, dur: 0.6, to: HOME, ease: "outCubic" },
]

export const paintingShot: Shot = {
    name: "painting",
    fps: 60,
    duration: 9.5,

    brush: INK,
    paintInset: 0.12,
    verifyOutputs: ["canvas"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,

    // Matches the node's 16:9 aspect: a seed of a different shape fills only
    // its own fraction of the layer rather than stretching to fit.
    canvasSeed: { nodeId: "canvas", width: 1024, height: 600 },

    // Measured off the reviewed take: ink[canvas=0.19,0.28-0.83,0.69 frac=0.095],
    // identical across two consecutive takes.
    //
    // The previous numbers here were ink[canvas=0.19,0.33-0.83,0.60 frac=0.043]
    // and they were wrong - not a tolerance, a blind measurement. The
    // recorder's Stage dropped `layerOp` actions, so the pipeline composited
    // one layer while the canvas showed two, and inkExtent (which reads the
    // pipeline's cached out-image) saw the base stroke and none of the coral
    // one. The mp4 was always right; only the number was blind. frac was
    // reading 45% of the ink that is on screen, and spanV 0.27 instead of
    // 0.41 - the coral stroke's whole vertical extent was missing.
    //
    // Fixed in js/tests/video/pipelineBridge.ts; the take line now reports
    // `mirror[layerOps=N]` so a dropped action says so instead of quietly
    // measuring a different document. The pipeline half is pinned by
    // js/tests/multilayer-output-downstream.test.tsx: a multi-layer Image
    // node's published output carries every visible layer, so a number that
    // implies otherwise is the harness talking, not the app.
    // Re-measured post-#672 (see painting.md § Verification): `ink[canvas=
    // 0.19,0.28-0.83,0.69 frac=0.095]`, identical across two takes and to the
    // pre-fix declaration. Spans tightened to ~0.03 under measured, for the
    // reason written out in stroke-feel.ts: a lost tail shows in the span, not
    // in frac.
    verifyInk: { canvas: { minFrac: 0.085, minSpanU: 0.61, minSpanV: 0.38 } },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    camera: [{ at: 0, dur: 0, frame: ["canvas", "panel"], pad: 0.04 }],

    captions: [
        { at: 0.9, until: 2.5, text: "paint" },
        { at: 4.0, until: 5.1, text: "add a layer" },
        { at: 5.9, until: 7.4, text: "paint on it" },
    ],

    pointerHome: { x: 1180, y: 660 },
    pointer,
}
