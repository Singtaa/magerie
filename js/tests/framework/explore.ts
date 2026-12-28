// AI Agent Exploration Framework
//
// High-level utilities for AI agents to "see" and interact with the UI
// without visual sense. All output goes through console.log.
//
// Usage:
//   describeUI()          — hierarchical tree of all testID elements
//   describeElement(id)   — deep inspection of one element
//   act("label", fn)      — interact and see what changed
//   screenshot("label")   — save screenshot, print path for AI to read
//   listInteractive()     — find clickable/interactive elements

import { captureFrame, diffFrames } from "../../src/frame-debugger"
import type { ElementSnapshot, FrameDiff } from "../../src/frame-debugger"
import type { Element as NativeElement, TextElement } from "../../src/magerie"
import {
    getElement, getVisibility, getTextReadability, getScrollState,
    getComputedLayout, flushAll, elementExists
} from "./utils"
import { auditLayout } from "./layout"
import { repoPath } from "./repoPath"

// Tree Helpers

/** Safe accessor for children (may be undefined in testIdOnly mode). */
function childrenOf(node: ElementSnapshot): ElementSnapshot[] {
    return node.children ?? []
}

/** Find a node by testId in a snapshot tree. */
function findNode(
    node: ElementSnapshot,
    testId: string
): ElementSnapshot | null {
    if (node.testId === testId) return node
    for (const child of childrenOf(node)) {
        const found = findNode(child, testId)
        if (found) return found
    }
    return null
}

/** Count testID-bearing elements in a tree. */
function countTestIdElements(node: ElementSnapshot): { total: number; visible: number } {
    let total = node.testId ? 1 : 0
    let visible = (node.testId && node.visible && (node.rect?.w ?? 0) > 0 && (node.rect?.h ?? 0) > 0) ? 1 : 0
    for (const child of childrenOf(node)) {
        const c = countTestIdElements(child)
        total += c.total
        visible += c.visible
    }
    return { total, visible }
}

// describeUI

/**
 * Print a hierarchical tree of all testID elements in the UI.
 * Shows type, position, size, text content, and annotations (focus, scroll, collapsed).
 *
 * @param rootTestId - Optional root element to start from (defaults to entire tree)
 */
export function describeUI(rootTestId?: string): void {
    const tree = magerie.snapshotElementTree({ testIdOnly: true }) as ElementSnapshot
    if (!tree) {
        console.log("=== UI Description ===")
        console.log("(no element tree available)")
        return
    }

    let root = tree
    if (rootTestId) {
        const found = findNode(tree, rootTestId)
        if (!found) {
            const ids = magerie.getRegisteredTestIds?.() ?? []
            console.log(`=== UI Description ===`)
            console.log(`Element "${rootTestId}" not found.`)
            if (ids.length > 0) {
                console.log(`Available: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ` (+${ids.length - 20} more)` : ""}`)
            }
            return
        }
        root = found
    }

    const counts = countTestIdElements(root)
    const focusedId = magerie.getFocusedTestId?.() ?? undefined
    const rootRect = tree.rect

    console.log("=== UI Description ===")
    console.log(`Window: ${Math.round(rootRect.w)}x${Math.round(rootRect.h)} | ${counts.total} elements (${counts.visible} visible)${focusedId ? ` | Focus: ${focusedId}` : ""}`)
    console.log("")

    const counter = { count: 0, max: 50 }
    printTreeRoot(root, focusedId, counter)

    if (counter.count >= counter.max) {
        console.log(`(... truncated at ${counter.max} elements)`)
    }

    // Layout audit
    console.log("")
    try {
        const issues = auditLayout(rootTestId).filter(i => i.severity === "error")
        if (issues.length === 0) {
            console.log("Layout issues: none")
        } else {
            console.log(`Layout issues (${issues.length}):`)
            for (const issue of issues.slice(0, 10)) {
                console.log(`  ${issue.category}: ${issue.testId ?? "(anon)"} — ${issue.message}`)
            }
            if (issues.length > 10) {
                console.log(`  (+${issues.length - 10} more)`)
            }
        }
    } catch {
        console.log("Layout issues: (audit unavailable)")
    }
}

