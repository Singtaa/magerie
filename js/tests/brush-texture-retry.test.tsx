// A brush shape or grain that fails to load (a slow disk, a file mid-copy) is
// tried again, and a thumbnail or a Brush node's preview drawn while it was
// unread is drawn again once it loads (#901, #959). The Omni Library's live
// previews: omni-live-preview-leak.test.tsx.

import React, { useRef } from "react"
import { View } from "magerie-react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, flushAll } from "./framework"
import { freshGrainPath, failImageLoads, grainLoaded } from "./test-helpers"
import { isGPUAvailable, createGPUContext } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { resolveGrainTextureForNative, brushTextureRecoveries } from "../src/canvas"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushGPU } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"
import { getBrushThumbnail, NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

function pixels(gpu: GPUContext, textureId: string): string {
    const rb = gpu.readbackTexture(textureId)
    if (!rb) return ""
    let h = 0x811c9dc5
    for (let i = 0; i < rb.data.length; i++) {
        h ^= rb.data[i]
        h = Math.imul(h, 0x01000193)
    }
    return `${rb.width}x${rb.height}:${(h >>> 0).toString(16)}`
}

const emptyRegistry = new CommandRegistry<{}>()

function BrushBoard({ grainPath }: { grainPath: string }) {
    const graph = useRef<Graph>({
        nodes: [createGraphNode({
            type: "brush", x: 200, y: 120, id: "retry",
            params: { uiMode: "advanced", grainAssetPath: grainPath, grainApply: "multiply", grainMode: "texturized", grainDepth: 1 },
        })],
        connections: [],
    }).current
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 800, height: 1000 }}>
                    <NodeGraph initialGraph={graph} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function previewVersion(): number {
    const el = magerie.findElementByTestId("debug-brush-preview-version-retry") as unknown as { getText(): string } | undefined
    return el ? parseInt(el.getText() || "0", 10) : -1
}

/** Red channel of a 32 x 16 grid over the node preview as drawn on screen. */
function screenGrid(): number[] {
    magerie.forceRender?.()
    const el = magerie.findElementByTestId("playback-image-retry")
    if (!el) throw new Error("no preview image on the board")
    const r = el.getScreenRect()
    const out: number[] = []
    for (let j = 1; j <= 16; j++) {
        for (let i = 1; i <= 32; i++) {
            const p = magerie.readPixel!(Math.round(r.x + r.width * i / 33), Math.round(r.y + r.height * j / 17))
            out.push(p ? p.r : -1)
        }
    }
    return out
}

function settleBoard(): void {
    for (let k = 0; k < 20; k++) { advanceFrames(2); flushAll() }
}

describeIf(isGPUAvailable(), "a brush texture that failed to load (#901)", () => {
    test("is loaded once its wait is over", async () => {
        const path = freshGrainPath("graphite.jpg")
        const loads = failImageLoads(path, 1)
        expect(resolveGrainTextureForNative(path)).toBe(undefined)
        expect(loads.failed()).toBe(1)
        await grainLoaded(path)
    })

    test("a brush thumbnail drawn while it was unread is drawn again with it", async () => {
        const gpu = createGPUContext()
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const path = freshGrainPath("charcoal.jpg")
        const loads = failImageLoads(path, 1)
        const preset = {
            id: "test:grain-retry", name: "GrainRetry", category: "test", isBuiltIn: false, sortOrder: 0,
            definition: { ...createDefaultBrushDefinition(), grainAssetPath: path, grainApply: "multiply", grainMode: "texturized", grainDepth: 1 },
        } as BrushPreset
        const unread = getBrushThumbnail(gpu as unknown as BrushGPU, preset)
        expect(loads.failed()).toBe(1)
        expect(unread).toBeDefined()
        const unreadPixels = pixels(gpu, unread!)
        await grainLoaded(path)
        const loaded = getBrushThumbnail(gpu as unknown as BrushGPU, preset)
        expect(loaded).toBeDefined()
        expect(loaded).not.toBe(unread)
        expect(pixels(gpu, loaded!)).not.toBe(unreadPixels)
    })

    test("a Brush node's preview drawn while it was unread is drawn again with it, no edit (#959)", async () => {
        const gpu = createGPUContext()
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const path = freshGrainPath("charcoal.jpg")
        // Held failing: the retry's own wake (250 ms) lands inside a settle.
        const loads = failImageLoads(path, Infinity)
        try {
            const recoveries = brushTextureRecoveries()
            mountTestHarness(<BrushBoard grainPath={path} />)
            settleBoard()
            // Liveness: the mount's preview drew, and drew while the grain was unread.
            const unreadVersion = previewVersion()
            expect(unreadVersion).toBeGreaterThan(0)
            expect(loads.failed()).toBeGreaterThan(0)
            expect(brushTextureRecoveries()).toBe(recoveries)
            const preview = magerie.findElementByTestId("debug-brush-preview-source-retry") as unknown as { getText(): string } | undefined
            expect(preview?.getText()).toBe("auto")
            const unreadGrid = screenGrid()
            expect(unreadGrid.filter(v => v >= 0 && v < 200).length).toBeGreaterThan(5)

            loads.allow()
            await grainLoaded(path)
            expect(brushTextureRecoveries()).toBeGreaterThan(recoveries)
            settleBoard()
            expect({ regeneratedAfterRecovery: previewVersion() > unreadVersion }).toEqual({ regeneratedAfterRecovery: true })
            const changed = screenGrid().filter((v, i) => v !== unreadGrid[i]).length
            expect({ gridPointsChanged: changed > 0 }).toEqual({ gridPointsChanged: true })
        } finally {
            mountTestHarness(<View />)
        }
    })
})
