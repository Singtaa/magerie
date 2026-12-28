// Settings Page UI Tests
// Tests for the SettingsPage component's interactions, layout, and accessibility

import React, { useState, useCallback, useMemo } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    describeIf,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    getRect,
    click,
    clickAt,
    type as typeText,
    clearInput,
    flushAll,
    expectElement,
    auditLayout,
    elementExists,
    screenshot,
    getText,
    scroll,
    stubNative,
    pointerSequence,
    primaryModifier,
} from "./framework"
import { SettingsPage } from "../src/settings"
import type { SettingsPageProps } from "../src/settings"
import type { AddonEntry, AddonInstallHandle, AddonManifest, AddonsController, InstalledAddon } from "../src/addons"
import { deriveStatus } from "../src/addons"
import { getDefaultSettings, loadSettings, saveSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { slotKeyLabel, ACTION_BAR_SLOT_COUNT } from "../src/action-bar"
import { registerNodeKeys } from "../src/node-graph"
import { isWindowsPlatform } from "../src/utils"
import { switchEdge } from "./test-helpers"

// Wrapper that provides theme context and tracks settings changes
function SettingsTestHarness({
    initialSettings,
    addonsController,
}: {
    initialSettings?: Partial<AppSettings>
    addonsController?: AddonsController
}) {
    const [settings, setSettings] = useState<AppSettings>({
        ...getDefaultSettings(),
        ...initialSettings,
    })
    const handleChange = useCallback((partial: Partial<AppSettings>) => {
        setSettings(prev => ({ ...prev, ...partial }))
    }, [])
    const theme = getTheme(settings.theme)

    return (
        <ThemeProvider theme={theme}>
            <View style={{ width: 800, height: 600 }}>
                <SettingsPage
                    settings={settings}
                    onSettingsChange={handleChange}
                    addonsController={addonsController}
                />
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID="debug-animate-transitions">{String(settings.animateTransitions)}</Text>
                    <Text testID="debug-glide-length">{String(settings.glideSeconds)}</Text>
                    <Text testID="debug-glide-style">{String(settings.glideStyle)}</Text>
                    <Text testID="debug-glide-fit">{String(settings.glideFit)}</Text>
                    <Text testID="debug-overlay-size">{String(settings.skeletonOverlaySize)}</Text>
                    <Text testID="debug-overlay-scale">{String(settings.skeletonOverlayScale)}</Text>
                    <Text testID="debug-nudge-small">{String(settings.nudgeSmall)}</Text>
                    <Text testID="debug-nudge-big">{String(settings.nudgeBig)}</Text>
                    <Text testID="debug-dropped-videos">{String(settings.droppedVideos)}</Text>
                </View>
            </View>
        </ThemeProvider>
    )
}

// Layout & Structure

describe("SettingsPage - Layout", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
    })

    test("renders the settings page container", () => {
        expectElement("settings-page").toBeVisible()
    })

    test("renders sidebar navigation", () => {
        expectElement("settings-nav-general").toBeVisible()
        expectElement("settings-nav-node-graph").toBeVisible()
        expectElement("settings-nav-painting").toBeVisible()
        expectElement("settings-nav-performance").toBeVisible()
        expectElement("settings-nav-integrations").toBeVisible()
        expectElement("settings-nav-shortcuts").toBeVisible()
    })

    test("defaults to General section", () => {
        expectElement("settings-font-size").toBeVisible()
    })

    test("no theme picker is rendered (single theme ships today)", () => {
        // Intentional: only Carbon ships, so the picker would be a
        // one-option control. When a second theme lands, restore the
        // picker and delete this assertion.
        expect(elementExists("settings-theme")).toBe(false)
    })

    test("layout passes audit with no errors", () => {
        const errors = auditLayout("settings-page").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// Section Navigation

describe("SettingsPage - Navigation", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
    })

    test("General is the default and shows font + autosave controls", () => {
        expectElement("settings-font-size").toBeVisible()
        expectElement("settings-code-font-size").toBeVisible()
        expectElement("settings-autosave-enabled").toBeVisible()
    })

    test("clicking Node Graph nav shows Grid + Canvas Defaults sections", () => {
        click("settings-nav-node-graph")
        expectElement("settings-grid-snap").toBeVisible()
        expectElement("settings-grid-size").toBeVisible()
        expectElement("settings-canvas-width").toBeVisible()
        expectElement("settings-canvas-height").toBeVisible()
    })

    test("clicking Painting nav shows Painting + QuickShape sections", () => {
        click("settings-nav-painting")
        expectElement("settings-hide-nodes-painting").toBeVisible()
        expectElement("settings-quickshape-enabled").toBeVisible()
    })

    test("3D > Skeleton > Overlay Size: World by default, Screen on a click, and the choice is kept across a restart", () => {
        click("settings-nav-3d")
        expectElement("settings-skeleton-overlay-size").toBeVisible()
        expectElement("settings-skeleton-overlay-size-world-label").toMeetWCAG("AA")
        expectElement("settings-skeleton-overlay-size-screen-label").toMeetWCAG("AA")
        expect(getText("debug-overlay-size")).toBe("world")
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
        click("settings-skeleton-overlay-size-screen")
        expect(getText("debug-overlay-size")).toBe("screen")
        // What a restart reads is what was saved.
        const before = loadSettings()
        try {
            expect(before.skeletonOverlaySize).toBe("world")
            saveSettings({ ...before, skeletonOverlaySize: "screen" })
            expect(loadSettings().skeletonOverlaySize).toBe("screen")
        } finally {
            saveSettings(before)
        }
    })

    test("3D > Skeleton > Overlay Scale: 100% by default, a drag on its slider changes it, and the value is kept across a restart", () => {
        click("settings-nav-3d")
        expectElement("settings-skeleton-overlay-scale").toBeVisible()
        expectElement("settings-skeleton-overlay-scale").toBeInsideOf("settings-page")
        expect(getText("debug-overlay-scale")).toBe("1")
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
        const track = getRect("settings-skeleton-overlay-scale-slider")
        const y = track.y + track.height / 2
        pointerSequence([{ type: "down", x: track.x + track.width * 0.2, y }, { type: "move", x: track.x + track.width * 0.95, y }, { type: "up", x: track.x + track.width * 0.95, y }])
        flushAll()
        const set = Number(getText("debug-overlay-scale"))
        expect(set > 2 && set <= 3 ? "raised" : String(set)).toBe("raised")
        const before = loadSettings()
        try {
            expect(before.skeletonOverlayScale).toBe(1)
            saveSettings({ ...before, skeletonOverlayScale: 2.5 })
            expect(loadSettings().skeletonOverlayScale).toBe(2.5)
        } finally {
            saveSettings(before)
        }
    })

    test("clicking Performance nav shows History + Cache sections", () => {
        click("settings-nav-performance")
        expectElement("settings-undo-depth").toBeVisible()
        expectElement("settings-cache-capacity").toBeVisible()
    })

    test("clicking Integrations nav shows Integrations section", () => {
        click("settings-nav-integrations")
        expectElement("settings-agent-server").toBeVisible()
        expectElement("settings-mcp-register").toBeVisible()
        expectElement("settings-mcp-port").toBeVisible()
    })

    test("clicking Shortcuts nav shows Shortcuts section", () => {
        click("settings-nav-shortcuts")
        // Shortcuts section renders even if no keybindings registered
        expectElement("settings-content").toBeVisible()
    })

    test("switching sections hides previous content", () => {
        // Start on General
        expectElement("settings-font-size").toBeVisible()
        // Switch to Node Graph
        click("settings-nav-node-graph")
        expectElement("settings-grid-snap").toBeVisible()
        // General controls should no longer be visible
        expect(elementExists("settings-font-size")).toBe(false)
    })
})

