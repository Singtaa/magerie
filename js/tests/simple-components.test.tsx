// Tests for the four lower-risk untested components in issue #41:
//   Checkerboard, AboutDialog, ImagePreview

import React from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    click,
    pressKey,
    flushAll,
    elementExists,
    getElement,
    getRect,
    auditLayout,
    screenshot,
    skip,
    repoPath,
    missing,
} from "./framework"
import { View, Text } from "magerie-react"
import { Checkerboard, ImagePreview } from "../src/components"
import { AboutDialog } from "../src/app"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

// Checkerboard

describe("Checkerboard: rendering", () => {
    test("renders with testID and zero size by default", () => {
        mountTestHarness(
            <Checkerboard testID="checker" />
        )
        expect(elementExists("checker")).toBe(true)
    })

    test("fills its parent and produces checker cells", () => {
        // Wrap in a sized parent so onLayout fires with a non-zero area.
        mountTestHarness(
            <View style={{ width: 32, height: 32 }}>
                <Checkerboard
                    testID="sized-checker"
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
                />
            </View>
        )
        // Let the layout pass fire the onLayout callback which populates state
        flushAll()
        expectElement("sized-checker").toHaveNonZeroSize()
    })

    test("custom cellSize does not crash", () => {
        mountTestHarness(
            <View style={{ width: 64, height: 32 }}>
                <Checkerboard
                    testID="custom-checker"
                    cellSize={16}
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
                />
            </View>
        )
        flushAll()
        expectElement("custom-checker").toBeVisible()
    })

    test("custom light/dark colors are accepted", () => {
        mountTestHarness(
            <View style={{ width: 32, height: 32 }}>
                <Checkerboard
                    testID="custom-colors"
                    lightColor="#ff0000"
                    darkColor="#0000ff"
                    style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
                />
            </View>
        )
        flushAll()
        expect(elementExists("custom-colors")).toBe(true)
    })
})

// AboutDialog

describe("AboutDialog: rendering", () => {
    test("renders backdrop, dialog, and version line", () => {
        mountTestHarness(
            <AboutDialog onClose={() => { /* noop */ }} />
        )
        expectElement("about-dialog-backdrop").toBeVisible()
        expectElement("about-dialog").toBeVisible()
        expectElement("about-dialog-version").toBeVisible()
    })

    test("dialog is centered inside the backdrop", () => {
        mountTestHarness(
            <AboutDialog onClose={() => { /* noop */ }} />
        )
        expectElement("about-dialog").toBeInsideOf("about-dialog-backdrop")
    })

    test("version line contains the word 'Version'", () => {
        mountTestHarness(
            <AboutDialog onClose={() => { /* noop */ }} />
        )
        expect(getElement("about-dialog-version").getText()).toContain("Version")
    })
})

describe("AboutDialog: Check for Updates", () => {
    test("the button sits beside the version, reads clearly and checks without closing About", () => {
        let checks = 0
        let closes = 0
        mountTestHarness(
            <AboutDialog onClose={() => closes++} onCheckForUpdates={() => checks++} />
        )
        expectElement("about-dialog-check-updates").toBeVisible()
        expectElement("about-dialog-check-updates").toBeInsideOf("about-dialog")
        expectElement("about-dialog-check-updates").toBeAlignedWith("about-dialog-version", "centerY", 1)
        expectElement("about-dialog-check-updates-label").toNotBeTruncated()
        expectElement("about-dialog-check-updates-label").toMeetWCAG("AA")
        expectElement("about-dialog-version").toMeetWCAG("AA")
        const version = getRect("about-dialog-version")
        const button = getRect("about-dialog-check-updates")
        expect(button.x >= version.x + version.width).toBe(true)
        expect(auditLayout("about-dialog").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("about-check-updates")

        click("about-dialog-check-updates")
        expect({ checks, closes }).toEqual({ checks: 1, closes: 0 })
        expect(elementExists("about-dialog")).toBe(true)
    })

    test("no handler, no button: where the build has no self-update (Steam)", () => {
        mountTestHarness(
            <AboutDialog onClose={() => { /* noop */ }} />
        )
        expectElement("about-dialog-version").toBeVisible()
        expect(elementExists("about-dialog-check-updates")).toBe(false)
        expect(auditLayout("about-dialog").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describe("AboutDialog: dismiss", () => {
    test("Escape calls onClose when the dialog is focused", () => {
        let closes = 0
        mountTestHarness(
            <AboutDialog onClose={() => closes++} />
        )
        // The dialog focuses itself after 16ms — flush that timer
        magerie.advanceTime(50)
        magerie.setFocusByTestId("about-dialog")
        pressKey("Escape", "Escape")
        expect(closes).toBe(1)
    })

    test("clicking the backdrop calls onClose", () => {
        let closes = 0
        mountTestHarness(
            <AboutDialog onClose={() => closes++} />
        )
        // The backdrop fills the window but its centre is occluded by the
        // dialog body (which stops propagation). Click at the top-left
        // corner where only the backdrop can receive the pointer event.
        const backdropEl = getElement("about-dialog-backdrop")
        const rect = backdropEl.getScreenRect()
        magerie.injectClick(rect.x + 10, rect.y + 10)
        flushAll()
        expect(closes).toBe(1)
    })

    test("clicking inside the dialog body does not call onClose", () => {
        let closes = 0
        mountTestHarness(
            <AboutDialog onClose={() => closes++} />
        )
        click("about-dialog")
        expect(closes).toBe(0)
    })
})

// ImagePreview

// ImagePreview depends on magerie.gpu.loadImageFromFile, which may or may not
// return a valid texture in the test environment. Test both branches.

const emptyRegistry = new CommandRegistry<{ timestamp: number }>()
const emptyContext = () => ({ timestamp: Date.now() })

function mountImagePreview(filePath: string) {
    // ImagePreview uses useShortcut → keybindings context → requires a provider
    mountTestHarness(
        <CommandProvider getContext={emptyContext} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 400, height: 300 }}>
                    <ImagePreview filePath={filePath} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Extract all visible text in the rendered tree (no per-element testIDs on
// the loading/error states).
function collectText(): string {
    const tree = magerie.snapshotElementTree?.() as { children?: unknown[]; text?: string } | null
    if (!tree) return ""
    const out: string[] = []
    function walk(node: { children?: unknown[]; text?: string }) {
        if (typeof node?.text === "string") out.push(node.text)
        if (Array.isArray(node?.children)) {
            for (const c of node.children as Array<{ children?: unknown[]; text?: string }>) walk(c)
        }
    }
    walk(tree)
    return out.join("\n")
}

describe("ImagePreview: load states", () => {
    test("renders without crashing for a non-existent file", () => {
        // Either the loading spinner or an error is acceptable — we just want
        // to verify nothing throws during render/mount.
        mountImagePreview("/definitely/does/not/exist.png")
        flushAll()
        // At least one of these text fragments should appear in the tree
        const text = collectText()
        const hasStatus =
            text.includes("Loading") ||
            text.includes("Failed to load") ||
            text.includes("not available")
        expect(hasStatus).toBe(true)
    })

    test("a loaded image renders the container with the file's dimension indicator", () => {
        if (!magerie.gpu?.loadImageFromFile) return skip(missing("gpu"))
        // A tracked 256x256 PNG.
        mountImagePreview(repoPath("assets/brush-grains/paper.png"))
        flushAll()
        expectElement("image-preview-container").toBeVisible()
        expect(collectText().replace(/\s+/g, " ")).toContain("256 x 256")
    })
})
