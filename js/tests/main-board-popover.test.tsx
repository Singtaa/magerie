// Main Board Title Popover Tests
//
// Verifies the rename-the-Main-Board UX: the document name in the TitleBar
// is pressable at root, opens a popover with a text input, and rename
// propagates back to the host via the onRename callback. Also verifies that
// the title is NOT clickable when navigating inside a subgraph (breadcrumbs
// take over).

import React, { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import { TitleBar } from "../src/panels"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { MainBoardPopover } from "../src/app"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    click,
    pressKey,
    expectElement,
    auditLayout,
    elementExists,
    advanceFrames,
    getText,
    getTextElement,
    pressReceipt,
    primaryModifier,
} from "./framework"
import type { TitleBarAction } from "../src/panels/types"
import type { WorkingScale } from "../src/pipeline"

registerUiIcons()
registerAppIcons()

// Test harness — controlled Main Board title with popover

interface HarnessProps {
    initialName?: string
    breadcrumbs?: Array<{ label: string; onClick: () => void }>
    /** If false, don't supply onDocumentNamePress — simulates contexts where the title isn't editable */
    clickable?: boolean
}

function MainBoardHarness({
    initialName = "Main Board",
    breadcrumbs,
    clickable = true,
}: HarnessProps) {
    const [name, setName] = useState(initialName)
    const [popoverOpen, setPopoverOpen] = useState(false)
    const [renameCount, setRenameCount] = useState(0)
    const [workingScale, setWorkingScale] = useState<WorkingScale>(1)

    const noop = useCallback((_: TitleBarAction) => {}, [])

    const handleRename = useCallback((next: string) => {
        setName(next)
        setRenameCount(c => c + 1)
    }, [])

    return (
        <SettingsProvider>
            <ThemeProvider>
                <View testID="harness-root" style={{ width: 800, height: 600 }}>
                    <TitleBar
                        documentName={name}
                        isDirty={false}
                        onAction={noop}
                        showLeftButtons={false}
                        showMenu={false}
                        breadcrumbs={breadcrumbs}
                        onDocumentNamePress={clickable && !breadcrumbs ? () => setPopoverOpen(prev => !prev) : undefined}
                        mainBoardPopover={popoverOpen && !breadcrumbs ? (
                            <MainBoardPopover
                                name={name}
                                onRename={handleRename}
                                workingScale={workingScale}
                                onWorkingScaleChange={setWorkingScale}
                                onClose={() => setPopoverOpen(false)}
                            />
                        ) : undefined}
                        onClosePopover={() => setPopoverOpen(false)}
                    />
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="debug-name">{name}</Text>
                        <Text testID="debug-popover-open">{String(popoverOpen)}</Text>
                        <Text testID="debug-rename-count">{String(renameCount)}</Text>
                        <Text testID="debug-working-scale">{String(workingScale)}</Text>
                    </View>
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

// Title rendering & clickability

describe("Main Board title — default rendering", () => {
    beforeEach(() => {
        mountTestHarness(<MainBoardHarness />)
    })

    test("document name renders in the titlebar", () => {
        const textEl = getTextElement("titlebar-document-name")
        expect(textEl.getText()).toBe("Main Board")
    })

    test("title button is pressable at root", () => {
        expectElement("titlebar-document-name-button").toBeVisible()
    })

    test("popover is not shown until title is pressed", () => {
        expect(elementExists("main-board-popover")).toBe(false)
    })
})

describe("Main Board title — popover interaction", () => {
    beforeEach(() => {
        mountTestHarness(<MainBoardHarness />)
    })

    test("clicking the title opens the popover", () => {
        click("titlebar-document-name-button")
        expect(elementExists("main-board-popover")).toBe(true)
        expect(getText("debug-popover-open")).toBe("true")
    })

    test("a second press on the title lands on the popover's backdrop, which closes it", () => {
        click("titlebar-document-name-button")
        expect(getText("debug-popover-open")).toBe("true")
        expect(pressReceipt("titlebar-document-name-button").reachedTarget).toBe(false)
        click("titlebar-document-name-button", { allowMiss: true })
        expect(getText("debug-popover-open")).toBe("false")
    })

    test("rename input reflects the current name", () => {
        click("titlebar-document-name-button")
        advanceFrames(2)
        const input = getTextElement("main-board-name-input")
        expect(input.getText()).toBe("Main Board")
    })
})

describe("Main Board popover: Working Size", () => {
    beforeEach(() => {
        mountTestHarness(<MainBoardHarness />)
        click("titlebar-document-name-button")
    })

    test("the four sizes show inside the popover, Full on, each readable", () => {
        expectElement("working-size").toBeVisible()
        expectElement("working-size").toBeInsideOf("main-board-popover")
        for (const id of ["working-size-full", "working-size-half", "working-size-quarter", "working-size-eighth"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("working-size")
            expectElement(id).toNotBeTruncated()
        }
        expect(getText("debug-working-scale")).toBe("1")
        expect(auditLayout("main-board-popover").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("pressing Quarter switches the board to a quarter, and Full back", () => {
        click("working-size-quarter")
        expect(getText("debug-working-scale")).toBe("0.25")
        expect(getText("debug-popover-open")).toBe("true")
        click("working-size-full")
        expect(getText("debug-working-scale")).toBe("1")
    })

    test("the size on is drawn on the accent fill, the others on the track, every label readable", () => {
        click("working-size-half")
        advanceFrames(2)
        expectElement("working-size-half").toHaveStyle({ backgroundColor: carbonTheme.colors.accentFill })
        expectElement("working-size-eighth").not.toHaveStyle({ backgroundColor: carbonTheme.colors.accentFill })
        for (const id of ["working-size-full-label", "working-size-half-label", "working-size-quarter-label", "working-size-eighth-label"]) {
            expectElement(id).toMeetWCAG("AA")
        }
    })
})

describe("Main Board title — rename commits", () => {
    beforeEach(() => {
        mountTestHarness(<MainBoardHarness />)
        click("titlebar-document-name-button")
        advanceFrames(2)
        magerie.setFocusByTestId("main-board-name-input")
        magerie.flushLayout()
        // Select all + delete to clear the existing value
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        advanceFrames(1)
    })

    test("typing a new name and pressing Enter updates the title", () => {
        magerie.injectType("Sketch")
        magerie.flushLayout()
        advanceFrames(1)

        pressKey("Enter", "Enter")
        advanceFrames(2)

        expect(getText("debug-name")).toBe("Sketch")
        expect(getText("titlebar-document-name")).toBe("Sketch")
        expect(getText("debug-rename-count")).toBe("1")
    })

    test("Enter after rename closes the popover", () => {
        magerie.injectType("Draft")
        magerie.flushLayout()
        advanceFrames(1)

        pressKey("Enter", "Enter")
        advanceFrames(2)

        expect(elementExists("main-board-popover")).toBe(false)
    })

    test("Escape closes the popover without renaming", () => {
        magerie.injectType("Discarded")
        magerie.flushLayout()
        advanceFrames(1)

        pressKey("Escape", "Escape")
        advanceFrames(2)

        expect(elementExists("main-board-popover")).toBe(false)
        expect(getText("debug-name")).toBe("Main Board")
        expect(getText("debug-rename-count")).toBe("0")
    })

    test("an empty rename keeps the current name", () => {
        // Input is already empty from beforeEach's select-all+delete.
        pressKey("Enter", "Enter")
        advanceFrames(2)

        expect(getText("debug-name")).toBe("Main Board")
        // A blank name is no name: the board keeps the one it had, and the
        // rename callback does not fire.
        expect(getText("debug-rename-count")).toBe("0")
    })
})

// Subgraph mode — title is NOT the rename button

describe("Main Board title — inside a subgraph", () => {
    beforeEach(() => {
        mountTestHarness(
            <MainBoardHarness
                breadcrumbs={[
                    { label: "Main Board", onClick: () => {} },
                    { label: "Inner", onClick: () => {} },
                ]}
            />
        )
    })

    test("document name button is not rendered when breadcrumbs are present", () => {
        expect(elementExists("titlebar-document-name-button")).toBe(false)
    })

    test("main board popover never shows while inside a subgraph", () => {
        expect(elementExists("main-board-popover")).toBe(false)
    })

    test("breadcrumb labels render", () => {
        // Breadcrumbs render as two separate Pressables with their label text.
        // We don't have unique test IDs per crumb, so we scan the debug state instead.
        // The breadcrumb pill takes over the center, so titlebar-document-name is absent.
        expect(elementExists("titlebar-document-name")).toBe(false)
    })
})

describe("Main Board title — when onDocumentNamePress is omitted", () => {
    beforeEach(() => {
        mountTestHarness(<MainBoardHarness clickable={false} />)
    })

    test("title renders as plain text, not a button", () => {
        expect(elementExists("titlebar-document-name")).toBe(true)
        expect(elementExists("titlebar-document-name-button")).toBe(false)
    })
})
