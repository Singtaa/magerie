// FlatList Demo - Virtualized list component
// Demonstrates rendering large lists with FlatList

import { useState, useCallback } from "react"
import {
    createApp,
    View,
    Text,
    Pressable,
    FlatList,
    StyleSheet,
} from "magerie-react"
import type { ListRenderItemInfo } from "magerie-react"

// Types

interface ListItem {
    id: string
    title: string
    subtitle: string
    color: string
}

// Styles

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        flexDirection: "column",
        padding: 20,
    },
    header: {
        marginBottom: 20,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
        marginBottom: 8,
    },
    subtitle: {
        fontSize: 14,
        color: "#888888",
    },
    statsRow: {
        flexDirection: "row",
        gap: 20,
        marginTop: 12,
        marginBottom: 12,
    },
    stat: {
        flexDirection: "row",
        gap: 8,
    },
    statLabel: {
        fontSize: 12,
        color: "#666666",
    },
    statValue: {
        fontSize: 12,
        color: "#4ecdc4",
        fontWeight: "semibold",
    },
    tabRow: {
        flexDirection: "row",
        gap: 12,
        marginBottom: 16,
    },
    tab: {
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: "#2d2d44",
    },
    tabActive: {
        backgroundColor: "#4ecdc4",
    },
    tabText: {
        fontSize: 12,
        color: "#888888",
    },
    tabTextActive: {
        color: "#1a1a2e",
        fontWeight: "semibold",
    },
    listContainer: {
        flex: 1,
        backgroundColor: "#16213e",
        borderRadius: 12,
    },
    // Vertical list item
    listItem: {
        flexDirection: "row",
        alignItems: "center",
        padding: 12,
        gap: 12,
    },
    itemColor: {
        width: 40,
        height: 40,
        borderRadius: 8,
    },
    itemContent: {
        flex: 1,
        flexDirection: "column",
        gap: 4,
    },
    itemTitle: {
        fontSize: 14,
        fontWeight: "semibold",
        color: "#ffffff",
    },
    itemSubtitle: {
        fontSize: 12,
        color: "#666666",
    },
    itemIndex: {
        fontSize: 12,
        color: "#4ecdc4",
        opacity: 0.6,
    },
    // Horizontal list item
    horizontalItem: {
        width: 120,
        height: 140,
        margin: 8,
        borderRadius: 12,
        padding: 12,
        justifyContent: "flex-end",
    },
    horizontalTitle: {
        fontSize: 12,
        fontWeight: "bold",
        color: "#ffffff",
    },
    horizontalIndex: {
        fontSize: 10,
        color: "rgba(255,255,255,0.6)",
    },
    // Footer
    footer: {
        padding: 20,
        alignItems: "center",
    },
    footerText: {
        fontSize: 12,
        color: "#666666",
    },
})

// Generate mock data (at module level for stability)

const colors = [
    "#e94560", "#ff6b6b", "#4ecdc4", "#45b7d1", "#96ceb4",
    "#ffeaa7", "#dfe6e9", "#fd79a8", "#a29bfe", "#74b9ff",
]

const VERTICAL_DATA: ListItem[] = Array.from({ length: 100 }, (_, i) => ({
    id: `v-${i}`,
    title: `Item ${i + 1}`,
    subtitle: `This is item number ${i + 1} in the list`,
    color: colors[i % colors.length],
}))

const HORIZONTAL_DATA: ListItem[] = Array.from({ length: 50 }, (_, i) => ({
    id: `h-${i}`,
    title: `Item ${i + 1}`,
    subtitle: `Horizontal item ${i + 1}`,
    color: colors[i % colors.length],
}))

const LARGE_DATA: ListItem[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `l-${i}`,
    title: `Item ${i + 1}`,
    subtitle: `This is item number ${i + 1} in the large list`,
    color: colors[i % colors.length],
}))

// Tab Button

function TabButton({
    label,
    active,
    onPress,
}: {
    label: string
    active: boolean
    onPress: () => void
}) {
    return (
        <Pressable onPress={onPress}>
            <View style={[styles.tab, active && styles.tabActive]}>
                <Text style={[styles.tabText, active && styles.tabTextActive]}>
                    {label}
                </Text>
            </View>
        </Pressable>
    )
}

// Main Demo

type DemoMode = "vertical" | "horizontal" | "large"

function FlatListDemo() {
    const [mode, setMode] = useState<DemoMode>("vertical")

    // Get current data based on mode
    const data = mode === "large" ? LARGE_DATA : mode === "horizontal" ? HORIZONTAL_DATA : VERTICAL_DATA

    const renderVerticalItem = useCallback(({ item, index }: ListRenderItemInfo<ListItem>) => (
        <View style={styles.listItem}>
            <View style={[styles.itemColor, { backgroundColor: item.color }]} />
            <View style={styles.itemContent}>
                <Text style={styles.itemTitle}>{item.title}</Text>
                <Text style={styles.itemSubtitle}>{item.subtitle}</Text>
            </View>
            <Text style={styles.itemIndex}>#{index}</Text>
        </View>
    ), [])

    const renderHorizontalItem = useCallback(({ item, index }: ListRenderItemInfo<ListItem>) => (
        <View style={[styles.horizontalItem, { backgroundColor: item.color }]}>
            <Text style={styles.horizontalTitle}>{item.title}</Text>
            <Text style={styles.horizontalIndex}>#{index}</Text>
        </View>
    ), [])

    const ListFooter = useCallback(() => (
        <View style={styles.footer}>
            <Text style={styles.footerText}>
                {mode === "large" ? "1000 items" : mode === "horizontal" ? "50 items" : "100 items"}
            </Text>
        </View>
    ), [mode])

    return (
        <View style={styles.container}>
            {/* Header */}
            <View style={styles.header}>
                <Text style={styles.title}>FlatList Demo</Text>
                <Text style={styles.subtitle}>
                    Scrollable list with transform-based scrolling
                </Text>

                {/* Stats */}
                <View style={styles.statsRow}>
                    <View style={styles.stat}>
                        <Text style={styles.statLabel}>Total items:</Text>
                        <Text style={styles.statValue}>{data.length}</Text>
                    </View>
                    <View style={styles.stat}>
                        <Text style={styles.statLabel}>Mode:</Text>
                        <Text style={styles.statValue}>{mode}</Text>
                    </View>
                </View>

                {/* Tabs */}
                <View style={styles.tabRow}>
                    <TabButton
                        label="Vertical (100)"
                        active={mode === "vertical"}
                        onPress={() => setMode("vertical")}
                    />
                    <TabButton
                        label="Horizontal (50)"
                        active={mode === "horizontal"}
                        onPress={() => setMode("horizontal")}
                    />
                    <TabButton
                        label="Large (1000)"
                        active={mode === "large"}
                        onPress={() => setMode("large")}
                    />
                </View>
            </View>

            {/* List */}
            <View style={styles.listContainer}>
                {mode === "horizontal" ? (
                    <FlatList
                        data={data}
                        renderItem={renderHorizontalItem}
                        keyExtractor={(item) => item.id}
                        horizontal
                        itemWidth={136}
                        style={{ flex: 1 }}
                        ListFooterComponent={<ListFooter />}
                    />
                ) : (
                    <FlatList
                        data={data}
                        renderItem={renderVerticalItem}
                        keyExtractor={(item) => item.id}
                        itemHeight={64}
                        style={{ flex: 1 }}
                        ListFooterComponent={<ListFooter />}
                    />
                )}
            </View>
        </View>
    )
}

createApp(<FlatListDemo />, { nativeTitlebar: true })
