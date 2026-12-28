// Props panel — shows props and hooks state for the selected component

import React from "react"
import { View, Text, ScrollView } from "../components"
import { useColors } from "../theme"
import type { TreeNode } from "./types"
import { FiberTag } from "./types"
import { ValueDisplay } from "./ValueDisplay"

interface PropsPanelProps {
    node: TreeNode | null
}

/** Props to exclude from display (noise) */
const HIDDEN_PROPS = new Set(["children", "__source", "__self"])

/** Hook type display labels */
const HOOK_LABELS: Record<string, string> = {
    state: "useState",
    ref: "useRef",
    memo: "useMemo",
    callback: "useCallback",
    effect: "useEffect",
    layoutEffect: "useLayoutEffect",
    reducer: "useReducer",
    unknown: "hook",
}

function PropsPanelInner({ node }: { node: TreeNode }) {
    const colors = useColors()

    const propEntries = node.props
        ? Object.entries(node.props).filter(([key]) => !HIDDEN_PROPS.has(key))
        : []

    const isHostComponent = node.fiberTag === FiberTag.HostComponent
    const isTextNode = node.fiberTag === FiberTag.HostText

    return (
        <View style={{ flex: 1 }}>
            <ScrollView style={{ flex: 1 }}>
                <View style={{ padding: 8 }}>
                    {/* Component info header */}
                    <View style={{
                        flexDirection: "row",
                        alignItems: "center",
                        marginBottom: 8,
                        paddingBottom: 6,
                    }}>
                        <Text style={{
                            color: isHostComponent ? "#61dafb" : "#e5c07b",
                            fontSize: 13,
                            fontWeight: "bold",
                            fontFamily: "monospace",
                        }}>
                            {node.name}
                        </Text>
                        {node.key && (
                            <Text style={{ color: colors.textMuted, fontSize: 11, marginLeft: 6 }}>
                                key="{node.key}"
                            </Text>
                        )}
                    </View>
                    <View style={{ height: 1, backgroundColor: colors.border, marginBottom: 8 }} />

                    {/* Source location */}
                    {node.source && (
                        <Text style={{ color: colors.textMuted, fontSize: 10, marginBottom: 6 }}>
                            {node.source.fileName.split("/").pop()}:{node.source.lineNumber}
                        </Text>
                    )}

                    {/* Text content for text nodes */}
                    {isTextNode && node.textContent && (
                        <View style={{ marginBottom: 8 }}>
                            <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "semibold", marginBottom: 4 }}>
                                Content
                            </Text>
                            <Text style={{ color: "#98c379", fontSize: 11, fontFamily: "monospace" }}>
                                "{node.textContent}"
                            </Text>
                        </View>
                    )}

                    {/* Props section */}
                    {propEntries.length > 0 && (
                        <View style={{ marginBottom: 8 }}>
                            <Text style={{
                                color: colors.textSecondary,
                                fontSize: 11,
                                fontWeight: "semibold",
                                marginBottom: 4,
                            }}>
                                Props
                            </Text>
                            {propEntries.map(([key, value]) => (
                                <View key={key} style={{
                                    flexDirection: "row",
                                    alignItems: "flex-start",
                                    paddingVertical: 2,
                                    paddingLeft: 4,
                                }}>
                                    <Text style={{
                                        color: "#e06c75",
                                        fontSize: 11,
                                        fontFamily: "monospace",
                                        minWidth: 80,
                                        flexShrink: 0,
                                    }}>
                                        {key}
                                    </Text>
                                    <Text style={{ color: colors.textMuted, fontSize: 11, marginHorizontal: 4 }}>
                                        =
                                    </Text>
                                    <ValueDisplay value={value} />
                                </View>
                            ))}
                        </View>
                    )}

                    {/* Hooks section */}
                    {node.hooks.length > 0 && (
                        <View>
                            <Text style={{
                                color: colors.textSecondary,
                                fontSize: 11,
                                fontWeight: "semibold",
                                marginBottom: 4,
                            }}>
                                Hooks
                            </Text>
                            {node.hooks.map((hook) => (
                                <View key={hook.index} style={{
                                    flexDirection: "row",
                                    alignItems: "flex-start",
                                    paddingVertical: 2,
                                    paddingLeft: 4,
                                }}>
                                    <Text style={{
                                        color: "#c678dd",
                                        fontSize: 11,
                                        fontFamily: "monospace",
                                        minWidth: 80,
                                        flexShrink: 0,
                                    }}>
                                        {hook.index + 1}. {HOOK_LABELS[hook.type] ?? hook.type}
                                    </Text>
                                    <Text style={{ color: colors.textMuted, fontSize: 11, marginHorizontal: 4 }}>
                                        =
                                    </Text>
                                    <ValueDisplay value={hook.value} />
                                </View>
                            ))}
                        </View>
                    )}

                    {/* Element info for host components */}
                    {isHostComponent && node.testID && (
                        <View style={{ marginTop: 8 }}>
                            <Text style={{ color: colors.textMuted, fontSize: 10 }}>
                                testID: {node.testID}
                            </Text>
                        </View>
                    )}
                </View>
            </ScrollView>
        </View>
    )
}

export function PropsPanel({ node }: PropsPanelProps) {
    const colors = useColors()

    if (!node) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 16 }}>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    Select a component to inspect
                </Text>
            </View>
        )
    }

    return <PropsPanelInner node={node} />
}
