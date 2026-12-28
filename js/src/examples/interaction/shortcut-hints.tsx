// Shortcut Hints Example - Demonstrates keyboard shortcut hint components
//
// Run with: ./run.sh shortcut-hints

import React, { useState, useCallback } from "react"
import {
    createApp,
    View,
    Text,
    Pressable,
    StyleSheet,
    Tooltip,
    TooltipProvider,
    ShortcutHint,
    KeyboardHints,
    InlineHints,
    CommandProvider,
    CommandRegistry,
    createCommand,
    KeybindingsProvider,
} from "magerie-react"
import type { ShortcutHintItem } from "magerie-react"

// Create a simple command registry for demo
interface DemoContext {
    timestamp: number
}

const registry = new CommandRegistry<DemoContext>()

registry.register({
    type: "file.save",
    factory: () => createCommand<DemoContext, {}>({
        type: "file.save",
        label: "Save",
        payload: {},
        execute: () => console.log("Save executed"),
        undo: () => {},
    }),
    shortcut: "Cmd+S",
})

registry.register({
    type: "edit.undo",
    factory: () => createCommand<DemoContext, {}>({
        type: "edit.undo",
        label: "Undo",
        payload: {},
        execute: () => console.log("Undo executed"),
        undo: () => {},
    }),
    shortcut: "Cmd+Z",
})

registry.register({
    type: "edit.redo",
    factory: () => createCommand<DemoContext, {}>({
        type: "edit.redo",
        label: "Redo",
        payload: {},
        execute: () => console.log("Redo executed"),
        undo: () => {},
    }),
    shortcut: "Cmd+Shift+Z",
})

const styles = StyleSheet.create({
    root: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 24,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
        marginBottom: 24,
    },
    section: {
        marginBottom: 32,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: "semibold",
        color: "#e94560",
        marginBottom: 12,
        letterSpacing: 0.5,
    },
    description: {
        fontSize: 12,
        color: "#888888",
        marginBottom: 12,
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 16,
        marginBottom: 8,
    },
    button: {
        backgroundColor: "#2a2a3e",
        borderRadius: 6,
        paddingHorizontal: 16,
        paddingVertical: 8,
    },
    buttonHovered: {
        backgroundColor: "#3a3a4e",
    },
    buttonText: {
        fontSize: 13,
        color: "#ffffff",
    },
    card: {
        backgroundColor: "#2a2a3e",
        borderRadius: 8,
        padding: 16,
        marginBottom: 12,
    },
    cardTitle: {
        fontSize: 13,
        fontWeight: "medium",
        color: "#ffffff",
        marginBottom: 8,
    },
    cardContent: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
    },
    label: {
        fontSize: 12,
        color: "#b8b8c8",
    },
    statusBar: {
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        height: 32,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        backgroundColor: "#16161e",
        borderTopColor: "#2a2a3e",
    },
    statusText: {
        fontSize: 11,
        color: "#888888",
    },
    contextSwitcher: {
        flexDirection: "row",
        gap: 8,
        marginBottom: 16,
    },
    contextButton: {
        backgroundColor: "#2a2a3e",
        borderRadius: 4,
        paddingHorizontal: 12,
        paddingVertical: 6,
    },
    contextButtonActive: {
        backgroundColor: "#e94560",
    },
    contextButtonText: {
        fontSize: 12,
        color: "#b8b8c8",
    },
    contextButtonTextActive: {
        color: "#ffffff",
    },
})

// The status bar's hint set for each demo mode.
const HINTS_BY_MODE: Record<string, ShortcutHintItem[]> = {
    "graph-editing": [
        { shortcut: "Tab", label: "Add node" },
        { shortcut: "Delete", label: "Delete" },
        { shortcut: "Cmd+A", label: "Select all" },
    ],
    "canvas-painting": [
        { shortcut: "B", label: "Brush" },
        { shortcut: "E", label: "Eraser" },
        { shortcut: "[", label: "Size -" },
        { shortcut: "]", label: "Size +" },
    ],
    default: [
        { shortcut: "Cmd+N", label: "New" },
        { shortcut: "Cmd+O", label: "Open" },
        { shortcut: "Cmd+S", label: "Save" },
    ],
}