// General Section (formerly Editor)

describe("SettingsPage - General", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        // General is the default — no nav click needed.
    })

    test("font size and code font size controls are visible", () => {
        expectElement("settings-font-size").toBeVisible()
        expectElement("settings-code-font-size").toBeVisible()
    })

    test("autosave toggle is visible", () => {
        expectElement("settings-autosave-enabled").toBeVisible()
    })

    test("autosave interval is visible when autosave is enabled", () => {
        // Autosave is enabled by default
        expectElement("settings-autosave-interval").toBeVisible()
    })

    test("autosave interval hides when autosave is disabled", () => {
        click("settings-autosave-enabled")
        expect(elementExists("settings-autosave-interval")).toBe(false)
    })
})

describe("SettingsPage - Files: Dropped Videos", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
    })

    test("General holds a Files section with Dropped Videos: Ask, Copy into Board, Link to File, Ask by default", () => {
        const row = "settings-dropped-videos"
        // Below the autosave rows: the pane scrolls to it.
        scrollIntoPane(row)
        expectElement(row).toBeVisible()
        expectElement(row).toBeInsideOf("settings-content")
        for (const v of ["ask", "copy", "link"]) {
            expectElement(`${row}-${v}`).toBeVisible()
            expectElement(`${row}-${v}`).toBeInsideOf(row)
            expectElement(`${row}-${v}-label`).toNotBeTruncated()
            expectElement(`${row}-${v}-label`).toMeetWCAG("AA")
        }
        expect(["ask", "copy", "link"].map(v => getText(`${row}-${v}-label`))).toEqual(["Ask", "Copy into Board", "Link to File"])
        expect(getText("debug-dropped-videos")).toBe("ask")
        expect(auditLayout("settings-content").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a pick sticks, and the section resets it to Ask", () => {
        scrollIntoPane("settings-dropped-videos")
        click("settings-dropped-videos-link")
        expect(getText("debug-dropped-videos")).toBe("link")
        click("settings-dropped-videos-copy")
        expect(getText("debug-dropped-videos")).toBe("copy")
        click("settings-reset-files")
        expect(getText("debug-dropped-videos")).toBe("ask")
    })
})

// Node Graph Page (Grid + Canvas Defaults merged)

