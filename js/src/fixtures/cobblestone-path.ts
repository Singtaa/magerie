// The SD "irregular stones with mortar between them" recipe: voronoi F2-F1 ->
// threshold -> Flood Fill per-stone colour, plus a Bevel dome for the normal.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildCobblestonePath(): DocumentGraph {
    const g = new FixtureBuilder()

    // F2-F1: bright inside cells, dark at boundaries. Scale 6 gives ~36 stones
    // of ~170 px on the 1024 canvas, big enough for the bevel to read.
    const cells = g.addNode({
        type: "noise",
        x: 100,
        y: 200,
        label: "Stones",
        params: {
            type: "voronoi",
            voronoiMode: "f2-f1",
            scale: 6,
            scaleY: 6,
            octaves: 1,
            persistence: 0.5,
            seed: 17,
        },
    })

    // Raising the position eats stone area; lowering it closes the grout.
    const mask = g.addNode({
        type: "histogramScan",
        x: 460,
        y: 200,
        label: "Stone Mask",
        params: {
            position: 0.18,
            contrast: 1,
        },
    })

    // 8-connectivity: stones touching only diagonally are one stone (SD's
    // default).
    const ids = g.addNode({
        type: "floodFill",
        x: 820,
        y: 80,
        label: "Stone IDs",
        params: {
            threshold: 0.5,
            seed: 11,
            connectivity: "8",
        },
    })

    // One colour family, each stone subtly its own.
    const tint = g.addNode({
        type: "floodFillToRandomColor",
        x: 1180,
        y: 80,
        label: "Per-stone Tint",
        params: {
            hueBias: 0.07,
            hueRange: 0.05,
            saturationBias: 0.35,
            saturationRange: 0.2,
            lightnessBias: 0.45,
            lightnessRange: 0.3,
            seed: 31,
        },
    })

    // The edge ramps 0 -> 1 over 25 px of inset; most stones are 100+ px wide,
    // so the dome reads soft without saturating.
    const height = g.addNode({
        type: "bevel",
        x: 820,
        y: 320,
        label: "Stone Height",
        params: {
            distance: 25,
            threshold: 0.5,
        },
    })

    const surface = g.addNode({
        type: "normalMap",
        x: 1180,
        y: 320,
        label: "Surface",
        params: {
            strength: 2.5,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 1520,
        y: 200,
        label: "Cobblestone",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 1840,
        y: 200,
        label: "Preview",
    })

    g.connect(cells, "out-image", mask, "in-image")
    g.connect(mask, "out-image", ids, "in-image")
    g.connect(ids, "out-image", tint, "in-image")
    g.connect(mask, "out-image", height, "in-image")
    g.connect(height, "out-image", surface, "in-image")
    g.connect(tint, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const cobblestonePathSpec: FixtureSpec = {
    name: "Cobblestone Path",
    description: "Second Phase 2 demo: voronoi(F2-F1) -> threshold -> [FloodFill -> RandomColor] + [Bevel -> NormalMap] -> Material. Exercises Cells + FloodFill chain + Bevel together.",
    outputPath: "fixtures/cobblestone-path.mage",
    build: buildCobblestonePath,
}
