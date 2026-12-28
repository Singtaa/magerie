// Context Menu Tests
// Tests the ContextMenuProvider, useContextMenu hook, and menu interactions

import { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import type { PointerEvent } from "../src/styles"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
    expectElement,
    auditLayout,
} from "./framework"
import type { MenuItemOrSeparator } from "../src/components/types"

// Test Harness Component

interface ContextMenuState {
    lastAction: string
    actionCount: number
}

function ContextMenuTestContent() {
    const [state, setState] = useState<ContextMenuState>({
        lastAction: "",
        actionCount: 0,
    })
    const { openContextMenu, closeContextMenu } = useContextMenu()

    const handleRightClick = (e: PointerEvent) => {
        if (e.button === 2) {
            e.stopPropagation()
            const items: MenuItemOrSeparator[] = [
                {
                    label: "Cut",
                    shortcut: "Cmd+X",
                    onSelect: () => setState(s => ({
                        lastAction: "Cut",
                        actionCount: s.actionCount + 1,
                    })),
                },
                {
                    label: "Copy",
                    shortcut: "Cmd+C",
                    onSelect: () => setState(s => ({
                        lastAction: "Copy",
                        actionCount: s.actionCount + 1,
                    })),
                },
                { separator: true },
                {
                    label: "Paste",
                    shortcut: "Cmd+V",
                    onSelect: () => setState(s => ({
                        lastAction: "Paste",
                        actionCount: s.actionCount + 1,
                    })),
                },
                {
                    label: "Disabled Item",
                    onSelect: () => setState(s => ({
                        lastAction: "Disabled",
                        actionCount: s.actionCount + 1,
                    })),
                    disabled: true,
                },
            ]
            openContextMenu(items, { x: e.x, y: e.y })
        }
    }

    const handleCloseMenu = () => {
        closeContextMenu()
    }

    return (
        <View testID="context-menu-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Target for right-click */}
            <Pressable
                testID="right-click-target"
                onPointerDown={handleRightClick}
                style={{ width: 200, height: 100, backgroundColor: "#2a4a6a", borderRadius: 8 }}
            >
                <Text style={{ color: "#fff" }}>Right-click me</Text>
            </Pressable>

            {/* Button to programmatically close menu */}
            <Pressable
                testID="close-menu-btn"
                onPress={handleCloseMenu}
                style={{ padding: 10, backgroundColor: "#e94560", borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Close Menu</Text>
            </Pressable>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="last-action" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastAction || "none"}
                </Text>
                <Text testID="action-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.actionCount.toString()}
                </Text>
            </View>
        </View>
    )
}

function ContextMenuTestHarness() {
    return (
        <ContextMenuProvider>
            <ContextMenuTestContent />
        </ContextMenuProvider>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<ContextMenuTestHarness />)
    advanceFrames(2)
}

// Tests

describe("ContextMenu - Provider Setup", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("context menu not visible initially", () => {
        const menu = magerie.findElementByTestId("context-menu")
        expect(menu).toBe(undefined)
    })
})

