// The NormalCombine showcase: a rivet-dome base normal (beveled disc grid)
// whiteout-blended with a fine paint-grain detail normal, the SD pattern for
// riveted PBR plates.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildPaintedMetalRivets(): DocumentGraph {
    const g = new FixtureBuilder()

    // A 217 px disc in a 256 px texture: the transparent margin keeps adjacent
    // grid stamps from clobbering each other.
    const rivet = g.addNode({
        type: "sdfShape",
        x: 100,
        y: 100,
        label: "Rivet",
        params: {
            shape: "circle",
            shapeWidth: 0.85,
            shapeHeight: 0.85,
            size: 2.0,
            rotation: 0,
            offsetX: 0,
            offsetY: 0,
            fillColor: "#ffffff",
            edgeColor: "#ffffff",
            backgroundColor: "#00000000",
            edgeBand: 0,
            width: 256,
            height: 256,
        },
    })

    // 170 x 256 cells on the 1024 canvas; scale 0.65-0.7 gives ~140-150 px
    // rivets with panel between them. No rotation: rivets are round.
    const tile = g.addNode({
        type: "scatter",
        x: 460,
        y: 100,
        label: "Rivet Grid",
        params: {
            layout: "grid",
            gridX: 6,
            gridY: 4,
            positionJitter: 0.05,
            scaleMin: 0.65,
            scaleMax: 0.70,
            rotationRange: 0,
            opacityMin: 1.0,
            opacityMax: 1.0,
            seed: 19,
            bgColor: "#000000ff",
        },
    })

    // A visible dome on the smallest rivets without flattening the larger ones
    // near the centre.
    const height = g.addNode({
        type: "bevel",
        x: 820,
        y: 100,
        label: "Rivet Height",
        params: {
            distance: 22,
            threshold: 0.5,
        },
    })

    const baseNormal = g.addNode({
        type: "normalMap",
        x: 1180,
        y: 100,
        label: "Rivet Normal",
        params: {
            strength: 2.5,
            flipY: false,
        },
    })

    // Weathered paint / brushed metal grain.
    const grain = g.addNode({
        type: "noise",
        x: 100,
        y: 500,
        label: "Paint Grain",
        params: {
            type: "perlin",
            scale: 60,
            scaleY: 60,
            seed: 7,
            octaves: 2,
            persistence: 0.5,
        },
    })

    // Reads under raking light without drowning the rivets.
    const detailNormal = g.addNode({
        type: "normalMap",
        x: 460,
        y: 500,
        label: "Grain Normal",
        params: {
            strength: 0.4,
            flipY: false,
        },
    })

    const combinedNormal = g.addNode({
        type: "normalCombine",
        x: 1540,
        y: 300,
        label: "Combined Normal",
        params: {
            weight: 0.4,
        },
    })

    // A hard cut at 0.5 reads as cleanly painted-over rivets.
    const ramp = g.addNode({
        type: "gradientMap",
        x: 820,
        y: 320,
        label: "Panel Ramp",
        params: {
            colors: [
                { position: 0.0,  color: "#1e3855" },
                { position: 0.45, color: "#2a4868" },
                { position: 0.55, color: "#8898a8" },
                { position: 1.0,  color: "#b8c4d0" },
            ],
        },
    })

    const material = g.addNode({
        type: "material",
        x: 1900,
        y: 220,
        label: "Painted Metal",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 2220,
        y: 220,
        label: "Preview",
    })

    g.connect(rivet, "out-image", tile, "in-image")
    g.connect(tile, "out-image", height, "in-image")
    g.connect(height, "out-image", baseNormal, "in-image")
    g.connect(grain, "out-image", detailNormal, "in-image")
    g.connect(baseNormal, "out-image", combinedNormal, "in-a")
    g.connect(detailNormal, "out-image", combinedNormal, "in-b")
    g.connect(tile, "out-image", ramp, "in-image")
    g.connect(ramp, "out-image", material, "in-albedo")
    g.connect(combinedNormal, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const paintedMetalRivetsSpec: FixtureSpec = {
    name: "Painted Metal Rivets",
    description: "Second Phase 3 demo: sdfShape(disc) -> Scatter(grid) -> [Bevel -> base NormalMap] + [noise -> detail NormalMap] -> NormalCombine -> Material. The NormalCombine showcase.",
    outputPath: "fixtures/painted-metal-rivets.mage",
    build: buildPaintedMetalRivets,
}
