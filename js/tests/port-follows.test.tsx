// @census nodes
// Which nodes follow a video (port review B4). A node whose image ports also
// take a video, and carry one on, says so itself, whatever its menu
// category. Each node with an image input and an image output declares
// followsInput, true or false, and the followers are the list below. Switch
// follows now; Color Palette (its colour outputs read one picture) and the
// model addons (one picture per run) do not.

import { describe, describeIf, test, expect, skip, missing } from "./framework"
import { FED_W as W, FED_H as H, solidFrame, execNode, wire, proxyNode, redVideo, newEngine, videoOut, pixelOf } from "./test-helpers"
import { isGPUAvailable } from "../src/pipeline"
import { decodeRegionRef } from "../src/video"
import { nodeRegistry, followsInput, wireRules } from "../src/nodes"
import { wireTypeError, videoFedNodeIds, resolvedPortType } from "../src/graph-model"
import { createGraphNode } from "../src/node-graph"

const FOLLOWERS = [
    "alphaMerge", "ambientOcclusion", "autoLevels", "bevel", "biomeMap", "blend", "blur", "channelClamp", "channelMath",
    "channelMerge", "channelMix", "channelShuffle", "channelSplit", "colorAdjust", "colorBalance", "colorKey",
    "colorSpaceCompose", "colorSpaceDecompose", "crop", "curvature", "curves", "directionalWarp",
    "distance", "dropShadow", "edgeDetect", "fillHollows", "floodFill", "floodFillToBBoxSize", "floodFillToGradient",
    "floodFillToPosition", "floodFillToRandomColor", "floodFillToRandomGrayscale", "flow", "frequencySplit", "gradientMap",
    "histogramRange", "histogramScan", "hslAdjust", "huePatches", "innerGlow", "innerShadow", "invert", "levels",
    "lightFromHeight", "luminance", "makeItTile", "mask", "matchHistogram", "multiBlend", "multiDirectionalWarp",
    "nonUniformBlur", "normalCombine", "normalMap", "paintMottle", "paintPlanes", "pixelate", "posterize",
    "premultiplyAlpha", "resize", "route", "runOff", "sharpen", "slopeBlur", "stamp", "subgraph", "switch", "threshold", "tile", "tonemap",
    "transform", "warp",
]

/** The nodes a person can place: not one a test registers for itself. */
const real = (type: string) => !type.startsWith("test:") && !type.startsWith("addon:test-")

const video = () => createGraphNode({ type: "videoRender", id: "v", x: 0, y: 0 })

/** Why a video can't go into `type`'s first image input (null if it can). */
function videoInto(type: string): string | null {
    const node = createGraphNode({ type: type as never, id: "n", x: 300, y: 0 })
    const port = node.inputs.find(p => p.type === "image")!
    return wireTypeError([video(), node], [], { fromNodeId: "v", fromPortId: "v-out-video", toNodeId: "n", toPortId: port.id }, wireRules)
}

describe("which nodes follow a video (port review B4)", () => {
    test("each node with an image input and an image output says, itself, whether it follows", () => {
        const silent: string[] = []
        for (const def of nodeRegistry.getAll()) {
            if (!real(String(def.type))) continue
            const imageIn = def.ports.inputs.some(p => p.type === "image")
            const imageOut = def.ports.outputs.some(p => p.type === "image")
            if (imageIn && imageOut && def.capabilities?.followsInput === undefined) silent.push(String(def.type))
        }
        expect(silent).toEqual([])
    })

    test("the followers are the recorded list", () => {
        const live = nodeRegistry.getAll().filter(d => real(String(d.type)) && d.capabilities?.followsInput === true).map(d => String(d.type)).sort()
        expect(live).toEqual([...FOLLOWERS].sort())
    })

    test("Switch takes a video and carries it on", () => {
        expect(videoInto("switch")).toBeNull()
        const sw = createGraphNode({ type: "switch", id: "n", x: 300, y: 0 })
        const wires = [{ id: "w", fromNodeId: "v", fromPortId: "v-out-video", toNodeId: "n", toPortId: "n-in-a" }]
        const fed = videoFedNodeIds([video(), sw], wires, followsInput)
        expect(resolvedPortType(sw, "n-out-image", true, fed)).toBe("video")
    })

    test("Color Palette and the model addons take a picture, not a video", () => {
        for (const type of ["colorPalette", ...nodeRegistry.getAll().map(d => String(d.type)).filter(t => t.startsWith("addon:") && real(t))]) {
            expect(`${type}: ${videoInto(type) !== null}`).toBe(`${type}: true`)
        }
    })
})

describeIf(isGPUAvailable(), "Switch on a video, through the pipeline (port review B4)", () => {
    test("Proxy > Switch > Monitor: Switch carries the video, and its region passes each frame through", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const engine = newEngine(
            [proxyNode(await redVideo()), execNode("sw", "switch", {}), execNode("monitor", "videoMonitor", {})],
            [wire("c1", "proxy", "out-video", "sw", "in-a"), wire("c2", "sw", "out-image", "monitor", "in-video")])
        const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
        const owned: string[] = []
        try {
            await engine.execute()
            const carried = videoOut(engine, "sw", "out-image")
            const step = (carried.filters ?? []).map(f => decodeRegionRef(f.ref))[0]!
            expect(JSON.stringify(step.in)).toBe(JSON.stringify([["sw", "in-a"]]))
            expect(JSON.stringify(videoOut(engine, "monitor", "out-video").filters)).toBe(JSON.stringify(carried.filters))
            const out = engine.runRegion(step.g, step.in.map(([nodeId, portId]) => ({ nodeId, portId, textureId: frame, width: W, height: H })),
                step.out[0], step.out[1], W, H, 0)
            expect(out).toBeTruthy()
            owned.push(out!)
            expect(pixelOf(out!).slice(0, 3).join(",")).toBe("200,0,0")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            magerie.gpu!.releaseTexture(frame)
            engine.dispose()
        }
    })
})