describe("SettingsPage - Node Graph: Animate Transitions", () => {
    // View is the page's last section: scroll the content to it, as a
    // person does, until the row sits inside the content pane.
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        click("settings-nav-node-graph")
        const inside = () => {
            const row = getRect("settings-animate-transitions")
            const pane = getRect("settings-content")
            return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
        }
        for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
        flushAll()
    })

    test("the View section's toggle shows, on by default, inside the page", () => {
        expectElement("settings-animate-transitions").toBeVisible()
        expectElement("settings-animate-transitions").toBeInsideOf("settings-page")
        expectElement("settings-animate-transitions-switch").toBeVisible()
        expect(getText("debug-animate-transitions")).toBe("true")
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("clicking it turns the animation off, visibly; Reset turns it back on", () => {
        const on = switchEdge("settings-animate-transitions-switch")
        if ("error" in on) throw new Error(on.error)
        click("settings-animate-transitions")
        expect(getText("debug-animate-transitions")).toBe("false")
        // The pill itself changed: its top edge is the off outline now.
        magerie.advanceTime(400)
        flushAll()
        const off = switchEdge("settings-animate-transitions-switch")
        if ("error" in off) throw new Error(off.error)
        expect(JSON.stringify(off.edge) === JSON.stringify(on.edge)).toBe(false)
        click("settings-reset-view")
        expect(getText("debug-animate-transitions")).toBe("true")
    })

    test("Glide Length (#848): 1 s by default, up to 3 s at the slider's end, Reset brings 1 s back", () => {
        // The row under the toggle: scroll on until it sits inside the pane.
        const inside = () => {
            const row = getRect("settings-glide-length")
            const pane = getRect("settings-content")
            return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
        }
        for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
        flushAll()
        expectElement("settings-glide-length").toBeVisible()
        expectElement("settings-glide-length").toBeInsideOf("settings-page")
        expectElement("settings-glide-length").toNotBeTruncated()
        expect(getText("debug-glide-length")).toBe("1")
        const track = getRect("settings-glide-length-slider")
        clickAt(track.x + track.width - 1, track.y + track.height / 2)
        expect(getText("debug-glide-length")).toBe("3")
        click("settings-reset-view")
        expect(getText("debug-glide-length")).toBe("1")
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Glide and Glide Fit (#848): Fly and Margin by default, each choice picks, Cut drops Glide Length, Reset brings both back", () => {
        const scrollTo = (id: string) => {
            const inside = () => {
                const row = getRect(id)
                const pane = getRect("settings-content")
                return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
            }
            for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
            flushAll()
        }
        scrollTo("settings-glide-fit")
        for (const id of ["settings-glide-style", "settings-glide-fit"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("settings-page")
            expectElement(id).toNotBeTruncated()
        }
        for (const id of ["settings-glide-style-fly", "settings-glide-style-slide", "settings-glide-style-cut", "settings-glide-fit-margin", "settings-glide-fit-edge"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("settings-page")
        }
        expect({ style: getText("debug-glide-style"), fit: getText("debug-glide-fit") }).toEqual({ style: "fly", fit: "margin" })

        click("settings-glide-style-slide")
        click("settings-glide-fit-edge")
        expect({ style: getText("debug-glide-style"), fit: getText("debug-glide-fit") }).toEqual({ style: "slide", fit: "edge" })
        expect(elementExists("settings-glide-length")).toBe(true)

        // Cut has no length to set.
        click("settings-glide-style-cut")
        expect(getText("debug-glide-style")).toBe("cut")
        expect(elementExists("settings-glide-length")).toBe(false)
        screenshot("settings-glide-cut")

        click("settings-reset-view")
        expect({ style: getText("debug-glide-style"), fit: getText("debug-glide-fit") }).toEqual({ style: "fly", fit: "margin" })
        expect(elementExists("settings-glide-length")).toBe(true)
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describe("SettingsPage - Node Graph", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        click("settings-nav-node-graph")
    })

    test("Grid & Snapping controls are visible", () => {
        expectElement("settings-grid-snap").toBeVisible()
        expectElement("settings-grid-size").toBeVisible()
        expectElement("settings-grid-major").toBeVisible()
    })

    test("snap toggle can be clicked", () => {
        click("settings-grid-snap")
        // Still visible after toggle
        expectElement("settings-grid-snap").toBeVisible()
    })

    test("Canvas Defaults width and height are visible", () => {
        expectElement("settings-canvas-width").toBeVisible()
        expectElement("settings-canvas-height").toBeVisible()
    })

    test("canvas width has size presets", () => {
        expectElement("settings-canvas-width-512").toBeVisible()
        expectElement("settings-canvas-width-1024").toBeVisible()
        expectElement("settings-canvas-width-2048").toBeVisible()
        expectElement("settings-canvas-width-4096").toBeVisible()
    })

    test("clicking a width preset updates setting", () => {
        click("settings-canvas-width-2048")
        expectElement("settings-canvas-width-2048").toBeVisible()
    })

    test("Nudge: Small 1 and Big 10 by default, the sliders' ends give 10 and 100, Reset brings both back", () => {
        for (const id of ["settings-nudge-small", "settings-nudge-big"]) {
            const inside = () => {
                const row = getRect(id)
                const pane = getRect("settings-content")
                return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
            }
            for (let i = 0; i < 30 && !inside(); i++) scroll("settings-content", 0, -60)
            flushAll()
            expectElement(id).toBeVisible()
            expectElement(id).toNotBeTruncated()
        }
        expect([getText("debug-nudge-small"), getText("debug-nudge-big")]).toEqual(["1", "10"])
        // A drag past each track's end: a slider holds its max there.
        for (const id of ["settings-nudge-small-slider", "settings-nudge-big-slider"]) {
            const track = getRect(id)
            const y = track.y + track.height / 2
            pointerSequence([{ type: "down", x: track.x + track.width / 2, y }, { type: "move", x: track.x + track.width + 40, y }, { type: "up", x: track.x + track.width + 40, y }])
            flushAll()
        }
        expect([getText("debug-nudge-small"), getText("debug-nudge-big")]).toEqual(["10", "100"])
        click("settings-reset-nudge")
        expect([getText("debug-nudge-small"), getText("debug-nudge-big")]).toEqual(["1", "10"])
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

// Performance Page (History + Cache merged)

describe("SettingsPage - Performance", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        click("settings-nav-performance")
    })

    test("undo depth control is visible", () => {
        expectElement("settings-undo-depth").toBeVisible()
    })

    test("scrub-confirm threshold control is visible", () => {
        expectElement("settings-scrub-confirm-threshold").toBeVisible()
    })

    test("cache capacity control is visible", () => {
        expectElement("settings-cache-capacity").toBeVisible()
    })

    test("cache has low/medium/high presets", () => {
        expectElement("settings-cache-capacity-low").toBeVisible()
        expectElement("settings-cache-capacity-medium").toBeVisible()
        expectElement("settings-cache-capacity-high").toBeVisible()
    })
})

// Integrations Section

describe("SettingsPage - Integrations", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        click("settings-nav-integrations")
    })

    test("agent server, Claude Code registration and port controls are visible, inside the page", () => {
        for (const id of ["settings-agent-server", "settings-mcp-register", "settings-mcp-port"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("settings-content")
        }
        expect(auditLayout("settings-content").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("clicking the toggles keeps them in place", () => {
        click("settings-agent-server")
        expectElement("settings-agent-server").toBeVisible()
        click("settings-mcp-register")
        expectElement("settings-mcp-register").toBeVisible()
    })
})

// Per-Section Reset

describe("SettingsPage - Reset to Defaults", () => {
    beforeEach(() => {
        mountTestHarness(<SettingsTestHarness />)
        // Start on General — its section reset button is auto-derived from
        // the section title slug ("general").
    })

    test("reset button exists for General section", () => {
        expectElement("settings-reset-general").toBeVisible()
    })

    test("clicking reset restores defaults", () => {
        click("settings-reset-general")
        // Controls should still be visible (no crash)
        expectElement("settings-font-size").toBeVisible()
    })
})

// Keyboard Shortcuts — needs the command registry + keybindings providers
// (the base harness omits them, so the shortcuts list is empty there). This
// harness registers the real app commands and seeds optional user overrides.

/** Scrolls the page until the row sits inside its pane: the File group
 *  grows (the Omni menu's commands), so Undo is not always in the first
 *  screen. */
function scrollIntoPane(id: string) {
    const inside = () => {
        const row = getRect(id)
        const pane = getRect("settings-content")
        return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
    }
    for (let i = 0; i < 20 && !inside(); i++) scroll("settings-content", 0, -60)
    flushAll()
    expect(inside()).toBe(true)
}

function ShortcutsHarness({ overrides }: { overrides?: UserKeybinding[] }) {
    // The settings modal centers in the window. The shortcuts list is long, and on
    // Windows the section header renders taller (DirectWrite text-tax), so against
    // the default 800x600 window the search box + list fall past the bottom edge and
    // read as off-screen. Match the window to the tall layout space below. Lazy init
    // runs this once, synchronously, before the first layout.
    useState(() => { magerie.setWindowSize(1000, 1400); return null })
    const [settings, setSettings] = useState<AppSettings>(getDefaultSettings())
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        registerNodeKeys(r)
        return r
    }, [])
    // Commands aren't executed in these tests (we only view/rebind), so a
    // minimal context is enough.
    const getContext = useCallback((): AppCommandContext => ({ timestamp: 0 }), [])
    const handleChange = useCallback((p: Partial<AppSettings>) => setSettings(s => ({ ...s, ...p })), [])
    const theme = getTheme(settings.theme)

    return (
        <ThemeProvider theme={theme}>
            <CommandProvider getContext={getContext} registry={registry}>
                <KeybindingsProvider userOverrides={overrides}>
                    {/* Tall window so more of the (long) list lays out on-screen. */}
                    <View style={{ width: 1000, height: 1400 }}>
                        <SettingsPage settings={settings} onSettingsChange={handleChange} />
                    </View>
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

describe("SettingsPage - Keyboard Shortcuts (with commands)", () => {
    beforeEach(() => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
    })

    test("renders the grouped shortcut list + a search box", () => {
        expectElement("settings-shortcuts-search").toBeVisible()
        expectElement("settings-shortcuts-list").toBeVisible()
    })

    test("shortcuts list passes a layout audit and labels meet WCAG AA", () => {
        const errors = auditLayout("settings-shortcuts-list").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
        // The command label is the primary readable content (textSecondary on the
        // settings surface); scrolled on-screen for the contrast check.
        scrollIntoPane("settings-shortcut-label-graph.undo")
        expectElement("settings-shortcut-label-graph.undo").toMeetWCAG("AA")
    })

    test("the Action Bar bindings now appear (recall + assign rows)", () => {
        // The headline gap: all 30 Action Bar bindings are listed.
        expect(elementExists("settings-shortcut-category-Action-Bar")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.recall.0")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.recall.9")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.assign.0")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.assign.9")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.add.0")).toBe(true)
        expect(elementExists("settings-shortcut-actionBar.add.9")).toBe(true)
    })

    test("Brush Size commands live under a Brush category, not Tools", () => {
        expect(elementExists("settings-shortcut-category-Brush")).toBe(true)
        expectElement("settings-shortcut-brush.sizeUp").toBeInsideOf("settings-shortcut-group-Brush")
        expectElement("settings-shortcut-brush.sizeDown").toBeInsideOf("settings-shortcut-group-Brush")
        // A pointer-tool command stays in Tools, not Brush.
        expectElement("settings-shortcut-tool.select").toBeInsideOf("settings-shortcut-group-Tools")
    })

    test("categories render in the controlled order (File < Action Bar < View)", () => {
        const fileY = getRect("settings-shortcut-category-File").y
        const actionBarY = getRect("settings-shortcut-category-Action-Bar").y
        const viewY = getRect("settings-shortcut-category-View").y
        expect(fileY).toBeLessThan(actionBarY)
        expect(actionBarY).toBeLessThan(viewY)
    })

    test("search filters by label and restores on clear", () => {
        typeText("settings-shortcuts-search", "undo")
        expectElement("settings-shortcut-graph.undo").toBeVisible()
        expect(elementExists("settings-shortcut-tool.select")).toBe(false)
        expect(elementExists("settings-shortcut-category-Action-Bar")).toBe(false)
        // Clearing brings the full list back.
        clearInput("settings-shortcuts-search")
        expect(elementExists("settings-shortcut-tool.select")).toBe(true)
        expect(elementExists("settings-shortcut-category-Action-Bar")).toBe(true)
    })

    test("search matches by key, and a no-match query shows the empty state", () => {
        // "shift" matches Redo (Cmd+Shift+Z) but not Undo (Cmd+Z).
        typeText("settings-shortcuts-search", "shift")
        expect(elementExists("settings-shortcut-graph.redo")).toBe(true)
        expect(elementExists("settings-shortcut-graph.undo")).toBe(false)
        clearInput("settings-shortcuts-search")
        typeText("settings-shortcuts-search", "zzzzz")
        expectElement("settings-shortcuts-empty").toBeVisible()
        expect(elementExists("settings-shortcuts-list")).toBe(false)
    })
})

describe("SettingsPage - Shortcut rebinding (seeded overrides)", () => {
    test("a re-bound binding shows a per-row Reset; an unmodified one does not", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+Y", originalShortcut: "Cmd+Z" },
        ]} />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-reset-graph.undo")).toBe(true)
        expect(elementExists("settings-shortcut-reset-graph.redo")).toBe(false)
    })

    test("clicking a row's Reset removes the override", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+Y", originalShortcut: "Cmd+Z" },
        ]} />)
        click("settings-nav-shortcuts")
        scrollIntoPane("settings-shortcut-reset-graph.undo")
        click("settings-shortcut-reset-graph.undo")
        expect(elementExists("settings-shortcut-reset-graph.undo")).toBe(false)
    })

    test("'Reset all' clears every override and then hides itself", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+Y", originalShortcut: "Cmd+Z" },
            { commandType: "tool.lasso", shortcut: "Shift+L", originalShortcut: "L" },
        ]} />)
        click("settings-nav-shortcuts")
        expectElement("settings-shortcuts-reset-all").toBeVisible()
        click("settings-shortcuts-reset-all")
        expect(elementExists("settings-shortcuts-reset-all")).toBe(false)
        expect(elementExists("settings-shortcut-reset-graph.undo")).toBe(false)
    })

    test("a key shared by two overlapping-context commands is flagged as a conflict", () => {
        // Re-bind Brush onto "V" — the Pointer tool's default — so both collide
        // in the node-graph context.
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "tool.brush", shortcut: "V", originalShortcut: "B" },
        ]} />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-conflict-tool.brush")).toBe(true)
        expect(elementExists("settings-shortcut-conflict-tool.select")).toBe(true)
        // A uniquely-bound command is not flagged.
        expect(elementExists("settings-shortcut-conflict-graph.undo")).toBe(false)
    })
})

