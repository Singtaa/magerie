// Frame capture - takes a snapshot of current UI state + render stats

import type { FrameSnapshot, ElementSnapshot, RenderStats, CaptureOptions } from "./types"

let nextFrameId = 1

function countElements(tree: ElementSnapshot): { total: number; visible: number } {
    let total = 1
    let visible = tree.visible ? 1 : 0
    for (const child of tree.children ?? []) {
        const counts = countElements(child)
        total += counts.total
        visible += counts.visible
    }
    return { total, visible }
}

function buildTestIdIndex(tree: ElementSnapshot, index: Record<string, ElementSnapshot>) {
    if (tree.testId) {
        index[tree.testId] = tree
    }
    for (const child of tree.children ?? []) {
        buildTestIdIndex(child, index)
    }
}

function parseRenderStats(raw: ReturnType<typeof magerie.getRenderStats>): RenderStats {
    if (!raw) {
        return {
            drawCalls: 0,
            drawCallsByType: { regular: 0, sdf: 0, gradient: 0, textured: 0 },
            vertices: { total: 0, regular: 0, sdf: 0, gradient: 0, textured: 0 },
            indices: { total: 0 },
            primitiveCount: 0,
            clipOperations: 0,
            maxClipDepth: 0,
        }
    }
    return {
        drawCalls: raw.drawCalls,
        drawCallsByType: {
            regular: raw.drawCallsRegular,
            sdf: raw.drawCallsSDF,
            gradient: raw.drawCallsGradient,
            textured: raw.drawCallsTextured,
        },
        vertices: {
            total: raw.totalVertices,
            regular: raw.verticesRegular,
            sdf: raw.verticesSDF,
            gradient: raw.verticesGradient,
            textured: raw.verticesTextured,
        },
        indices: { total: raw.totalIndices },
        primitiveCount: raw.primitiveCount,
        clipOperations: raw.clipOperations,
        maxClipDepth: raw.maxClipDepth,
    }
}

export function captureFrame(opts?: CaptureOptions): FrameSnapshot {
    const tree = magerie.snapshotElementTree(opts) as ElementSnapshot
    if (!tree) {
        throw new Error("Failed to snapshot element tree")
    }

    const rawStats = magerie.getRenderStats()
    const timing = magerie.getFrameTiming()

    const counts = countElements(tree)
    const testIdIndex: Record<string, ElementSnapshot> = {}
    buildTestIdIndex(tree, testIdIndex)

    return {
        id: nextFrameId++,
        timestamp: Date.now(),
        tree,
        timing: {
            layoutUs: timing?.layoutUs ?? 0,
            renderUs: timing?.renderUs ?? 0,
            fps: rawStats?.fps ?? 0,
        },
        renderStats: parseRenderStats(rawStats),
        elementCount: counts.total,
        visibleCount: counts.visible,
        testIdIndex,
    }
}
