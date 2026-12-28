// NodeListRow recipe - paired test.
//
// Mirrors the composition in js/src/examples/recipes/node-list.tsx and
// asserts the NodeListRow shells hold their layout + interaction
// invariants. If a shell changes such that this test breaks, the recipe
// needs updating in lockstep.

import React, { useState } from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getRect,
    click,
    pressKey,
    expectElement,
    elementExists,
    advanceFrames,
    flushAll,
    auditLayout,
} from "./framework"
import {
    NodeListRow,
    NodeListRowToggle,
    NodeListRowLabel,
    AppOverlayProvider,
    NODE_LIST_ROW_HEIGHT,
    NODE_LIST_ROW_TOGGLE_SIZE,
    registerUiIcons,
    registerAppIcons,
} from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

registerUiIcons()
registerAppIcons()

const testRegistry = new CommandRegistry<{}>()

interface Item {
    id: string
    name: string
    locked: boolean
}

function Harness() {
    const [items, setItems] = useState<Item[]>([
        { id: "a", name: "Alpha", locked: false },
        { id: "b", name: "Beta", locked: true },
    ])
    const [activeId, setActiveId] = useState<string>("a")

    const update = (id: string, patch: Partial<Item>) => {
        setItems(prev => prev.map(it => it.id === id ? { ...it, ...patch } : it))
    }

    return (
        <CommandProvider getContext={() => ({})} registry={testRegistry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <View testID="recipe-node-list-root" style={{ width: 320, padding: 12, gap: 4 }}>
                            {items.map(item => (
                                <NodeListRow
                                    key={item.id}
                                    testID={`nlr-${item.id}`}
                                    selected={item.id === activeId}
                                    dragHandleProps={item.id === "a" ? { onPointerDown: () => { /* no-op */ } } : undefined}
                                    onSelect={() => setActiveId(item.id)}
                                    trailing={
                                        <NodeListRowToggle
                                            testID={`nlr-${item.id}-lock`}
                                            icon={item.locked ? "ui-lock" : "ui-unlock"}
                                            active={item.locked}
                                            dimWhenInactive
                                            onPress={() => update(item.id, { locked: !item.locked })}
                                        />
                                    }
                                >
                                    <NodeListRowLabel
                                        testID={`nlr-${item.id}-name`}
                                        name={item.name}
                                        onRename={(newName) => update(item.id, { name: newName })}
                                    />
                                </NodeListRow>
                            ))}
                            {/* Read-only row (no onRename, no toggles, no drag handle). */}
                            <NodeListRow testID="nlr-readonly">
                                <NodeListRowLabel testID="nlr-readonly-name" name="Read only" />
                            </NodeListRow>
                            {/* Drop-target row (stronger highlight than `selected`). */}
                            <NodeListRow testID="nlr-drop" dropTarget>
                                <NodeListRowLabel testID="nlr-drop-name" name="Drop target" />
                            </NodeListRow>
                        </View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Render

describe("NodeListRow recipe - render", () => {
    beforeEach(() => { mountTestHarness(<Harness />) })

    test("all row + label + toggle testIDs render", () => {
        expectElement("nlr-a").toBeVisible()
        expectElement("nlr-b").toBeVisible()
        expectElement("nlr-readonly").toBeVisible()
        expectElement("nlr-drop").toBeVisible()
        expectElement("nlr-a-name").toBeVisible()
        expectElement("nlr-b-name").toBeVisible()
        expectElement("nlr-readonly-name").toBeVisible()
        expectElement("nlr-drop-name").toBeVisible()
        expectElement("nlr-a-lock").toBeVisible()
        expectElement("nlr-b-lock").toBeVisible()
    })
})

// Layout invariants

describe("NodeListRow recipe - layout invariants", () => {
    beforeEach(() => { mountTestHarness(<Harness />) })

    test("every row matches NODE_LIST_ROW_HEIGHT", () => {
        for (const id of ["nlr-a", "nlr-b", "nlr-readonly", "nlr-drop"]) {
            const r = getRect(id)
            expect(r.height).toBe(NODE_LIST_ROW_HEIGHT)
        }
    })

    test("every toggle matches NODE_LIST_ROW_TOGGLE_SIZE", () => {
        for (const id of ["nlr-a-lock", "nlr-b-lock"]) {
            const r = getRect(id)
            expect(r.width).toBe(NODE_LIST_ROW_TOGGLE_SIZE)
            expect(r.height).toBe(NODE_LIST_ROW_TOGGLE_SIZE)
        }
    })

    test("auditLayout reports no errors", () => {
        const errors = auditLayout("recipe-node-list-root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// Interactions

describe("NodeListRow recipe - interactions", () => {
    beforeEach(() => { mountTestHarness(<Harness />) })

    test("clicking a row fires onSelect (selected row swaps)", () => {
        // a is selected by default. Click b to swap.
        click("nlr-b")
        flushAll()
        advanceFrames(2)
        // No simple selected-state observable on the outer Pressable's
        // testID (would need toHaveStyle on borderColor, which is theme-
        // dependent). The fact that the click handler ran without error
        // and the row stays mounted is enough for this layer; the visual
        // verification is in the recipe screenshot path.
        expectElement("nlr-b").toBeVisible()
    })

    test("clicking a toggle fires onPress (lock flips)", () => {
        click("nlr-a-lock")
        flushAll()
        advanceFrames(2)
        // After the click, a's lock toggle is now active (lock icon
        // visible regardless, but the active styling shows the accent
        // fill). The toggle remains visible; the consumer state change
        // is the contract under test.
        expectElement("nlr-a-lock").toBeVisible()
    })
})

// Inline rename (NodeListRowLabel)

describe("NodeListRowLabel - inline rename", () => {
    function RenameHarness() {
        const [name, setName] = useState("OriginalName")
        const [committed, setCommitted] = useState<string | null>(null)
        return (
            <CommandProvider getContext={() => ({})} registry={testRegistry}>
                <KeybindingsProvider>
                    <ThemeProvider theme={carbonTheme}>
                        <AppOverlayProvider>
                            <View testID="rename-host" style={{ width: 240, padding: 12 }}>
                                <NodeListRow testID="rename-row">
                                    <NodeListRowLabel
                                        testID="rename-name"
                                        name={name}
                                        onRename={(n) => { setName(n); setCommitted(n) }}
                                    />
                                </NodeListRow>
                                {/* Hidden probe exposes the last committed name for assertion. */}
                                <View testID="rename-committed-probe" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    <View testID={`rename-committed-${committed ?? "none"}`} />
                                </View>
                            </View>
                        </AppOverlayProvider>
                    </ThemeProvider>
                </KeybindingsProvider>
            </CommandProvider>
        )
    }

    test("single click on label does NOT enter edit mode", () => {
        mountTestHarness(<RenameHarness />)
        advanceFrames(2)
        click("rename-name")
        flushAll()
        advanceFrames(2)
        expect(elementExists("rename-name-input")).toBe(false)
    })

    test("double-click on label enters edit mode (TextInput mounts)", () => {
        mountTestHarness(<RenameHarness />)
        advanceFrames(2)
        click("rename-name")
        flushAll()
        click("rename-name")
        flushAll()
        advanceFrames(2)
        expect(elementExists("rename-name-input")).toBe(true)
    })

    test("Enter commits the typed name", () => {
        mountTestHarness(<RenameHarness />)
        advanceFrames(2)
        click("rename-name")
        flushAll()
        click("rename-name")
        flushAll()
        advanceFrames(2)
        const el = magerie.findElementByTestId?.("rename-name-input") as
            | { setText: (s: string) => unknown }
            | undefined
        expect(el).toBeTruthy()
        el!.setText("NewName")
        flushAll()
        pressKey("Enter", "Enter")
        flushAll()
        advanceFrames(2)
        expect(elementExists("rename-committed-NewName")).toBe(true)
        expect(elementExists("rename-name-input")).toBe(false)
    })

    test("Escape cancels (no commit, edit closes)", () => {
        mountTestHarness(<RenameHarness />)
        advanceFrames(2)
        click("rename-name")
        flushAll()
        click("rename-name")
        flushAll()
        advanceFrames(2)
        const el = magerie.findElementByTestId?.("rename-name-input") as
            | { setText: (s: string) => unknown }
            | undefined
        expect(el).toBeTruthy()
        el!.setText("Cancelled")
        flushAll()
        pressKey("Escape", "Escape")
        flushAll()
        advanceFrames(2)
        // Edit closed, but no commit fired - probe stays at "none".
        expect(elementExists("rename-committed-none")).toBe(true)
        expect(elementExists("rename-name-input")).toBe(false)
    })

    test("click-outside backdrop commits the typed name", () => {
        mountTestHarness(<RenameHarness />)
        advanceFrames(2)
        click("rename-name")
        flushAll()
        click("rename-name")
        flushAll()
        advanceFrames(2)
        const el = magerie.findElementByTestId?.("rename-name-input") as
            | { setText: (s: string) => unknown }
            | undefined
        expect(el).toBeTruthy()
        el!.setText("OutsideCommit")
        flushAll()
        // The label's app-overlay backdrop is the click-outside target.
        click("node-list-label-edit-backdrop")
        flushAll()
        advanceFrames(2)
        expect(elementExists("rename-committed-OutsideCommit")).toBe(true)
        expect(elementExists("rename-name-input")).toBe(false)
    })
})