/** Print root node and then its children with tree connectors. */
function printTreeRoot(
    root: ElementSnapshot,
    focusedId: string | undefined,
    counter: { count: number; max: number }
): void {
    // Print root line (no connector)
    console.log(formatNodeLine("", "", root, focusedId))
    counter.count++

    // Print children with tree connectors
    const children = childrenOf(root)
    for (let i = 0; i < children.length; i++) {
        if (counter.count >= counter.max) {
            console.log(`\u2514\u2500 (... +${children.length - i} more elements)`)
            break
        }
        const isLast = i === children.length - 1
        printTree(children[i], "", isLast, focusedId, counter)
    }
}

function formatNodeLine(
    prefix: string,
    connector: string,
    node: ElementSnapshot,
    focusedId: string | undefined
): string {
    const label = node.testId || "(root)"
    const r = node.rect
    const pos = r ? `${Math.round(r.x)},${Math.round(r.y)}` : "?,?"
    const size = r ? `${Math.round(r.w)}x${Math.round(r.h)}` : "?x?"
    let line = `${prefix}${connector}${label} (${node.type} ${pos} ${size})`

    // Text content
    if (node.text) {
        const t = node.text.length > 30 ? node.text.substring(0, 27) + "..." : node.text
        line += ` "${t}"`
    }

    // Annotations
    const ann: string[] = []
    if (node.testId && focusedId === node.testId) ann.push("\u2605focus")
    const w = r?.w ?? 0
    const h = r?.h ?? 0
    if (w <= 0 || h <= 0) ann.push("\u26A0collapsed")
    if (node.opacity <= 0) ann.push("hidden")
    if (!node.visible && node.opacity > 0 && w > 0 && h > 0) ann.push("invisible")

    // Scroll check
    if (node.testId && w > 0 && h > 0) {
        try {
            const ss = getScrollState(node.testId)
            if (ss.isScrollable.y || ss.isScrollable.x) {
                const dir = ss.isScrollable.y ? "\u2195" : "\u2194"
                const pct = Math.round((ss.isScrollable.y ? ss.scrollProgress.y : ss.scrollProgress.x) * 100)
                ann.push(`${dir}scroll ${pct}%`)
            }
        } catch { /* not scrollable */ }
    }

    if (ann.length > 0) line += ` ${ann.join(" ")}`
    return line
}

function printTree(
    node: ElementSnapshot,
    prefix: string,
    isLast: boolean,
    focusedId: string | undefined,
    counter: { count: number; max: number }
): void {
    if (counter.count >= counter.max) return

    const connector = isLast ? "\u2514\u2500 " : "\u251C\u2500 "
    console.log(formatNodeLine(prefix, connector, node, focusedId))
    counter.count++

    // Children — filter out nodes without testId (artifacts from testIdOnly mode)
    const children = childrenOf(node).filter(c => c.testId)
    if (children.length === 0) return

    const childPrefix = prefix + (isLast ? "   " : "\u2502  ")

    let i = 0
    while (i < children.length) {
        if (counter.count >= counter.max) {
            const remaining = children.length - i
            console.log(`${childPrefix}\u2514\u2500 (... +${remaining} more elements)`)
            break
        }

        // Check for run of same-type siblings (collapse if > 5)
        let runEnd = i + 1
        while (runEnd < children.length && children[runEnd].type === children[i].type && !children[runEnd].testId?.startsWith("debug-")) {
            runEnd++
        }
        const runLength = runEnd - i

        if (runLength > 5) {
            // Print first 3, then collapse
            for (let j = i; j < i + 3 && counter.count < counter.max; j++) {
                printTree(children[j], childPrefix, false, focusedId, counter)
            }
            const collapsed = runLength - 3
            const isLastGroup = runEnd >= children.length
            const cc = isLastGroup ? "\u2514\u2500" : "\u251C\u2500"
            console.log(`${childPrefix}${cc} (+${collapsed} more ${children[i].type})`)
            i = runEnd
        } else {
            const isLastChild = (i === children.length - 1)
            printTree(children[i], childPrefix, isLastChild, focusedId, counter)
            i++
        }
    }
}