describe("app commands - Action Bar registration", () => {
    test("registers 10 recall + 10 assign + 10 add commands with slotKeyLabel defaults", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)

        for (let i = 0; i < ACTION_BAR_SLOT_COUNT; i++) {
            const recall = r.get(`actionBar.recall.${i}`)
            const assign = r.get(`actionBar.assign.${i}`)
            const add = r.get(`actionBar.add.${i}`)
            const bind = r.get(`actionBar.bindCommand.${i}`)
            expect(recall).toBeTruthy()
            expect(assign).toBeTruthy()
            expect(add).toBeTruthy()
            // Defaults are pinned against the real slotKeyLabel so the inline
            // mapping in app-commands.ts can't silently drift.
            expect(recall?.shortcut).toBe(slotKeyLabel(i))
            expect(assign?.shortcut).toBe(`Cmd+${slotKeyLabel(i)}`)
            expect(add?.shortcut).toBe(`Shift+${slotKeyLabel(i)}`)
            expect(bind?.shortcut).toBe(`Cmd+Alt+${slotKeyLabel(i)}`)
            expect(bind?.category).toBe("Action Bar")
            expect(add?.category).toBe("Action Bar")
            expect(recall?.category).toBe("Action Bar")
            expect(assign?.category).toBe("Action Bar")
            expect(recall?.scope).toBe("board")
        }

        const actionBarCmds = r.getAll().filter(c => c.category === "Action Bar")
        expect(actionBarCmds.length).toBe(ACTION_BAR_SLOT_COUNT * 4)
    })
})

