// N5 production wiring — JS lassoClipPolygons mirrors onto the native
// LassoState. Pairs with the selection mirror; together they let
// `magerie.lasso.state.maskForCanvas` produce masks that match
// `rasterizeSelectionMask` on the JS side.
//
// Native `SetClipPolygons` dedupes — pushing identical polys is a no-op
// so the per-canvas mask cache survives re-renders that don't actually
// change clipping.

import { useEffect, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { SettingsProvider, getDefaultSettings, saveSettings, useSettingsOptional } from "../src/settings"
import type { Vec2 } from "../src/lasso/types"

const POLY_A: Vec2[] = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]
const POLY_B: Vec2[] = [{ x: 10, y: 10 }, { x: 14, y: 10 }, { x: 14, y: 14 }, { x: 10, y: 14 }]
const POLY_A_PRIME: Vec2[] = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]

function ClipPolyHarness({ initial }: { initial: Vec2[][] }) {
    const [polys, setPolys] = useState<Vec2[][]>(initial)
    const [, setTick] = useState(0)

    // EXACT mirror of the useEffect in NodeGraph.tsx (production code
    // duplicated so the test exercises the same logic).
    useEffect(() => {
        if (typeof magerie !== "undefined" && magerie.lasso?.state) {
            magerie.lasso.state.setClipPolygons(
                polys.map(p => p.map(v => ({ x: v.x, y: v.y }))),
            )
        }
        setTick(t => t + 1)
    }, [polys])

    const native = magerie.lasso?.state
    const version = native ? native.version() : 0

    return (
        <View>
            <Pressable testID="set-a" onPress={() => setPolys([POLY_A])}><Text>a</Text></Pressable>
            <Pressable testID="set-a-prime" onPress={() => setPolys([POLY_A_PRIME])}><Text>a'</Text></Pressable>
            <Pressable testID="set-ab" onPress={() => setPolys([POLY_A, POLY_B])}><Text>ab</Text></Pressable>
            <Pressable testID="set-empty" onPress={() => setPolys([])}><Text>empty</Text></Pressable>
            <Text testID="native-version">{String(version)}</Text>
        </View>
    )
}

describe("N5 production — JS lassoClipPolygons mirrors to native LassoState", () => {
    function resetNativeState() {
        if (typeof magerie === "undefined" || !magerie.lasso?.state) return
        magerie.lasso.state.clear()
        magerie.lasso.state.setClipPolygons([])
        magerie.lasso.state.clearCache()
    }

    test("flag ON + initial polys: native receives them on mount", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        const v0 = magerie.lasso!.state.version()
        mountTestHarness(
            <SettingsProvider>
                <ClipPolyHarness initial={[POLY_A]} />
            </SettingsProvider>
        )
        flushAll()
        const v1 = Number(getText("native-version"))
        expect(v1).toBeGreaterThan(v0)
    })

    test("different polys bump native version", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <ClipPolyHarness initial={[POLY_A]} />
            </SettingsProvider>
        )
        flushAll()
        const v1 = Number(getText("native-version"))
        click("set-ab")
        flushAll()
        const v2 = Number(getText("native-version"))
        expect(v2).toBeGreaterThan(v1)
    })

    test("dedupe: pushing structurally-identical polys is a no-op", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <ClipPolyHarness initial={[POLY_A]} />
            </SettingsProvider>
        )
        flushAll()
        const v1 = Number(getText("native-version"))
        // POLY_A_PRIME has identical vertex values to POLY_A — different
        // array reference but same numbers. Native should detect and skip.
        click("set-a-prime")
        flushAll()
        const v2 = Number(getText("native-version"))
        expect(v2).toBe(v1)
    })

    test("clearing to empty bumps version when previously non-empty", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <ClipPolyHarness initial={[POLY_A]} />
            </SettingsProvider>
        )
        flushAll()
        const v1 = Number(getText("native-version"))
        click("set-empty")
        flushAll()
        const v2 = Number(getText("native-version"))
        expect(v2).toBeGreaterThan(v1)
    })

    test("native dedupe survives empty → empty transitions", () => {
        resetNativeState()
        const v0 = magerie.lasso!.state.version()
        // Already empty — pushing empty should be a no-op.
        magerie.lasso!.state.setClipPolygons([])
        expect(magerie.lasso!.state.version()).toBe(v0)
        magerie.lasso!.state.setClipPolygons([])
        expect(magerie.lasso!.state.version()).toBe(v0)
    })
})
