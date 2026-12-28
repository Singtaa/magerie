// A tiling ground texture for a game (an OJPlay cart's ground/grass.jpg): 256
// px, the light baked in, seamless at every edge. Both Noises have Tile on, so
// their images tile; every filter after them is on Edges Auto (Warp, Slope
// Blur, Normal Map) or reads only its own pixel (Blend, Gradient Map), so the
// tile survives the whole graph, and Material Preview bakes a seamless picture.
// The Tile node beside the bake repeats it 3 by 3: a seam would show as a
// grid of lines there.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

/** The game's texture size. */
export const GROUND_GRASS_SIZE = 256

export function buildGroundGrass(): DocumentGraph {
    const g = new FixtureBuilder()
    const size = { width: GROUND_GRASS_SIZE, height: GROUND_GRASS_SIZE }

    // Tall thin features: a high X frequency over a low Y one reads as blades.
    const blades = g.addNode({
        type: "noise",
        x: 100,
        y: 100,
        label: "Blades",
        params: {
            type: "perlin",
            scale: 32,
            scaleY: 4,
            scaleLock: false,
            octaves: 3,
            persistence: 0.55,
            seed: 3,
            tile: true,
            ...size,
        },
    })

    // Broad patches of lighter and darker turf.
    const clumps = g.addNode({
        type: "noise",
        x: 100,
        y: 420,
        label: "Clumps",
        params: {
            type: "perlin",
            scale: 4,
            octaves: 4,
            persistence: 0.5,
            seed: 9,
            tile: true,
            ...size,
        },
    })

    // Bends the blades so they do not stand in rows.
    const bend = g.addNode({
        type: "warp",
        x: 460,
        y: 100,
        label: "Bend",
        params: { strength: 6 },
    })

    const turf = g.addNode({
        type: "blend",
        x: 800,
        y: 240,
        label: "Turf",
        params: { mode: "multiply", opacity: 0.7 },
    })

    // Combs the turf down its own slope, softening it into a lawn.
    const comb = g.addNode({
        type: "slopeBlur",
        x: 1140,
        y: 240,
        label: "Comb",
        params: { intensity: 4, samples: 16, mode: "blur" },
    })

    const colour = g.addNode({
        type: "gradientMap",
        x: 1480,
        y: 100,
        label: "Green Ramp",
        params: {
            colors: [
                { position: 0.0, color: "#14240c" },
                { position: 0.4, color: "#2f5a1e" },
                { position: 0.75, color: "#4f8a2e" },
                { position: 1.0, color: "#8bb04a" },
            ],
        },
    })

    const relief = g.addNode({
        type: "normalMap",
        x: 1480,
        y: 400,
        label: "Relief",
        params: { strength: 2, flipY: false, smoothRadius: 2 },
    })

    const material = g.addNode({
        type: "material",
        x: 1820,
        y: 240,
        label: "Grass",
    })

    // A high, soft light: the cart lights the world itself, so the baked
    // relief should read under any sun, not fight it.
    const bake = g.addNode({
        type: "materialPreview",
        x: 2160,
        y: 240,
        width: 220,
        height: 220,
        label: "Bake",
        params: { lightAngle: 135, lightElevation: 65, lightStrength: 0.8, ambient: 0.3 },
    })

    // The file the cart loads. The first Export asks where: the cart's
    // ground/grass.jpg. The path then stays on the node.
    const exporter = g.addNode({
        type: "export",
        x: 2500,
        y: 120,
        label: "grass.jpg",
        params: { format: "jpeg", quality: 85 },
    })

    const seamCheck = g.addNode({
        type: "tile",
        x: 2500,
        y: 420,
        label: "Seam Check",
        params: { repeatX: 3, repeatY: 3, offsetX: 0, offsetY: 0, mirror: false },
    })

    g.connect(blades, "out-image", bend, "in-image")
    g.connect(clumps, "out-image", bend, "in-displacement")
    g.connect(bend, "out-image", turf, "in-a")
    g.connect(clumps, "out-image", turf, "in-b")
    g.connect(turf, "out-image", comb, "in-image")
    g.connect(turf, "out-image", comb, "in-slope")
    g.connect(comb, "out-image", colour, "in-image")
    g.connect(comb, "out-image", relief, "in-image")
    g.connect(colour, "out-image", material, "in-albedo")
    g.connect(relief, "out-image", material, "in-normal")
    g.connect(material, "out-material", bake, "in-material")
    g.connect(bake, "out-image", exporter, "in-image")
    g.connect(bake, "out-image", seamCheck, "in-image")

    return g.build()
}

export const groundGrassSpec: FixtureSpec = {
    name: "Ground Grass",
    description: "Tiling game ground at 256 px: two tiling Noises -> Warp -> multiply -> Slope Blur -> green ramp + Normal Map -> Material -> Material Preview -> Image Exporter (grass.jpg), with a 3x3 Tile to check the seam",
    outputPath: "fixtures/ground-grass.mage",
    build: buildGroundGrass,
}
