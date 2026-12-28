// ConfirmDialog Tests
// Tests the confirmation dialog component

import React, { useState } from "react"
import { describe, test, expect } from "./framework"
import { View, Text, ConfirmDialog, Pressable } from "magerie-react"
import { mountTestHarness, advanceFrames, click, elementExists, pressKey, getElement, getText, getRect, expectElement, auditLayout, stubNative } from "./framework"

// Declare magerie for direct API access
declare const magerie: {
    injectClickOnElement: (testId: string, options?: { offsetX?: number; offsetY?: number }) => boolean
    injectClick: (x: number, y: number) => boolean
    findElementByTestId: (testId: string) => { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
    flushLayout: () => void
    setFocusByTestId: (testId: string) => boolean
    getFocusedTestId: () => string | undefined
    platform: string
}

function TestHarness(props: { destructive?: boolean; enterConfirms?: boolean; cancelLabel?: string | null; secondary?: boolean } = {}) {
    const [showDialog, setShowDialog] = useState(false)
    const [result, setResult] = useState<string>("")

    return (
        <View testID="test-harness" style={{ flex: 1, padding: 20 }}>
            <Pressable
                testID="trigger-button"
                onPress={() => setShowDialog(true)}
            >
                <Text>Show Dialog</Text>
            </Pressable>

            <Text testID="result-text">{result}</Text>

            {showDialog && (
                <ConfirmDialog
                    title="Delete File?"
                    message="This action cannot be undone."
                    confirmLabel="Delete"
                    cancelLabel={props.cancelLabel === undefined ? "Cancel" : props.cancelLabel}
                    destructive={props.destructive ?? true}
                    enterConfirms={props.enterConfirms}
                    secondaryConfirmLabel={props.secondary ? "Keep Both" : undefined}
                    onSecondaryConfirm={props.secondary ? () => { setShowDialog(false); setResult("secondary") } : undefined}
                    onConfirm={() => {
                        setShowDialog(false)
                        setResult("confirmed")
                    }}
                    onCancel={() => {
                        setShowDialog(false)
                        setResult("cancelled")
                    }}
                />
            )}
        </View>
    )
}

describe("ConfirmDialog", () => {
    test("shows dialog when triggered", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Initially dialog should not be visible
        expect(elementExists("confirm-dialog")).toBe(false)

        click("trigger-button")
        advanceFrames(3)

        // Dialog should now be visible
        expect(elementExists("confirm-dialog")).toBe(true)
        expect(elementExists("confirm-dialog-confirm")).toBe(true)
        expect(elementExists("confirm-dialog-cancel")).toBe(true)
    })

    test("clicking confirm button calls onConfirm", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Show dialog
        click("trigger-button")
        advanceFrames(3)

        // Click confirm button
        click("confirm-dialog-confirm")
        advanceFrames(3)

        // Dialog should be closed and result should be "confirmed"
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("confirmed")
    })

    test("clicking cancel button calls onCancel", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Show dialog
        click("trigger-button")
        advanceFrames(3)

        // Click cancel button
        click("confirm-dialog-cancel")
        advanceFrames(3)

        // Dialog should be closed and result should be "cancelled"
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("clicking backdrop calls onCancel", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Show dialog
        click("trigger-button")
        advanceFrames(3)

        // Get backdrop bounds to click in a corner (away from centered dialog)
        const backdropRect = magerie.findElementByTestId("confirm-dialog-backdrop")?.getScreenRect?.()
        if (backdropRect) {
            // Click near top-left corner of backdrop (x=10, y=10 in screen coords)
            magerie.injectClick(backdropRect.x + 10, backdropRect.y + 10)
        } else {
            // Fallback: try offset approach
            magerie.injectClickOnElement("confirm-dialog-backdrop", { offsetX: -300, offsetY: -200 })
        }
        magerie.flushLayout()
        advanceFrames(3)

        // Dialog should be closed and result should be "cancelled"
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("pressing Escape key calls onCancel", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Show dialog
        click("trigger-button")
        advanceFrames(3)

        // Dialog should be visible and focused
        expect(elementExists("confirm-dialog")).toBe(true)

        pressKey("Escape", "Escape")
        advanceFrames(3)

        // Dialog should be closed and result should be "cancelled"
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("pressing Enter key calls onConfirm", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Show dialog
        click("trigger-button")
        advanceFrames(3)

        // Dialog should be visible and focused
        expect(elementExists("confirm-dialog")).toBe(true)

        pressKey("Enter", "Enter")
        advanceFrames(3)

        // Dialog should be closed and result should be "confirmed"
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("confirmed")
    })

    test("enterConfirms={false}: Enter cancels, the confirm button still confirms", () => {
        mountTestHarness(<TestHarness enterConfirms={false} />)
        advanceFrames(2)
        click("trigger-button")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(true)
        pressKey("Enter", "Enter")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")

        click("trigger-button")
        advanceFrames(3)
        expect(click("confirm-dialog-confirm")).toBe(true)
        advanceFrames(3)
        expect(getText("result-text")).toBe("confirmed")
    })

    test("cancelLabel={null}: one button; Escape still cancels", () => {
        mountTestHarness(<TestHarness cancelLabel={null} destructive={false} />)
        advanceFrames(2)
        click("trigger-button")
        advanceFrames(3)
        expectElement("confirm-dialog-confirm").toBeVisible()
        expect(elementExists("confirm-dialog-cancel")).toBe(false)
        expect(auditLayout("confirm-dialog").filter(i => i.severity === "error")).toHaveLength(0)
        pressKey("Escape", "Escape")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })
})

// Harness with a focusable "board" stand-in so we can assert focus is handed
// back when the dialog closes. The trigger is a plain (non-focusable)
// Pressable, so clicking it does NOT move focus off the anchor — mirroring the
// editor where node-graph keeps focus while the recovery dialog appears.
function FocusRestoreHarness() {
    const [show, setShow] = useState(false)

    return (
        <View testID="focus-root" style={{ flex: 1, padding: 20 }}>
            <View testID="focus-anchor" focusable={true} style={{ width: 20, height: 20 }} />
            <Pressable testID="open-dialog" onPress={() => setShow(true)}>
                <Text>Open</Text>
            </Pressable>

            {show && (
                <ConfirmDialog
                    title="Recover Document?"
                    message="Magerie did not shut down cleanly."
                    confirmLabel="Restore"
                    cancelLabel="Dismiss"
                    onConfirm={() => setShow(false)}
                    onCancel={() => setShow(false)}
                />
            )}
        </View>
    )
}

describe("ConfirmDialog - Focus restore", () => {
    test("returns focus to the previously focused element after Dismiss", () => {
        mountTestHarness(<FocusRestoreHarness />)
        advanceFrames(2)

        // The board-like anchor holds focus before the dialog opens.
        magerie.setFocusByTestId("focus-anchor")
        expect(magerie.getFocusedTestId()).toBe("focus-anchor")

        // Open the dialog; it grabs focus for its own keyboard handling.
        click("open-dialog")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(true)
        expect(magerie.getFocusedTestId()).toBe("confirm-dialog")

        // Dismiss. Focus must return to the anchor — not stay stranded on the
        // unmounted dialog, which would leave global shortcuts (Tab to open the
        // Omni menu) dead until the next click on the board.
        click("confirm-dialog-cancel")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.getFocusedTestId()).toBe("focus-anchor")
    })

    test("returns focus to the previously focused element after confirm", () => {
        mountTestHarness(<FocusRestoreHarness />)
        advanceFrames(2)

        magerie.setFocusByTestId("focus-anchor")
        click("open-dialog")
        advanceFrames(3)
        expect(magerie.getFocusedTestId()).toBe("confirm-dialog")

        click("confirm-dialog-confirm")
        advanceFrames(3)
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.getFocusedTestId()).toBe("focus-anchor")
    })
})

