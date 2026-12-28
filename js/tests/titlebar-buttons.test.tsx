// TitleBar Tools + Meta Pill Tests
//
// Tests for the new TitleBar layout: left meta pill (kebab + Playback + Snap)
// and right tools pill (Pointer, Brush, Smudge, Eraser, Pen, Laser, Lasso)
// with mutual-exclusive selection. Transform is a sub-state of the Lasso
// tool — not in this pill — see lasso-toolbar-transform.test.tsx.

import React, { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import { TitleBar, PLAYBACK_EXPAND_DURATION_MS } from "../src/panels"

// Safety margin above the transition duration so the rect read happens after
// the animation settles regardless of frame quantization.
const EXPAND_SETTLE_MS = PLAYBACK_EXPAND_DURATION_MS + 100
import type { ActiveTool } from "../src/document"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { hasIcon } from "../src/components/Icon"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    click,
    rightClick,
    getElement,
    getText,
    getRect,
    expectElement,
    auditLayout,
    stubNative,
    pressReceipt,
} from "./framework"
import { elementExists } from "./framework/utils"
import type { TitleBarAction } from "../src/panels/types"

registerUiIcons()
registerAppIcons()

function TitleBarTestHarness({
    initialTool = "pointer" as ActiveTool,
    initialIsPlaying = false,
    initialSnap = false,
    initialGridSize = 20,
    initialGridMajorEvery = 5,
    disabledTools,
}: {
    initialTool?: ActiveTool
    initialIsPlaying?: boolean
    initialSnap?: boolean
    initialGridSize?: number
    initialGridMajorEvery?: number
    disabledTools?: ReadonlySet<ActiveTool>
}) {
    const [lastAction, setLastAction] = useState("none")
    const [actionCount, setActionCount] = useState(0)
    const [activeTool, setActiveTool] = useState<ActiveTool>(initialTool)
    const [isPlaying, setIsPlaying] = useState(initialIsPlaying)
    const [snap, setSnap] = useState(initialSnap)
    const [gridSize, setGridSize] = useState(initialGridSize)
    const [gridMajorEvery, setGridMajorEvery] = useState(initialGridMajorEvery)

    const handleAction = useCallback((action: TitleBarAction) => {
        setLastAction(action.type)
        setActionCount(c => c + 1)
        if (action.type === "setActiveTool") setActiveTool(action.tool)
        else if (action.type === "togglePlayback") setIsPlaying(s => !s)
        else if (action.type === "stopPlayback") setIsPlaying(false)
        else if (action.type === "setSnapToGrid") setSnap(action.enabled)
        else if (action.type === "setGridSize") setGridSize(action.size)
        else if (action.type === "setGridMajorEvery") setGridMajorEvery(action.count)
    }, [])

    return (
        <SettingsProvider>
            <ThemeProvider>
                <View testID="harness-root" style={{ width: 1200, height: 600 }}>
                    <TitleBar
                        documentName="Test Document"
                        isDirty={false}
                        onAction={handleAction}
                        activeTool={activeTool}
                        disabledTools={disabledTools}
                        isPlaying={isPlaying}
                        gridSnapEnabled={snap}
                        gridSize={gridSize}
                        gridMajorEvery={gridMajorEvery}
                    />
                    {/* Off-screen debug mirrors — standard debug pattern. */}
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="debug-last-action">{lastAction}</Text>
                        <Text testID="debug-action-count">{String(actionCount)}</Text>
                        <Text testID="debug-active-tool">{activeTool}</Text>
                        <Text testID="debug-is-playing">{String(isPlaying)}</Text>
                        <Text testID="debug-snap">{String(snap)}</Text>
                        <Text testID="debug-grid-size">{String(gridSize)}</Text>
                        <Text testID="debug-grid-major">{String(gridMajorEvery)}</Text>
                    </View>
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

// Standalone slots that render directly in the pill. Paint (brush/eraser/
// smudge), Retouch (clone/heal/spot), and Annotate (pen/laser) collapse into
// group slots whose members live in a flyout — see the "Tool groups" block.
const STANDALONE_TOOLS: ActiveTool[] = ["pointer", "lasso"]
const GROUP_SLOTS = ["paint", "retouch", "annotate"]

describe("TitleBar - Icon Registration", () => {
    test("ui-palette icon is registered", () => { expect(hasIcon("ui-palette")).toBe(true) })
    test("ui-smudge icon is registered", () => { expect(hasIcon("ui-smudge")).toBe(true) })
    test("ui-clone icon is registered", () => { expect(hasIcon("ui-clone")).toBe(true) })
    test("ui-heal icon is registered", () => { expect(hasIcon("ui-heal")).toBe(true) })
    test("ui-spot icon is registered", () => { expect(hasIcon("ui-spot")).toBe(true) })
    test("ui-eraser icon is registered", () => { expect(hasIcon("ui-eraser")).toBe(true) })
    test("ui-pen icon is registered", () => { expect(hasIcon("ui-pen")).toBe(true) })
    test("ui-laser-pointer icon is registered", () => { expect(hasIcon("ui-laser-pointer")).toBe(true) })
    test("ui-lasso icon is registered", () => { expect(hasIcon("ui-lasso")).toBe(true) })
    test("ui-transform icon is registered", () => { expect(hasIcon("ui-transform")).toBe(true) })
    test("ui-select icon is registered", () => { expect(hasIcon("ui-select")).toBe(true) })
    test("ui-playback icon is registered", () => { expect(hasIcon("ui-playback")).toBe(true) })
    test("ui-grid icon is registered", () => { expect(hasIcon("ui-grid")).toBe(true) })
})

describe("TitleBar - Tools Pill", () => {
    beforeEach(() => {
        mountTestHarness(<TitleBarTestHarness />)
    })

    test("tools pill renders standalone tools + group slots", () => {
        expect(getElement("titlebar-tools-pill")).toBeDefined()
        for (const tool of STANDALONE_TOOLS) {
            expect(getElement(`titlebar-tool-${tool}`)).toBeDefined()
        }
        for (const group of GROUP_SLOTS) {
            expect(getElement(`titlebar-tool-group-${group}`)).toBeDefined()
        }
        // Group members are not top-level — they live in the flyout (closed here).
        expect(elementExists("titlebar-tool-eraser")).toBe(false)
        expect(elementExists("titlebar-tool-clone")).toBe(false)
        // Transform is not in this pill — it lives in the LassoToolbar.
        expect(elementExists("titlebar-tool-transform")).toBe(false)
    })

    test("clicking a standalone tool dispatches setActiveTool", () => {
        click("titlebar-tool-lasso")
        expect(getElement("debug-last-action").getText()).toBe("setActiveTool")
        expect(getElement("debug-active-tool").getText()).toBe("lasso")
    })

    test("clicking a group slot selects its face tool", () => {
        // Paint group's default face is brush; retouch's is clone.
        click("titlebar-tool-group-paint")
        expect(getElement("debug-last-action").getText()).toBe("setActiveTool")
        expect(getElement("debug-active-tool").getText()).toBe("brush")
        click("titlebar-tool-group-retouch")
        expect(getElement("debug-active-tool").getText()).toBe("clone")
    })

    test("selecting a tool replaces the previous selection (mutex)", () => {
        click("titlebar-tool-group-paint")
        expect(getElement("debug-active-tool").getText()).toBe("brush")
        click("titlebar-tool-lasso")
        expect(getElement("debug-active-tool").getText()).toBe("lasso")
        click("titlebar-tool-pointer")
        expect(getElement("debug-active-tool").getText()).toBe("pointer")
    })
})

describe("TitleBar - Tool groups (flyout)", () => {
    beforeEach(() => {
        mountTestHarness(<TitleBarTestHarness />)
    })

    test("re-clicking an active group opens its flyout", () => {
        // First click selects the face (brush) — flyout stays closed.
        click("titlebar-tool-group-paint")
        expect(elementExists("titlebar-tool-flyout-paint")).toBe(false)
        // Second click (group now active) opens the flyout with all members.
        click("titlebar-tool-group-paint")
        expect(getElement("titlebar-tool-flyout-paint")).toBeDefined()
        expect(getElement("titlebar-tool-brush")).toBeDefined()
        expect(getElement("titlebar-tool-eraser")).toBeDefined()
        expect(getElement("titlebar-tool-smudge")).toBeDefined()
    })

    test("right-clicking a group opens its flyout without selecting", () => {
        rightClick("titlebar-tool-group-retouch")
        expect(getElement("titlebar-tool-flyout-retouch")).toBeDefined()
        // No tool change — right-click only reveals the flyout.
        expect(getElement("debug-active-tool").getText()).toBe("pointer")
    })

    test("selecting a flyout member activates it and closes the flyout", () => {
        click("titlebar-tool-group-paint")  // select face (brush)
        click("titlebar-tool-group-paint")  // open flyout
        click("titlebar-tool-eraser")
        expect(getElement("debug-active-tool").getText()).toBe("eraser")
        expect(elementExists("titlebar-tool-flyout-paint")).toBe(false)
    })

    test("the selected member becomes the group's face", () => {
        // Pick smudge from the flyout...
        click("titlebar-tool-group-paint")
        click("titlebar-tool-group-paint")
        click("titlebar-tool-smudge")
        expect(getElement("debug-active-tool").getText()).toBe("smudge")
        // ...switch away, then a single click on the slot returns to smudge.
        click("titlebar-tool-pointer")
        expect(getElement("debug-active-tool").getText()).toBe("pointer")
        click("titlebar-tool-group-paint")
        expect(getElement("debug-active-tool").getText()).toBe("smudge")
    })

    test("clicking the backdrop dismisses the flyout", () => {
        rightClick("titlebar-tool-group-paint")
        expect(getElement("titlebar-tool-flyout-paint")).toBeDefined()
        click("titlebar-tool-flyout-backdrop")
        expect(elementExists("titlebar-tool-flyout-paint")).toBe(false)
    })

    test("retouch flyout holds clone, heal, and spot", () => {
        rightClick("titlebar-tool-group-retouch")
        expect(getElement("titlebar-tool-clone")).toBeDefined()
        expect(getElement("titlebar-tool-heal")).toBeDefined()
        expect(getElement("titlebar-tool-spot")).toBeDefined()
        click("titlebar-tool-heal")
        expect(getElement("debug-active-tool").getText()).toBe("heal")
    })

    test("annotate flyout holds pen and laser", () => {
        rightClick("titlebar-tool-group-annotate")
        expect(getElement("titlebar-tool-pen")).toBeDefined()
        expect(getElement("titlebar-tool-laser")).toBeDefined()
        click("titlebar-tool-laser")
        expect(getElement("debug-active-tool").getText()).toBe("laser")
        // The annotate slot's face now reflects laser; a plain click re-selects it.
        click("titlebar-tool-pointer")
        click("titlebar-tool-group-annotate")
        expect(getElement("debug-active-tool").getText()).toBe("laser")
    })

    test("group slots are contained in the tools pill", () => {
        expectElement("titlebar-tool-group-paint").toBeInsideOf("titlebar-tools-pill")
        expectElement("titlebar-tool-group-retouch").toBeInsideOf("titlebar-tools-pill")
        expectElement("titlebar-tool-group-paint").toHaveNonZeroSize()
    })

    test("open flyout is visible and the layout audit stays clean", () => {
        // Pin the window so the flyout's absolute bounds are deterministic — a
        // short window leaked from an earlier test file would clip it and trip
        // the audit.
        magerie.setWindowSize(1000, 600)
        rightClick("titlebar-tool-group-paint")
        expectElement("titlebar-tool-flyout-paint").toBeVisible()
        expectElement("titlebar-tool-eraser").toBeVisible()
        expectElement("titlebar-tool-smudge").toBeVisible()
        // titlebar-playback-expand is intentionally width-0 while playback is
        // idle (it unfurls on play); that collapse is pre-existing and benign.
        const errors = auditLayout("harness-root")
            .filter(i => i.severity === "error" && i.testId !== "titlebar-playback-expand")
        expect(JSON.stringify(errors, null, 2)).toBe("[]")
    })
})

describe("TitleBar - Disabled tools", () => {
    test("a fully-disabled group slot does not dispatch setActiveTool", () => {
        // All paint members disabled -> the paint group slot is inert.
        const disabled = new Set<ActiveTool>(["brush", "eraser", "smudge"])
        mountTestHarness(<TitleBarTestHarness disabledTools={disabled} />)

        const before = getElement("debug-active-tool").getText()
        const beforeCount = parseInt(getElement("debug-action-count").getText(), 10)

        click("titlebar-tool-group-paint")
        // Right-click must not open the flyout for a fully-disabled group.
        rightClick("titlebar-tool-group-paint")

        const afterCount = parseInt(getElement("debug-action-count").getText(), 10)
        expect(afterCount).toBe(beforeCount)
        expect(getElement("debug-active-tool").getText()).toBe(before)
        expect(elementExists("titlebar-tool-flyout-paint")).toBe(false)
    })

    test("non-disabled tools still respond to clicks", () => {
        const disabled = new Set<ActiveTool>(["brush", "eraser", "smudge"])
        mountTestHarness(<TitleBarTestHarness disabledTools={disabled} />)

        click("titlebar-tool-lasso")
        expect(getElement("debug-active-tool").getText()).toBe("lasso")
        click("titlebar-tool-pointer")
        expect(getElement("debug-active-tool").getText()).toBe("pointer")
    })

    test("omitting disabledTools leaves all tools clickable", () => {
        mountTestHarness(<TitleBarTestHarness />)
        click("titlebar-tool-group-paint")
        expect(getElement("debug-active-tool").getText()).toBe("brush")
    })
})

describe("TitleBar - Meta Pill", () => {
    beforeEach(() => {
        mountTestHarness(<TitleBarTestHarness />)
    })

    test("meta pill renders with menu + playback + snap", () => {
        expect(getElement("titlebar-meta-pill")).toBeDefined()
        expect(getElement("titlebar-menu-button")).toBeDefined()
        expect(getElement("titlebar-playback-button")).toBeDefined()
        expect(getElement("titlebar-snap-grid-button")).toBeDefined()
    })

    test("playback button dispatches togglePlayback and flips isPlaying", () => {
        click("titlebar-playback-button")
        expect(getElement("debug-last-action").getText()).toBe("togglePlayback")
        expect(getElement("debug-is-playing").getText()).toBe("true")
    })

    test("playback pill is collapsed by default (expand wrapper has width 0)", () => {
        // Stop + time are always mounted inside a width-animated wrapper so
        // React doesn't tear down mid-animation; collapsed state = wrapper
        // width 0 + overflow:hidden clipping the (still-laid-out) children.
        expect(getRect("titlebar-playback-expand").width).toBe(0)
    })

    test("playing expands the pill (wrapper grows past 0 after animation)", () => {
        click("titlebar-playback-button")
        // Let the 250ms width transition complete (plus margin).
        magerie.advanceTime(EXPAND_SETTLE_MS)
        magerie.flushLayout()
        expect(getRect("titlebar-playback-expand").width).toBeGreaterThan(0)
    })

    test("time text renders in MM:SS.ss format and reads 00:00.00 at t=0", () => {
        // No playbackStore wired in this harness → currentTime defaults to 0.
        // formatPlaybackTime lives inside TitleBar.tsx and is exercised on
        // every render via the static `text=` prop. This locks in the format
        // (replacing coverage lost when playback-toolbar.test.tsx was deleted).
        expect(getElement("titlebar-playback-time-text").getText()).toBe("00:00.00")
    })

    test("clicking stop dispatches stopPlayback and collapses the pill", () => {
        // Expand fully first.
        click("titlebar-playback-button")
        magerie.advanceTime(EXPAND_SETTLE_MS)
        magerie.flushLayout()
        expect(getRect("titlebar-playback-expand").width).toBeGreaterThan(0)

        // Stop — fires action + flips isPlaying back to false.
        click("titlebar-playback-stop")
        expect(getElement("debug-last-action").getText()).toBe("stopPlayback")
        expect(getElement("debug-is-playing").getText()).toBe("false")

        // Wrapper animates back to width 0.
        magerie.advanceTime(EXPAND_SETTLE_MS)
        magerie.flushLayout()
        expect(getRect("titlebar-playback-expand").width).toBe(0)
    })

    test("snap button opens grid settings popover (no action dispatched)", () => {
        expect(elementExists("titlebar-grid-popover")).toBe(false)
        click("titlebar-snap-grid-button")
        expect(elementExists("titlebar-grid-popover")).toBe(true)
        // No action — opening the popover is a UI-only state change
        expect(getElement("debug-last-action").getText()).toBe("none")
    })

    test("clicking the snap toggle inside the popover dispatches setSnapToGrid", () => {
        click("titlebar-snap-grid-button")
        click("titlebar-grid-popover-snap-toggle")
        expect(getElement("debug-last-action").getText()).toBe("setSnapToGrid")
        expect(getElement("debug-snap").getText()).toBe("true")
    })

    test("a second press on the snap-grid button lands on the popover's backdrop, which closes it", () => {
        click("titlebar-snap-grid-button")
        expect(elementExists("titlebar-grid-popover")).toBe(true)
        expect(pressReceipt("titlebar-snap-grid-button").landedOn).toBe("titlebar-grid-popover-backdrop")
        click("titlebar-snap-grid-button", { allowMiss: true })
        expect(elementExists("titlebar-grid-popover")).toBe(false)
    })

    test("clicking the popover backdrop closes the popover", () => {
        click("titlebar-snap-grid-button")
        expect(elementExists("titlebar-grid-popover-backdrop")).toBe(true)
        click("titlebar-grid-popover-backdrop")
        expect(elementExists("titlebar-grid-popover")).toBe(false)
    })
})

// Windows' JS caption buttons, each a magerie.window op (stubbed: a real close
// ends the run). Rendered as Windows on both platforms, like the playback mirror.
describe("TitleBar - Windows caption buttons (audit M11)", () => {
    const calls: string[] = []

    beforeEach(() => {
        calls.length = 0
        stubNative(magerie, "platform", "windows")
        const realClose = magerie.window.close
        stubNative(magerie.window, "minimize", () => { calls.push("minimize") })
        stubNative(magerie.window, "maximize", () => { calls.push("maximize") })
        stubNative(magerie.window, "close", () => { calls.push("close") })
        // A press must never reach the real ops: refuse to run unstubbed.
        if (magerie.window.close === realClose) throw new Error("magerie.window.close could not be stubbed")
        mountTestHarness(<TitleBarTestHarness />)
    })

    test("minimize, maximize and close each call their window op once, and none is a board action", () => {
        click("titlebar-win-min")
        click("titlebar-win-max")
        click("titlebar-win-close")
        expect(calls).toEqual(["minimize", "maximize", "close"])
        expect(getText("debug-last-action")).toBe("none")
    })

    test("the three are 38x28, flush top-right, inside the titlebar, in min / max / close order", () => {
        const min = getRect("titlebar-win-min")
        const max = getRect("titlebar-win-max")
        const close = getRect("titlebar-win-close")
        for (const r of [min, max, close]) expect([r.width, r.height]).toEqual([38, 28])
        expect(min.x + min.width).toBeLessThanOrEqual(max.x + 0.5)
        expect(max.x + max.width).toBeLessThanOrEqual(close.x + 0.5)
        const root = getRect("harness-root")
        expect(Math.round(close.x + close.width)).toBe(Math.round(root.x + root.width))
        for (const id of ["titlebar-win-min", "titlebar-win-max", "titlebar-win-close"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("harness-root")
        }
    })
})

describe("TitleBar - Playback expand ordering (platform mirror)", () => {
    // The expand section holds [Stop, Time] in source order. On Mac the meta
    // pill grows to the right of Play, so `row` puts Stop next to Play and Time
    // trailing outward → Play | Stop | Time. On Windows the pill is mirrored
    // (`row-reverse`) and grows to the *left* of Play, so the inner section
    // mirrors too → Time | Stop | Play, keeping Stop pinned next to Play. These
    // guard the mirror so a stray `flexDirection: "row"` can't detach Stop from
    // Play (the bug that rendered Stop | Time | Play on Windows).
    const centerX = (testId: string) => {
        const r = getRect(testId)
        return r.x + r.width / 2
    }
    const expandPlayback = () => {
        click("titlebar-playback-button")
        magerie.advanceTime(EXPAND_SETTLE_MS)
        magerie.flushLayout()
    }

    test("macOS: Stop sits left of Time (Play Stop Time)", () => {
        const orig = magerie.platform
        try {
            magerie.platform = "macos"
            mountTestHarness(<TitleBarTestHarness />)
            expandPlayback()
            expect(getRect("titlebar-playback-expand").width).toBeGreaterThan(0)
            expect(centerX("titlebar-playback-stop")).toBeLessThan(centerX("titlebar-playback-time-text"))
        } finally {
            magerie.platform = orig
        }
    })

    test("Windows: Time sits left of Stop (Time Stop Play)", () => {
        const orig = magerie.platform
        try {
            magerie.platform = "windows"
            mountTestHarness(<TitleBarTestHarness />)
            expandPlayback()
            expect(getRect("titlebar-playback-expand").width).toBeGreaterThan(0)
            expect(centerX("titlebar-playback-time-text")).toBeLessThan(centerX("titlebar-playback-stop"))
        } finally {
            magerie.platform = orig
        }
    })
})

describe("TitleBar - Grid Settings Popover content", () => {
    beforeEach(() => {
        // Popover renders below the 56px titlebar plus its own contents; on
        // DirectWrite the labels grow a few px each so the popover can pass
        // the 600px default window bottom. Give the window enough headroom.
        magerie.setWindowSize(1200, 800)
        mountTestHarness(<TitleBarTestHarness initialSnap={false} initialGridSize={20} initialGridMajorEvery={5} />)
    })

    test("popover is hidden by default", () => {
        expect(elementExists("titlebar-grid-popover")).toBe(false)
    })

    test("opening the popover shows the snap toggle, size slider, and major-every slider", () => {
        click("titlebar-snap-grid-button")
        expect(elementExists("titlebar-grid-popover")).toBe(true)
        expect(elementExists("titlebar-grid-popover-snap-toggle")).toBe(true)
        expect(elementExists("titlebar-grid-popover-size")).toBe(true)
        expect(elementExists("titlebar-grid-popover-major")).toBe(true)
    })

    test("toggling snap from on→off emits setSnapToGrid with enabled=false", () => {
        mountTestHarness(<TitleBarTestHarness initialSnap={true} />)
        click("titlebar-snap-grid-button")
        click("titlebar-grid-popover-snap-toggle")
        expect(getElement("debug-last-action").getText()).toBe("setSnapToGrid")
        expect(getElement("debug-snap").getText()).toBe("false")
    })

    test("a press on the kebab menu while the grid popover is open lands on its backdrop, which closes it", () => {
        click("titlebar-snap-grid-button")
        expect(elementExists("titlebar-grid-popover")).toBe(true)
        expect(pressReceipt("titlebar-menu-button").landedOn).toBe("titlebar-grid-popover-backdrop")
        click("titlebar-menu-button", { allowMiss: true })
        expect(elementExists("titlebar-grid-popover")).toBe(false)
    })

    test("popover renders below the titlebar", () => {
        click("titlebar-snap-grid-button")
        const rect = getRect("titlebar-grid-popover")
        // titlebar height is 56; popover sits 4px below it
        expect(rect.y >= 56).toBe(true)
        expect(rect.width).toBeGreaterThan(0)
        expect(rect.height).toBeGreaterThan(0)
    })

    test("popover and its labels are visible with non-zero size", () => {
        click("titlebar-snap-grid-button")
        expectElement("titlebar-grid-popover").toBeVisible()
        expectElement("titlebar-grid-popover").toHaveNonZeroSize()
        expectElement("titlebar-grid-popover-snap-label").toBeVisible()
        expectElement("titlebar-grid-popover-size-label").toBeVisible()
        expectElement("titlebar-grid-popover-major-label").toBeVisible()
    })

    test("popover labels meet WCAG AA contrast", () => {
        click("titlebar-snap-grid-button")
        expectElement("titlebar-grid-popover-snap-label").toMeetWCAG("AA")
        expectElement("titlebar-grid-popover-size-label").toMeetWCAG("AA")
        expectElement("titlebar-grid-popover-major-label").toMeetWCAG("AA")
    })

    test("auditLayout reports no errors with popover open", () => {
        click("titlebar-snap-grid-button")
        // Skip the playback expand wrapper + its clipped children — they
        // legitimately have width 0 when isPlaying=false (the wrapper is
        // always mounted so the width transition can interpolate from 0 on
        // first play, and overflow:hidden clips the children). The audit's
        // generic "zero-size element" check can't distinguish intentional
        // collapse from a flex-layout bug, so we skip the known IDs.
        const errors = auditLayout("harness-root", {
            skipPatterns: [/^debug-/, /^titlebar-playback-(expand|stop|time-text)$/],
        }).filter(i => i.severity === "error")
        if (errors.length > 0) {
            throw new Error("audit errors: " + JSON.stringify(errors))
        }
        expect(errors).toHaveLength(0)
    })
})

// The group flyout shows each member's dedicated shortcut as a trailing key
// chip, resolved from the live keybindings state (so it tracks rebinds). This
// needs the real Command + Keybindings providers; the chip is absent without
// them (graceful — see ToolGroupFlyout), which is why the harness above omits it.
function FlyoutChipHarness() {
    const [activeTool, setActiveTool] = useState<ActiveTool>("pointer")
    const registry = React.useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }, [])
    return (
        <SettingsProvider>
            <ThemeProvider>
                <CommandProvider getContext={() => ({}) as AppCommandContext} registry={registry}>
                    <KeybindingsProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 600 }}>
                            <TitleBar
                                documentName="Test Document"
                                isDirty={false}
                                onAction={(a: TitleBarAction) => {
                                    if (a.type === "setActiveTool") setActiveTool(a.tool)
                                }}
                                activeTool={activeTool}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("TitleBar - Tool flyout shortcut chips", () => {
    test("each flyout member shows its dedicated key", () => {
        mountTestHarness(<FlyoutChipHarness />)
        click("titlebar-tool-group-paint")  // select the face (brush)
        click("titlebar-tool-group-paint")  // re-click opens the flyout
        expect(getElement("titlebar-tool-brush-key").getText()).toBe("B")
        expect(getElement("titlebar-tool-eraser-key").getText()).toBe("E")
        expect(getElement("titlebar-tool-smudge-key").getText()).toBe("S")
    })

    test("a different group reflects its own members' keys", () => {
        mountTestHarness(<FlyoutChipHarness />)
        click("titlebar-tool-group-vector")  // select the face (path)
        click("titlebar-tool-group-vector")  // open the flyout
        expect(getElement("titlebar-tool-path-key").getText()).toBe("N")
        expect(getElement("titlebar-tool-rect-key").getText()).toBe("R")
        expect(getElement("titlebar-tool-ellipse-key").getText()).toBe("O")
        expect(getElement("titlebar-tool-line-key").getText()).toBe("Y")
    })

    test("Polygon and Star sit in the vector flyout, with no default key (as in Figma)", () => {
        mountTestHarness(<FlyoutChipHarness />)
        click("titlebar-tool-group-vector")
        click("titlebar-tool-group-vector")
        expect(elementExists("titlebar-tool-polygon")).toBe(true)
        expect(elementExists("titlebar-tool-star")).toBe(true)
        expect(elementExists("titlebar-tool-polygon-key")).toBe(false)
        expect(elementExists("titlebar-tool-star-key")).toBe(false)
    })

    test("the Pen sits in the vector flyout beside Path, with no key yet", () => {
        mountTestHarness(<FlyoutChipHarness />)
        click("titlebar-tool-group-vector")
        click("titlebar-tool-group-vector")
        // Liveness: the flyout is open and shows its keys.
        expect(elementExists("titlebar-tool-path-key")).toBe(true)
        expect(elementExists("titlebar-tool-pen-path")).toBe(true)
        expect(elementExists("titlebar-tool-pen-path-key")).toBe(false)
    })
})