// describeElement

/**
 * Print detailed inspection of a single element.
 * Shows layout, visibility, readability, scroll state, interactivity, and children.
 */
export function describeElement(testId: string): void {
    console.log(`=== ${testId} ===`)

    if (!elementExists(testId)) {
        const ids = magerie.getRegisteredTestIds?.() ?? []
        console.log(`Element not found.`)
        if (ids.length > 0) {
            console.log(`Available: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ` (+${ids.length - 20} more)` : ""}`)
        }
        return
    }

    // Get snapshot tree once for reuse
    const tree = magerie.snapshotElementTree({ testIdOnly: true }) as ElementSnapshot | null

    // Layout
    const layout = getComputedLayout(testId)
    const el = getElement(testId)
    const rect = el.getScreenRect()
    const treeNode = tree ? findNode(tree, testId) : null
    const nodeType = treeNode?.type ?? "unknown"

    console.log(`Type: ${nodeType} | Rect: ${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)}`)

    // Visual properties
    const parts: string[] = []
    parts.push(`Opacity: ${layout.opacity}`)
    if (layout.backgroundColor) parts.push(`Background: ${layout.backgroundColor}`)
    if (layout.borderWidth > 0) parts.push(`Border: ${layout.borderWidth}px`)
    if (layout.borderRadius > 0) parts.push(`Radius: ${layout.borderRadius}`)
    console.log(parts.join(" | "))

    // Visibility
    const vis = getVisibility(testId)
    const visParts: string[] = [`Visible: ${vis.visible ? "yes" : "no"}`]
    if (!vis.visible) visParts.push(`Reasons: ${vis.reasons.join(", ")}`)
    if (vis.isOccluded) visParts.push(`Occluded by: ${vis.occludedBy}`)

    // Interactivity via hit test (interactive if hit returns self or a descendant)
    const cx = Math.round(rect.x + rect.width / 2)
    const cy = Math.round(rect.y + rect.height / 2)
    const hitResult = rect.width > 0 && rect.height > 0 ? magerie.hitTestAt(cx, cy) : null
    let interactive = hitResult === testId
    if (!interactive && hitResult && treeNode) {
        interactive = isDescendant(treeNode, hitResult)
    }
    visParts.push(`Interactive: ${interactive ? "yes" : "no"}`)

    // Focus
    const focusedId = magerie.getFocusedTestId?.()
    visParts.push(`Focus: ${focusedId === testId ? "yes" : "no"}`)
    console.log(visParts.join(" | "))

    // Text readability (for text elements)
    try {
        const text = (el as NativeElement & Partial<TextElement>).getText?.()
        if (text) {
            const read = getTextReadability(testId)
            console.log(`Text: "${text.length > 50 ? text.substring(0, 47) + "..." : text}" | Contrast: ${read.contrastRatio}:1 ${read.meetsAA ? "AA\u2713" : "AA\u2717"}${read.isClipped ? " CLIPPED" : ""}`)
        }
    } catch { /* not a text element */ }

    // Scroll state
    try {
        const ss = getScrollState(testId)
        if (ss.isScrollable.x || ss.isScrollable.y) {
            console.log(`Scroll: ${ss.isScrollable.x ? "x" : ""}${ss.isScrollable.y ? "y" : ""} | Offset: ${Math.round(ss.scrollOffset.x)},${Math.round(ss.scrollOffset.y)} | Content: ${Math.round(ss.contentSize.width)}x${Math.round(ss.contentSize.height)} | Visible items: ${ss.visibleChildTestIds.length}`)
        }
    } catch { /* not scrollable */ }

    // Children summary
    if (tree) {
        const node = findNode(tree, testId)
        const nodeChildren = node ? childrenOf(node).filter(c => c.testId) : []
        if (nodeChildren.length > 0) {
            console.log(`Children (${nodeChildren.length}):`)
            for (const child of nodeChildren.slice(0, 8)) {
                const cLabel = child.testId || "(anon)"
                const cr = child.rect
                const cSize = cr ? `${Math.round(cr.w)}x${Math.round(cr.h)}` : "?x?"
                let cLine = `  ${cLabel} (${child.type} ${cSize})`
                if (child.text) {
                    const t = child.text.length > 25 ? child.text.substring(0, 22) + "..." : child.text
                    cLine += ` "${t}"`
                }
                console.log(cLine)
            }
            if (nodeChildren.length > 8) {
                console.log(`  (+${nodeChildren.length - 8} more)`)
            }
        }
    }
}

