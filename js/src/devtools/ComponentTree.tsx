// Component tree — collapsible tree view of React components

import React from "react"
import { View, Text, Pressable, ScrollView } from "../components"
import { useColors } from "../theme"
import type { TreeNode } from "./types"
import { FiberTag } from "./types"

interface ComponentTreeProps {
    nodes: TreeNode[]
    selectedId: number | null
    hoveredId: number | null
    expandedIds: Set<number>
    onSelect: (id: number) => void
    onHover: (id: number | null) => void
    onToggle: (id: number) => void
}

const INDENT_PX = 14
const ROW_HEIGHT = 22

/** Get color for a component name based on its type */
function getNameColor(fiberTag: number): string {
    switch (fiberTag) {
        case FiberTag.HostComponent: return "#61dafb"    // cyan — native elements
        case FiberTag.HostText: return "#abb2bf"          // gray — text nodes
        case FiberTag.FunctionComponent: return "#e5c07b" // yellow — function components
        case FiberTag.ClassComponent: return "#e5c07b"
        case FiberTag.MemoComponent:
        case FiberTag.SimpleMemoComponent: return "#e5c07b"
        case FiberTag.ForwardRef: return "#e5c07b"
        case FiberTag.ContextProvider: return "#c678dd"   // purple — context
        case FiberTag.ContextConsumer: return "#c678dd"
        case FiberTag.Fragment: return "#abb2bf"          // gray — structural
        case FiberTag.SuspenseComponent: return "#c678dd"
        default: return "#e5c07b"
    }
}

/** Props for TreeItem — callbacks accept id so they can be stable references */
interface TreeItemProps {
    node: TreeNode
    isSelected: boolean
    isHovered: boolean
    isExpanded: boolean
    onSelect: (id: number) => void
    onHover: (id: number | null) => void
    onToggle: (id: number) => void
}

function TreeItemInner({
    node,
    isSelected,
    isHovered,
    isExpanded,
    onSelect,
    onHover,
    onToggle,
}: TreeItemProps) {
    const colors = useColors()
    const indent = node.depth * INDENT_PX

    const bgColor = isSelected
        ? colors.surfaceActive
        : isHovered
            ? colors.surfaceHover
            : "transparent"

    const arrow = node.hasChildren ? (isExpanded ? "\u25BC" : "\u25B6") : " "
    const nameColor = getNameColor(node.fiberTag)

    // Truncate text content for display
    const textPreview = node.textContent
        ? node.textContent.length > 30 ? node.textContent.slice(0, 30) + "..." : node.textContent
        : null

    return (
        <Pressable
            onPress={() => onSelect(node.id)}
            onPointerEnter={() => onHover(node.id)}
            onPointerLeave={() => onHover(null)}
        >
            <View style={{
                flexDirection: "row",
                alignItems: "center",
                height: ROW_HEIGHT,
                paddingLeft: indent + 4,
                paddingRight: 4,
                backgroundColor: bgColor,
            }}>
                {/* Expand/collapse arrow */}
                <View
                    onPointerDown={(e) => {
                        if (node.hasChildren) {
                            e.stopPropagation()
                            onToggle(node.id)
                        }
                    }}
                    style={{ width: 14, alignItems: "center" }}
                >
                    <Text style={{
                        color: colors.textMuted,
                        fontSize: 8,
                    }}>
                        {arrow}
                    </Text>
                </View>

                {/* Component name */}
                <Text style={{
                    color: nameColor,
                    fontSize: 12,
                    fontFamily: "monospace",
                    marginLeft: 2,
                }}>
                    {node.name}
                </Text>

                {/* Key annotation */}
                {node.key && (
                    <Text style={{ color: colors.textMuted, fontSize: 10, marginLeft: 4 }}>
                        key="{node.key}"
                    </Text>
                )}

                {/* testID annotation */}
                {node.testID && (
                    <Text style={{ color: "#56b6c2", fontSize: 10, marginLeft: 4 }}>
                        #{node.testID}
                    </Text>
                )}

                {/* Text content preview */}
                {textPreview && (
                    <Text style={{ color: "#98c379", fontSize: 10, marginLeft: 4 }}>
                        "{textPreview}"
                    </Text>
                )}
            </View>
        </Pressable>
    )
}

/** Memoized TreeItem — only re-renders when its visible state changes */
const TreeItem = React.memo(TreeItemInner, (prev, next) => {
    return prev.isSelected === next.isSelected &&
        prev.isHovered === next.isHovered &&
        prev.isExpanded === next.isExpanded &&
        prev.node.id === next.node.id &&
        prev.node.name === next.node.name &&
        prev.node.depth === next.node.depth &&
        prev.node.hasChildren === next.node.hasChildren &&
        prev.node.key === next.node.key &&
        prev.node.testID === next.node.testID &&
        prev.onSelect === next.onSelect &&
        prev.onHover === next.onHover &&
        prev.onToggle === next.onToggle
})

export function ComponentTree({
    nodes,
    selectedId,
    hoveredId,
    expandedIds,
    onSelect,
    onHover,
    onToggle,
}: ComponentTreeProps) {
    const colors = useColors()

    if (nodes.length === 0) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>No components found</Text>
            </View>
        )
    }

    return (
        <ScrollView style={{ flex: 1 }}>
            <View>
                {nodes.map(node => (
                    <TreeItem
                        key={node.id}
                        node={node}
                        isSelected={selectedId === node.id}
                        isHovered={hoveredId === node.id}
                        isExpanded={expandedIds.has(node.id)}
                        onSelect={onSelect}
                        onHover={onHover}
                        onToggle={onToggle}
                    />
                ))}
            </View>
        </ScrollView>
    )
}
