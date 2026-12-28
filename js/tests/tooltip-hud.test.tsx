// Tooltip HUD — bottom-right rendering and registry/inline content
//
// Covers the new tooltip module's specific behavior that the legacy
// tooltip.test doesn't: bottom-right anchor, title/description split,
// shortcut chip rendering, registry lookup via id, inline content.

import React, { useEffect, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    hover,
    click,
    getElement,
    elementExists,
    advanceFrames,
    flushAll,
    expectElement,
    auditLayout,
    captureConsole,
    getText,
} from "./framework"
import { View, Text, Pressable } from "../src/magerie-react"
import { Tooltip, TooltipProvider, useTooltip, tooltipRegistry, DWELL_DEFAULT_MS, CLOSE_DELAY_MS, TOOLTIP_FADE_MS } from "../src/tooltip"
import { SettingsProvider, useSettings } from "../src/settings"

const VIEWPORT_W = 800
const VIEWPORT_H = 600

// Derive timing from the source constants so a dwell/close-delay change is a
// one-line edit there, not a sweep of magic numbers here. Tests run without a
// SettingsProvider, so the live dwell is DWELL_DEFAULT_MS.
const DWELL = DWELL_DEFAULT_MS
const CLOSE_DELAY = CLOSE_DELAY_MS
const PAST_DWELL = DWELL + 220      // advance comfortably past the open dwell → shown
const MID_DWELL = DWELL - 100       // advance into the dwell but before it fires → not yet
// Past the close grace AND the fade-out tail → element fully cleared.
const PAST_CLOSE = CLOSE_DELAY + TOOLTIP_FADE_MS + 30

function harness(child: React.ReactNode) {
    return (
        <TooltipProvider>
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                {child}
            </View>
        </TooltipProvider>
    )
}

