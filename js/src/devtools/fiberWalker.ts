// Fiber tree walker — converts React fiber tree into a flat display tree

import type { FiberNode, TreeNode, HookInfo } from "./types"
import { FiberTag } from "./types"

/** Map host element type strings to friendly names */
const HOST_TYPE_NAMES: Record<string, string> = {
    "magerie-box": "View",
    "magerie-label": "Text",
    "magerie-text-input": "TextInput",
    "magerie-path": "Path",
    "magerie-image": "Image",
    "magerie-icon": "Icon",
}

/** Get display name for a fiber */
function getFiberName(fiber: FiberNode): string {
    const { tag, type } = fiber

    if (tag === FiberTag.HostComponent) {
        return HOST_TYPE_NAMES[type as string] ?? (type as string)
    }
    if (tag === FiberTag.HostText) {
        return "#text"
    }
    if (tag === FiberTag.HostRoot) {
        return "Root"
    }
    if (tag === FiberTag.Fragment) {
        return "Fragment"
    }
    if (tag === FiberTag.ContextProvider) {
        const ctx = (type as any)?._context
        return ctx?.displayName ? `${ctx.displayName}.Provider` : "Context.Provider"
    }
    if (tag === FiberTag.ContextConsumer) {
        const ctx = (type as any)?._context ?? type
        const name = (ctx as any)?.displayName
        return name ? `${name}.Consumer` : "Context.Consumer"
    }
    if (tag === FiberTag.ForwardRef) {
        const render = (type as any)?.render
        return render?.displayName ?? render?.name ?? "ForwardRef"
    }
    if (tag === FiberTag.MemoComponent || tag === FiberTag.SimpleMemoComponent) {
        const inner = (type as any)?.type ?? type
        return (inner as any)?.displayName ?? (inner as any)?.name ?? "Memo"
    }
    if (tag === FiberTag.SuspenseComponent) return "Suspense"
    if (tag === FiberTag.Mode) return "StrictMode"
    if (tag === FiberTag.Profiler) return "Profiler"

    if (tag === FiberTag.FunctionComponent || tag === FiberTag.ClassComponent || tag === FiberTag.IndeterminateComponent) {
        return (type as any)?.displayName ?? (type as any)?.name ?? "Anonymous"
    }

    return `<${tag}>`
}

/** Decode hooks from memoizedState linked list */
function decodeHooks(fiber: FiberNode): HookInfo[] {
    if (fiber.tag !== FiberTag.FunctionComponent &&
        fiber.tag !== FiberTag.SimpleMemoComponent &&
        fiber.tag !== FiberTag.ForwardRef) {
        return []
    }

    const hooks: HookInfo[] = []
    let node = fiber.memoizedState as any
    let index = 0

    while (node != null) {
        let type: HookInfo["type"] = "unknown"
        let value: unknown = node.memoizedState

        if (node.queue != null) {
            // useState or useReducer
            type = "state"
            value = node.memoizedState
        } else if (node.memoizedState != null && typeof node.memoizedState === "object") {
            const s = node.memoizedState
            if ("current" in s && Object.keys(s).length === 1) {
                type = "ref"
                value = s.current
            } else if (Array.isArray(s) && s.length === 2 && Array.isArray(s[1])) {
                type = typeof s[0] === "function" ? "callback" : "memo"
                value = s[0]
            } else if ("create" in s || "destroy" in s || "tag" in s) {
                type = (s.tag & 4) ? "layoutEffect" : "effect"
                value = s.deps
            }
        }

        hooks.push({ type, value, index })
        node = node.next
        index++
    }

    return hooks
}

/** Check if a fiber is a devtools-internal component (should be skipped) */
function isDevtoolsFiber(fiber: FiberNode): boolean {
    return (fiber.type as any)?._isDevtools === true
}

/** Walk the fiber tree and produce a flat TreeNode list */
export function walkFiberTree(rootFiber: FiberNode): TreeNode[] {
    const nodes: TreeNode[] = []
    let nextId = 0

    function walk(fiber: FiberNode, depth: number): void {
        // Skip devtools components and their entire subtree
        if (isDevtoolsFiber(fiber)) return

        const tag = fiber.tag
        // Skip internal structural fibers (HostRoot, Mode) but keep their children
        const isStructural = tag === FiberTag.HostRoot || tag === FiberTag.Mode

        if (!isStructural) {
            nodes.push({
                id: nextId++,
                name: getFiberName(fiber),
                depth,
                hasChildren: false, // computed in post-pass
                key: fiber.key,
                testID: tag === FiberTag.HostComponent ? (fiber.memoizedProps?.testID as string ?? null) : null,
                textContent: tag === FiberTag.HostText ? (fiber.memoizedProps as unknown as string ?? null) : null,
                props: fiber.memoizedProps,
                hooks: decodeHooks(fiber),
                nativeElement: tag === FiberTag.HostComponent ? fiber.stateNode : null,
                fiberTag: tag,
                source: fiber._debugSource ?? null,
            })
        }

        // Recurse into children
        let child = fiber.child
        while (child) {
            walk(child, isStructural ? depth : depth + 1)
            child = child.sibling
        }
    }

    walk(rootFiber, 0)

    // Post-pass: compute hasChildren by checking if next node has greater depth
    for (let i = 0; i < nodes.length; i++) {
        nodes[i].hasChildren = i + 1 < nodes.length && nodes[i + 1].depth > nodes[i].depth
    }

    return nodes
}

/** Find the nearest native element for a node — its own or first descendant's */
export function findNearestElement(nodes: TreeNode[], nodeId: number): unknown | null {
    const idx = nodes.findIndex(n => n.id === nodeId)
    if (idx === -1) return null

    const node = nodes[idx]
    // If the node itself has a native element, use it
    if (node.nativeElement) return node.nativeElement

    // Walk descendants (subsequent nodes with greater depth) to find the first with a native element
    const baseDepth = node.depth
    for (let i = idx + 1; i < nodes.length; i++) {
        if (nodes[i].depth <= baseDepth) break // left the subtree
        if (nodes[i].nativeElement) return nodes[i].nativeElement
    }
    return null
}

/** Filter nodes by search query, preserving ancestors of matches */
export function filterTreeNodes(nodes: TreeNode[], query: string): TreeNode[] {
    if (!query.trim()) return nodes

    const lowerQuery = query.toLowerCase()
    const matchingIds = new Set<number>()
    const ancestorIds = new Set<number>()
    const parentStack: number[] = []

    for (const node of nodes) {
        while (parentStack.length > node.depth) parentStack.pop()

        const matches =
            node.name.toLowerCase().includes(lowerQuery) ||
            (node.testID?.toLowerCase().includes(lowerQuery) ?? false) ||
            (node.textContent?.toLowerCase().includes(lowerQuery) ?? false)

        if (matches) {
            matchingIds.add(node.id)
            for (const pid of parentStack) ancestorIds.add(pid)
        }

        parentStack.push(node.id)
    }

    return nodes.filter(n => matchingIds.has(n.id) || ancestorIds.has(n.id))
}

/** Collapse tree: skip children of non-expanded nodes */
export function getVisibleNodes(nodes: TreeNode[], expandedIds: Set<number>): TreeNode[] {
    const visible: TreeNode[] = []
    let skipDepth = Infinity

    for (const node of nodes) {
        if (node.depth > skipDepth) continue
        skipDepth = Infinity

        visible.push(node)

        if (node.hasChildren && !expandedIds.has(node.id)) {
            skipDepth = node.depth
        }
    }

    return visible
}
