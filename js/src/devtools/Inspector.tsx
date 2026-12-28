// Inspector — main devtools panel, toggled with F12
// Wraps app content and adds the inspector panel at the bottom.

import React, { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { View, Text, Pressable, TextInput } from "../components"
import type { PointerEvent as MPointerEvent, LayoutEvent } from "../styles"
import { useColors } from "../theme"
import { useScope, useShortcut } from "../keybindings"
import type { TreeNode } from "./types"
import type { FiberNode } from "./types"
import { walkFiberTree, filterTreeNodes, getVisibleNodes, findNearestElement } from "./fiberWalker"
import { ComponentTree } from "./ComponentTree"
import { PropsPanel } from "./PropsPanel"
import { StyleEditor } from "./StyleEditor"
import { HighlightOverlay } from "./HighlightOverlay"
import { getFiberRoot } from "../reconciler"
import type { Element } from "../magerie"

const PANEL_HEIGHT = 280

/** 1px divider line */
function Divider({ color, vertical }: { color: string; vertical?: boolean }) {
    return vertical
        ? <View style={{ width: 1, backgroundColor: color }} />
        : <View style={{ height: 1, backgroundColor: color }} />
}

// Pick Mode — element picker

/** Find the deepest tree node whose native element contains the given screen point */
function findNodeAtPoint(nodes: TreeNode[], x: number, y: number): TreeNode | null {
    let best: TreeNode | null = null
    for (const node of nodes) {
        if (!node.nativeElement) continue
        const el = node.nativeElement as Element
        if (!el.getScreenRect) continue
        const r = el.getScreenRect()
        if (r.width === 0 || r.height === 0) continue
        if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
            if (!best || node.depth >= best.depth) {
                best = node
            }
        }
    }
    return best
}

/** Expand all ancestors of a node so it's visible in the tree */
function expandAncestorsOf(nodes: TreeNode[], targetId: number, existing: Set<number>): Set<number> {
    const expanded = new Set(existing)
    const target = nodes.find(n => n.id === targetId)
    if (!target) return expanded

    const targetIdx = nodes.indexOf(target)
    let parentDepth = target.depth - 1
    for (let i = targetIdx - 1; i >= 0 && parentDepth >= 0; i--) {
        if (nodes[i].depth === parentDepth) {
            expanded.add(nodes[i].id)
            parentDepth--
        }
    }
    return expanded
}

/** Pick overlay — absolute-positioned layer inside the content area */
function PickOverlay({ nodes, onPick, onHoverNode, width, height }: {
    nodes: TreeNode[]
    onPick: (node: TreeNode) => void
    onHoverNode: (node: TreeNode | null) => void
    width: number
    height: number
}) {
    // Use refs for stable event handlers (nodes/callbacks change on refresh)
    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const onPickRef = useRef(onPick)
    onPickRef.current = onPick
    const onHoverNodeRef = useRef(onHoverNode)
    onHoverNodeRef.current = onHoverNode

    const handleMove = useCallback((e: MPointerEvent) => {
        const hit = findNodeAtPoint(nodesRef.current, e.x, e.y)
        onHoverNodeRef.current(hit)
    }, [])

    const handleDown = useCallback((e: MPointerEvent) => {
        e.stopPropagation()
        const hit = findNodeAtPoint(nodesRef.current, e.x, e.y)
        if (hit) onPickRef.current(hit)
    }, [])

    return (
        <View
            style={{
                position: "absolute",
                top: 0,
                left: 0,
                width,
                height,
                pointerEvents: "auto",
            }}
            onPointerMove={handleMove}
            onPointerDown={handleDown}
        />
    )
}
;(PickOverlay as any)._isDevtools = true

// Inspector Panel (bottom layout)

interface InspectorPanelProps {
    pickMode: boolean
    onTogglePick: () => void
    treeNodes: TreeNode[]
    selectedId: number | null
    hoveredId: number | null
    expandedIds: Set<number>
    searchQuery: string
    onSetSelectedId: (id: number) => void
    onSetHoveredId: (id: number | null) => void
    onToggleExpand: (id: number) => void
    onSetSearchQuery: (q: string) => void
    onRefresh: () => void
}

type InspectorTab = "props" | "styles"

function TabButton({ label, active, onPress }: {
    label: string
    active: boolean
    onPress: () => void
}) {
    const colors = useColors()
    return (
        <Pressable onPress={onPress}>
            <View style={{
                paddingHorizontal: 10,
                paddingVertical: 3,
                borderRadius: 3,
                backgroundColor: active ? colors.surfaceActive : "transparent",
                marginRight: 2,
            }}>
                <Text style={{
                    color: active ? colors.text : colors.textMuted,
                    fontSize: 11,
                    fontWeight: active ? "semibold" : "normal",
                }}>
                    {label}
                </Text>
            </View>
        </Pressable>
    )
}