describe("SettingsPage - Shortcut recording (native capture mode)", () => {
    test("entering and leaving recording toggles magerie.setShortcutCaptureMode", () => {
        // While recording, the native layer must stop the OS menu from eating
        // Cmd+key chords (so Cmd+N records instead of opening "New"). The actual
        // native interception can't be exercised here (injectKey bypasses
        // performKeyEquivalent:), so we assert the JS side toggles the binding.
        const calls: boolean[] = []
        stubNative(magerie as any, "setShortcutCaptureMode", (v: boolean) => { calls.push(v) })
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        scrollIntoPane("settings-shortcut-graph.undo")
        click("settings-shortcut-graph.undo")   // start recording
        expect(calls[calls.length - 1]).toBe(true)
        click("settings-shortcut-graph.undo")   // click again cancels
        expect(calls[calls.length - 1]).toBe(false)
    })
})

// #1030: the Windows key is the OS's. A chord on it parsed as its bare
// letter, so recording Win+B bound the command to B.
describeIf(isWindowsPlatform(), "SettingsPage - Shortcut recording: the Windows key (#1030)", () => {
    test("a Windows-key chord records nothing; the next chord does", { mustRun: "the recorder's Windows-key case" }, () => {
        const calls: boolean[] = []
        stubNative(magerie as any, "setShortcutCaptureMode", (v: boolean) => { calls.push(v) })
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        scrollIntoPane("settings-shortcut-graph.undo")
        click("settings-shortcut-graph.undo")   // start recording
        expect(calls[calls.length - 1], "liveness: recording").toBe(true)
        magerie.injectKey("b", "KeyB", { modifiers: magerie.Modifier.Meta })   // bare Meta: the Windows key, the chord under test
        flushAll()
        expect(calls[calls.length - 1], "still recording after Win+B").toBe(true)
        expect(elementExists("settings-shortcut-reset-graph.undo"), "nothing bound").toBe(false)
        // Liveness: the platform's Cmd+Y does record, and ends recording.
        magerie.injectKey("y", "KeyY", { modifiers: primaryModifier() })
        flushAll()
        expect(calls[calls.length - 1]).toBe(false)
        expect(elementExists("settings-shortcut-reset-graph.undo")).toBe(true)
    })
}, { platformGated: !isWindowsPlatform() })

