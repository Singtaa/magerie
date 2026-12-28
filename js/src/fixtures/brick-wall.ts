// A tiled brick wall: Shape -> Scatter(grid) -> Flood Fill chain end to end.
// Scatter's out-id gives every brick a deterministic random ID colour, which
// FloodFillToRandomGrayscale turns into a per-brick brightness: the SD
// per-instance variation driver.
//
// Not yet: running bond (scatter's grid has no row offset, so the bricks
// stack), and no Bevel to pillow the brick faces before the ramp.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

export function buildBrickWall(): DocumentGraph {
    const g = new FixtureBuilder()

    // A 256 x 256 stamp; shapeWidth / shapeHeight shape the brick inside it.
    //
    // SDF uv spans [-1, +1], so paramA / paramB are half-extents in uv:
    // paramA = shapeWidth * size * 0.5, and filling F% of the texture needs
    // shapeWidth * size = 2 * F / 100.
    //
    // Scatter renders at the 1024 x 1024 document canvas, so the 4 x 8 grid has
    // 256 x 128 cells:
    //   shapeWidth 1.0 x size 2.0 -> paramA 1.0: the brick spans the full 256 px
    //     and neighbours touch at scale 1.0; scatter scale 0.92..0.98 and the
    //     rounded corners leave 5-21 px of mortar.
    //   shapeHeight 0.48 x size 2.0 -> paramB 0.48: a 123 px brick in a 128 px
    //     cell (7-15 px of mortar after scale).
    // Tight on purpose: the brick aspect users expect, without gappy mortar.
    const brick = g.addNode({
        type: "sdfShape",
        x: 100,
        y: 200,
        label: "Brick",
        params: {
            shape: "roundedBox",
            shapeWidth: 1.0,
            shapeHeight: 0.48,
            cornerRadius: 0.04,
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

    // No rotation (rotated bricks look wrong). Opacity stays 1: per-brick
    // variation comes from the Flood Fill chain, in the colour pipeline.
    const tile = g.addNode({
        type: "scatter",
        x: 460,
        y: 200,
        label: "Tile",
        params: {
            layout: "grid",
            gridX: 4,
            gridY: 8,
            positionJitter: 0.04,
            scaleMin: 0.92,
            scaleMax: 0.98,
            rotationRange: 0,
            opacityMin: 1.0,
            opacityMax: 1.0,
            seed: 11,
            bgColor: "#000000ff",
        },
    })

    // Brightness in [bias - range/2, bias + range/2]; 0.7 / 0.5 keeps the bricks
    // brick-coloured rather than dark and noisy.
    const variation = g.addNode({
        type: "floodFillToRandomGrayscale",
        x: 820,
        y: 360,
        label: "Per-brick value",
        params: {
            bias: 0.7,
            range: 0.5,
            seed: 23,
        },
    })

    // Each brick fills its mask with its own brightness; mortar stays black.
    const tint = g.addNode({
        type: "blend",
        x: 1140,
        y: 200,
        label: "Modulate",
        params: {
            mode: "multiply",
            opacity: 1.0,
        },
    })

    // Mortar shadow -> dark body -> brick red -> warm highlight: fired clay, not
    // concrete.
    const colorize = g.addNode({
        type: "gradientMap",
        x: 1460,
        y: 100,
        label: "Brick Ramp",
        params: {
            colors: [
                { position: 0.0,  color: "#1a0d08" },
                { position: 0.25, color: "#3a1d10" },
                { position: 0.55, color: "#7a3923" },
                { position: 0.85, color: "#a35a36" },
                { position: 1.0,  color: "#c08158" },
            ],
        },
    })

    // The brick / mortar step is the wall's shadow line under the flat preview;
    // 2.5 is punchy without going cartoonish.
    const surface = g.addNode({
        type: "normalMap",
        x: 1460,
        y: 360,
        label: "Surface",
        params: {
            strength: 2.5,
            flipY: false,
        },
    })

    const material = g.addNode({
        type: "material",
        x: 1800,
        y: 230,
        label: "Brick Material",
    })

    const preview = g.addNode({
        type: "materialPreview",
        x: 2120,
        y: 200,
        label: "Preview",
    })

    g.connect(brick, "out-image", tile, "in-image")
    g.connect(tile, "out-id", variation, "in-image")
    g.connect(tile, "out-image", tint, "in-a")
    g.connect(variation, "out-image", tint, "in-b")
    g.connect(tint, "out-image", colorize, "in-image")
    g.connect(tile, "out-image", surface, "in-image")
    g.connect(colorize, "out-image", material, "in-albedo")
    g.connect(surface, "out-image", material, "in-normal")
    g.connect(material, "out-material", preview, "in-material")

    return g.build()
}

export const brickWallSpec: FixtureSpec = {
    name: "Brick Wall",
    description: "First Phase 2 demo: sdfShape -> Scatter(grid) -> Flood Fill chain -> Material. Validates the Shape + Tile Sampler + Flood Fill unlock chain end-to-end.",
    outputPath: "fixtures/brick-wall.mage",
    build: buildBrickWall,
}
