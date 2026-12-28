// Style editor — live computed style viewer + inline editor
//
// Shows computed style values for the selected native element, grouped by
// category. Values are editable: click to enter edit mode, Enter to apply,
// Escape to cancel. Changes go directly to the native element (bypass React).

import React, { useState, useCallback, useRef, useMemo, useEffect } from "react"
import { View, Text, TextInput, Pressable, ScrollView } from "../components"
import { useColors } from "../theme"
import type { TreeNode } from "./types"
import { FiberTag } from "./types"
import type { Element } from "../magerie"
import type { ComputedStyle, HostType, StylePropertyDef } from "./styleProperties"
import {
    getHostType,
    readComputedStyles,
    writeStyleValue,
    colorToString,
} from "./styleProperties"

// Color swatch — small colored square next to color values

function ColorSwatch({ color }: { color: string }) {
    if (color === "transparent" || color === "rgba(0, 0, 0, 0.00)") {
        // Checkerboard pattern for transparent
        return (
            <View style={{
                width: 12,
                height: 12,
                borderRadius: 2,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.2)",
                marginLeft: 4,
                backgroundColor: "#333",
                overflow: "hidden",
            }}>
                <View style={{
                    position: "absolute",
                    top: 0, left: 0,
                    width: 6, height: 6,
                    backgroundColor: "#666",
                }} />
                <View style={{
                    position: "absolute",
                    top: 6, left: 6,
                    width: 6, height: 6,
                    backgroundColor: "#666",
                }} />
            </View>
        )
    }

    return (
        <View style={{
            width: 12,
            height: 12,
            borderRadius: 2,
            backgroundColor: color,
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.2)",
            marginLeft: 4,
        }} />
    )
}

// Editable property row

interface PropertyRowProps {
    entry: ComputedStyle
    element: Element
    hostType: HostType
    onValueChange: () => void
}

function PropertyRow({ entry, element, hostType, onValueChange }: PropertyRowProps) {
    const colors = useColors()
    const { def, value, isDefault } = entry
    const [editing, setEditing] = useState(false)
    const [editValue, setEditValue] = useState(value)
    const [hovered, setHovered] = useState(false)

    // Reset edit state when selection changes
    useEffect(() => {
        setEditing(false)
        setEditValue(value)
    }, [value])

    const handleStartEdit = useCallback(() => {
        if (def.type === "enum" && def.options) {
            // Cycle through enum options on click
            const currentIdx = def.options.indexOf(value)
            const nextIdx = (currentIdx + 1) % def.options.length
            const nextValue = def.options[nextIdx]
            const success = writeStyleValue(element, hostType, def.key, nextValue)
            if (success) onValueChange()
        } else {
            setEditValue(value)
            setEditing(true)
        }
    }, [def, value, element, hostType, onValueChange])

    const handleCommit = useCallback(() => {
        setEditing(false)
        if (editValue !== value) {
            const success = writeStyleValue(element, hostType, def.key, editValue)
            if (success) onValueChange()
        }
    }, [editValue, value, element, hostType, def.key, onValueChange])

    const handleCancel = useCallback(() => {
        setEditing(false)
        setEditValue(value)
    }, [value])

    const handleKeyDown = useCallback((e: { key: string }) => {
        if (e.key === "Enter") handleCommit()
        else if (e.key === "Escape") handleCancel()
    }, [handleCommit, handleCancel])

    // Value color based on type
    const valueColor = isDefault
        ? colors.textMuted
        : def.type === "color"
            ? "#98c379"
            : def.type === "number"
                ? "#d19a66"
                : def.type === "enum"
                    ? "#56b6c2"
                    : "#e5c07b"

    const labelColor = isDefault ? colors.textMuted : colors.textSecondary

    return (
        <Pressable
            onPress={handleStartEdit}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
        >
            <View style={{
                flexDirection: "row",
                alignItems: "center",
                height: 20,
                paddingHorizontal: 8,
                backgroundColor: hovered ? colors.surfaceHover : "transparent",
            }}>
                {/* Property name */}
                <Text style={{
                    color: labelColor,
                    fontSize: 11,
                    fontFamily: "monospace",
                    width: 110,
                    flexShrink: 0,
                }}>
                    {def.key}
                </Text>

                {/* Value — editable or display */}
                {editing ? (
                    <TextInput
                        value={editValue}
                        onChangeText={setEditValue}
                        onBlur={handleCommit}
                        onKeyDown={handleKeyDown}
                        selection={{ start: 0, end: editValue.length }}
                        autoFocus
                        style={{
                            flex: 1,
                            fontSize: 11,
                            fontFamily: "monospace",
                            color: "#e5c07b",
                            backgroundColor: colors.surface,
                            borderRadius: 2,
                            paddingHorizontal: 4,
                            paddingVertical: 1,
                            height: 16,
                        }}
                    />
                ) : (
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>
                        <Text style={{
                            color: valueColor,
                            fontSize: 11,
                            fontFamily: "monospace",
                        }}>
                            {value}
                        </Text>
                        {/* Color swatch */}
                        {def.type === "color" && <ColorSwatch color={value} />}
                        {/* Enum cycling hint */}
                        {def.type === "enum" && hovered && (
                            <Text style={{
                                color: colors.textMuted,
                                fontSize: 9,
                                marginLeft: 4,
                            }}>
                                click to cycle
                            </Text>
                        )}
                    </View>
                )}
            </View>
        </Pressable>
    )
}