describe("ContextMenu - Opening Menu", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("right-click opens context menu", () => {
        // Get target position
        const rect = getRect("right-click-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Right-click (button 2)
        magerie.injectClick(x, y, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should now be visible
        const menu = magerie.findElementByTestId("context-menu")
        expect(menu).toBeDefined()
    })

    test("menu has correct number of items", () => {
        // Open menu first (each test gets fresh component)
        const rect = getRect("right-click-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2
        magerie.injectClick(x, y, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Items: Cut(0), Copy(1), Paste(2), Disabled(3) = 4 menu items
        const item0 = magerie.findElementByTestId("context-menu-item-0")
        const item1 = magerie.findElementByTestId("context-menu-item-1")
        const item3 = magerie.findElementByTestId("context-menu-item-3")
        const item4 = magerie.findElementByTestId("context-menu-item-4")

        expect(item0).toBeDefined()
        expect(item1).toBeDefined()
        expect(item3).toBeDefined()
        expect(item4).toBeDefined()
    })

    test("separator is rendered", () => {
        // Open menu first (each test gets fresh component)
        const rect = getRect("right-click-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2
        magerie.injectClick(x, y, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        const separator = magerie.findElementByTestId("context-menu-separator-2")
        expect(separator).toBeDefined()
    })
})

describe("ContextMenu - Selecting Items", () => {
    beforeEach(() => {
        ensureMounted()
        // Ensure menu is open
        const menu = magerie.findElementByTestId("context-menu")
        if (!menu) {
            const rect = getRect("right-click-target")
            magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
            magerie.flushLayout()
            advanceFrames(2)
        }
    })

    test("clicking menu item fires onSelect", () => {
        const initialCount = parseInt(getElement("action-count").getText() ?? "0", 10)

        // Click the first item (Cut)
        magerie.injectClickOnElement("context-menu-item-0")
        magerie.flushLayout()
        advanceFrames(2)

        const newCount = parseInt(getElement("action-count").getText() ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)

        const lastAction = getElement("last-action").getText()
        expect(lastAction).toBe("Cut")
    })

    test("selecting item updates state correctly", () => {
        // Menu is already open from beforeEach
        // Click an item (Copy)
        magerie.injectClickOnElement("context-menu-item-1")
        magerie.flushLayout()
        advanceFrames(3)

        // Verify action was triggered
        const lastAction = getElement("last-action").getText()
        expect(lastAction).toBe("Copy")
    })
})

describe("ContextMenu - Disabled Items", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("disabled item does not fire onSelect", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        const initialCount = parseInt(getElement("action-count").getText() ?? "0", 10)
        const initialAction = getElement("last-action").getText()

        // Click the disabled item (index 4)
        magerie.injectClickOnElement("context-menu-item-4")
        magerie.flushLayout()
        advanceFrames(2)

        // Count should not change
        const newCount = parseInt(getElement("action-count").getText() ?? "0", 10)
        expect(newCount).toBe(initialCount)

        // Action should not change
        const newAction = getElement("last-action").getText()
        expect(newAction).toBe(initialAction)
    })
})

describe("ContextMenu - Close Menu", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("closeContextMenu hook is available and callable", () => {
        // This test verifies the closeContextMenu function exists and can be called
        // The close-menu-btn in our harness calls closeContextMenu
        // Verify button exists
        const closeBtn = magerie.findElementByTestId("close-menu-btn")
        expect(closeBtn).toBeDefined()

        // Clicking it should not throw and should close any open menu
        magerie.injectClickOnElement("close-menu-btn")
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should be closed after clicking close button
        expect(magerie.findElementByTestId("context-menu")).toBe(undefined)
    })
})

describe("ContextMenu - Multiple Opens", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("can open menu multiple times", () => {
        const rect = getRect("right-click-target")

        // Open, select, close
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        magerie.injectClickOnElement("context-menu-item-3") // Paste
        magerie.flushLayout()
        advanceFrames(2)

        expect(getElement("last-action").getText()).toBe("Paste")

        // Open again, select different item
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        magerie.injectClickOnElement("context-menu-item-0") // Cut
        magerie.flushLayout()
        advanceFrames(2)

        expect(getElement("last-action").getText()).toBe("Cut")
    })
})

// Keyboard Navigation Tests (New)

describe("ContextMenu - Keyboard Navigation", () => {
    beforeEach(() => {
        ensureMounted()
        // Close any open menu first
        const menu = magerie.findElementByTestId("context-menu")
        if (menu) {
            magerie.injectKey("Escape", "Escape")
            magerie.flushLayout()
            advanceFrames(2)
        }
    })

    test("Escape closes the menu", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should be open
        expect(magerie.findElementByTestId("context-menu")).toBeDefined()

        // Press Escape
        magerie.injectKey("Escape", "Escape")
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should be closed
        expect(magerie.findElementByTestId("context-menu")).toBe(undefined)
    })

    test("no item is highlighted on open — Enter without an arrow key is a no-op", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Sanity: menu is open and nothing has been actioned yet.
        expect(magerie.findElementByTestId("context-menu")).toBeDefined()
        const before = getElement("last-action").getText()

        // Press Enter without first hovering or arrow-keying — should not
        // select anything since the menu opens with no item highlighted.
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        expect(getElement("last-action").getText()).toBe(before)
    })

    test("ArrowDown from neutral state selects the first item", () => {
        // Open menu (no item highlighted)
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // First ArrowDown moves the highlight to the first selectable item (Cut).
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        advanceFrames(2)

        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        expect(getElement("last-action").getText()).toBe("Cut")
    })

    test("ArrowDown moves highlight to next item", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Down once to land on Cut, twice to advance to Copy.
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        advanceFrames(2)

        // Press Enter to select the highlighted item
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should have selected "Copy" (second item)
        expect(getElement("last-action").getText()).toBe("Copy")
    })

    test("ArrowUp moves highlight to previous item", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Down → Cut, down → Copy, down → Paste (separator+disabled skipped),
        // then up → Copy.
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowUp", "ArrowUp")
        magerie.flushLayout()
        advanceFrames(2)

        // Press Enter to select
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should be on Copy (second item)
        expect(getElement("last-action").getText()).toBe("Copy")
    })

    test("Enter selects highlighted item", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // ArrowDown to land on the first item (the menu starts with nothing
        // highlighted), then Enter to select it.
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should have selected "Cut" (first item)
        expect(getElement("last-action").getText()).toBe("Cut")

        // Menu should be closed after selection
        expect(magerie.findElementByTestId("context-menu")).toBe(undefined)
    })

    test("keyboard navigation skips disabled items", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Items are: Cut, Copy, [separator], Paste, Disabled.
        // 4 ArrowDowns from neutral: Cut, Copy, Paste, then wrap to Cut
        // (separator and disabled are silently skipped).
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        advanceFrames(2)

        // Press Enter to select
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should wrap to first item (Cut) since disabled is skipped
        expect(getElement("last-action").getText()).toBe("Cut")
    })

    test("ArrowDown wraps around to first item", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Selectable items: Cut(0), Copy(1), Paste(3) = 3 items (disabled skipped).
        // 5 ArrowDowns from neutral: Cut → Copy → Paste → wrap to Cut → Copy.
        for (let i = 0; i < 5; i++) {
            magerie.injectKey("ArrowDown", "ArrowDown")
            magerie.flushLayout()
        }
        advanceFrames(2)

        // Press Enter to select
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Past the wrap, the walk goes on from the top.
        expect(getElement("last-action").getText()).toBe("Copy")
    })

    test("ArrowUp wraps around to last selectable item", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // First item is highlighted, press ArrowUp to wrap to last selectable
        magerie.injectKey("ArrowUp", "ArrowUp")
        magerie.flushLayout()
        advanceFrames(2)

        // Press Enter to select
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should select Paste (last selectable, disabled is skipped)
        expect(getElement("last-action").getText()).toBe("Paste")
    })
})