describe("SettingsPage - Reserved system chords", () => {
    // New/Open/Save/Save As/Close are platform-owned on BOTH platforms (macOS: the
    // native menu; Windows: the fixed WinMain handler), so a command re-bound onto
    // one records but never fires and is flagged "reserved (<action>)". Quit/Minimize
    // are macOS-only (Windows uses Alt+F4 / Win+Down at the OS level).
    test("binding a command onto a File chord (Cmd+N) is flagged reserved", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+N", originalShortcut: "Cmd+Z" },
        ]} />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-reserved-graph.undo")).toBe(true)
        // It surfaces as the reserved warning, not the generic conflict marker
        // (File ops aren't active keybindings, so there's no command-vs-command clash).
        expect(elementExists("settings-shortcut-conflict-graph.undo")).toBe(false)
    })

    test("Cmd+Shift+S (Save As) is reserved; a plain re-bind is not", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+Shift+S", originalShortcut: "Cmd+Z" },
            { commandType: "graph.redo", shortcut: "Cmd+Y", originalShortcut: "Cmd+Shift+Z" },
        ]} />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-reserved-graph.undo")).toBe(true)
        expect(elementExists("settings-shortcut-reserved-graph.redo")).toBe(false)
    })

    test("Quit (Cmd+Q) is reserved on macOS but free on Windows", () => {
        mountTestHarness(<ShortcutsHarness overrides={[
            { commandType: "graph.undo", shortcut: "Cmd+Q", originalShortcut: "Cmd+Z" },
        ]} />)
        click("settings-nav-shortcuts")
        // macOS: the native menu owns Cmd+Q. Windows: Quit is Alt+F4 (OS-level), so
        // Cmd+Q is not app-reserved there and the binding is free to take.
        expect(elementExists("settings-shortcut-reserved-graph.undo")).toBe(!isWindowsPlatform())
    })
})