// act

/**
 * Perform an interaction and narrate what changed.
 * Captures frame before and after, diffs them, and prints a summary.
 *
 * @returns The FrameDiff for further inspection
 */
export function act(label: string, actionFn: () => void): FrameDiff {
    const focusBefore = magerie.getFocusedTestId?.() ?? null

    const before = captureFrame({ testIdOnly: true })
    actionFn()
    flushAll()
    const after = captureFrame({ testIdOnly: true })

    const diff = diffFrames(before, after)
    const focusAfter = magerie.getFocusedTestId?.() ?? null

    console.log(`>>> Action: "${label}"`)

    const hasChanges = diff.added.length > 0 || diff.removed.length > 0 ||
        diff.changed.length > 0 || diff.layoutShifts.length > 0

    if (!hasChanges && focusBefore === focusAfter) {
        console.log("(no visible changes)")
        return diff
    }

    // Added elements
    if (diff.added.length > 0) {
        const items = diff.added.slice(0, 10).map(e => {
            const label = e.testId || "(anon)"
            return `${label} (${e.type})`
        })
        let line = `${diff.added.length} added: ${items.join(", ")}`
        if (diff.added.length > 10) line += ` (+${diff.added.length - 10} more)`
        console.log(line)
    }

    // Removed elements
    if (diff.removed.length > 0) {
        const items = diff.removed.slice(0, 10).map(e => {
            const label = e.testId || "(anon)"
            return `${label} (${e.type})`
        })
        let line = `${diff.removed.length} removed: ${items.join(", ")}`
        if (diff.removed.length > 10) line += ` (+${diff.removed.length - 10} more)`
        console.log(line)
    }

    // Changed properties
    if (diff.changed.length > 0) {
        console.log(`${diff.changed.length} changed:`)
        for (const change of diff.changed.slice(0, 10)) {
            const label = change.testId || "(anon)"
            console.log(`  ${label} ${change.property} ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`)
        }
        if (diff.changed.length > 10) {
            console.log(`  (+${diff.changed.length - 10} more)`)
        }
    }

    // Layout shifts (only significant ones > 2px)
    const significantShifts = diff.layoutShifts.filter(s =>
        Math.abs(s.dx) > 2 || Math.abs(s.dy) > 2 || Math.abs(s.dw) > 2 || Math.abs(s.dh) > 2
    )
    if (significantShifts.length > 0) {
        console.log(`${significantShifts.length} moved:`)
        for (const shift of significantShifts.slice(0, 5)) {
            const label = shift.testId || "(anon)"
            const parts: string[] = []
            if (Math.abs(shift.dx) > 2 || Math.abs(shift.dy) > 2) {
                parts.push(`position ${shift.dx > 0 ? "+" : ""}${Math.round(shift.dx)},${shift.dy > 0 ? "+" : ""}${Math.round(shift.dy)}`)
            }
            if (Math.abs(shift.dw) > 2 || Math.abs(shift.dh) > 2) {
                parts.push(`size ${shift.dw > 0 ? "+" : ""}${Math.round(shift.dw)},${shift.dh > 0 ? "+" : ""}${Math.round(shift.dh)}`)
            }
            console.log(`  ${label}: ${parts.join(", ")}`)
        }
    }

    // Focus change
    if (focusBefore !== focusAfter) {
        console.log(`Focus: ${focusBefore ?? "(none)"} -> ${focusAfter ?? "(none)"}`)
    }

    return diff
}

