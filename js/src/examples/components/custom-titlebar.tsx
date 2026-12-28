// Custom Titlebar Example
// Demonstrates Chrome/VS Code-style custom titlebar with:
// - Content extending into titlebar area
// - Draggable regions for window movement
// - Double-click to maximize/restore
// - Traffic light button spacing

import React, { useState } from "react"
import { createApp, View, Text, StyleSheet } from "magerie-react"

// Get the native titlebar height for traffic light spacing
const TITLEBAR_HEIGHT = magerie.getTitlebarHeight()

// Traffic light buttons occupy roughly 70px on macOS
const TRAFFIC_LIGHT_WIDTH = 70

interface Tab {
    id: string
    title: string
    icon: string
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1e1e1e",
    },
    titlebar: {
        height: 40,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: "#252526",
    },
    // Space for traffic light buttons (close/minimize/maximize)
    trafficLightSpacer: {
        width: TRAFFIC_LIGHT_WIDTH,
        height: 40,
    },
    // Draggable region - the empty space that allows window dragging
    dragRegion: {
        flex: 1,
        height: 40,
    },
    tabsContainer: {
        flexDirection: "row",
        alignItems: "center",
        height: 40,
        paddingLeft: 8,
    },
    tab: {
        height: 36,
        paddingHorizontal: 12,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderRadius: 6,
        marginRight: 2,
    },
    tabActive: {
        backgroundColor: "#1e1e1e",
    },
    tabInactive: {
        backgroundColor: "transparent",
    },
    tabHovered: {
        backgroundColor: "#2d2d2d",
    },
    tabIcon: {
        fontSize: 14,
    },
    tabTitle: {
        fontSize: 13,
        color: "#cccccc",
    },
    tabTitleActive: {
        color: "#ffffff",
    },
    closeButton: {
        width: 18,
        height: 18,
        borderRadius: 4,
        justifyContent: "center",
        alignItems: "center",
    },
    closeButtonHovered: {
        backgroundColor: "#3c3c3c",
    },
    closeButtonText: {
        fontSize: 12,
        color: "#808080",
    },
    windowControls: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        gap: 8,
    },
    windowButton: {
        width: 28,
        height: 28,
        borderRadius: 4,
        justifyContent: "center",
        alignItems: "center",
    },
    windowButtonHovered: {
        backgroundColor: "#3c3c3c",
    },
    windowButtonText: {
        fontSize: 14,
        color: "#808080",
    },
    content: {
        flex: 1,
        padding: 20,
    },
    infoBox: {
        backgroundColor: "#252526",
        borderRadius: 8,
        padding: 20,
        gap: 12,
    },
    infoTitle: {
        fontSize: 18,
        fontWeight: "bold",
        color: "#ffffff",
    },
    infoText: {
        fontSize: 14,
        color: "#cccccc",
    },
    highlight: {
        fontSize: 14,
        color: "#4fc3f7",
    },
})

interface TabItemProps {
    tab: Tab
    isActive: boolean
    onSelect: () => void
    onClose: () => void
}

function TabItem({ tab, isActive, onSelect, onClose }: TabItemProps) {
    const [isHovered, setIsHovered] = useState(false)
    const [closeHovered, setCloseHovered] = useState(false)

    return (
        <View
            style={[
                styles.tab,
                isActive ? styles.tabActive : styles.tabInactive,
                !isActive && isHovered && styles.tabHovered,
            ]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => {
                setIsHovered(false)
                setCloseHovered(false)
            }}
            onPress={onSelect}
        >
            <Text style={styles.tabIcon}>{tab.icon}</Text>
            <Text style={[styles.tabTitle, isActive && styles.tabTitleActive]}>
                {tab.title}
            </Text>
            <View
                style={[styles.closeButton, closeHovered && styles.closeButtonHovered]}
                onPointerEnter={() => setCloseHovered(true)}
                onPointerLeave={() => setCloseHovered(false)}
                onPress={() => {
                    onClose()
                }}
            >
                <Text style={styles.closeButtonText}>x</Text>
            </View>
        </View>
    )
}

function CustomTitlebar() {
    const [tabs, setTabs] = useState<Tab[]>([
        { id: "1", title: "Welcome", icon: "📄" },
        { id: "2", title: "index.tsx", icon: "📝" },
        { id: "3", title: "styles.css", icon: "🎨" },
    ])
    const [activeTab, setActiveTab] = useState("1")

    const closeTab = (id: string) => {
        setTabs(tabs.filter((t) => t.id !== id))
        if (activeTab === id && tabs.length > 1) {
            const remainingTabs = tabs.filter((t) => t.id !== id)
            setActiveTab(remainingTabs[0].id)
        }
    }

    return (
        <View style={styles.container}>
            {/* Custom Titlebar - entire bar is draggable except interactive elements */}
            <View style={styles.titlebar} windowDraggable={true}>
                {/* Space for native traffic lights (close/minimize/maximize) */}
                <View style={styles.trafficLightSpacer} />

                {/* Tabs - have click handlers, so they won't trigger drag */}
                <View style={styles.tabsContainer}>
                    {tabs.map((tab) => (
                        <TabItem
                            key={tab.id}
                            tab={tab}
                            isActive={activeTab === tab.id}
                            onSelect={() => setActiveTab(tab.id)}
                            onClose={() => closeTab(tab.id)}
                        />
                    ))}
                </View>

                {/* Empty space fills remaining width */}
                <View style={styles.dragRegion} />

                {/* Window controls (example - these are decorative) */}
                <View style={styles.windowControls}>
                    <WindowButton icon="−" />
                    <WindowButton icon="□" />
                </View>
            </View>

            {/* Main Content */}
            <View style={styles.content}>
                <View style={styles.infoBox}>
                    <Text style={styles.infoTitle}>Custom Titlebar Demo</Text>
                    <Text style={styles.infoText}>
                        This example demonstrates native titlebar customization:
                    </Text>
                    <Text style={styles.highlight}>
                        • Drag the empty area to move the window
                    </Text>
                    <Text style={styles.highlight}>
                        • Double-click to maximize/restore
                    </Text>
                    <Text style={styles.highlight}>
                        • Native traffic lights (close/min/max) still work
                    </Text>
                    <Text style={styles.highlight}>
                        • Tabs are clickable but don't trigger window drag
                    </Text>
                    <Text style={styles.infoText}>
                        Active tab: {tabs.find((t) => t.id === activeTab)?.title ?? "None"}
                    </Text>
                    <Text style={styles.infoText}>
                        Titlebar height: {TITLEBAR_HEIGHT}px
                    </Text>
                </View>
            </View>
        </View>
    )
}

function WindowButton({ icon }: { icon: string }) {
    const [isHovered, setIsHovered] = useState(false)

    return (
        <View
            style={[styles.windowButton, isHovered && styles.windowButtonHovered]}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => setIsHovered(false)}
        >
            <Text style={styles.windowButtonText}>{icon}</Text>
        </View>
    )
}

createApp(<CustomTitlebar />)
