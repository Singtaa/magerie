// The reproducible board for the Windows text-stack measurement: 30
// parameter-rich nodes in a 6x5 grid, chained so connections draw too.
// Every node renders a title, port labels and several labelled controls, so
// the per-frame `text=` bucket reflects a text-heavy board. 30 nodes is the
// "~240 on-screen Texts" estimate in
// docs/archive/reviews/terminal-node-research-2026-08-18.md §7 W1, which
// decides whether a glyph atlas + sprite batch gets built.
//
// MEASURE (Windows):
//   .\make-fixture.ps1 text-stress
//   $env:MAGERIE_FRAME_LOG = "1"; .\run.ps1
//   # File > Open -> fixtures/text-stress.mage, zoom-to-fit, then read the
//   # `prim/frame: ... text=<calls>x/<us>us` line on stderr while idle,
//   # while dragging a node, and while panning.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph, DocumentNode } from "../document"
import type { NodeType } from "../node-types"
import { toLocalPortId } from "../graph-model"

const COLS = 6
const COL_PITCH = 360     // world space
const ROW_PITCH = 340

/** Ordered so the chain stays image->image; leads with a generator. */
const TYPES: NodeType[] = [
    "noise", "blur", "levels", "colorAdjust", "hslAdjust", "gradientMap",
    "sharpen", "transform", "threshold", "posterize", "pixelate", "edgeDetect",
    "invert", "colorBalance", "curves", "autoLevels", "histogramScan", "tonemap",
    "normalMap", "bevel", "distance", "warp", "directionalWarp", "slopeBlur",
    "tile", "dropShadow", "innerGlow", "channelMix", "luminance", "resize",
]

export function buildTextStress(): DocumentGraph {
    const g = new FixtureBuilder()

    const nodes = TYPES.map((type, i) =>
        g.addNode({
            type,
            x: 80 + (i % COLS) * COL_PITCH,
            y: 80 + Math.floor(i / COLS) * ROW_PITCH,
        }) as DocumentNode<NodeType>,
    )

    // First output -> next node's first input, skipping a side with no port
    // so the fixture survives a port-set change.
    for (let i = 0; i + 1 < nodes.length; i++) {
        const from = nodes[i]
        const to = nodes[i + 1]
        if (from.outputs.length === 0 || to.inputs.length === 0) continue
        g.connect(
            from, toLocalPortId(from.id, from.outputs[0].id),
            to, toLocalPortId(to.id, to.inputs[0].id),
        )
    }

    return g.build()
}

export const textStressSpec: FixtureSpec = {
    name: "Text Stress (30 nodes)",
    description:
        "30 parameter-rich filter/generator nodes in a 6x5 grid, chained head-to-tail. " +
        "Perf fixture for the #561 W1 text-cost measurement (MAGERIE_FRAME_LOG=1 text= bucket).",
    outputPath: "fixtures/text-stress.mage",
    build: buildTextStress,
}
