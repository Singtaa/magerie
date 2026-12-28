// ScrollView demonstration

import React, { useState } from "react"
import { createApp, View, Text, ScrollView, StyleSheet } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 20,
        gap: 20,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },
    subtitle: {
        fontSize: 14,
        color: "#888888",
        marginBottom: 10,
    },
    scrollContainer: {
        height: 300,
        backgroundColor: "#16213e",
        borderRadius: 8,
        borderWidth: 1,
        borderColor: "#0f3460",
    },
    listItem: {
        padding: 16,
        borderColor: "#0f3460",
        backgroundColor: "#16213e",
    },
    listItemHover: {
        backgroundColor: "#1a3a5c",
    },
    itemText: {
        fontSize: 14,
        color: "#e0e0e0",
    },
    itemIndex: {
        fontSize: 12,
        color: "#666666",
    },
    scrollInfo: {
        fontSize: 12,
        color: "#888888",
        marginTop: 8,
    },
    row: {
        flexDirection: "row",
        gap: 20,
    },
    column: {
        flex: 1,
    },
    horizontalScrollContainer: {
        width: 350,
        height: 100,
        backgroundColor: "#16213e",
        borderRadius: 8,
        borderWidth: 1,
        borderColor: "#0f3460",
    },
    horizontalContent: {
        flexDirection: "row",
        gap: 10,
        padding: 10,
    },
    card: {
        width: 120,
        height: 80,
        backgroundColor: "#e94560",
        borderRadius: 8,
        justifyContent: "center",
        alignItems: "center",
    },
    cardText: {
        fontSize: 14,
        fontWeight: "bold",
        color: "#ffffff",
    },
})

function ListItem({ index }: { index: number }) {
    const [hovered, setHovered] = useState(false)

    return (
        <View
            style={[styles.listItem, hovered && styles.listItemHover]}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
        >
            <Text style={styles.itemText}>List Item {index + 1}</Text>
            <Text style={styles.itemIndex}>Index: {index}</Text>
        </View>
    )
}

// Estimated dimensions for content size calculation
// padding: 16*2 = 32, borderBottom: 1, text lines: ~32 (14px + 12px + line spacing)
const LIST_ITEM_HEIGHT = 65
const CARD_WIDTH = 120
const CARD_GAP = 10
const CARD_PADDING = 10

function App() {
    const [scrollY, setScrollY] = useState(0)
    const [scrollX, setScrollX] = useState(0)

    // Generate items for the list
    const items = Array.from({ length: 50 }, (_, i) => i)
    const cards = Array.from({ length: 20 }, (_, i) => i)

    // Calculate total content sizes (ScrollView measures viewport and calculates max scroll)
    const totalContentHeight = items.length * LIST_ITEM_HEIGHT
    const totalHorizontalContent = cards.length * (CARD_WIDTH + CARD_GAP) - CARD_GAP + CARD_PADDING * 2

    return (
        <View style={styles.container}>
            <Text style={styles.title}>ScrollView Demo</Text>

            <View style={styles.row}>
                {/* Vertical ScrollView */}
                <View style={styles.column}>
                    <Text style={styles.subtitle}>Vertical Scroll (50 items)</Text>
                    <ScrollView
                        style={styles.scrollContainer}
                        contentSize={{ width: 0, height: totalContentHeight }}
                        onScroll={(e) => setScrollY(Math.round(e.y))}
                    >
                        {items.map((i) => (
                            <ListItem key={i} index={i} />
                        ))}
                    </ScrollView>
                    <Text style={styles.scrollInfo}>Scroll Y: {scrollY}px</Text>
                </View>

                {/* Horizontal ScrollView */}
                <View style={styles.column}>
                    <Text style={styles.subtitle}>Horizontal Scroll (20 cards)</Text>
                    <ScrollView
                        style={styles.horizontalScrollContainer}
                        contentContainerStyle={styles.horizontalContent}
                        horizontal
                        contentSize={{ width: totalHorizontalContent, height: 0 }}
                        onScroll={(e) => setScrollX(Math.round(e.x))}
                    >
                        {cards.map((i) => (
                            <View key={i} style={styles.card}>
                                <Text style={styles.cardText}>Card {i + 1}</Text>
                            </View>
                        ))}
                    </ScrollView>
                    <Text style={styles.scrollInfo}>Scroll X: {scrollX}px</Text>
                </View>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
