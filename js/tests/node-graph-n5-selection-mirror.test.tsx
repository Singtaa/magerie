// N5 production wiring — JS lassoSelection state changes mirror onto
// the native LassoState. The mirror is a useEffect in NodeGraph
// keyed on lassoSelection; this test exercises that mirror through
// a stripped-down harness that mounts the same effect (NodeGraph
// itself is too heavy to mount in a focused unit test).

import { useEffect, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { SettingsProvider, getDefaultSettings, saveSettings, useSettingsOptional } from "../src/settings"
import type { Selection, SelectionOp, Vec2 } from "../src/lasso/types"

const RECT_4_4: Vec2[] = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]
const RECT_3_3: Vec2[] = [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 4 }, { x: 1, y: 4 }]

function MirrorHarness({ initialSelection }: { initialSelection: Selection | null }) {
    const [sel, setSel] = useState<Selection | null>(initialSelection)
    const [, setTick] = useState(0)

    // EXACT mirror of the useEffect in NodeGraph.tsx (production code
    // duplicated here so the test exercises the same logic). Bumps a
    // tick after mirroring so the Text testIDs below re-read the
    // updated native state on the next render.
    useEffect(() => {
        if (typeof magerie !== "undefined" && magerie.lasso?.state) {
            const state = magerie.lasso.state
            state.clear()
            if (sel !== null) {
                for (const op of sel.ops) {
                    state.applyOp(op.type, op.polygon.map(p => ({ x: p.x, y: p.y })))
                }
            }
        }
        setTick(t => t + 1)
    }, [sel])

    const applyReplace = () => {
        const op: SelectionOp = { type: "replace", polygon: RECT_4_4 }
        setSel({ ops: [op], version: (sel?.version ?? 0) + 1 })
    }
    const applyUnion = () => {
        if (!sel) return
        const op: SelectionOp = { type: "union", polygon: RECT_3_3 }
        setSel({ ...sel, ops: [...sel.ops, op], version: sel.version + 1 })
    }
    const clear = () => setSel(null)

    // Read native state for assertions.
    const native = magerie.lasso?.state
    const opCount   = native ? native.opCount() : 0
    const isEmpty   = native ? native.isEmpty() : true
    const version   = native ? native.version() : 0

    return (
        <View>
            <Pressable testID="apply-replace" onPress={applyReplace}><Text>replace</Text></Pressable>
            <Pressable testID="apply-union" onPress={applyUnion}><Text>union</Text></Pressable>
            <Pressable testID="clear" onPress={clear}><Text>clear</Text></Pressable>
            <Text testID="native-op-count">{String(opCount)}</Text>
            <Text testID="native-empty">{String(isEmpty)}</Text>
            <Text testID="native-version">{String(version)}</Text>
        </View>
    )
}

describe("N5 production — JS Selection mirrors to native LassoState", () => {
    function resetNativeState() {
        if (typeof magerie === "undefined" || !magerie.lasso?.state) return
        magerie.lasso.state.clear()
        magerie.lasso.state.setClipPolygons([])
        magerie.lasso.state.clearCache()
    }

    test("flag ON + initial null selection: native is empty", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <MirrorHarness initialSelection={null} />
            </SettingsProvider>
        )
        flushAll()
        expect(getText("native-op-count")).toBe("0")
        expect(getText("native-empty")).toBe("true")
    })

    test("apply replace op: native receives the op", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <MirrorHarness initialSelection={null} />
            </SettingsProvider>
        )
        click("apply-replace")
        flushAll()
        expect(getText("native-op-count")).toBe("1")
        expect(getText("native-empty")).toBe("false")
    })

    test("multi-op selection: every op mirrors in order (version bumps)", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <MirrorHarness initialSelection={null} />
            </SettingsProvider>
        )
        click("apply-replace")
        flushAll()
        const v1 = Number(getText("native-version"))
        click("apply-union")
        flushAll()
        expect(getText("native-op-count")).toBe("2")
        const v2 = Number(getText("native-version"))
        expect(v2).toBeGreaterThan(v1)
    })

    test("clear to null: native is empty", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <MirrorHarness initialSelection={null} />
            </SettingsProvider>
        )
        click("apply-replace")
        click("clear")
        flushAll()
        expect(getText("native-op-count")).toBe("0")
        expect(getText("native-empty")).toBe("true")
    })

})