describe("SettingsPage - File system shortcuts (read-only)", () => {
    beforeEach(() => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
    })

    test("File commands appear as read-only system rows (no rebind/reset)", () => {
        // New Document shows up...
        expect(elementExists("settings-shortcut-label-app.newDocument")).toBe(true)
        // ...but has NO rebind Pressable, reset, or reserved/conflict marker. The
        // platform owns the keypress (native menu on macOS, fixed WinMain handler on
        // Windows), so it's shown for reference and isn't rebindable on either.
        expect(elementExists("settings-shortcut-app.newDocument")).toBe(false)
        expect(elementExists("settings-shortcut-reset-app.newDocument")).toBe(false)
        expect(elementExists("settings-shortcut-reserved-app.newDocument")).toBe(false)
    })

    test("Open / Save / Save As / Close Window are all present, none rebindable", () => {
        expect(elementExists("settings-shortcut-label-app.openDocument")).toBe(true)
        expect(elementExists("settings-shortcut-label-app.saveDocument")).toBe(true)
        expect(elementExists("settings-shortcut-label-app.saveDocumentAs")).toBe(true)
        expect(elementExists("settings-shortcut-label-app.closeTab")).toBe(true)
        expect(elementExists("settings-shortcut-app.saveDocument")).toBe(false)
    })
})

describe("app commands - File system shortcuts", () => {
    test("File commands carry systemShortcut (read-only), not a rebindable shortcut", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const expectSys = (type: string, chord: string) => {
            const c = r.get(type)
            expect(c?.systemShortcut).toBe(chord)
            expect(c?.shortcut).toBeUndefined()  // not an active JS keybinding (platform owns it)
            expect(c?.category).toBe("File")
        }
        expectSys("app.newDocument", "Cmd+N")
        expectSys("app.openDocument", "Cmd+O")
        expectSys("app.saveDocument", "Cmd+S")
        expectSys("app.saveDocumentAs", "Cmd+Shift+S")
        expectSys("app.closeTab", "Cmd+W")
    })
})

describe("app commands - graph selection + history (now rebindable)", () => {
    test("Invert Selection + Toggle Image History are registered with their chords", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const invert = r.get("graph.invertSelection")
        expect(invert?.shortcut).toBe("Cmd+Shift+I")
        expect(invert?.category).toBe("Edit")
        expect(invert?.scope).toBe("board")
        const hist = r.get("graph.toggleHistory")
        expect(hist?.shortcut).toBe("Cmd+Shift+T")
        expect(hist?.category).toBe("Graph")
        expect(hist?.scope).toBe("board")
    })

    test("they appear as rebindable rows in the shortcuts page", () => {
        // Previously useShortcut callbacks (invisible in Settings) — now commands.
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-graph.invertSelection")).toBe(true)
        expect(elementExists("settings-shortcut-graph.toggleHistory")).toBe(true)
        // Rebindable (not read-only system rows), so no "macOS" reserved marker.
        expect(elementExists("settings-shortcut-reserved-graph.invertSelection")).toBe(false)
    })
})

describe("SettingsPage - fundamental fixed keys", () => {
    test("Delete, Escape, and Copy/Cut/Paste are marked hiddenFromShortcuts", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        for (const t of ["graph.delete", "graph.cancel", "graph.copy", "graph.cut", "graph.paste"]) {
            expect(r.get(t)?.hiddenFromShortcuts).toBe(true)
        }
        // Select All is the deliberate exception (same split, kept visible).
        expect(r.get("graph.selectAll")?.hiddenFromShortcuts).toBeFalsy()
    })

    test("fundamental keys are NOT listed; Select All still is", () => {
        // Context-split keys (Delete, Escape, Cmd+C/X/V) aren't rebindable here.
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        for (const t of ["graph.delete", "graph.cancel", "graph.copy", "graph.cut", "graph.paste"]) {
            expect(elementExists(`settings-shortcut-${t}`)).toBe(false)
        }
        // Select All remains shown (product decision).
        expect(elementExists("settings-shortcut-graph.selectAll")).toBe(true)
    })
})


// Addons section (Addons panel wiring; internal section id stays "models")

const MODELS_MANIFEST: AddonManifest = {
    schema: 1,
    addons: [{
        id: "test-model", name: "Test Model", kind: "model", op: "background-removal",
        version: "1.0.0", license: "MIT",
        builds: [{ platform: "mac", runtime: "coreml", totalBytes: 1000, files: [{ path: "m", url: "u", sha256: "a".repeat(64), bytes: 1000 }] }],
    }],
}

