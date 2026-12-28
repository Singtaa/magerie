// Text formatters for frame snapshots and diffs
// Designed for LLM consumption - compact, structured output

import type { FrameSnapshot, FrameDiff, Recording, ElementSnapshot, FormatLevel } from "./types"

function formatRect(r: { x: number; y: number; w: number; h: number }): string {
    return `[${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)}]`
}

function formatBatchType(elem: ElementSnapshot): string {
    // Infer batch type from element type
    if (elem.type === "Text" || elem.type === "TextInput" || elem.type === "Image" || elem.type === "Icon") {
        return "/textured"
    }
    return ""
}

function collectTestIdElements(tree: ElementSnapshot, out: ElementSnapshot[]) {
    if (tree.testId) {
        out.push(tree)
    }
    for (const child of tree.children ?? []) {
        collectTestIdElements(child, out)
    }
}

export function formatSnapshot(frame: FrameSnapshot, level: FormatLevel = "standard"): string {
    const lines: string[] = []
    const s = frame.renderStats
    const t = frame.timing

    // Header line
    lines.push(
        `Frame #${frame.id} @ ${frame.timestamp}ms | ${frame.elementCount} elements (${frame.visibleCount} visible) | layout: ${Math.round(t.layoutUs)}us render: ${Math.round(t.renderUs)}us | ${Math.round(t.fps)}fps`
    )

    // GPU line
    lines.push(
        `GPU: ${s.drawCalls} draw calls (${s.drawCallsByType.regular} regular, ${s.drawCallsByType.sdf} sdf, ${s.drawCallsByType.gradient} gradient, ${s.drawCallsByType.textured} textured) | ${s.vertices.total} vertices | clips: ${s.clipOperations}`
    )

    if (level === "minimal") {
        // Just testId elements
        const elements: ElementSnapshot[] = []
        collectTestIdElements(frame.tree, elements)
        for (const elem of elements) {
            lines.push(`  ${elem.testId} (${elem.type}${formatBatchType(elem)}) ${formatRect(elem.rect)}`)
        }
    } else if (level === "standard") {
        // testId elements with text content
        const elements: ElementSnapshot[] = []
        collectTestIdElements(frame.tree, elements)
        for (const elem of elements) {
            let line = `  ${elem.testId} (${elem.type}${formatBatchType(elem)}) ${formatRect(elem.rect)}`
            if (elem.text) line += ` "${elem.text}"`
            if (elem.opacity < 1) line += ` opacity:${elem.opacity}`
            if (elem.transform) line += ` tx:${elem.transform.tx},${elem.transform.ty}`
            lines.push(line)
        }
    } else {
        // Full tree dump
        const dumpTree = (elem: ElementSnapshot, indent: number) => {
            const prefix = "  ".repeat(indent)
            let line = `${prefix}${elem.testId || "(anon)"} (${elem.type}${formatBatchType(elem)}) ${formatRect(elem.rect)}`
            if (elem.text) line += ` "${elem.text}"`
            if (elem.opacity < 1) line += ` opacity:${elem.opacity}`
            if (!elem.visible) line += ` [hidden]`
            if (elem.transform) line += ` transform(${elem.transform.tx},${elem.transform.ty} s:${elem.transform.sx},${elem.transform.sy} r:${elem.transform.rot})`
            lines.push(line)
            for (const child of elem.children ?? []) {
                dumpTree(child, indent + 1)
            }
        }
        dumpTree(frame.tree, 1)
    }

    return lines.join("\n")
}

function signedNum(n: number): string {
    return n >= 0 ? `+${n}` : `${n}`
}

export function formatDiff(diff: FrameDiff, level: FormatLevel = "standard"): string {
    const lines: string[] = []

    lines.push(diff.summary)

    for (const entry of diff.added) {
        lines.push(`  ADDED: ${entry.testId || "(anon)"} (${entry.type}) ${formatRect(entry.rect)}`)
    }
    for (const entry of diff.removed) {
        lines.push(`  REMOVED: ${entry.testId || "(anon)"} (${entry.type})`)
    }
    for (const shift of diff.layoutShifts) {
        lines.push(`  MOVED: ${shift.testId || "(anon)"} (${signedNum(Math.round(shift.dx))}, ${signedNum(Math.round(shift.dy))})`)
    }
    for (const change of diff.changed) {
        lines.push(`  CHANGED: ${change.testId || "(anon)"} ${change.property} ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`)
    }

    // Render stats delta
    const rd = diff.renderStatsDelta
    const deltaParts: string[] = []
    if (rd.drawCalls) deltaParts.push(`${signedNum(rd.drawCalls)} draw calls`)
    if (rd.vertices?.total) deltaParts.push(`${signedNum(rd.vertices.total)} vertices`)
    if (rd.drawCallsByType?.sdf) deltaParts.push(`${signedNum(rd.drawCallsByType.sdf)} SDF batches`)
    if (deltaParts.length > 0) {
        lines.push(`GPU delta: ${deltaParts.join(", ")}`)
    }

    return lines.join("\n")
}

export function formatRecording(rec: Recording, level: FormatLevel = "standard"): string {
    const lines: string[] = []
    lines.push(`Recording: ${rec.frames.length} frames over ${rec.duration}ms`)

    if (level === "minimal") {
        for (const frame of rec.frames) {
            lines.push(`  Frame #${frame.id}: ${frame.elementCount} elements, ${frame.renderStats.drawCalls} draw calls`)
        }
    } else {
        for (const frame of rec.frames) {
            lines.push(formatSnapshot(frame, level === "full" ? "standard" : "minimal"))
            lines.push("")
        }
    }

    return lines.join("\n")
}