// screenshot

/**
 * Capture a screenshot and print the file path.
 * The AI agent can then use the Read tool to view the image.
 *
 * @returns The full file path of the screenshot
 */
export function screenshot(label?: string): string {
    magerie.forceRender()

    const timestamp = Date.now()
    const safeName = label
        ? label.replace(/[^a-zA-Z0-9_-]/g, "-").substring(0, 40)
        : "capture"
    const filename = `explore-${timestamp}-${safeName}.png`
    // Relative to the repo root, wherever the binary runs (build/ on the Mac,
    // build\Release\ on Windows, #532). The folder is made first: the native
    // capture does not create it, and a fresh clone has none.
    const path = `build/explore-screenshots/${filename}`
    magerie.fs.mkdir(repoPath("build/explore-screenshots"), true)

    // captureScreenshot says only whether the PNG was written.
    if (magerie.captureScreenshot(repoPath(path))) {
        console.log(`Screenshot: ${path}`)
    } else {
        console.log(`Screenshot not written: ${path}`)
    }

    return path
}

// listInteractive

/**
 * List all elements that receive pointer events (interactive elements).
 * Uses hit testing at each element's center to determine interactivity.
 */
export function listInteractive(rootTestId?: string): void {
    const tree = magerie.snapshotElementTree({ testIdOnly: true }) as ElementSnapshot
    if (!tree) {
        console.log("=== Interactive Elements ===")
        console.log("(no element tree available)")
        return
    }

    let root = tree
    if (rootTestId) {
        const found = findNode(tree, rootTestId)
        if (!found) {
            console.log(`=== Interactive Elements ===`)
            console.log(`Element "${rootTestId}" not found.`)
            return
        }
        root = found
    }

    // Collect all testID nodes
    const nodes: ElementSnapshot[] = []
    collectNodes(root, nodes)

    // Hit test each node's center
    const interactive: Array<{ testId: string; type: string; text: string | null; w: number; h: number }> = []
    for (const node of nodes) {
        const r = node.rect
        if (!node.testId || !r || r.w <= 0 || r.h <= 0) continue
        // Skip debug elements
        if (node.testId.startsWith("debug-")) continue

        const cx = Math.round(r.x + r.w / 2)
        const cy = Math.round(r.y + r.h / 2)
        const hit = magerie.hitTestAt(cx, cy)

        // Interactive if hit test returns this element or one of its descendants
        if (hit && (hit === node.testId || isDescendant(node, hit))) {
            interactive.push({
                testId: node.testId,
                type: node.type,
                text: node.text,
                w: Math.round(r.w),
                h: Math.round(r.h),
            })
        }
    }

    console.log("=== Interactive Elements ===")
    if (interactive.length === 0) {
        console.log("(none found)")
    } else {
        for (const el of interactive) {
            let line = `${el.testId} (${el.type} ${el.w}x${el.h})`
            if (el.text) {
                const t = el.text.length > 30 ? el.text.substring(0, 27) + "..." : el.text
                line += ` "${t}"`
            }
            console.log(`  ${line}`)
        }
        console.log(`${interactive.length} interactive elements`)
    }
}

/** Collect all nodes from a tree into a flat array. */
function collectNodes(node: ElementSnapshot, out: ElementSnapshot[]): void {
    if (node.testId) out.push(node)
    for (const child of childrenOf(node)) {
        collectNodes(child, out)
    }
}

/** Check if targetTestId is a descendant of parent node. */
function isDescendant(parent: ElementSnapshot, targetTestId: string): boolean {
    for (const child of childrenOf(parent)) {
        if (child.testId === targetTestId) return true
        if (isDescendant(child, targetTestId)) return true
    }
    return false
}