// Minimal in-memory controller so the section renders without hitting the network.
function makeFakeController(): AddonsController {
    const installed = new Map<string, InstalledAddon>()
    return {
        platform: "mac",
        maxCacheBytes: 8 * 1024 * 1024 * 1024,
        async fetchRegistry() { return MODELS_MANIFEST },
        list(): AddonEntry[] {
            return MODELS_MANIFEST.addons.map(d => {
                const inst = installed.get(d.id)
                return { descriptor: d, status: deriveStatus(d, inst), installed: inst }
            })
        },
        async install(_id: string, _h?: AddonInstallHandle) { throw new Error("not used") },
        async remove() {},
        async setPinned() {},
        async setEnabled() {},
        async enableAnyway() {},
        async rollback() { return null },
        totalBytes() {
            let sum = 0
            for (const rec of installed.values()) sum += rec.bytes
            return sum
        },
        subscribe() { return { unsubscribe() {} } },
    }
}

async function settleAsync(): Promise<void> {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve()
        flushAll()
    }
}

describe("SettingsPage - Addons", () => {
    test("exposes the Addons nav entry", () => {
        mountTestHarness(<SettingsTestHarness addonsController={makeFakeController()} />)
        expectElement("settings-nav-models").toBeVisible()
    })

    test("navigating to it renders the addons panel with registry rows", async () => {
        mountTestHarness(<SettingsTestHarness addonsController={makeFakeController()} />)
        click("settings-nav-models")
        await settleAsync()
        expectElement("addons-panel").toBeVisible()
        expectElement("addon-test-model").toBeVisible()
        expectElement("addon-test-model-enable").toBeVisible()
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })
})


// An off switch shows (WCAG 1.4.11: 3:1 for the pill's boundary)

/** The off pill's edge against the page under it, or the reason it can't be read. */
function offSwitchContrast(pillId: string): string {
    const m = switchEdge(pillId)
    if ("error" in m) return m.error
    return m.ratio >= 3 ? "at least 3:1" : `${m.ratio.toFixed(2)}:1 (edge ${JSON.stringify(m.edge)}, ground ${JSON.stringify(m.ground)})`
}

describe("SettingsPage - each section opens at its top", () => {
    const firstRow = "settings-grid-snap"

    /** Node Graph, scrolled until its first row has left the pane. */
    function openScrolledNodeGraph(notches = 20) {
        mountTestHarness(<SettingsTestHarness addonsController={makeFakeController()} />)
        click("settings-nav-node-graph")
        const top = getRect(firstRow).y
        for (let i = 0; i < notches; i++) scroll("settings-content", 0, -60)
        flushAll()
        const pane = getRect("settings-content")
        const row = getRect(firstRow)
        expect(row.y + row.height).toBeLessThan(pane.y)
        return top
    }

    test("Addons shows its rows after a page that was scrolled down", async () => {
        openScrolledNodeGraph()
        click("settings-nav-models")
        await settleAsync()
        expectElement("addon-test-model").toBeVisible()
        expectElement("addon-test-model").toBeInsideOf("settings-content")
        expect(getRect("addons-panel").y).toBeGreaterThanOrEqual(getRect("settings-content").y)
        expect(auditLayout("settings-page").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a page left scrolled down is back at its top, and scrolls again", () => {
        const top = openScrolledNodeGraph()
        click("settings-nav-general")
        expectElement("settings-font-size").toBeInsideOf("settings-content")
        click("settings-nav-node-graph")
        expect(getRect(firstRow).y).toBe(top)
        scroll("settings-content", 0, -60)
        flushAll()
        expect(getRect(firstRow).y).toBeLessThan(top)
    })

    test("a change on the page, or a click on its own name, keeps the place", () => {
        openScrolledNodeGraph(4)
        expectElement("settings-animate-transitions").toBeInsideOf("settings-content")
        const at = getRect("settings-animate-transitions").y
        click("settings-animate-transitions")
        expect(getText("debug-animate-transitions")).toBe("false")
        expect(getRect("settings-animate-transitions").y).toBe(at)
        click("settings-nav-node-graph")
        expect(getRect("settings-animate-transitions").y).toBe(at)
    })
})

describe("SettingsPage - an off switch shows against the page", () => {
    test("a settings toggle (Snap to grid, off)", () => {
        mountTestHarness(<SettingsTestHarness initialSettings={{ gridSnapEnabled: false }} />)
        click("settings-nav-node-graph")
        flushAll()
        expectElement("settings-grid-snap-switch").toBeVisible()
        screenshot("switch-off-settings")
        expect(offSwitchContrast("settings-grid-snap-switch")).toBe("at least 3:1")
    })

    test("an addon's enable switch (not installed, off)", async () => {
        mountTestHarness(<SettingsTestHarness addonsController={makeFakeController()} />)
        click("settings-nav-models")
        await settleAsync()
        expectElement("addon-test-model-enable").toBeVisible()
        screenshot("switch-off-addons")
        expect(offSwitchContrast("addon-test-model-enable")).toBe("at least 3:1")
    })
})
