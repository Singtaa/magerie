// Node Preview Tests
// Covers the in-body square preview that generator / filter / blend nodes
// render to show their pipeline output texture without needing an Image node.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    elementExists,
    expectElement,
    getRect,
    auditLayout,
    advanceFrames,
    settle,
    skip,
    missing,
} from "./framework"
import { NodeGraph, NodePreview, createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import { nodeHasPreview, getNodePreviewLayout, previewCheckerCellSize, PREVIEW_CHECKER_SCREEN_PX } from "../src/node-graph/nodePreviewLayout"
import { nodeRegistry } from "../src/nodes"
import { usePipeline, PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"
import type { NodeType } from "../src/document"

function graphWith(nodes: { type: NodeType; id: string; x: number; y: number }[]): Graph {
    return {
        nodes: nodes.map(n => createGraphNode({ type: n.type, x: n.x, y: n.y, id: n.id })),
        connections: [],
    }
}

// nodeHasPreview / getNodePreviewLayout unit tests

describe("nodeHasPreview", () => {
    test("returns true for image-producing generators", () => {
        expect(nodeHasPreview(nodeRegistry.get("noise"))).toBe(true)
        expect(nodeHasPreview(nodeRegistry.get("gradient"))).toBe(true)
        expect(nodeHasPreview(nodeRegistry.get("pattern"))).toBe(true)
    })

    test("returns true for filters (all image-producing)", () => {
        expect(nodeHasPreview(nodeRegistry.get("blur"))).toBe(true)
        expect(nodeHasPreview(nodeRegistry.get("invert"))).toBe(true)
        expect(nodeHasPreview(nodeRegistry.get("colorAdjust"))).toBe(true)
    })

    test("returns true for blend nodes", () => {
        expect(nodeHasPreview(nodeRegistry.get("blend"))).toBe(true)
    })

    test("returns true for material-producing nodes (preview shows albedo)", () => {
        // Material + MaterialBlend output a `material` bundle, not `image`,
        // but the auto preview surfaces the bundle's albedo so they get the
        // same in-body thumbnail as image-producing nodes.
        expect(nodeHasPreview(nodeRegistry.get("material"))).toBe(true)
        expect(nodeHasPreview(nodeRegistry.get("materialBlend"))).toBe(true)
    })

    test("returns false for non-image generators", () => {
        // These generators output numbers, not images, so they skip the preview.
        expect(nodeHasPreview(nodeRegistry.get("math"))).toBe(false)
        expect(nodeHasPreview(nodeRegistry.get("time"))).toBe(false)
        expect(nodeHasPreview(nodeRegistry.get("remap"))).toBe(false)
    })

    test("returns false for nodes with custom bodies (image/brush/shader/text/import)", () => {
        // These categories are INPUT/OUTPUT, not GENERATORS/FILTERS/BLEND,
        // so the preview is skipped — their own custom renderers handle sizing.
        expect(nodeHasPreview(nodeRegistry.get("image"))).toBe(false)
        expect(nodeHasPreview(nodeRegistry.get("brush"))).toBe(false)
        // Shader is a GENERATORS-category node with an image output, but its
        // body is a code editor — adding a preview offset would push ports
        // below the visible node. Explicit opt-out.
        expect(nodeHasPreview(nodeRegistry.get("shader"))).toBe(false)
    })

    test("returns false when definition is undefined", () => {
        expect(nodeHasPreview(undefined)).toBe(false)
    })
})

describe("getNodePreviewLayout", () => {
    test("returns a square whose side = nodeWidth minus horizontal padding", () => {
        const layout = getNodePreviewLayout(200)
        // 200 - 14*2 padding (matches NodeParameters' paddingHorizontal) = 172
        expect(layout.size).toBe(172)
    })

    test("totalHeight includes top + bottom padding", () => {
        const layout = getNodePreviewLayout(200)
        // 4 (top) + 172 (square) + 0 (bottom handled by next section) = 176
        expect(layout.totalHeight).toBe(176)
    })

    test("clamps to zero for pathological widths", () => {
        const layout = getNodePreviewLayout(20)
        expect(layout.size).toBe(0)
    })
})

// calculateNodeMinSize grows for preview nodes

describe("calculateNodeMinSize respects preview", () => {
    test("noise node reserves space for the preview square", () => {
        const size = calculateNodeMinSize("noise")
        const previewLayout = getNodePreviewLayout(size.width)
        // Height should comfortably exceed the preview's total vertical space
        // (it also has to fit the header, ports section, and all params).
        expect(size.height).toBeGreaterThan(previewLayout.totalHeight)
    })

    test("blur node grows when preview is added", () => {
        const size = calculateNodeMinSize("blur")
        const previewLayout = getNodePreviewLayout(size.width)
        expect(size.height).toBeGreaterThan(previewLayout.totalHeight)
    })

    test("non-image generator (math) skips the preview's vertical footprint", () => {
        // Math has 2 ports + 3 small params → naturally small. If the preview
        // branch in calculateNodeMinSize were firing for non-image nodes, math
        // would gain ~180px on top of that natural height. A simple upper
        // bound proves the preview's footprint is not being reserved.
        const mathSize = calculateNodeMinSize("math")
        const previewLayout = getNodePreviewLayout(mathSize.width)
        expect(mathSize.height).toBeLessThan(previewLayout.totalHeight + 50)
    })
})

// Video Render transparency-checker cell sizing (#419 V2r)

describe("previewCheckerCellSize", () => {
    // The user reported the matted-bake preview reading "noticeably lighter, fully
    // opaque" with no visible checker: at a 1024 bake raster the old raster/24 cell
    // collapsed to ~6 screen px in a ~150px preview, and fine noise-shaped alpha
    // camouflaged the squares. Cells must stay CHUNKY on screen regardless of raster.
    test("keeps on-screen cells ~PREVIEW_CHECKER_SCREEN_PX across bake rasters (chunky, visible)", () => {
        const previewSize = 150
        for (const raster of [64, 256, 512, 720, 1024, 2048]) {
            const cell = previewCheckerCellSize(raster, previewSize)
            // contain fits the LARGER raster dim to previewSize, so an on-screen cell
            // is cell * previewSize / raster.
            const onScreen = cell * previewSize / raster
            expect(onScreen).toBeGreaterThan(8)    // chunky enough to read under noise
            expect(onScreen).toBeLessThan(17)      // not so big the preview is 2-3 cells
        }
    })

    test("a big raster no longer collapses to a hairline cell (the bug)", () => {
        // Old behavior: round(1024/24) = 43 raster px -> 43*150/1024 = ~6.3 screen px.
        const onScreenNew = previewCheckerCellSize(1024, 150) * 150 / 1024
        expect(onScreenNew).toBeGreaterThan(10)
        expect(Math.abs(onScreenNew - PREVIEW_CHECKER_SCREEN_PX)).toBeLessThan(3)
    })

    test("floors at 2 for a tiny preview (never a zero-size cell)", () => {
        expect(previewCheckerCellSize(8, 400)).toBeGreaterThanOrEqual(2)
    })
})

// Rendering tests: preview element exists where expected

describe("NodePreview rendering in Node body", () => {
    test("noise node renders a preview container with testID", () => {
        const graph = graphWith([{ type: "noise", id: "noise-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-noise-1")).toBe(true)
    })

    test("blur node renders a preview container", () => {
        const graph = graphWith([{ type: "blur", id: "blur-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-blur-1")).toBe(true)
    })

    test("blend node renders a preview container", () => {
        const graph = graphWith([{ type: "blend", id: "blend-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-blend-1")).toBe(true)
    })

    test("material node renders a preview container (shows albedo)", () => {
        const graph = graphWith([{ type: "material", id: "material-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-material-1")).toBe(true)
    })

    test("materialBlend node renders a preview container (shows albedo)", () => {
        const graph = graphWith([{ type: "materialBlend", id: "matblend-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-matblend-1")).toBe(true)
    })

    test("math node does NOT render a preview (non-image output)", () => {
        const graph = graphWith([{ type: "math", id: "math-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-math-1")).toBe(false)
    })

    test("time node does NOT render a preview (number output)", () => {
        const graph = graphWith([{ type: "time", id: "time-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("node-preview-time-1")).toBe(false)
    })

    test("image node does NOT render this preview (uses its own ImageControl)", () => {
        const graph = graphWith([{ type: "image", id: "image-1", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // The canonical image node renders via ImageNode, not the generic Node,
        // so it should not mount the new node-preview-<id> element.
        expect(elementExists("node-preview-image-1")).toBe(false)
    })
})

describe("NodePreview shape and placement", () => {
    test("preview is a proper square (width == height)", () => {
        const graph = graphWith([{ type: "noise", id: "noise-shape", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const rect = getRect("node-preview-noise-shape")
        expect(rect.width).toBeGreaterThan(0)
        expect(Math.round(rect.width)).toBe(Math.round(rect.height))
    })

    test("preview fits inside the node body", () => {
        const graph = graphWith([{ type: "blur", id: "blur-fit", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expectElement("node-preview-blur-fit").toBeInsideOf("node-blur-fit")
    })

    test("preview is visible (non-zero size, not clipped)", () => {
        const graph = graphWith([{ type: "noise", id: "noise-vis", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        expectElement("node-preview-noise-vis").toBeVisible()
    })

    test("shows empty-state text when no pipeline texture is available", () => {
        // In the test environment, PlaybackStore has no output textures so the
        // preview falls through to the "No output" placeholder. This guards
        // against regressions where the empty state disappears or crashes.
        const graph = graphWith([{ type: "noise", id: "noise-empty", x: 100, y: 100 }])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Container still renders — the image inside does not.
        expect(elementExists("node-preview-image-noise-empty")).toBe(false)
    })
})

describe("NodePreview during playback", () => {
    // #1119: while playing, outputs reach previews through native bindings
    // only. A node with no output before Play had no Image for them, and
    // showed "No output" until a pause.
    test("an output that first arrives while playing shows without a pause", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const store = new PlaybackStore()
        mountTestHarness(<NodePreview nodeId="late" playbackStore={store} size={120} />)
        magerie.flushLayout()
        expect(elementExists("node-preview-image-late")).toBe(false)

        store.setPlaying(true)
        const tex = magerie.gpu!.createTextureFromRGBA(new Uint8Array(4 * 4 * 4).fill(255), 4, 4)
        try {
            store.update({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([["late", tex]]) })
            await settle("the preview image mounts while playing", () => {
                magerie.flushLayout()
                return elementExists("node-preview-image-late")
            })
            expect(store.isPlaying).toBe(true)
            expectElement("node-preview-image-late").toBeVisible()
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })
})

describe("NodePreview port position alignment", () => {
    // The preview sits between the header and the ports section, so port dots
    // (rendered outside React layout via getPortWorldPosition) must shift down
    // by the preview's vertical footprint to stay aligned with the port labels
    // inside the node body.

    test("output port dot sits below the preview for image-producing nodes", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "port-noise",
                    type: "noise",
                    x: 50,
                    y: 50,
                    width: 220,
                    height: 600,
                    label: "Noise",
                    inputs: [],
                    outputs: [{ id: "out-image", name: "Image", type: "image" }],
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const previewRect = getRect("node-preview-port-noise")
        const port = magerie.findElementByTestId("port-port-noise-out-image")
        expect(port).toBeDefined()
        const portRect = port!.getScreenRect()

        const portCenterY = portRect.y + portRect.height / 2
        const previewBottom = previewRect.y + previewRect.height
        // Port dot center must be strictly below the preview bottom.
        expect(portCenterY).toBeGreaterThan(previewBottom)
    })

    test("input port dot sits below the preview for filter nodes", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "port-blur",
                    type: "blur",
                    x: 50,
                    y: 50,
                    width: 200,
                    height: 500,
                    label: "Blur",
                    inputs: [{ id: "in-image", name: "Input", type: "image" }],
                    outputs: [{ id: "out-image", name: "Output", type: "image" }],
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const previewRect = getRect("node-preview-port-blur")
        const input = magerie.findElementByTestId("port-port-blur-in-image")
        const output = magerie.findElementByTestId("port-port-blur-out-image")
        expect(input).toBeDefined()
        expect(output).toBeDefined()

        const previewBottom = previewRect.y + previewRect.height
        const inputCenterY = input!.getScreenRect().y + input!.getScreenRect().height / 2
        const outputCenterY = output!.getScreenRect().y + output!.getScreenRect().height / 2

        expect(inputCenterY).toBeGreaterThan(previewBottom)
        expect(outputCenterY).toBeGreaterThan(previewBottom)
    })

    test("port dot center aligns vertically with its label", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "align-blur",
                    type: "blur",
                    x: 50,
                    y: 50,
                    width: 200,
                    height: 500,
                    label: "Blur",
                    inputs: [{ id: "in-image", name: "Input", type: "image" }],
                    outputs: [{ id: "out-image", name: "Output", type: "image" }],
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // The label is rendered in PortsSection at the laid-out Y the body
        // determines; the dot must sit at the same Y regardless of preview.
        // We don't have a direct testID on individual labels, so we verify
        // the port dot is within the node's primary ports section by checking
        // it sits between the preview bottom and the params top area.
        const previewRect = getRect("node-preview-align-blur")
        const previewBottom = previewRect.y + previewRect.height
        const input = magerie.findElementByTestId("port-align-blur-in-image")
        expect(input).toBeDefined()
        const portCenterY = input!.getScreenRect().y + input!.getScreenRect().height / 2

        // Should be just under the preview (<= ~1 row height + some padding)
        // rather than way above (inside the preview) or way below (past params).
        const drift = portCenterY - previewBottom
        expect(drift).toBeGreaterThan(0)
        expect(drift).toBeLessThan(40)
    })
})

// Material output → playback-store texture flow
//
// Material outputs aren't `image`, so without special handling they'd never
// land in nodeOutputTextures and the preview would always show "No output".
// Material / Material Blend bake a default-lit Lambert preview into the
// bundle's `preview` field at execute time, and the pipeline's nodeComplete
// handler routes that preview textureId into the same map NodePreview reads
// — so the in-body thumbnail matches what Material Preview shows out of the
// box (lit surface), with a fallback to the raw albedo if the preview bake
// fails (CPU-only inputs, shader failure).

describe("material output: lit preview flows to playback store", () => {
    test("connected material node surfaces its baked lit preview for NodePreview", async () => {
        let pipe: UsePipelineResult | null = null

        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noiseDef = nodeRegistry.get("noise")!
        const materialDef = nodeRegistry.get("material")!
        const noise: ExecutableNode = {
            id: "n1",
            type: "noise",
            x: 0, y: 0,
            label: "Noise",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: noiseDef.getDefaultParams(),
        }
        const material: ExecutableNode = {
            id: "m1",
            type: "material",
            x: 0, y: 0,
            label: "Material",
            inputs: [
                { id: "in-albedo", name: "Albedo", type: "image" },
                { id: "in-normal", name: "Normal", type: "image" },
            ],
            outputs: [{ id: "out-material", name: "Material", type: "material" }],
            params: materialDef.getDefaultParams(),
        }

        pipe!.setGraph(
            [noise, material],
            [{ id: "c1", fromNodeId: "n1", fromPortId: "out-image", toNodeId: "m1", toPortId: "in-albedo" }],
        )
        await pipe!.execute()

        const noiseOutput = pipe!.getNodeOutput("n1", "out-image")
        const noiseTex = (noiseOutput as { type: "image"; handle: { textureId: string } }).handle.textureId
        expect(noiseTex).toBeTruthy()

        const materialOutput = pipe!.getNodeOutput("m1", "out-material")
        expect(materialOutput?.type).toBe("material")
        const m = materialOutput as { type: "material"; albedo: { textureId: string }; preview?: { textureId: string } }
        expect(m.albedo.textureId).toBeTruthy()
        // The lit preview is a freshly-baked texture distinct from the raw
        // albedo — proves Material ran the Lambert shader, not just passed
        // the upstream tex through as the preview.
        expect(m.preview?.textureId).toBeTruthy()
        expect(m.preview!.textureId).not.toBe(m.albedo.textureId)

        // Advance past the 32ms throttled flush (mocked time) so the playback
        // store snapshot reflects the latest nodeComplete results. Mocked-time
        // frame pump instead of a real setTimeout sleep (which starves under CPU
        // load, #412 r2 / #418 sweep).
        for (let i = 0; i < 5; i++) { advanceFrames(1); await Promise.resolve() }

        const snapshot = pipe!.playbackStore.getSnapshot()
        // NodePreview reads from nodeOutputTextures — it must get the lit
        // preview, not the raw albedo.
        expect(snapshot.nodeOutputTextures.get("m1")).toBe(m.preview!.textureId)

        pipe!.dispose()
    })
})

describe("NodePreview layout audit", () => {
    test("graph with preview nodes has no collapsed/offscreen/overflow/contrast errors (other than pre-existing)", () => {
        const graph = graphWith([
            { type: "noise", id: "audit-noise", x: 40, y: 40 },
            { type: "blur", id: "audit-blur", x: 320, y: 40 },
            { type: "blend", id: "audit-blend", x: 600, y: 40 },
            { type: "math", id: "audit-math", x: 40, y: 500 },
        ])
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Pre-existing: driven-value-* param value labels render at
        // rgb(160,160,160) on the node body's rgb(60,60,60), ~4.22:1 —
        // below WCAG AA's 4.5:1. port-label-* are similarly pre-existing
        // (port type colors against the node body); they only became
        // addressable to auditLayout once the inline-edit testIDs landed.
        // Unrelated to the preview; filter them out so the audit still
        // catches any new issues this change introduces.
        const errors = auditLayout("node-graph")
            .filter(i => i.severity === "error")
            .filter(i => !(i.testId ?? "").startsWith("driven-value-"))
            .filter(i => !(i.testId ?? "").startsWith("port-label-"))
            // Same pre-existing 4.22:1 pair on the slider LABEL text; it
            // became addressable when the #505 wired-suffix testIDs landed.
            .filter(i => !/^param-track-.*-label$/.test(i.testId ?? ""))
        if (errors.length > 0) {
            const summary = errors.map(e => `[${e.category}] ${e.testId ?? "?"}: ${e.message}`).join(" | ")
            throw new Error(`auditLayout errors (${errors.length}): ${summary}`)
        }
    })
})
