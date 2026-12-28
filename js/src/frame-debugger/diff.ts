// Frame diffing - compares two frame snapshots

import type {
    FrameSnapshot, FrameDiff, ElementSnapshot,
    ElementDiffEntry, PropertyChange, LayoutShift, RenderStats,
} from "./types"

function collectByTestId(tree: ElementSnapshot, map: Map<string, ElementSnapshot>) {
    if (tree.testId) {
        map.set(tree.testId, tree)
    }
    for (const child of tree.children ?? []) {
        collectByTestId(child, map)
    }
}

/** Each id's place in paint order among `ids`; an id with no paintIndex has none. */
function paintRanks(ids: string[], map: Map<string, ElementSnapshot>): Map<string, number> {
    const painted = ids.filter(id => map.get(id)!.paintIndex !== undefined)
    painted.sort((x, y) => map.get(x)!.paintIndex! - map.get(y)!.paintIndex!)
    return new Map(painted.map((id, rank) => [id, rank]))
}

function computeRenderStatsDelta(from: RenderStats, to: RenderStats): Partial<RenderStats> {
    const delta: Partial<RenderStats> = {}
    if (from.drawCalls !== to.drawCalls) delta.drawCalls = to.drawCalls - from.drawCalls
    if (from.primitiveCount !== to.primitiveCount) delta.primitiveCount = to.primitiveCount - from.primitiveCount
    if (from.clipOperations !== to.clipOperations) delta.clipOperations = to.clipOperations - from.clipOperations

    const hasVertexDelta = from.vertices.total !== to.vertices.total
    if (hasVertexDelta) {
        delta.vertices = {
            total: to.vertices.total - from.vertices.total,
            regular: to.vertices.regular - from.vertices.regular,
            sdf: to.vertices.sdf - from.vertices.sdf,
            gradient: to.vertices.gradient - from.vertices.gradient,
            textured: to.vertices.textured - from.vertices.textured,
        }
    }

    const hasBatchDelta =
        from.drawCallsByType.regular !== to.drawCallsByType.regular ||
        from.drawCallsByType.sdf !== to.drawCallsByType.sdf ||
        from.drawCallsByType.gradient !== to.drawCallsByType.gradient ||
        from.drawCallsByType.textured !== to.drawCallsByType.textured
    if (hasBatchDelta) {
        delta.drawCallsByType = {
            regular: to.drawCallsByType.regular - from.drawCallsByType.regular,
            sdf: to.drawCallsByType.sdf - from.drawCallsByType.sdf,
            gradient: to.drawCallsByType.gradient - from.drawCallsByType.gradient,
            textured: to.drawCallsByType.textured - from.drawCallsByType.textured,
        }
    }

    return delta
}

export function diffFrames(a: FrameSnapshot, b: FrameSnapshot): FrameDiff {
    const aMap = new Map<string, ElementSnapshot>()
    const bMap = new Map<string, ElementSnapshot>()
    collectByTestId(a.tree, aMap)
    collectByTestId(b.tree, bMap)

    const added: ElementDiffEntry[] = []
    const removed: ElementDiffEntry[] = []
    const changed: PropertyChange[] = []
    const layoutShifts: LayoutShift[] = []

    // Find added elements
    for (const [testId, elem] of bMap) {
        if (!aMap.has(testId)) {
            added.push({ testId, type: elem.type, rect: elem.rect })
        }
    }

    // Find removed elements
    for (const [testId, elem] of aMap) {
        if (!bMap.has(testId)) {
            removed.push({ testId, type: elem.type, rect: elem.rect })
        }
    }

    // Find changed elements
    for (const [testId, bElem] of bMap) {
        const aElem = aMap.get(testId)
        if (!aElem) continue

        // Check text change
        if (aElem.text !== bElem.text) {
            changed.push({ testId, type: bElem.type, property: "text", from: aElem.text, to: bElem.text })
        }

        // Check opacity change
        if (aElem.opacity !== bElem.opacity) {
            changed.push({ testId, type: bElem.type, property: "opacity", from: aElem.opacity, to: bElem.opacity })
        }

        // Check visibility change
        if (aElem.visible !== bElem.visible) {
            changed.push({ testId, type: bElem.type, property: "visible", from: aElem.visible, to: bElem.visible })
        }

        // Check what it paints, and hover and press (#922 M20)
        const aStyle = aElem.style ?? {}
        const bStyle = bElem.style ?? {}
        for (const key of ["bg", "fg", "border", "radius"] as const) {
            if (JSON.stringify(aStyle[key]) !== JSON.stringify(bStyle[key])) {
                changed.push({ testId, type: bElem.type, property: `style.${key}`, from: aStyle[key], to: bStyle[key] })
            }
        }
        for (const key of ["hovered", "pressed"] as const) {
            if (aElem[key] !== bElem[key]) {
                changed.push({ testId, type: bElem.type, property: key, from: aElem[key], to: bElem[key] })
            }
        }

        // Check layout shift
        const dx = bElem.rect.x - aElem.rect.x
        const dy = bElem.rect.y - aElem.rect.y
        const dw = bElem.rect.w - aElem.rect.w
        const dh = bElem.rect.h - aElem.rect.h
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(dw) > 0.5 || Math.abs(dh) > 0.5) {
            layoutShifts.push({ testId, type: bElem.type, dx, dy, dw, dh })
        }
    }

    // Paint order (#922 M20): a raw paintIndex moves whenever anything mounts
    // earlier in the tree, so compare each element's rank among the elements
    // both frames share. Only a real reorder (a zIndex change, a move) shows.
    const shared = [...bMap.keys()].filter(id => aMap.has(id))
    const aRank = paintRanks(shared, aMap)
    const bRank = paintRanks(shared, bMap)
    for (const testId of shared) {
        const from = aRank.get(testId)
        const to = bRank.get(testId)
        if (from !== undefined && to !== undefined && from !== to) {
            changed.push({ testId, type: bMap.get(testId)!.type, property: "paintOrder", from, to })
        }
    }

    const renderStatsDelta = computeRenderStatsDelta(a.renderStats, b.renderStats)

    // Build summary
    const parts: string[] = []
    if (added.length > 0) parts.push(`+${added.length} elements`)
    if (removed.length > 0) parts.push(`-${removed.length} elements`)
    if (changed.length > 0) parts.push(`${changed.length} changed`)
    if (layoutShifts.length > 0) parts.push(`${layoutShifts.length} moved`)
    const summary = `Diff #${a.id}->#${b.id} | ${parts.join(", ") || "no changes"}`

    return {
        fromId: a.id,
        toId: b.id,
        added,
        removed,
        changed,
        layoutShifts,
        renderStatsDelta,
        summary,
    }
}