// Category section header

function CategoryHeader({ name, isFirst }: { name: string; isFirst: boolean }) {
    const colors = useColors()
    return (
        <View style={{
            flexDirection: "row",
            alignItems: "center",
            height: 20,
            paddingHorizontal: 8,
            marginTop: isFirst ? 0 : 4,
        }}>
            <Text style={{
                color: colors.textMuted,
                fontSize: 10,
                fontWeight: "semibold",
                textTransform: "uppercase",
                letterSpacing: 0.5,
            }}>
                {name}
            </Text>
            <View style={{
                flex: 1,
                height: 1,
                backgroundColor: colors.border,
                marginLeft: 6,
            }} />
        </View>
    )
}

// StyleEditor — main component

interface StyleEditorProps {
    node: TreeNode | null
}

function StyleEditorInner({ node }: { node: TreeNode }) {
    const colors = useColors()
    const [revision, setRevision] = useState(0)

    const hostType = getHostType(node.name)
    const element = node.nativeElement as Element | null

    const handleValueChange = useCallback(() => {
        // Bump revision to re-read all computed styles
        setRevision(r => r + 1)
    }, [])

    const computedStyles = useMemo(() => {
        if (!element || !hostType) return []
        return readComputedStyles(element, hostType, node.props)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [element, hostType, node.props, revision])

    // Group by category, preserving definition order
    const categories = useMemo(() => {
        const groups: { name: string; entries: ComputedStyle[] }[] = []
        let currentCategory = ""
        for (const entry of computedStyles) {
            if (entry.def.category !== currentCategory) {
                currentCategory = entry.def.category
                groups.push({ name: currentCategory, entries: [] })
            }
            groups[groups.length - 1].entries.push(entry)
        }
        return groups
    }, [computedStyles])

    if (!hostType || !element) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 16 }}>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    Not a native element
                </Text>
            </View>
        )
    }

    // Show element bounds
    const rect = element.getScreenRect()

    return (
        <View style={{ flex: 1 }}>
            <ScrollView style={{ flex: 1 }}>
                <View style={{ paddingVertical: 4 }}>
                    {/* Element summary */}
                    <View style={{
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 8,
                        paddingBottom: 4,
                    }}>
                        <Text style={{
                            color: "#61dafb",
                            fontSize: 12,
                            fontWeight: "bold",
                            fontFamily: "monospace",
                        }}>
                            {node.name}
                        </Text>
                        <Text style={{
                            color: colors.textMuted,
                            fontSize: 10,
                            marginLeft: 8,
                            fontFamily: "monospace",
                        }}>
                            {Math.round(rect.width)}x{Math.round(rect.height)} @ ({Math.round(rect.x)},{Math.round(rect.y)})
                        </Text>
                    </View>
                    <View style={{
                        height: 1,
                        backgroundColor: colors.borderSubtle,
                        marginHorizontal: 8,
                        marginBottom: 2,
                    }} />

                    {/* Help text */}
                    <Text style={{
                        color: colors.textMuted,
                        fontSize: 9,
                        paddingHorizontal: 8,
                        paddingBottom: 4,
                    }}>
                        Click values to edit. Changes are live but reset on re-render.
                    </Text>

                    {/* Property categories */}
                    {categories.map((cat, catIdx) => (
                        <View key={cat.name}>
                            <CategoryHeader name={cat.name} isFirst={catIdx === 0} />
                            {cat.entries.map(entry => (
                                <PropertyRow
                                    key={entry.def.key}
                                    entry={entry}
                                    element={element}
                                    hostType={hostType}
                                    onValueChange={handleValueChange}
                                />
                            ))}
                        </View>
                    ))}
                </View>
            </ScrollView>
        </View>
    )
}

export function StyleEditor({ node }: StyleEditorProps) {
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

    if (node.fiberTag !== FiberTag.HostComponent) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 16 }}>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                    Select a native element (View, Text, Path, Image)
                </Text>
            </View>
        )
    }

    return <StyleEditorInner node={node} />
}
