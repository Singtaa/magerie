// Node List Row Recipe
//
// A complete, copy-pasteable demonstration of the NodeListRow surface
// shells in `js/src/components/nodes/`. Shows three representative
// compositions:
//
//   1. Layer-style row — drag handle + leading visibility toggle +
//      thumbnail-shaped icon + name (with inline rename) + a trailing
//      cluster of toggles. Mirrors LayerRow's exact shape so the Phase 2
//      migration target is obvious.
//   2. Simple-row variant — no drag handle, no leading toggle, name +
//      single trailing toggle. Demonstrates the minimal interactive
//      shape.
//   3. Read-only row — name without onRename, no toggles, no drag
//      handle. Demonstrates the most stripped-down case.
//
// Run: ./run.sh node-list
// Paired test: js/tests/recipe-node-list.test.tsx
//
// Out of scope for this recipe: real LayerRow thumbnail rendering (the
// 36x36 checker / white-bg + textureId Image overlay), real ReorderableList
// integration (drag handle is wired to a no-op so the visual is present
// without the reorder mechanics). Both are consumer-level concerns; the
// shells stay agnostic.

import React, { useState } from "react"
import { createApp, View, Text } from "magerie-react"
import {
    NodeListRow,
    NodeListRowToggle,
    NodeListRowLabel,
    NODE_LIST_ROW_HEIGHT,
    AppOverlayProvider,
    registerUiIcons,
    registerAppIcons,
} from "../../components"
import { ThemeProvider, carbonTheme, useColors } from "../../theme"

registerUiIcons()
registerAppIcons()

interface LayerLike {
    id: string
    name: string
    visible: boolean
    locked: boolean
    alphaLock: boolean
    clipping: boolean
    hasFilter: boolean
}

const INITIAL_LAYERS: LayerLike[] = [
    { id: "l1", name: "Background", visible: true, locked: true, alphaLock: false, clipping: false, hasFilter: false },
    { id: "l2", name: "Sketch", visible: true, locked: false, alphaLock: false, clipping: false, hasFilter: false },
    { id: "l3", name: "Ink", visible: true, locked: false, alphaLock: true, clipping: false, hasFilter: true },
    { id: "l4", name: "Colors", visible: false, locked: false, alphaLock: false, clipping: true, hasFilter: false },
]

// Variant 1: Layer-style rows (drag handle + visibility toggle + thumb +
// rename label + 4 trailing toggles).

function LayerStyleRows() {
    const colors = useColors()
    const [layers, setLayers] = useState<LayerLike[]>(INITIAL_LAYERS)
    const [activeId, setActiveId] = useState<string>("l2")

    const update = (id: string, patch: Partial<LayerLike>) => {
        setLayers(ls => ls.map(l => l.id === id ? { ...l, ...patch } : l))
    }

    return (
        <View style={{ gap: 4 }}>
            {layers.map(layer => (
                <NodeListRow
                    key={layer.id}
                    testID={`recipe-layer-row-${layer.id}`}
                    selected={layer.id === activeId}
                    dragHandleProps={{ onPointerDown: () => { /* no-op for recipe */ } }}
                    onSelect={() => setActiveId(layer.id)}
                    leading={
                        <>
                            <NodeListRowToggle
                                testID={`recipe-layer-visible-${layer.id}`}
                                icon={layer.visible ? "ui-eye" : "ui-eye-closed"}
                                active={false}
                                dimWhenInactive={!layer.visible}
                                onPress={() => update(layer.id, { visible: !layer.visible })}
                            />
                            {/* Stand-in thumbnail — real LayerRow renders a 36x36
                                checker / white-bg + Image(textureId) here. */}
                            <View style={{
                                width: 36, height: 36,
                                borderRadius: 4,
                                backgroundColor: layer.id === "l1" ? "#ffffff" : "#3a3a3a",
                                alignItems: "center",
                                justifyContent: "center",
                            }}>
                                <Text style={{ color: "#999", fontSize: 10 }}>thumb</Text>
                            </View>
                        </>
                    }
                    trailing={
                        <>
                            {layer.hasFilter && (
                                <NodeListRowToggle
                                    testID={`recipe-layer-filter-${layer.id}`}
                                    letter="f"
                                    active
                                    onPress={() => update(layer.id, { hasFilter: false })}
                                />
                            )}
                            <NodeListRowToggle
                                testID={`recipe-layer-clipping-${layer.id}`}
                                letter="c"
                                active={layer.clipping}
                                dimWhenInactive
                                onPress={() => update(layer.id, { clipping: !layer.clipping })}
                            />
                            <NodeListRowToggle
                                testID={`recipe-layer-alpha-${layer.id}`}
                                letter="α"
                                active={layer.alphaLock}
                                dimWhenInactive
                                onPress={() => update(layer.id, { alphaLock: !layer.alphaLock })}
                            />
                            <NodeListRowToggle
                                testID={`recipe-layer-lock-${layer.id}`}
                                icon={layer.locked ? "ui-lock" : "ui-unlock"}
                                active={layer.locked}
                                dimWhenInactive
                                onPress={() => update(layer.id, { locked: !layer.locked })}
                            />
                        </>
                    }
                >
                    <NodeListRowLabel
                        testID={`recipe-layer-name-${layer.id}`}
                        name={layer.name}
                        onRename={(newName) => update(layer.id, { name: newName })}
                    />
                </NodeListRow>
            ))}
        </View>
    )
}

// Variant 2: Simple row (name + single trailing toggle, no drag, no leading).

function SimpleRow() {
    const [name, setName] = useState("Untitled bookmark")
    const [pinned, setPinned] = useState(false)
    return (
        <NodeListRow
            testID="recipe-simple-row"
            selected={pinned}
            onSelect={() => { /* no-op for recipe */ }}
            trailing={
                <NodeListRowToggle
                    testID="recipe-simple-pin"
                    icon="ui-star"
                    active={pinned}
                    onPress={() => setPinned(p => !p)}
                />
            }
        >
            <NodeListRowLabel
                testID="recipe-simple-name"
                name={name}
                onRename={setName}
            />
        </NodeListRow>
    )
}

// Variant 3: Read-only row (no rename, no toggles, no drag handle).

function ReadOnlyRow() {
    return (
        <NodeListRow testID="recipe-readonly-row">
            <NodeListRowLabel
                testID="recipe-readonly-name"
                name="Read-only entry (no onRename, no toggles)"
            />
        </NodeListRow>
    )
}

function App() {
    const colors = useColors()
    return (
        <View testID="recipe-node-list-root" style={{ flex: 1, backgroundColor: colors.background, padding: 16, gap: 16 }}>
            <Text style={{ color: colors.text, fontSize: 17, fontWeight: 600 }}>
                NodeListRow gallery
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                {`Three variants of the same row shell. Default row height is ${NODE_LIST_ROW_HEIGHT}px. Double-click a name to rename; Enter commits, Escape cancels, click outside also commits.`}
            </Text>

            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 8 }}>1. Layer-style rows</Text>
            <LayerStyleRows />

            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 8 }}>2. Simple row</Text>
            <SimpleRow />

            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 8 }}>3. Read-only row</Text>
            <ReadOnlyRow />
        </View>
    )
}

createApp(
    <ThemeProvider theme={carbonTheme}>
        <AppOverlayProvider>
            <App />
        </AppOverlayProvider>
    </ThemeProvider>,
    { nativeTitlebar: true }
)