// Backdrop Tests (New)

describe("ContextMenu - Backdrop", () => {
    beforeEach(() => {
        ensureMounted()
        // Close any open menu first
        const menu = magerie.findElementByTestId("context-menu")
        if (menu) {
            magerie.injectKey("Escape", "Escape")
            magerie.flushLayout()
            advanceFrames(2)
        }
    })

    test("backdrop exists when menu is open", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Backdrop should exist
        expect(magerie.findElementByTestId("context-menu-backdrop")).toBeDefined()
    })

    test("clicking backdrop closes menu", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should be open
        expect(magerie.findElementByTestId("context-menu")).toBeDefined()

        magerie.injectClickOnElement("context-menu-backdrop")
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should be closed
        expect(magerie.findElementByTestId("context-menu")).toBe(undefined)
    })

    test("clicking menu does not close menu (stopPropagation)", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Click on the menu itself (not an item)
        magerie.injectClickOnElement("context-menu")
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should still be open (click was stopped from reaching backdrop)
        expect(magerie.findElementByTestId("context-menu")).toBeDefined()
    })
})

// Hover Highlight Tests (New)

describe("ContextMenu - Hover Highlight", () => {
    beforeEach(() => {
        ensureMounted()
        // Close any open menu first
        const menu = magerie.findElementByTestId("context-menu")
        if (menu) {
            magerie.injectKey("Escape", "Escape")
            magerie.flushLayout()
            advanceFrames(2)
        }
    })

    test("hovering item updates highlight for Enter selection", () => {
        // Open menu
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Items are: Cut(0), Copy(1), [sep](2), Paste(3), Disabled(4)
        // Hover over second item (Copy at index 1)
        magerie.injectHoverOnElement("context-menu-item-1")
        magerie.flushLayout()
        advanceFrames(2)

        // Press Enter to select currently highlighted item
        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(2)

        // Should have selected "Copy"
        expect(getElement("last-action").getText()).toBe("Copy")
    })
})

// Layout Tests

