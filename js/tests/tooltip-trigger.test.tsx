// Tooltip trigger() — programmatic flash + auto-fade.
//
// trigger() shows the HUD immediately (no hover dwell), holds it for
// TRIGGER_HOLD_MS, then fades it out. Used for non-hover feedback such as
// activating a tool by keyboard. A hover (show) during the hold takes over.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    click,
    hover,
    elementExists,
    advanceFrames,
    flushAll,
    getText,
} from "./framework"
import { View, Text, Pressable } from "../src/magerie-react"
import { Tooltip, TooltipProvider, useTooltipController, TRIGGER_HOLD_MS, TOOLTIP_FADE_MS, DWELL_DEFAULT_MS } from "../src/tooltip"

// "toolbar.brush" is a registry entry with no `command`, so it needs no
// KeybindingsProvider for shortcut resolution.
function TriggerHarness() {
    const controller = useTooltipController()
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <Pressable testID="fire" onPress={() => controller?.trigger({ id: "toolbar.brush" })}>
                <Text style={{ color: "#fff" }}>fire</Text>
            </Pressable>
            <Tooltip title="Hovered" description="from hover" testID="hover-tip">
                <View testID="hover-btn" style={{ width: 80, height: 32, marginTop: 100 }}>
                    <Text style={{ color: "#fff" }}>hover me</Text>
                </View>
            </Tooltip>
        </View>
    )
}

function harness() {
    return (
        <TooltipProvider>
            <TriggerHarness />
        </TooltipProvider>
    )
}

const PAST_FADE = TRIGGER_HOLD_MS + TOOLTIP_FADE_MS + 50

describe("Tooltip trigger - flash + auto-fade", () => {
    test("shows the HUD immediately, with no dwell", () => {
        mountTestHarness(harness())
        advanceFrames(2)

        click("fire")
        flushAll()
        advanceFrames(2)

        // Appears without advancing any dwell timer.
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("Brush")
    })

    test("stays up through the hold, then fades away", () => {
        mountTestHarness(harness())
        advanceFrames(2)

        click("fire")
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Still up partway through the hold.
        magerie.advanceTime(TRIGGER_HOLD_MS - 100)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)

        // Past the hold + fade tail — gone.
        magerie.advanceTime(100 + TOOLTIP_FADE_MS + 50)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
    })

    test("a hover during the hold takes over and persists past the hold", () => {
        mountTestHarness(harness())
        advanceFrames(2)

        click("fire")
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Brush")

        // Hover a real trigger: it's a warm swap (HUD already up), so it shows
        // instantly and replaces the flashed content.
        hover("hover-tip")
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Hovered")

        // The trigger's auto-fade was cancelled by the hover; while still
        // hovered (no leave), the HUD stays up well past the original hold.
        magerie.advanceTime(PAST_FADE)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe("Hovered")
    })

    test("re-triggering swaps content and restarts the hold", () => {
        mountTestHarness(harness())
        advanceFrames(2)

        click("fire")
        flushAll()
        advanceFrames(2)
        // Let most of the hold pass, then re-trigger.
        magerie.advanceTime(TRIGGER_HOLD_MS - 100)
        flushAll()
        click("fire")
        flushAll()
        advanceFrames(2)
        // Past where the FIRST hold would have ended — still up (hold restarted).
        magerie.advanceTime(200)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })
})

// Guard: trigger must ignore the hover dwell entirely (no SettingsProvider here,
// so the live dwell is DWELL_DEFAULT_MS — the flash must not wait for it).
describe("Tooltip trigger - bypasses dwell", () => {
    test("visible before a full dwell would have elapsed", () => {
        mountTestHarness(harness())
        advanceFrames(2)
        click("fire")
        flushAll()
        advanceFrames(2)
        // Zero extra time advanced beyond the click; a hover would still be
        // mid-dwell here (DWELL_DEFAULT_MS = 600).
        expect(DWELL_DEFAULT_MS).toBeGreaterThan(0)
        expect(elementExists("tooltip")).toBe(true)
    })
})