function InspectorPanel({
    pickMode, onTogglePick,
    treeNodes, selectedId, hoveredId, expandedIds, searchQuery,
    onSetSelectedId, onSetHoveredId, onToggleExpand, onSetSearchQuery, onRefresh,
}: InspectorPanelProps) {
    const colors = useColors()
    const [activeTab, setActiveTab] = useState<InspectorTab>("props")

    const filteredNodes = useMemo(
        () => searchQuery.trim() ? filterTreeNodes(treeNodes, searchQuery) : treeNodes,
        [treeNodes, searchQuery]
    )
    const visibleNodes = useMemo(
        () => getVisibleNodes(filteredNodes, expandedIds),
        [filteredNodes, expandedIds]
    )
    const selectedNode = useMemo(
        () => treeNodes.find(n => n.id === selectedId) ?? null,
        [treeNodes, selectedId]
    )

    return (
        <>
            {/* Top border */}
            <Divider color={colors.border} />

            {/* Panel content — full width, fixed height */}
            <View
                style={{
                    height: PANEL_HEIGHT,
                    backgroundColor: colors.background,
                }}
                onPointerDown={(e) => e.stopPropagation()}
            >
                {/* Header bar */}
                <View style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    height: 28,
                    paddingHorizontal: 10,
                    backgroundColor: colors.backgroundSecondary,
                }}>
                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                        <Text style={{
                            color: "#61dafb",
                            fontSize: 12,
                            fontWeight: "bold",
                        }}>
                            React Inspector
                        </Text>
                        <Text style={{
                            color: colors.textMuted,
                            fontSize: 10,
                            marginLeft: 8,
                        }}>
                            {treeNodes.length} nodes
                        </Text>
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                        {/* Pick mode toggle */}
                        <Pressable onPress={onTogglePick}>
                            <View style={{
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                borderRadius: 3,
                                backgroundColor: pickMode ? colors.accent : "transparent",
                                marginRight: 4,
                            }}>
                                <Text style={{
                                    color: pickMode ? colors.textInverse : colors.textSecondary,
                                    fontSize: 12,
                                }}>
                                    Pick
                                </Text>
                            </View>
                        </Pressable>

                        {/* Refresh button */}
                        <Pressable onPress={onRefresh}>
                            <View style={{
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                borderRadius: 3,
                            }}>
                                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                                    Refresh
                                </Text>
                            </View>
                        </Pressable>
                    </View>
                </View>
                <Divider color={colors.border} />

                {/* Main content: tree (left) + search/tabs/panel (right), side by side */}
                <View style={{ flex: 1, flexDirection: "row" }}>
                    {/* Component tree — left section */}
                    <View style={{ flex: 3 }}>
                        <ComponentTree
                            nodes={visibleNodes}
                            selectedId={selectedId}
                            hoveredId={hoveredId}
                            expandedIds={expandedIds}
                            onSelect={onSetSelectedId}
                            onHover={onSetHoveredId}
                            onToggle={onToggleExpand}
                        />
                    </View>

                    <Divider color={colors.border} vertical />

                    {/* Right section — search + tabs + content */}
                    <View style={{ flex: 2 }}>
                        {/* Search bar */}
                        <View style={{ paddingHorizontal: 6, paddingVertical: 4 }}>
                            <TextInput
                                value={searchQuery}
                                onChangeText={onSetSearchQuery}
                                placeholder="Search..."
                                style={{
                                    fontSize: 11,
                                    color: colors.text,
                                    backgroundColor: colors.surface,
                                    borderRadius: 4,
                                    paddingHorizontal: 6,
                                    paddingVertical: 3,
                                    placeholderColor: colors.textMuted,
                                }}
                            />
                        </View>

                        {/* Tab bar */}
                        <View style={{
                            flexDirection: "row",
                            alignItems: "center",
                            paddingHorizontal: 6,
                            paddingBottom: 2,
                        }}>
                            <TabButton
                                label="Props"
                                active={activeTab === "props"}
                                onPress={() => setActiveTab("props")}
                            />
                            <TabButton
                                label="Styles"
                                active={activeTab === "styles"}
                                onPress={() => setActiveTab("styles")}
                            />
                        </View>
                        <Divider color={colors.borderSubtle} />

                        {/* Tab content */}
                        {activeTab === "props"
                            ? <PropsPanel node={selectedNode} />
                            : <StyleEditor node={selectedNode} />
                        }
                    </View>
                </View>
            </View>
        </>
    )
}

;(InspectorPanel as any)._isDevtools = true

// Inspector Wrapper

/**
 * In-app React component tree inspector.
 * Wraps children — when open, the inspector takes 280px at the bottom
 * and app content fills the remaining space. Toggle with F12.
 */