describe("ContextMenu - Layout", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("menu has correct structure when open", () => {
        const rect = getRect("right-click-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        expectElement("context-menu").toBeVisible()
        expectElement("context-menu").toHaveNonZeroSize()
        expectElement("context-menu").toHaveRect({ width: { min: 100 } })
        // Menu items are visible, contained, and vertically stacked
        expectElement("context-menu-item-0").toBeVisible()
        expectElement("context-menu-item-0").toBeInsideOf("context-menu")
        expectElement("context-menu-item-1").toBeVisible()
        expectElement("context-menu-item-1").toBeBelowOf("context-menu-item-0")
        // Text contrast
        expectElement("context-menu-item-0").toMeetWCAG("AA")
        const errors = auditLayout("context-menu").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// Chip rows and submenus (the spreadsheet's Format part, 31 Oct)

function ChipsAndSubmenuContent({ log }: { log: string[] }) {
    const { openContextMenu } = useContextMenu()
    const [, bump] = useState(0)
    const record = (what: string) => () => {
        log.push(what)
        bump(n => n + 1)
    }
    const handle = (e: PointerEvent) => {
        if (e.button !== 2) return
        const items: MenuItemOrSeparator[] = [
            {
                chips: ["red", "green", "blue"].map((c, i) => ({
                    content: <View style={{ width: 16, height: 16, backgroundColor: c }} />,
                    selected: i === 1,
                    onSelect: record(`chip ${c}`),
                })),
                more: record("more"),
                testID: "chips",
            },
            { label: "Sample", submenu: [{ label: "One", onSelect: record("one") }, { label: "Two", checked: true, onSelect: record("two") }] },
            { separator: true },
            { label: "Plain", onSelect: record("plain") },
        ]
        openContextMenu(items, { x: e.x, y: e.y })
    }
    return (
        <View style={{ flex: 1, padding: 20 }}>
            <Pressable testID="chips-target" onPointerDown={handle} style={{ width: 200, height: 100, backgroundColor: "#2a4a6a" }} />
        </View>
    )
}

describe("ContextMenu - chip rows and submenus", () => {
    const log: string[] = []
    const open = () => {
        log.length = 0
        mountTestHarness(<ContextMenuProvider><ChipsAndSubmenuContent log={log} /></ContextMenuProvider>)
        advanceFrames(2)
        const rect = getRect("chips-target")
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
    }
    const menuOpen = () => magerie.findElementByTestId("context-menu") ? "open" : "closed"

    test("a chip fires and closes the menu; the selected one is ringed; … fires its own action", () => {
        open()
        expectElement("chips-1").toHaveStyle({ borderWidth: 2 })
        expectElement("chips-0").toHaveStyle({ borderWidth: 0 })
        expectElement("chips-2").toBeInsideOf("context-menu")
        expectElement("chips-more").toBeInsideOf("context-menu")
        magerie.injectClickOnElement("chips-2")
        advanceFrames(2)
        expect([menuOpen(), ...log]).toEqual(["closed", "chip blue"])
        open()
        magerie.injectClickOnElement("chips-more")
        advanceFrames(2)
        expect([menuOpen(), ...log]).toEqual(["closed", "more"])
    })

    test("a submenu row opens its list beside the menu on hover; an item there fires and closes both", () => {
        open()
        magerie.injectHoverOnElement("context-menu-item-1")
        advanceFrames(2)
        expectElement("context-menu-submenu").toBeVisible()
        const menu = getRect("context-menu")
        const sub = getRect("context-menu-submenu")
        expect(sub.x >= menu.x + menu.width - 8).toBe(true)
        // Its first row lines up with the row that opened it.
        expect(Math.abs(getRect("context-menu-submenu-item-0").y - getRect("context-menu-item-1").y) <= 1).toBe(true)
        expectElement("context-menu-submenu-item-1-label").toMeetWCAG("AA")
        expect(auditLayout("context-menu-submenu").filter(i => i.severity === "error")).toHaveLength(0)
        // Hovering a plain row closes it again.
        magerie.injectHoverOnElement("context-menu-item-3")
        advanceFrames(2)
        expect(magerie.findElementByTestId("context-menu-submenu") ? "sub open" : "sub closed").toBe("sub closed")
        magerie.injectHoverOnElement("context-menu-item-1")
        advanceFrames(2)
        magerie.injectClickOnElement("context-menu-submenu-item-1")
        advanceFrames(2)
        expect([menuOpen(), ...log]).toEqual(["closed", "two"])
    })

    test("keys: the arrows reach the submenu row, Right opens it on its first item, Left closes it, Enter picks", () => {
        open()
        magerie.injectKey("ArrowDown", "ArrowDown")
        advanceFrames(1)
        magerie.injectKey("ArrowRight", "ArrowRight")
        advanceFrames(2)
        expectElement("context-menu-submenu").toBeVisible()
        magerie.injectKey("ArrowLeft", "ArrowLeft")
        advanceFrames(2)
        expect([magerie.findElementByTestId("context-menu-submenu") ? "sub open" : "sub closed", menuOpen()]).toEqual(["sub closed", "open"])
        magerie.injectKey("ArrowRight", "ArrowRight")
        advanceFrames(2)
        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.injectKey("Enter", "Enter")
        advanceFrames(2)
        expect([menuOpen(), ...log]).toEqual(["closed", "two"])
    })
})
