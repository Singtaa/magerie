// Recipe: paint a watercolor wash.
//
// Handbook Tier 2, under the watercolor recipe page. Two strokes and no graph
// edits: a pale wash goes down, a second colour is painted INTO it while it
// is wet, and the two bleed at the seam.
//
//   MAGERIE_RECORD=1 MAGERIE_SHOT=paint-a-watercolor-wash ./test.sh --filter "video recorder"
//   ./scripts/encode-demo.sh paint-a-watercolor-wash 60
//
// The seam is ENGINE behaviour, not staging: the crossing really is darker
// than either stroke, measured at t = 0.491 against the subtractive limit,
// 0.668 weighting each channel by its evidence and 0.817 on R alone
// (docs/video-demos/paint-a-watercolor-wash.md has the arithmetic and the
// sample points).
//
// It gets there through the ROSE brush's `blendMode: "multiply"`, a
// per-stroke compositing blend, NOT a wet-into-wet simulation: a deliberate,
// reviewable choice, because the engine has no subtractive mixing and
// multiply is the only mechanism that darkens a crossing. Against white
// paper multiply is the identity, so everything but the crossing is
// byte-identical to the take before it.
//
// `pull` is NOT the knob. It was thought blocked on a seeding bug (the
// recorder's `seedCanvas` texture displayed over a transparent native
// layer); measured at the layer, that is false: production's
// `seedNativeLayerBootstrap` fills it fully opaque. Pull is the wrong tool:
// its wet-into-wet step is a LINEAR mix toward the colour underneath, along
// the very line src-over already sits on, so t stays at zero at any strength,
// and at 0.6 it thins alpha by ~18% across the stroke interior (the node's
// checkerboard through the wash).
//
// A wash is a slow, loaded, fully settled stroke, the case that used to read
// as machine-drawn, so it is also the best showcase for ../human.ts.