// The buttons in the platform's own order, as its own dialogs have them:
// the Mac ends on the main button, Windows starts with it. Enter and Escape
// do the same on both.
describe("ConfirmDialog - Button order follows the platform", () => {
    const order = () => ["confirm-dialog-confirm", "confirm-dialog-secondary", "confirm-dialog-cancel"]
        .map(id => ({ id, x: getRect(id).x }))
        .sort((a, b) => a.x - b.x)
        .map(b => b.id.replace("confirm-dialog-", ""))
    for (const [platform, want] of [["macos", ["cancel", "secondary", "confirm"]], ["windows", ["confirm", "secondary", "cancel"]]] as const) {
        test(`${platform}: ${want.join(", ")}, left to right; Enter still confirms and Escape still cancels`, () => {
            stubNative(magerie, "platform", platform)
            mountTestHarness(<TestHarness secondary />)
            advanceFrames(2)
            click("trigger-button")
            advanceFrames(3)
            expect(order()).toEqual([...want])
            expectElement("confirm-dialog-confirm").toBeInsideOf("confirm-dialog")
            expectElement("confirm-dialog-cancel").toBeInsideOf("confirm-dialog")
            expect(auditLayout("confirm-dialog").filter(i => i.severity === "error")).toHaveLength(0)
            pressKey("Enter", "Enter")
            advanceFrames(3)
            expect(getText("result-text")).toBe("confirmed")
            click("trigger-button")
            advanceFrames(3)
            pressKey("Escape", "Escape")
            advanceFrames(3)
            expect(getText("result-text")).toBe("cancelled")
        })
    }
})

describe("ConfirmDialog - Layout", () => {
    test("dialog has correct structure when open", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        // Dialog visible with minimum width
        expectElement("confirm-dialog").toBeVisible()
        expectElement("confirm-dialog").toHaveNonZeroSize()
        expectElement("confirm-dialog").toHaveRect({ width: { min: 200 } })
        // Buttons visible, contained, and side-by-side
        expectElement("confirm-dialog-confirm").toBeVisible()
        expectElement("confirm-dialog-confirm").toBeInsideOf("confirm-dialog")
        expectElement("confirm-dialog-cancel").toBeVisible()
        expectElement("confirm-dialog-cancel").toBeInsideOf("confirm-dialog")
        // In the order of the platform it runs on (the next suite pins both).
        if (magerie.platform === "windows") expectElement("confirm-dialog-cancel").toBeRightOf("confirm-dialog-confirm")
        else expectElement("confirm-dialog-confirm").toBeRightOf("confirm-dialog-cancel")
        // Text contrast
        expectElement("confirm-dialog").toMeetWCAG("AA")
        const errors = auditLayout("confirm-dialog").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    // The labels on the filled buttons: the container check above never
    // reached them, and dark text on the red `error` fill was 4.33:1.
    for (const destructive of [true, false]) {
        test(`the ${destructive ? "destructive" : "primary"} confirm label and the cancel label meet AA on their fills`, () => {
            mountTestHarness(<TestHarness destructive={destructive} />)
            advanceFrames(2)
            click("trigger-button")
            advanceFrames(3)
            expectElement("confirm-dialog-confirm-label").toBeVisible()
            expectElement("confirm-dialog-confirm-label").toMeetWCAG("AA")
            expectElement("confirm-dialog-cancel-label").toMeetWCAG("AA")
        })
    }
})
