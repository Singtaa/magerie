// @census nodes
// Port labels and first ports, registry-wide (port review B2). A plain
// image port says "Image", in and out, on every node: no "Input", "Source"
// or "Output" (the semantic names, Mask, Height, Stamp, stay). Labels are
// never keys: wires and scripts name ports by id.
//
// The first input and first output of each node are a contract: a bare
// board.connect(node) and a dropped wire take ports[0]. The table below is
// that contract as recorded; a node whose first port moves fails here, and
// the fix is to put it back, not to edit the table.

import { describe, test, expect } from "./framework"
import { nodeRegistry } from "../src/nodes"
import { BODY_PART_NODES } from "magerie-body-parts"
import type { NodeDefinition, PortDefinition } from "../src/nodes"

const GENERIC = new Set(["Input", "Source", "Output", "In", "Out"])

/** Built-in node types: not a test's own, not an addon (B8 moves those). */
function builtIns(): NodeDefinition[] {
    return nodeRegistry.getAll()
        .filter(d => !String(d.type).includes(":"))
        .sort((a, b) => String(a.type).localeCompare(String(b.type)))
}

function ports(def: NodeDefinition): { inputs: PortDefinition[]; outputs: PortDefinition[] } {
    return { inputs: def.ports?.inputs ?? [], outputs: def.ports?.outputs ?? [] }
}

const FIRST_PORTS: Record<string, [string, string]> = {
    alphaMerge: ["in-rgb", "out-image"],
    ambientOcclusion: ["in-image", "out-image"],
    audioLevel: ["in-video", "out-signal"],
    audioSource: ["", "out-video"],
    autoLevels: ["in-image", "out-image"],
    bake: ["in-mesh", "out-position"],
    bevel: ["in-image", "out-image"],
    blend: ["in-a", "out-image"],
    blur: ["in-image", "out-image"],
    biomeMap: ["in-height", "out-image"],
    bodyWeapon: ["", "out-mesh"],
    boolean: ["in-value", "out-value"],
    brush: ["in-shape", ""],
    channelClamp: ["in-image", "out-image"],
    channelMath: ["in-a", "out-image"],
    channelMerge: ["in-r", "out-image"],
    channelMix: ["in-image", "out-image"],
    channelShuffle: ["in-image", "out-image"],
    channelSplit: ["in-image", "out-r"],
    clipMedia: ["in-media", "out-media"],
    color: ["in-color", "out-color"],
    colorAdjust: ["in-image", "out-image"],
    colorBalance: ["in-image", "out-image"],
    colorKey: ["in-image", "out-image"],
    colorPalette: ["in-image", "out-color-1"],
    colorSpaceCompose: ["in-c1", "out-image"],
    colorSpaceDecompose: ["in-image", "out-c1"],
    crop: ["in-image", "out-image"],
    curvature: ["in-image", "out-image"],
    curve: ["in-time", "out-value"],
    curves: ["in-image", "out-image"],
    directionalWarp: ["in-image", "out-image"],
    distance: ["in-image", "out-image"],
    dropShadow: ["in-image", "out-image"],
    edgeDetect: ["in-image", "out-image"],
    effect: ["in-texture-1", "out-effect"],
    export: ["in-image", ""],
    fillHollows: ["in-image", "out-filled"],
    flipbook: ["in-background", "out-video"],
    floodFill: ["in-image", "out-image"],
    floodFillToBBoxSize: ["in-image", "out-image"],
    floodFillToGradient: ["in-image", "out-image"],
    floodFillToPosition: ["in-image", "out-image"],
    floodFillToRandomColor: ["in-image", "out-image"],
    floodFillToRandomGrayscale: ["in-image", "out-image"],
    flow: ["in-image", "out-flow"],
    frameBaker: ["in-frames", "out-frames"],
    frameGrid: ["in-frames", "out-image"],
    framesToVideo: ["in-frames", "out-video"],
    frequencySplit: ["in-image", "out-image"],
    gate: ["in-signal", "out-signal"],
    gradient: ["in-param-angle", "out-image"],
    gradientMap: ["in-image", "out-image"],
    histogramRange: ["in-image", "out-image"],
    histogramScan: ["in-image", "out-image"],
    hslAdjust: ["in-image", "out-image"],
    huePatches: ["in-image", "out-image"],
    image: ["in-image", "out-image"],
    innerGlow: ["in-image", "out-image"],
    innerShadow: ["in-image", "out-image"],
    invert: ["in-image", "out-image"],
    javascript: ["", ""],
    levels: ["in-image", "out-image"],
    lightFromHeight: ["in-image", "out-image"],
    luminance: ["in-image", "out-image"],
    markdown: ["in-text", ""],
    makeItTile: ["in-image", "out-image"],
    mask: ["in-image", "out-image"],
    matchHistogram: ["in-image", "out-image"],
    material: ["in-albedo", "out-material"],
    materialBlend: ["in-a", "out-material"],
    materialPreview: ["in-material", "out-image"],
    math: ["in-param-a", "out-result"],
    mesh: ["in-material", "out-mesh"],
    meshBevel: ["in-mesh", "out-mesh"],
    meshDamage: ["in-mesh", "out-mesh"],
    meshDecimate: ["in-mesh", "out-mesh"],
    meshDisplace: ["in-mesh", "out-mesh"],
    meshSubdivide: ["in-mesh", "out-mesh"],
    meshUVProject: ["in-mesh", "out-mesh"],
    meshNormals: ["in-mesh", "out-mesh"],
    meshSetMaterial: ["in-mesh", "out-mesh"],
    multiBlend: ["in-layer1", "out-image"],
    multiDirectionalWarp: ["in-image", "out-image"],
    noise: ["in-param-offsetX", "out-image"],
    nonUniformBlur: ["in-image", "out-image"],
    normalCombine: ["in-a", "out-image"],
    normalMap: ["in-image", "out-image"],
    number: ["in-value", "out-value"],
    paintMottle: ["in-image", "out-image"],
    stamp: ["in-image", "out-image"],
    paintPlanes: ["in-image", "out-image"],
    path: ["in-path", "out-image"],
    particles: ["in-param-count", "out-image"],
    pattern: ["in-param-scale", "out-image"],
    pixelate: ["in-image", "out-image"],
    plot: ["", "out-renderer2d"],
    chart: ["in-table", "out-image"],
    posterize: ["in-image", "out-image"],
    premultiplyAlpha: ["in-image", "out-image"],
    publish: ["", ""],
    remap: ["in-param-value", "out-result"],
    renderer2d: ["in-renderer2d", "out-image"],
    resize: ["in-image", "out-image"],
    route: ["in-image", "out-path"],
    runOff: ["in-image", "out-stains"],
    sampleSignal: ["in-signal", "out-value"],
    scatter: ["in-image", "out-image"],
    seed: ["in-text", "out-value"],
    scene: ["in-object-1", ""],
    sdfShape: ["in-param-rotation", "out-image"],
    sharpen: ["in-image", "out-image"],
    signal: ["in-signal", "out-signal"],
    skeleton: ["in-mesh-1", "out-skeleton"],
    sl: ["", "out-image"],
    slopeBlur: ["in-image", "out-image"],
    smooth: ["in-param-value", "out-result"],
    solidColor: ["", "out-image"],
    splatterCircular: ["in-image", "out-image"],
    spreadsheet: ["", "out-table"],
    subgraph: ["", ""],
    switch: ["in-a", "out-image"],
    terminal: ["", ""],
    terrain: ["in-height", "out-mesh"],
    text: ["in-text", "out-text"],
    textImage: ["in-text", "out-image"],
    threshold: ["in-image", "out-image"],
    tile: ["in-image", "out-image"],
    tileGrid: ["in-param-columns", "out-image"],
    time: ["in-param-speed", "out-value"],
    tonemap: ["in-image", "out-image"],
    transform: ["in-image", "out-image"],
    vectorFrame: ["", "out-image"],
    videoExporter: ["in-video", "out-video"],
    videoMonitor: ["in-video", "out-video"],
    videoProxy: ["", "out-video"],
    video: ["", "out-video"],
    videoRender: ["in-image", "out-video"],
    videoTimelapse: ["in-image", "out-video"],
    videoTimeline: ["in-video-1", "out-video"],
    warp: ["in-image", "out-image"],
    webpage: ["", "out-image"],
}

