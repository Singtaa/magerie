// ReorderableList Example - Demonstrates drag-to-reorder lists

import React, { useState } from "react"
import { createApp, View, Text, ReorderableList, ScrollableReorderableList } from "magerie-react"
import type { ReorderableRenderItemInfo } from "magerie-react"

// Data

interface Layer {
    id: string
    name: string
    color: string
}

const INITIAL_LAYERS: Layer[] = [
    { id: "bg", name: "Background", color: "#4a9eff" },
    { id: "shapes", name: "Shapes", color: "#f4a261" },
    { id: "text", name: "Text Layer", color: "#e76f51" },
    { id: "effects", name: "Effects", color: "#2a9d8f" },
    { id: "overlay", name: "Overlay", color: "#e9c46a" },
]

const INITIAL_LONG_LIST: Layer[] = Array.from({ length: 20 }, (_, i) => ({
    id: `layer-${i}`,
    name: `Layer ${i}`,
    color: `hsl(${(i * 18) % 360}, 60%, 55%)`,
}))

const ITEM_HEIGHT = 36

// Item renderer

function renderLayerItem({ item, isDragging, dragHandleProps }: ReorderableRenderItemInfo<Layer>) {
    return (
        <View
            style={{
                height: ITEM_HEIGHT - 2,
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 8,
                backgroundColor: isDragging ? "#3a3a5c" : "#2a2a3e",
                borderRadius: 4,
                marginVertical: 1,
            }}
        >
            {dragHandleProps && (
                <View
                    {...dragHandleProps}
                    style={{
                        width: 20,
                        height: ITEM_HEIGHT,
                        justifyContent: "center",
                        alignItems: "center",
                        marginRight: 4,
                        cursor: "grab",
                    }}
                >
                    <Text style={{ color: "#666", fontSize: 12 }}>{"\u2261"}</Text>
                </View>
            )}
            <View
                style={{
                    width: 12,
                    height: 12,
                    borderRadius: 3,
                    backgroundColor: item.color,
                    marginRight: 8,
                }}
            />
            <Text style={{ color: "#e0e0f0", fontSize: 13, flex: 1 }}>
                {item.name}
            </Text>
        </View>
    )
}

// Main App

function ReorderableListExample() {
    const [layers, setLayers] = useState(INITIAL_LAYERS)
    const [longList, setLongList] = useState(INITIAL_LONG_LIST)
    const [handleList, setHandleList] = useState(INITIAL_LAYERS)

    function reorder<T>(list: T[], from: number, to: number): T[] {
        const next = [...list]
        const [moved] = next.splice(from, 1)
        next.splice(to, 0, moved)
        return next
    }

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 40, flexDirection: "row", gap: 40 }}>
            {/* Basic ReorderableList */}
            <View style={{ width: 240 }}>
                <Text style={{ color: "#fff", fontSize: 16, fontWeight: "bold", marginBottom: 12 }}>
                    Basic List
                </Text>
                <Text style={{ color: "#888", fontSize: 11, marginBottom: 8 }}>
                    Drag any item to reorder
                </Text>
                <ReorderableList
                    data={layers}
                    itemHeight={ITEM_HEIGHT}
                    renderItem={renderLayerItem}
                    keyExtractor={(item) => item.id}
                    onReorder={(from, to) => setLayers(reorder(layers, from, to))}
                    testID="basic-list"
                />
            </View>

            {/* With Drag Handles */}
            <View style={{ width: 240 }}>
                <Text style={{ color: "#fff", fontSize: 16, fontWeight: "bold", marginBottom: 12 }}>
                    Drag Handles
                </Text>
                <Text style={{ color: "#888", fontSize: 11, marginBottom: 8 }}>
                    Only the handle ({"\u2261"}) starts a drag
                </Text>
                <ReorderableList
                    data={handleList}
                    itemHeight={ITEM_HEIGHT}
                    renderItem={renderLayerItem}
                    keyExtractor={(item) => item.id}
                    onReorder={(from, to) => setHandleList(reorder(handleList, from, to))}
                    dragHandle={true}
                    testID="handle-list"
                />
            </View>

            {/* ScrollableReorderableList */}
            <View style={{ width: 240 }}>
                <Text style={{ color: "#fff", fontSize: 16, fontWeight: "bold", marginBottom: 12 }}>
                    Scrollable (20 items)
                </Text>
                <Text style={{ color: "#888", fontSize: 11, marginBottom: 8 }}>
                    Auto-scrolls at edges during drag
                </Text>
                <ScrollableReorderableList
                    data={longList}
                    itemHeight={ITEM_HEIGHT}
                    viewportHeight={300}
                    renderItem={renderLayerItem}
                    keyExtractor={(item) => item.id}
                    onReorder={(from, to) => setLongList(reorder(longList, from, to))}
                    testID="scroll-list"
                    style={{ backgroundColor: "#1e1e32", borderRadius: 6 }}
                />
            </View>
        </View>
    )
}

createApp(<ReorderableListExample />, { nativeTitlebar: true })