export function Inspector({ children }: { children?: React.ReactNode }) {
    const [isOpen, setIsOpen] = useState(false)
    const [pickMode, setPickMode] = useState(false)
    const [treeNodes, setTreeNodes] = useState<TreeNode[]>([])
    const [selectedId, setSelectedId] = useState<number | null>(null)
    const [hoveredId, setHoveredId] = useState<number | null>(null)
    const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())
    const [searchQuery, setSearchQuery] = useState("")
    const [pickHoverNode, setPickHoverNode] = useState<TreeNode | null>(null)
    const [contentSize, setContentSize] = useState<{ width: number; height: number } | null>(null)
    const initializedRef = useRef(false)
    const treeNodesRef = useRef(treeNodes)
    treeNodesRef.current = treeNodes

    useShortcut("F12", () => {
        setIsOpen(prev => {
            if (prev) setPickMode(false)
            return !prev
        })
    }, { suppressInTextInput: false, scope: "app" })

    // Only register while pickMode is active. Otherwise the shortcut would
    // fire a no-op callback for every Escape and silently consume the
    // event from the dispatcher's perspective, blocking lower-priority
    // Escape handlers (e.g. ChatBox dismiss).
    useScope("overlay:inspector", pickMode)
    useShortcut("Escape", () => {
        setPickMode(false)
    }, { suppressInTextInput: false, enabled: pickMode, scope: "overlay:inspector" })

    const refreshTree = useCallback(() => {
        const root = getFiberRoot() as FiberNode | null
        if (!root) return

        const nodes = walkFiberTree(root)
        setTreeNodes(nodes)

        if (!initializedRef.current && nodes.length > 0) {
            initializedRef.current = true
            const autoExpand = new Set<number>()
            for (const n of nodes) {
                if (n.depth < 3 && n.hasChildren) autoExpand.add(n.id)
            }
            setExpandedIds(autoExpand)
        }
    }, [])

    // Refresh once on open (no auto-refresh timer — use Refresh button)
    useEffect(() => {
        if (!isOpen) return
        refreshTree()
    }, [isOpen, refreshTree])

    // Stable callbacks using refs
    const handleToggleExpand = useCallback((id: number) => {
        setExpandedIds(prev => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }, [])

    const handlePick = useCallback((node: TreeNode) => {
        setSelectedId(node.id)
        setExpandedIds(prev => expandAncestorsOf(treeNodesRef.current, node.id, prev))
        setPickMode(false)
        setPickHoverNode(null)
    }, [])

    const handlePickHover = useCallback((node: TreeNode | null) => {
        setPickHoverNode(node)
    }, [])

    const handleTogglePick = useCallback(() => {
        setPickMode(prev => {
            if (!prev) setPickHoverNode(null)
            return !prev
        })
    }, [])

    const handleContentLayout = useCallback((e: LayoutEvent) => {
        setContentSize({ width: e.width, height: e.height })
    }, [])

    // Memoize highlight element lookup
    const highlightElement = useMemo(
        () => hoveredId != null ? findNearestElement(treeNodes, hoveredId) : null,
        [treeNodes, hoveredId]
    )

    if (!isOpen) {
        return <>{children}</>
    }

    const pickHoverElement = pickHoverNode?.nativeElement ?? null
    const pickHoverLabel = pickHoverNode?.name ?? null

    return (
        <View style={{ flex: 1 }}>
            {/* App content — fills remaining space above the panel */}
            <View style={{ flex: 1 }} onLayout={handleContentLayout}>
                {children}
                {pickMode && contentSize && (
                    <PickOverlay
                        nodes={treeNodes}
                        onPick={handlePick}
                        onHoverNode={handlePickHover}
                        width={contentSize.width}
                        height={contentSize.height}
                    />
                )}
            </View>
            {/* Inspector panel at the bottom */}
            <InspectorPanel
                pickMode={pickMode}
                onTogglePick={handleTogglePick}
                treeNodes={treeNodes}
                selectedId={selectedId}
                hoveredId={hoveredId}
                expandedIds={expandedIds}
                searchQuery={searchQuery}
                onSetSelectedId={setSelectedId}
                onSetHoveredId={setHoveredId}
                onToggleExpand={handleToggleExpand}
                onSetSearchQuery={setSearchQuery}
                onRefresh={refreshTree}
            />
            {/* Highlight overlay — rendered LAST so it's on top of everything */}
            {pickMode
                ? <HighlightOverlay element={pickHoverElement} label={pickHoverLabel} />
                : <HighlightOverlay element={highlightElement} />
            }
        </View>
    )
}

// NOTE: Inspector must NOT be marked _isDevtools because it wraps the app
// content as {children}. Marking it would skip the entire app from the
// fiber tree walk. Only internal-only components (InspectorPanel, PickOverlay)
// should be marked.