describe("port labels (port review B2)", () => {
    test("no image port is labelled Input, Source or Output", () => {
        const generic: string[] = []
        let imagePorts = 0
        for (const def of builtIns()) {
            const { inputs, outputs } = ports(def)
            for (const p of [...inputs, ...outputs]) {
                if (p.type !== "image") continue
                imagePorts++
                if (GENERIC.has(p.name)) generic.push(`${def.type} ${p.id} "${p.name}"`)
            }
        }
        expect(imagePorts).toBeGreaterThan(150)
        expect(generic).toEqual([])
    })

    test("the plain image ports say Image, on filters, warps and generators alike", () => {
        const label = (type: string, id: string) => {
            const { inputs, outputs } = ports(nodeRegistry.get(type as never)!)
            return [...inputs, ...outputs].find(p => p.id === id)?.name
        }
        for (const [type, id] of [["blur", "in-image"], ["blur", "out-image"], ["warp", "in-image"], ["warp", "out-image"], ["blend", "out-image"], ["noise", "out-image"]]) {
            expect(`${type} ${id} ${label(type, id)}`).toBe(`${type} ${id} Image`)
        }
        // Semantic names stay.
        expect(label("floodFill", "in-image")).toBe("Mask")
        expect(label("normalMap", "in-image")).toBe("Height")
    })

    test("a port that carries only audio says Audio; Clip Media, either, says Media", () => {
        const name = (type: string, id: string) => {
            const { inputs, outputs } = ports(nodeRegistry.get(type as never)!)
            return [...inputs, ...outputs].find(p => p.id === id)?.name
        }
        expect(name("audioSource", "out-video")).toBe("Audio")
        expect(name("audioLevel", "in-video")).toBe("Audio")
        expect(name("clipMedia", "in-media")).toBe("Media")
        expect(name("clipMedia", "out-media")).toBe("Media")
    })

    test("each node's first input and first output are the ones recorded", () => {
        const live: Record<string, [string, string]> = {}
        // The body parts' own are recorded with them (body-parts/body-skeleton-output.test.tsx).
        const bodyParts = new Set(BODY_PART_NODES.map(d => d.type))
        for (const def of builtIns().filter(d => !bodyParts.has(d.type))) {
            const { inputs, outputs } = ports(def)
            live[String(def.type)] = [inputs[0]?.id ?? "", outputs[0]?.id ?? ""]
        }
        const moved = Object.keys(live).filter(t => JSON.stringify(live[t]) !== JSON.stringify(FIRST_PORTS[t]))
        const gone = Object.keys(FIRST_PORTS).filter(t => !(t in live))
        if (moved.length > 0 || gone.length > 0) console.log("FIRST_PORTS live: " + JSON.stringify(live))
        expect(moved).toEqual([])
        expect(gone).toEqual([])
    })
})