function ShortcutHintsExample() {
    const [activeContext, setActiveContext] = useState<string | null>(null)
    const getContext = useCallback(() => ({ timestamp: Date.now() }), [])

    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <TooltipProvider>
                    <View style={styles.root}>
                    <Text style={styles.title}>Keyboard Shortcut Hints</Text>

                    {/* Section 1: Tooltip */}
                    <View style={styles.section}>
                        <Text style={styles.sectionTitle}>TOOLTIP COMPONENT</Text>
                        <Text style={styles.description}>
                            Hover over buttons to see tooltips with shortcuts
                        </Text>
                        <View style={styles.row}>
                            <Tooltip title="Save" description="Save document" shortcut="Cmd+S">
                                <Pressable
                                    style={({ hovered }) => [
                                        styles.button,
                                        hovered && styles.buttonHovered,
                                    ]}
                                >
                                    <Text style={styles.buttonText}>Save</Text>
                                </Pressable>
                            </Tooltip>

                            <Tooltip title="Undo" description="Undo last action" shortcut="Cmd+Z">
                                <Pressable
                                    style={({ hovered }) => [
                                        styles.button,
                                        hovered && styles.buttonHovered,
                                    ]}
                                >
                                    <Text style={styles.buttonText}>Undo</Text>
                                </Pressable>
                            </Tooltip>

                            <Tooltip title="Redo" description="Redo last undone action" shortcut="Cmd+Shift+Z">
                                <Pressable
                                    style={({ hovered }) => [
                                        styles.button,
                                        hovered && styles.buttonHovered,
                                    ]}
                                >
                                    <Text style={styles.buttonText}>Redo</Text>
                                </Pressable>
                            </Tooltip>
                        </View>
                    </View>

                    {/* Section 2: ShortcutHint */}
                    <View style={styles.section}>
                        <Text style={styles.sectionTitle}>SHORTCUT HINT COMPONENT</Text>
                        <Text style={styles.description}>
                            Display shortcuts inline with different styles
                        </Text>

                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>Direct Shortcut</Text>
                            <View style={styles.cardContent}>
                                <Text style={styles.label}>Save:</Text>
                                <ShortcutHint shortcut="Cmd+S" />
                            </View>
                        </View>

                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>From Command Registry</Text>
                            <View style={styles.cardContent}>
                                <Text style={styles.label}>Undo:</Text>
                                <ShortcutHint commandType="edit.undo" />
                            </View>
                        </View>

                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>With Label</Text>
                            <View style={styles.cardContent}>
                                <ShortcutHint shortcut="Cmd+Shift+Z" label="Redo" />
                            </View>
                        </View>

                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>Badge Style</Text>
                            <View style={styles.cardContent}>
                                <ShortcutHint shortcut="Tab" badge />
                                <ShortcutHint shortcut="Enter" badge />
                                <ShortcutHint shortcut="Esc" badge />
                            </View>
                        </View>
                    </View>

                    {/* Section 3: InlineHints */}
                    <View style={styles.section}>
                        <Text style={styles.sectionTitle}>INLINE HINTS COMPONENT</Text>
                        <Text style={styles.description}>
                            Navigation hints for menus and dialogs
                        </Text>

                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>Menu Navigation</Text>
                            <InlineHints
                                hints={[
                                    { shortcut: "up", label: "" },
                                    { shortcut: "down", label: "Navigate" },
                                    { shortcut: "Enter", label: "Select" },
                                    { shortcut: "Esc", label: "Close" },
                                ]}
                            />
                        </View>
                    </View>

                    {/* Section 4: KeyboardHints by mode */}
                    <View style={styles.section}>
                        <Text style={styles.sectionTitle}>CONTEXTUAL HINTS</Text>
                        <Text style={styles.description}>
                            Hints follow the demo's mode (see status bar)
                        </Text>

                        <View style={styles.contextSwitcher}>
                            <Pressable
                                style={[
                                    styles.contextButton,
                                    activeContext === null && styles.contextButtonActive,
                                ]}
                                onPress={() => setActiveContext(null)}
                            >
                                <Text style={[
                                    styles.contextButtonText,
                                    activeContext === null && styles.contextButtonTextActive,
                                ]}>
                                    Default
                                </Text>
                            </Pressable>

                            <Pressable
                                style={[
                                    styles.contextButton,
                                    activeContext === "graph-editing" && styles.contextButtonActive,
                                ]}
                                onPress={() => setActiveContext("graph-editing")}
                            >
                                <Text style={[
                                    styles.contextButtonText,
                                    activeContext === "graph-editing" && styles.contextButtonTextActive,
                                ]}>
                                    Graph Editing
                                </Text>
                            </Pressable>

                            <Pressable
                                style={[
                                    styles.contextButton,
                                    activeContext === "canvas-painting" && styles.contextButtonActive,
                                ]}
                                onPress={() => setActiveContext("canvas-painting")}
                            >
                                <Text style={[
                                    styles.contextButtonText,
                                    activeContext === "canvas-painting" && styles.contextButtonTextActive,
                                ]}>
                                    Canvas Painting
                                </Text>
                            </Pressable>
                        </View>
                    </View>

                    {/* Status bar with contextual hints */}
                    <View style={styles.statusBar}>
                        <Text style={styles.statusText}>
                            Mode: {activeContext ?? "Default"}
                        </Text>
                        <KeyboardHints hints={HINTS_BY_MODE[activeContext ?? "default"]} />
                    </View>
                    </View>
                </TooltipProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<ShortcutHintsExample />, { nativeTitlebar: true })
