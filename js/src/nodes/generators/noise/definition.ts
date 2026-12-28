// Procedural noise: Perlin, Simplex, Voronoi, White, Turbulence and Ridged
// (the crease kinds: simplex with a forced per-octave fold).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { NoiseParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { markTiles } from "../../_edges"
import { BIT_DEPTH_PARAM, isFloat32 } from "../../_bitDepth"
import { shapedNoise2D, noiseToGray } from "../../../pipeline-core"
import type { NoiseType, FractalMode } from "../../../pipeline-core"
import { runNoiseGPU, resolveNoisePreset, noiseScaleY } from "./core"
import { drawSize } from "../../_drawSize"

export const noiseNode: NodeDefinition<"noise"> = {
    type: "noise",
    displayName: "Noise",
    searchAliases: ["perlin", "simplex", "clouds", "fbm", "turbulence"],
    description: "Generates procedural noise, from soft clouds to ridged turbulence",
    category: "GENERATORS",

    ports: {
        inputs: [
            { id: "in-param-offsetX", formerIds: ["in-offset-x"], name: "X", type: "number", alignWithParam: "offsetX" },
            { id: "in-param-offsetY", formerIds: ["in-offset-y"], name: "Y", type: "number", alignWithParam: "offsetY" },
            { id: "in-param-scale", formerIds: ["in-scale"], name: "Scale", type: "number", alignWithParam: "scale" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        type: {
            type: "select",
            label: "Type",
            hideLabel: true,
            description: "The kind of noise. Perlin and Simplex: soft, cloudy blobs (Simplex is a touch more organic). Voronoi: cells, like bubbles or cracked mud. White: pure static. Turbulence: the absolute value of each simplex layer, so zero crossings become dark creases that stack into licks and veins (fire, smoke, marble). Ridged: the same crease made bright and sharpened, for ridges and fibres.",
            default: "simplex",
            options: [
                { label: "Perlin", value: "perlin" },
                { label: "Simplex", value: "simplex" },
                { label: "Voronoi", value: "voronoi" },
                { label: "White", value: "white" },
                { label: "Turbulence", value: "turbulence" },
                { label: "Ridged", value: "ridged" },
            ],
        },
        scale: {
            type: "slider",
            label: "Scale X",
            description: "How many blobs fit across the image. Low = a few big soft shapes; high = fine grain. Around 300 on a 1024 px image reads as crisp texture. With the lock on, Scale Y follows this.",
            default: 8,
            min: 0.1,
            // Perlin at 100 on a 1024 output is a 10 px cell, which reads blurry.
            max: 512,
            step: 0.1,
            allowUnbounded: "above",
            entryMax: 8192,
            // 0.1..512 linear put about 3 units under each point of the
            // track: a 40 pt drag went 3.2 to 135. Each decade gets its share.
            curve: "log",
        },
        // Lockable pair: locked = isotropic, the row mirrors Scale X and a drag
        // writes Scale X. The lock lives in the hidden `scaleLock`.
        scaleY: {
            animatable: true,
            type: "slider",
            label: "Scale Y",
            description: "How many blobs fit top to bottom. Locked (the default) it matches Scale X. Unlock and set it lower for vertical streaks (grass, wood grain), higher for horizontal bands (ripples, sediment).",
            default: 8,
            min: 0.1,
            max: 512,
            step: 0.1,
            allowUnbounded: "above",
            entryMax: 8192,
            // 0.1..512 linear put about 3 units under each point of the
            // track: a 40 pt drag went 3.2 to 135. Each decade gets its share.
            curve: "log",
            link: { param: "scale", lockParam: "scaleLock" },
        },
        scaleLock: {
            type: "checkbox",
            label: "Lock Scale Y to X",
            description: "Keeps Scale Y equal to Scale X (the lock icon on the Scale Y row).",
            default: true,
            hidden: true,
        },
        voronoiMode: {
            type: "select",
            label: "Cells",
            description: "What the cells look like. F1: soft bumps, one per cell. F2: bumps with dark seams. F2-F1: dark lines along the cell edges, like cracks in ice or dried mud. Cell: flat facets, one tone per cell, for scales, tiles and stone.",
            default: "f1",
            options: [
                { label: "F1", value: "f1" },
                { label: "F2", value: "f2" },
                { label: "F2-F1 (cracks)", value: "f2-f1" },
                { label: "Cell (facets)", value: "cell" },
            ],
            visibleWhen: { param: "type", values: ["voronoi"] },
        },
        // Orthogonal to the base (4 bases x 3 modes, not more Type entries). Hidden
        // for White (no octaves) and Turbulence / Ridged, whose fold IS the kind.
        fractal: {
            type: "select",
            label: "Fractal",
            description: "The character of the detail. Standard: smooth clouds. Ridged: sharp creases and veins, like fibres or cracked rock. Billow: puffy lobes, like cumulus clouds, blotches, rust.",
            default: "standard",
            options: [
                { label: "Standard", value: "standard" },
                { label: "Ridged", value: "ridged" },
                { label: "Billow", value: "billow" },
            ],
            visibleWhen: { param: "type", values: ["perlin", "simplex", "voronoi"] },
        },
        // Animatable, so it mints a param port, and a param with a port must stay
        // OUT of a collapsible group or the port loses its row when the group folds
        // (the registry validator enforces it).
        warp: {
            animatable: true,
            type: "slider",
            label: "Warp",
            description: "Twists the noise so round blobs become torn, swirly, capillary shapes. 0 is off. The single best control for grunge.",
            default: 0,
            min: 0,
            max: 2,
            step: 0.01,
        },
        // For anything that repeats: brush grains (the native sampler wraps with
        // fract), Tile inputs, material swatches. Each octave's lattice wraps at the
        // edge and its frequency snaps to whole cells, so a non-integer Scale or
        // Lacunarity still closes. Simplex has no rectangular period, so it tiles on
        // the Perlin lattice.
        tile: {
            type: "checkbox",
            label: "Tileable",
            description: "Makes the edges wrap seamlessly, so the noise repeats without a visible join. Use it for brush grains and anything that tiles. Scale snaps to whole blobs; Simplex renders as Perlin.",
            default: false,
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Changes which random pattern you get. Same seed, same result; try a few to find one you like.",
            default: 0,
        },
        // Above the collapsible groups: their aligned input ports need live rows
        // (parameterGroups rules in nodes/types.ts).
        offsetX: {
            type: "number",
            label: "X",
            description: "Slides the noise sideways. Wire a Time node here to make it drift.",
            default: 0,
            step: 0.01,
        },
        offsetY: {
            type: "number",
            label: "Y",
            description: "Slides the noise up or down. Wire a Time node here to make it drift.",
            default: 0,
            step: 0.01,
        },
        octaves: {
            type: "slider",
            label: "Octaves",
            description: "How many layers of finer noise are stacked on top. 1 is plain blobs; 8 is rich, fine detail. More layers cost more time.",
            default: 4,
            min: 1,
            max: 8,
            step: 1,
            group: "Detail",
        },
        persistence: {
            type: "slider",
            label: "Persistence",
            description: "How strong each finer layer is compared to the one before. Low keeps the big shapes smooth; high makes the surface rough and busy.",
            display: "percent",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Detail",
        },
        lacunarity: {
            type: "slider",
            label: "Lacunarity",
            description: "How much smaller each finer layer is than the one before. 2 is the classic value. Lower blurs the layers into soft cloud; higher separates them into distinct scales.",
            default: 2,
            min: 1.1,
            max: 4,
            step: 0.05,
            group: "Detail",
        },
        aspect: {
            type: "select",
            label: "Aspect",
            description: "Only matters when the output is not square. Square: blobs stay round on a wide or tall image. Stretch: they stretch with the image.",
            group: "Output",
            // Spec default = the LEGACY behaviour, so nodes saved without the key
            // display what they do. New nodes get "square" from getDefaultParams.
            default: "stretch",
            options: [
                { label: "Square", value: "square" },
                { label: "Stretch", value: "stretch" },
            ],
        },
        bitDepth: { ...BIT_DEPTH_PARAM, group: "Output" },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: [null, 32, 64, 128, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "height",
            group: "Output",
        },
        height: {
            type: "stepped",
            label: "H",
            description: "Output height in pixels (Auto uses document default)",
            default: null,
            steps: [null, 32, 64, 128, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
    },

    // Fractal detail and output size fold into default-collapsed sections; the
    // params anchoring input ports stay primary.
    parameterGroups: {
        Detail: { collapsed: true },
        Output: { collapsed: true },
    },

    getDefaultParams(): NoiseParams {
        return {
            bitDepth: "8",
            type: "simplex",
            scale: 8,
            scaleLock: true,
            aspect: "square",
            voronoiMode: "f1",
            fractal: "standard",
            warp: 0,
            tile: false,
            seed: 0,
            octaves: 4,
            persistence: 0.5,
            lacunarity: 2,
            offsetX: 0,
            offsetY: 0,
            width: null,
            height: null,
        }
    },

    async execute(
        params: NoiseParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const { width, height } = drawSize(params, context)
        const seed = params.seed ?? 0
        // Expand the `turbulence` / `ridged` kinds (simplex + forced fold) once so
        // the GPU path and the CPU fallback agree; runNoiseGPU's re-resolve is
        // idempotent. Mirrors ExecuteNoise.
        const resolved = resolveNoisePreset({
            type: params.type ?? "perlin",
            fractal: params.fractal,
        })
        const octaves = params.octaves ?? 1
        const persistence = params.persistence ?? 0.5
        const lacunarity = params.lacunarity
        // Always a real kernel NoiseType: the kinds map to "simplex".
        const noiseType = resolved.type as NoiseType
        const fractal = resolved.fractal

        // A wire into in-param-<key> is in the params already (the native merge).
        const offsetX = params.offsetX ?? 0
        const offsetY = params.offsetY ?? 0
        const scale = params.scale ?? 1
        const scaleY = noiseScaleY(params, scale, width, height)

        // The dispatch lives in core.ts, shared with magerie.generators.noise.
        // voronoiMode only matters for voronoi; "f1" keeps graphs saved before it.
        if (context.gpu) {
            const textureId = runNoiseGPU(context.gpu, {
                type: noiseType, scale, scaleY,
                voronoiMode: params.voronoiMode ?? "f1",
                seed, octaves, persistence, offsetX, offsetY,
                // Absent keys resolve to the old constants inside runNoiseGPU, so a saved
                // graph renders byte-identically.
                lacunarity,
                warp: params.warp,
                fractal,
                tile: params.tile,
                float32: isFloat32(params.bitDepth),
            }, width, height)

            if (textureId && textureId.length > 0) {
                // Tile on: the image repeats seamlessly, and says so (the native
                // twin writes the same into its sidecar).
                const handle = markTiles(createGPUImageHandle("noise", textureId, width, height), params.tile === true)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        // CPU fallback: a 1024x1024 loop of N-octave sampling is 10+ seconds of JS,
        // so yield to the host every 64 rows or timers (test timeouts, progress)
        // never fire.
        const handle = markTiles(createCPUImageHandle("noise", width, height), params.tile === true)

        if (handle.data) {
            for (let y = 0; y < height; y++) {
                // A microtask yield is not enough: setTimeout callbacks need the host
                // event loop.
                if ((y & 63) === 0) {
                    if (context.isCancelled()) {
                        return [{ portId: "out-image", output: { type: "empty" } }]
                    }
                    if (y > 0) {
                        await new Promise<void>(r => setTimeout(r, 0))
                        if (context.isCancelled()) {
                            return [{ portId: "out-image", output: { type: "empty" } }]
                        }
                    }
                }

                for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4

                    const nx = (x / width) * scale + offsetX
                    const ny = (y / height) * scaleY + offsetY

                    // The CPU twin of the generateNoise kernel; normalises each base to 0..1
                    // exactly as `noiseOctave` does on the GPU.
                    const value = shapedNoise2D(noiseType, nx, ny, seed, {
                        octaves, persistence,
                        lacunarity,
                        warp: params.warp,
                        fractal: fractal as FractalMode | undefined,
                        voronoiMode: params.voronoiMode ?? "f1",
                        // The sample position is already in noise units, so tiling needs the scale
                        // to snap per-octave periods.
                        tile: params.tile ? { scaleX: scale, scaleY } : undefined,
                    })
                    const gray = noiseToGray(value, false)

                    handle.data[i] = gray
                    handle.data[i + 1] = gray
                    handle.data[i + 2] = gray
                    handle.data[i + 3] = 255
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