describe("TooltipHUD - Position", () => {
    test("HUD anchors to bottom-right of the viewport", () => {
        mountTestHarness(harness(
            <Tooltip title="Brush" description="Paint with the active brush" testID="trigger">
                <View testID="btn" style={{ width: 80, height: 32, marginTop: 40, marginLeft: 40 }}>
                    <Text style={{ color: "#fff" }}>Hover</Text>
                </View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip").toBeVisible()
        const hud = getElement("tooltip").getScreenRect()
        const root = getElement("root").getScreenRect()

        // 16px inset from bottom and right of root (HUD_OFFSET in TooltipHUD.tsx)
        const distFromRight = (root.x + root.width) - (hud.x + hud.width)
        const distFromBottom = (root.y + root.height) - (hud.y + hud.height)
        expect(distFromRight).toBeGreaterThanOrEqual(12)
        expect(distFromRight).toBeLessThan(20)
        expect(distFromBottom).toBeGreaterThanOrEqual(12)
        expect(distFromBottom).toBeLessThan(20)

        expectElement("tooltip").toMeetWCAG("AA")
    })

    test("HUD does not show when all content fields are empty", () => {
        mountTestHarness(harness(
            <Tooltip testID="trigger">
                <View testID="btn"><Text>empty</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip")).toBe(false)
    })
})

describe("TooltipHUD - Content composition", () => {
    test("renders title and description when both present", () => {
        mountTestHarness(harness(
            <Tooltip title="Brush" description="Paint with the active brush" testID="trigger">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip-title").toBeVisible()
        expectElement("tooltip-description").toBeVisible()
        expect(getText("tooltip-title")).toBe("Brush")
        expect(getText("tooltip-description")).toBe("Paint with the active brush")
    })

    test("renders shortcut chip when shortcut is set inline", () => {
        mountTestHarness(harness(
            <Tooltip title="Save" shortcut="Cmd+S" testID="trigger">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip-shortcut").toBeVisible()
        // formatShortcutForDisplay is platform-aware. Just check the chip
        // contains some non-empty text — the formatter is tested separately.
        const chipText = getText("tooltip-shortcut")
        expect(chipText.length).toBeGreaterThan(0)
    })

    test("details block is hidden until Alt is held", () => {
        mountTestHarness(harness(
            <Tooltip
                title="Brush"
                description="paint"
                details="hold ⇧ to constrain"
                testID="trigger"
            >
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        // Alt mode is off by default → no details block
        expect(elementExists("tooltip-details")).toBe(false)
    })
})

describe("TooltipHUD - Static registry", () => {
    test("registry id resolves to title + description", () => {
        // Pick a registry entry without a `command` so the test doesn't
        // require KeybindingsProvider for shortcut resolution.
        const entry = tooltipRegistry["toolbar.brush"]
        expect(entry.title).toBe("Brush")
        expect(typeof entry.description).toBe("string")

        mountTestHarness(harness(
            <Tooltip id="toolbar.brush" testID="trigger">
                <View testID="btn"><Text>Brush</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip-title").toBeVisible()
        expect(getText("tooltip-title")).toBe("Brush")
        expect(getText("tooltip-description")).toBe(entry.description!)
    })

    // The title bar's Play runs the board's clock (usePipeline.play); the
    // copy from #108 still described a timelapse replay.
    test("the title bar Play describes the board's animation, not a timelapse", () => {
        const entry = tooltipRegistry["titlebar.playback"]
        const text = `${entry.description} ${entry.details}`
        expect(text.includes("animation")).toBe(true)
        expect(/timelapse|every stroke/i.test(text)).toBe(false)
    })

    test("unknown registry id silently does not show", () => {
        mountTestHarness(harness(
            <Tooltip id="not.in.registry" testID="trigger">
                <View testID="btn"><Text>nope</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip")).toBe(false)
    })
})

describe("TooltipHUD - Alt detail mode", () => {
    // Modifier bitmask must match magerie::Modifier in PointerEvent.h.
    // 4 = Alt (Shift=1, Ctrl=2, Alt=4, Meta=8).
    const ALT_MASK = 4

    test("alt held expands body to show details", () => {
        mountTestHarness(harness(
            <Tooltip
                title="Brush"
                description="Paint with the active brush"
                details="Hold ⇧ to constrain to a straight line"
                testID="trigger"
            >
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        // Reset modifier state, hover, dwell-show
        magerie.injectModifierState(0)
        flushAll()
        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip").toBeVisible()
        expect(elementExists("tooltip-details")).toBe(false)

        // Press Alt — native observer fires, HUD switches to detail mode.
        magerie.injectModifierState(ALT_MASK)
        flushAll()
        advanceFrames(2)

        expectElement("tooltip-details").toBeVisible()
        // Tooltip text passes through formatModifierGlyphs: ⇧ stays as ⇧ on Mac,
        // becomes "Shift" on Windows (consistent with how shortcuts render).
        const expectedShift = magerie.platform === "macos" ? "⇧" : "Shift"
        expect(getText("tooltip-details")).toBe(`Hold ${expectedShift} to constrain to a straight line`)

        // Release Alt — back to summary mode.
        magerie.injectModifierState(0)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip-details")).toBe(false)
    })
})

describe("Tooltip - Lifecycle cleanup", () => {
    test("unmounting the trigger while dwell is pending hides the HUD", () => {
        let setShowTrigger: (show: boolean) => void = () => {}
        function App() {
            const [showTrigger, set] = useState(true)
            setShowTrigger = set
            return (
                <TooltipProvider>
                    <View testID="root" style={{ flex: 1 }}>
                        {showTrigger && (
                            <Tooltip title="Help" testID="tip">
                                <View testID="btn"><Text>Hover</Text></View>
                            </Tooltip>
                        )}
                    </View>
                </TooltipProvider>
            )
        }

        mountTestHarness(<App />)
        advanceFrames(2)

        hover("tip")
        // mid-dwell: HUD not yet visible
        magerie.advanceTime(100)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // Unmount the trigger before dwell completes
        setShowTrigger(false)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tip")).toBe(false)

        // Past where the dwell would have fired — HUD must NOT pop with
        // content for a non-existent target (the unmount cancelled it).
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
    })

    test("unmounting the trigger while HUD is showing hides the HUD", () => {
        let setShowTrigger: (show: boolean) => void = () => {}
        function App() {
            const [showTrigger, set] = useState(true)
            setShowTrigger = set
            return (
                <TooltipProvider>
                    <View testID="root" style={{ flex: 1 }}>
                        {showTrigger && (
                            <Tooltip title="Help" testID="tip">
                                <View testID="btn"><Text>Hover</Text></View>
                            </Tooltip>
                        )}
                    </View>
                </TooltipProvider>
            )
        }

        mountTestHarness(<App />)
        advanceFrames(2)

        hover("tip")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Trigger disappears (filter, scroll, route change) — pointer-leave
        // never fires.
        setShowTrigger(false)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tip")).toBe(false)
        expect(elementExists("tooltip")).toBe(false)
    })

    // A node pill's tip went while an agent worked, because the
    // title bar's agent sign (a Tooltip) unmounted when the agent stopped.
    // An unmount takes back only its own tip.
    // State, not a remount: a new mountTestHarness root takes the provider
    // (and its HUD) with it.
    let setShowOther: (show: boolean) => void = () => {}
    function TwoTriggers() {
        const [showOther, set] = useState(true)
        setShowOther = set
        return (
            <TooltipProvider>
                <View testID="root" style={{ flex: 1 }}>
                    <Tooltip title="Reading" testID="tip-a">
                        <View testID="btn-a" style={{ width: 80, height: 32 }}><Text>A</Text></View>
                    </Tooltip>
                    {showOther && (
                        <Tooltip title="Other" testID="tip-b">
                            <View testID="btn-b" style={{ width: 80, height: 32 }}><Text>B</Text></View>
                        </Tooltip>
                    )}
                </View>
            </TooltipProvider>
        )
    }

    test("another trigger unmounting leaves the shown tip up", () => {
        mountTestHarness(<TwoTriggers />)
        advanceFrames(2)
        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip") ? getText("tooltip-title") : "(none)").toBe("Reading")

        setShowOther(false)
        flushAll()
        advanceFrames(2)
        // Liveness: the other trigger did go.
        expect(elementExists("tip-b")).toBe(false)
        expect(elementExists("tooltip") ? getText("tooltip-title") : "(none)").toBe("Reading")
        expectElement("tooltip").toBeVisible()
    })

    test("another trigger unmounting during the dwell: the tip still opens", () => {
        mountTestHarness(<TwoTriggers />)
        advanceFrames(2)
        hover("tip-a")
        magerie.advanceTime(100)
        flushAll()
        expect(elementExists("tooltip")).toBe(false)

        setShowOther(false)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tip-b")).toBe(false)
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip") ? getText("tooltip-title") : "(none)").toBe("Reading")
    })
})

describe("Tooltip - Renderable guard", () => {
    test("description as an empty React element does not show the HUD", () => {
        mountTestHarness(harness(
            // No title, no details, description is a no-op element. The HUD
            // would otherwise render an empty bordered box.
            <Tooltip description={<View testID="empty-body" />} testID="tip">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip")).toBe(false)
    })

    test("description element with a title still shows", () => {
        mountTestHarness(harness(
            <Tooltip title="Anchor" description={<View testID="anchored-body" />} testID="tip">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip")).toBe(true)
    })
})

describe("Tooltip - Wrapper behavior", () => {
    test("renders children gracefully without a TooltipProvider", () => {
        // No provider — wrapper still renders children, hover is a no-op.
        mountTestHarness(
            <View testID="root" style={{ flex: 1 }}>
                <Tooltip title="Help" testID="tip">
                    <View testID="btn"><Text>Click me</Text></View>
                </Tooltip>
            </View>
        )
        advanceFrames(2)

        expect(elementExists("btn")).toBe(true)

        hover("tip")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        // No HUD because there's no provider rendering one.
        expect(elementExists("tooltip")).toBe(false)
    })

    test("disabled suppresses the tooltip", () => {
        mountTestHarness(harness(
            <Tooltip title="Help" disabled testID="tip">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)

        expect(elementExists("tooltip")).toBe(false)
    })

    test("custom delay overrides the 600ms default", () => {
        mountTestHarness(harness(
            <Tooltip title="Help" delay={300} testID="tip">
                <View testID="btn"><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        // Before the 300ms override — not yet.
        magerie.advanceTime(150)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // Past the 300ms override (150 + 200 = 350) — visible, even though the
        // 600ms default would still be waiting. Proves the override applies.
        magerie.advanceTime(200)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })
})

describe("TooltipHUD - Hover-intent dwell", () => {
    test("a fresh hover must rest the full dwell before the HUD shows", () => {
        mountTestHarness(harness(
            <Tooltip title="Help" testID="tip">
                <View testID="btn" style={{ width: 80, height: 32 }}><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        // Just under the dwell — still nothing.
        magerie.advanceTime(MID_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // Cross the dwell (MID_DWELL + 150 > DWELL) — now it shows.
        magerie.advanceTime(150)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })

    test("leaving before the dwell elapses never shows the HUD", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="Help" testID="tip">
                    <View testID="btn" style={{ width: 80, height: 32 }}><Text>Hover</Text></View>
                </Tooltip>
                <View testID="elsewhere" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text>nada</Text>
                </View>
            </View>
        ))
        advanceFrames(2)

        hover("tip")
        magerie.advanceTime(MID_DWELL)  // mid-dwell
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // Leave mid-dwell, then advance well past where the dwell would have
        // fired — it was cancelled, so the HUD never appears.
        hover("elsewhere")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
    })

    test("once a tooltip fully closes, the next trigger pays the full dwell again (warm window ended)", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="A" description="first" testID="tip-a">
                    <View testID="btn-a" style={{ width: 80, height: 32 }}><Text>A</Text></View>
                </Tooltip>
                <Tooltip title="B" description="second" testID="tip-b">
                    <View testID="btn-b" style={{ width: 80, height: 32 }}><Text>B</Text></View>
                </Tooltip>
                <View testID="elsewhere" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text>nada</Text>
                </View>
            </View>
        ))
        advanceFrames(2)

        // Show A, then leave and let it fully close.
        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        hover("elsewhere")
        magerie.advanceTime(PAST_CLOSE)  // past the close grace → A gone
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // The warm window ended when A fully closed, so hovering B right after
        // does NOT show instantly...
        hover("tip-b")
        magerie.advanceTime(MID_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)

        // ...it only appears once B has been hovered for the full dwell.
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("B")
    })

    test("moving from a shown tooltip to an adjacent trigger swaps instantly", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="A" description="first" testID="tip-a">
                    <View testID="btn-a" style={{ width: 80, height: 32 }}><Text>A</Text></View>
                </Tooltip>
                <Tooltip title="B" description="second" testID="tip-b">
                    <View testID="btn-b" style={{ width: 80, height: 32 }}><Text>B</Text></View>
                </Tooltip>
            </View>
        ))
        advanceFrames(2)

        // Show A — the first tooltip always pays the full dwell.
        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("A")

        // Move straight onto B while A is up. Warm-swap: B replaces A on the
        // same flush with NO time advance — no dwell, no close-grace gap.
        hover("tip-b")
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("B")

        // The swap cancelled A's pending grace-hide, so B doesn't blink off
        // when that timer would otherwise have fired.
        magerie.advanceTime(PAST_CLOSE)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("B")
    })

    test("entering a new trigger during the previous tooltip's close-grace still swaps instantly", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="A" description="first" testID="tip-a">
                    <View testID="btn-a" style={{ width: 80, height: 32 }}><Text>A</Text></View>
                </Tooltip>
                <Tooltip title="B" description="second" testID="tip-b">
                    <View testID="btn-b" style={{ width: 80, height: 32 }}><Text>B</Text></View>
                </Tooltip>
                <View testID="elsewhere" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text>nada</Text>
                </View>
            </View>
        ))
        advanceFrames(2)

        // Show A.
        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("A")

        // Clip onto a non-tooltip gap so A's close-grace starts, but reach B
        // BEFORE the grace expires. The HUD is still up, so the warm window is
        // still open and B swaps in instantly.
        hover("elsewhere")
        magerie.advanceTime(CLOSE_DELAY - 40)  // still within A's grace
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("A")  // A still lingering

        hover("tip-b")
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("B")
    })
})

describe("TooltipHUD - Close delay (hide debounce)", () => {
    test("HUD lingers through the close delay, then hides", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="A" description="first" testID="tip-a">
                    <View testID="btn-a" style={{ width: 80, height: 32 }}>
                        <Text>A</Text>
                    </View>
                </Tooltip>
                <View testID="elsewhere" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text>nada</Text>
                </View>
            </View>
        ))
        advanceFrames(2)

        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Leave the trigger — the HUD must NOT vanish instantly.
        hover("elsewhere")
        magerie.advanceTime(CLOSE_DELAY - 40)  // within the close grace
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Cross the close grace AND the fade-out tail — element fully cleared.
        magerie.advanceTime(40 + TOOLTIP_FADE_MS + 30)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
    })

    test("re-resting on the same trigger during the grace keeps the HUD up (no jitter blink)", () => {
        mountTestHarness(harness(
            <View>
                <Tooltip title="A" description="first" testID="tip-a">
                    <View testID="btn-a" style={{ width: 80, height: 32 }}><Text>A</Text></View>
                </Tooltip>
                <View testID="elsewhere" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text>nada</Text>
                </View>
            </View>
        ))
        advanceFrames(2)

        // Show A.
        hover("tip-a")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("A")

        // Clip off A's edge (leave → grace starts) then back onto A, within the
        // grace. The HUD must stay up — no blink off, no fresh dwell.
        hover("elsewhere")
        magerie.advanceTime(CLOSE_DELAY - 40)  // still within the grace
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        hover("tip-a")  // re-enter the SAME trigger during the grace
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("A")

        // The pending hide was cancelled — well past the grace, still up.
        magerie.advanceTime(PAST_CLOSE)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("A")
    })
})

describe("TooltipHUD - Settings, instant, dismiss & lazy paths", () => {
    test("respects the tooltipDwellMs user setting", () => {
        function Seed({ ms }: { ms: number }) {
            const { updateSettings } = useSettings()
            useEffect(() => { updateSettings({ tooltipDwellMs: ms }) }, [])
            return null
        }
        // App's wiring (SettingsTooltipProvider): the setting becomes dwellMs.
        function SettingsTooltips({ children }: { children: React.ReactNode }) {
            const { settings } = useSettings()
            return <TooltipProvider dwellMs={settings.tooltipDwellMs}>{children}</TooltipProvider>
        }
        mountTestHarness(
            <SettingsProvider>
                <Seed ms={300} />
                <SettingsTooltips>
                    <View testID="root" style={{ flex: 1 }}>
                        <Tooltip title="Help" testID="tip">
                            <View testID="btn" style={{ width: 80, height: 32 }}><Text>Hover</Text></View>
                        </Tooltip>
                    </View>
                </SettingsTooltips>
            </SettingsProvider>
        )
        advanceFrames(2)
        flushAll()
        advanceFrames(2)

        hover("tip")
        // 350ms is past the 300ms setting but well under the 600ms default —
        // the HUD shows here only if the setting is actually honored.
        magerie.advanceTime(350)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })

    test("delay={0} shows on the same flush, no dwell", () => {
        mountTestHarness(harness(
            <Tooltip title="Instant" delay={0} testID="tip">
                <View testID="btn" style={{ width: 80, height: 32 }}><Text>Hover</Text></View>
            </Tooltip>
        ))
        advanceFrames(2)

        hover("tip")
        // No advanceTime — a zero dwell reveals immediately.
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })

    test("imperative hide() dismisses synchronously, bypassing the close grace", () => {
        function GestureTrigger() {
            const handlers = useTooltip({ title: "Help", description: "info" })
            return (
                <View testID="trigger" {...handlers}>
                    <Pressable testID="gesture" onPress={() => handlers.hide()}>
                        <Text>x</Text>
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(harness(<GestureTrigger />))
        advanceFrames(2)

        hover("trigger")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Gesture start: the imperative hide clears the HUD in the same tick,
        // with NO time advance (the debounced close grace would otherwise
        // linger it for CLOSE_DELAY ms).
        click("gesture")
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
    })

    test("a lazy binding that throws does not crash and shows nothing", () => {
        function ThrowingLazy() {
            const handlers = useTooltip(() => { throw new Error("boom") })
            return <View testID="trigger" {...handlers}><Text>x</Text></View>
        }
        mountTestHarness(harness(<ThrowingLazy />))
        advanceFrames(2)

        // The factory throws at dwell-fire; resolveContent catches it and logs
        // via console.error. Swallow that so the runner's captureConsole
        // doesn't fail the test — the behavior under test is "no crash, hidden".
        const captured = captureConsole()
        try {
            hover("trigger")
            magerie.advanceTime(PAST_DWELL)
            flushAll()
            advanceFrames(2)
        } finally {
            captured.restore()
        }
        // resolveContent catches the throw → null → HUD stays hidden.
        expect(elementExists("tooltip")).toBe(false)
    })
})
