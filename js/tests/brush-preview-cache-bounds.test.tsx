// Brush preview caches are bounded and die with their node (#547 item 2).
//
// The picker / Action Bar thumbnail cache had no cap and keyed on the full
// brush definition: every value a slider drag passed minted a 128 px GPU
// texture that was never freed. The recorded preview strokes (and the
// thumbnails keyed on them) were never dropped when their brush node was
// deleted or its document closed. These tests count live GPU textures.

import React, { useMemo } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { createGPUContext, getGPUTextureCount, isGPUAvailable } from "../src/pipeline"
import {
    useGraphActions,
    createGraphNode,
    getBrushThumbnail,
    setRecordedBrushPath,
    forgetRemovedBrushNodes,
    forgetAllBrushPreviewNodes,
} from "../src/node-graph"
import { _brushPreviewStateSizesForTests } from "../src/node-graph/testing"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { brushNodeToPreset } from "../src/brush-library"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushGPU } from "../src/brush"
import type { BrushNodeParams } from "../src/document"

const ready = isGPUAvailable() && typeof magerie !== "undefined" && !!magerie.canvas

function gpu(): BrushGPU {
    return createGPUContext() as unknown as BrushGPU
}

function nodePreset(nodeId: string, spacing = 0.1) {
    const params = { ...createDefaultBrushDefinition(), spacing } as unknown as BrushNodeParams
    return brushNodeToPreset(nodeId, params, nodeId)
}

/** Run the one-tick deferred releases. */
function settle(): void {
    advanceFrames(3)
}

const STROKE = [
    { x: 0.1, y: 0.5, pressure: 0.5 },
    { x: 0.5, y: 0.4, pressure: 0.8 },
    { x: 0.9, y: 0.5, pressure: 0.5 },
]

describeIf(ready, "brush preview caches are bounded (#547 item 2)", () => {
    // Deltas only, and the cleanup comes last: other suites may have left
    // thumbnails in the cache, and the leak must show as a number on a build
    // without the fix.
    test("dragging a slider on a picker brush keeps one thumbnail, not one per value", () => {
        settle()
        const before = getGPUTextureCount()
        const seen = new Set<string>()
        for (let i = 0; i < 40; i++) {
            const tex = getBrushThumbnail(gpu(), nodePreset("drag", 0.05 + i * 0.005))
            if (tex) seen.add(tex)
        }
        settle()
        // Liveness: every value rendered its own thumbnail.
        expect(seen.size).toBe(40)
        // One live thumbnail for the brush (0 if it pushed out an older one).
        expect(getGPUTextureCount() - before).toBeLessThanOrEqual(1)
        forgetAllBrushPreviewNodes()
        settle()
        expect(getGPUTextureCount() - before).toBeLessThanOrEqual(0)
    })

    test("200 distinct brushes keep at most the cache limit (128) of thumbnails alive", () => {
        settle()
        const before = getGPUTextureCount()
        let made = 0
        for (let i = 0; i < 200; i++) {
            if (getBrushThumbnail(gpu(), nodePreset(`many-${i}`))) made++
        }
        settle()
        // Liveness: all 200 rendered.
        expect(made).toBe(200)
        expect(getGPUTextureCount() - before).toBeLessThanOrEqual(128)
        expect(_brushPreviewStateSizesForTests().thumbnails).toBe(128)
        forgetAllBrushPreviewNodes()
        settle()
        expect(getGPUTextureCount() - before).toBeLessThanOrEqual(0)
    })
})

// Node removal, through the production reducer hook

let h: UseGraphActionsResult | null = null

function Harness({ initial }: { initial: Graph }) {
    const graph = useMemo(() => initial, [initial])
    // The production wiring: GraphContentArea's postApply calls this.
    h = useGraphActions(graph, {
        postApply: (action, next, prior) => { forgetRemovedBrushNodes(action, prior); return next },
    })
    return <View testID="brush-cache-root" style={{ width: 10, height: 10 }} />
}

function boardWithBrushes(): Graph {
    const keep = createGraphNode({ type: "brush", x: 0, y: 0, id: "keep" })
    const gone = createGraphNode({ type: "brush", x: 300, y: 0, id: "gone" })
    // A container whose interior holds a brush: removing the container takes it too.
    const box = createGraphNode({ type: "noise", x: 600, y: 0, id: "box" })
    const boxed = { ...box, subgraph: { nodes: [{ id: "inner", type: "brush" }], connections: [] } }
    return { nodes: [keep, gone, boxed], connections: [] }
}

describeIf(ready, "a removed brush takes its preview state along (#547 item 2)", () => {
    test("removeNodes frees the removed brushes' recorded strokes and thumbnails, nothing else", () => {
        h = null
        // Mount first, then count: mounting unmounts the previous suite's
        // tree, and the textures it frees must not land inside the window.
        mountTestHarness(<Harness initial={boardWithBrushes()} />)
        flushAll()
        forgetAllBrushPreviewNodes()
        settle()
        const before = getGPUTextureCount()
        for (const id of ["keep", "gone", "inner"]) {
            setRecordedBrushPath(id, STROKE, 2, 0.06, 1, `stroke-${id}`)
            expect(getBrushThumbnail(gpu(), nodePreset(id)) !== undefined).toBe(true)
        }
        settle()
        // Liveness: three strokes recorded, three thumbnails alive.
        expect(_brushPreviewStateSizesForTests().recordedPaths).toBe(3)
        expect(getGPUTextureCount() - before).toBe(3)

        h!.handleAction({ type: "removeNodes", nodeIds: ["gone", "box"] })
        flushAll()
        settle()
        // Liveness: the removal really happened.
        expect(h!.graph.nodes.map(n => n.id).join(",")).toBe("keep")
        expect(_brushPreviewStateSizesForTests().recordedPaths).toBe(1)
        expect(getGPUTextureCount() - before).toBe(1)

        forgetAllBrushPreviewNodes()
        settle()
    })

    test("a document switch forgets every node's preview state, and frees its thumbnails", () => {
        forgetAllBrushPreviewNodes()
        settle()
        const before = getGPUTextureCount()
        for (const id of ["doc-a", "doc-b"]) {
            setRecordedBrushPath(id, STROKE, 2, 0.06, 1, `stroke-${id}`)
            getBrushThumbnail(gpu(), nodePreset(id))
        }
        settle()
        // Liveness.
        expect(_brushPreviewStateSizesForTests().recordedPaths).toBe(2)
        expect(getGPUTextureCount() - before).toBe(2)
        // What applyOpenedDocument / useDocumentNew call before the remount.
        forgetAllBrushPreviewNodes()
        settle()
        expect(_brushPreviewStateSizesForTests().recordedPaths).toBe(0)
        expect(getGPUTextureCount() - before).toBe(0)
    })
})