import { createGraphNode } from "../../../src/node-graph"
import type { Graph, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import { shotLayers } from "../defaults"
import type { Shot, Target, PointerStep } from "../types"

// Graph
// One Image node. The clip is about the brush, so nothing else is on the board.

const layerInit = shotLayers()
const CANVAS: GraphNode = {
    ...createGraphNode({ type: "image", x: 0, y: 0, id: "paper" }),
    width: 460,
    height: 460,
    label: "Paper",
    params: { layers: layerInit.layers, activeLayerId: layerInit.activeLayerId },
}

const LAYOUT: Shot["layout"] = {
    paper: { x: CANVAS.x, y: CANVAS.y, w: CANVAS.width ?? 0, h: CANVAS.height ?? 0 },
}

const HOME: Target = { kind: "xy", x: 1150, y: 655 }

// Brushes
// The wet recipe. `dilution` thins each deposit so the wash stays pale enough
// to see through, and `wetMixBlur` softens the paint under the footprint so
// the seam is a gradient rather than a cut. `pull` stays 0: it is a linear
// mix toward the colour underneath, so it cannot darken a crossing, and at
// any strength it thins the stroke's alpha (see the header).

const WET: Omit<BrushSettings, "color"> = {
    // 60/0.71 rather than the 52/0.62 this clip used with a procedural
    // circle. A blotch tip does not reach its dab radius and carries holes,
    // so at the old numbers the wash came out narrow and pale (INK-SHORTFALL,
    // frac 0.126). These were tuned back until the blue patch measured
    // 151.0, 176.2, 216.3 against the reviewed take's 150, 176, 216, so the
    // wash reads at the same density it was signed off at.
    size: 60,
    opacity: 0.71,
    // Shape and grain, the pairing the app's own Watercolor preset ships
    // (js/src/brush-simple/categories.ts): a blotch tip at the spacing that
    // preset authored for it, so the dab reads as a shape instead of
    // averaging into a smear. Paper grain is canvas-pinned, so the tooth
    // stays put while the brush moves over it.
    shapeTexturePath: "assets/brush-shapes/water-blotch-1.jpg",
    spacing: 0.10,
    grainTexturePath: "assets/brush-grains/paper.png",
    grainMode: "texturized",
    grainDepth: 0.5,
    grainScale: 0.25,
    blendMode: "normal",
    // Pigment accumulation rather than a flat tone: overlapping dabs in one
    // stroke deepen, which is the whole character of the medium.
    renderingMode: "intenseBlending",
    dilution: 0.45,
    charge: 0.85,
    pull: 0,
    wetMixBlur: 0.35,
    wetnessJitter: 0.25,
    // The signature dark ring where a wash pools at its own edge.
    wetEdges: 0.45,
    // Pressure has to move something or the wash is a uniform slab.
    dynamics: { size: { min: 0.55, max: 1.0, curve: 0.8 } },
}

/** The wash: a cool blue, pale enough that the paper reads through it. */
const BLUE: BrushSettings = { ...WET, color: { r: 0.30, g: 0.47, b: 0.74 } }

/** The second colour. Rose rather than an orange on purpose: blue and orange
 *  bleed to a muddy brown, blue and rose to a violet, and the point of the
 *  beat is that the seam is worth looking at.
 *
 *  `multiply` is what makes the crossing actually deepen (t = 0.491 with the
 *  textured tip, 0.966 with the circle tip this shot started from; plain
 *  src-over measured -0.036). Over the white paper it is the identity, so
 *  this stroke on bare paper is byte-identical to the take before it and
 *  ONLY the crossing changes. */
const ROSE: BrushSettings = { ...WET, size: 44, blendMode: "multiply", color: { r: 0.84, g: 0.27, b: 0.43 } }

// Stroke geometry
// Pure geometry: speed comes from the submovement model, not from how these
// are parameterized (see ../human.ts).

/** A broad band across the upper half, bowed the way a loaded brush drags. */
const wash = (s: number) => ({
    u: 0.12 + 0.76 * s,
    v: 0.34 + 0.10 * Math.sin(s * Math.PI) - 0.04 * s,
})

/** Comes up from below and drives THROUGH the wash rather than kissing its
 *  edge: the seam is the subject, so it has to be a crossing, not a touch. */
const second = (s: number) => ({
    u: 0.22 + 0.58 * s,
    v: 0.78 - 0.48 * s + 0.07 * Math.sin(s * Math.PI * 1.3),
})

// Shot

const pointer: PointerStep[] = [
    // Reach in. The brush is picked up here, not at the first dab, so the ring
    // is already the wash brush's size (js/tests/video/tool.ts).
    { kind: "move", at: 0.3, dur: 0.6, to: { kind: "canvas", nodeId: "paper", u: 0.12, v: 0.34 }, ease: "outCubic" },

    // 1. The wash. Slow and loaded: this is the stroke that should end BLUNT,
    //    and it is the one the human motion was written for.
    { kind: "paint", at: 1.1, dur: 2.6, node: "paper", path: wash, brush: BLUE,
        motion: { feel: "deliberate", seed: 811 } },

    // 2. Straight into the second colour while the first is still wet. No
    //    pause to "let it dry" - the whole beat is that you do not have to.
    { kind: "move", at: 4.1, dur: 0.55, to: { kind: "canvas", nodeId: "paper", u: 0.20, v: 0.74 }, ease: "outCubic" },
    { kind: "paint", at: 4.95, dur: 2.3, node: "paper", path: second, brush: ROSE,
        motion: { feel: "draw", seed: 822 } },

    // Out of the way, so the held end frame is just the paper.
    { kind: "move", at: 7.5, dur: 0.7, to: HOME, ease: "outCubic" },
]

export const watercolorWashShot: Shot = {
    name: "paint-a-watercolor-wash",
    fps: 60,
    duration: 10,

    brush: BLUE,
    paintInset: 0.14,
    verifyOutputs: ["paper"],
    layout: LAYOUT,
    initialGraph: { nodes: [], connections: [] } as Graph,

    // White, by taking the series default. A watercolor clip on a dark canvas
    // would be a contradiction in terms.
    canvasSeed: { nodeId: "paper", width: 1024, height: 1024 },

    // The crossing is the clip's whole claim, so it is MEASURED every take
    // rather than looked at. `rose` over `paper` has a known answer (the
    // authored brush colour at one alpha), which is what validates the method
    // before it is pointed at `cross`. Points sit inside a single stroke
    // width and away from the wet edge, so they survive a re-take.
    inspect: [
        { name: "paper", nodeId: "paper", u: 0.85, v: 0.85 },
        { name: "blue", nodeId: "paper", u: 0.284, v: 0.405 },
        { name: "rose", nodeId: "paper", u: 0.34, v: 0.687 },
        { name: "cross", nodeId: "paper", u: 0.632, v: 0.417 },
    ],

    // RE-MEASURED post-#672 (merged `67435d31`), off two takes whose 600
    // frames are byte-identical: ink[paper=0.17,0.27-0.86,0.75 frac=0.140],
    // spans 0.69 x 0.48. The old take-to-take wobble (frac 0.139-0.146 over
    // five takes) was the grainy tip drawing fresh per-dab randoms each run;
    // #672's `setStrokeIdSource` replays them. (The circle-tip clip measured
    // frac 0.192 over spans 0.73 x 0.54.)
    //
    // SPANS sit ~0.03 under measured (about 5%, clip/batch-paint's margin,
    // clear of the report's 2-decimal rounding) and are the detector that
    // works: a take that loses its tail loses span while frac barely moves.
    // minFrac stays at 0.130 against 0.140; coverage is the noisy number, and
    // a truncated take lands far below it.
    //
    // RED-checked: at minSpanV 0.52 the recorder reports
    // `INK-SHORTFALL(paper: spanV=0.48<0.52)`, so the marker is live and 0.48
    // is the real figure. Not verified on Windows: if a Windows run trips
    // these, widen the span margin first.
    verifyInk: { paper: { minFrac: 0.130, minSpanU: 0.66, minSpanV: 0.45 } },

    setup: c => c.dispatch({ type: "addNode", node: CANVAS }),
    events: [],
    tracks: [],

    // One static key. The clip is 10 seconds of two strokes; a camera move
    // would be the only thing in it that was not the brush.
    camera: [{ at: 0, dur: 0, frame: ["paper"], pad: 0.05 }],

    captions: [
        { at: 1.0, until: 3.9, text: "a pale wash" },
        { at: 4.9, until: 7.4, text: "a second colour, while it is still wet" },
        { at: 7.9, until: 9.6, text: "and they mix where they cross" },
    ],

    pointerHome: { x: 1150, y: 655 },
    pointer,
}
