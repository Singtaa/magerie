// A centred or right-aligned line sits on the left-aligned line's rows.
//
// The Mac framesetter puts the font's leading above the first line, so a
// fitting aligned line draws through the single-line path instead
// (CoreTextEngine::Draw).
//
// Device pixels: the ink rows of a "3" in identical boxes, per alignment.
// Diagnostic lines are prefixed TEXT-ALIGN-CAP:
//   ./test.sh --filter text-align-cap-centering

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, readRegion, inkBounds } from "./framework"
import { View, Text } from "../src/magerie-react"
import type { TextStyle } from "../src/styles"

const BG = "rgba(0, 0, 0, 1)"
const INK = "rgba(255, 255, 255, 1)"

type Case = { id: string; style: TextStyle }

/** Ink rows of the box `id`, in device pixels relative to the box top. */
function inkRows(id: string): { top: number; bottom: number } | null {
    const ink = inkBounds(readRegion(id, { device: true }), { background: { r: 0, g: 0, b: 0 }, tolerance: 100 })
    return ink ? { top: ink.y, bottom: ink.y + ink.height - 1 } : null
}

function mountCases(cases: Case[]): void {
    magerie.setWindowSize(800, 600)
    mountTestHarness(
        <View style={{ flex: 1, padding: 40, gap: 12, backgroundColor: BG, alignItems: "flex-start" }}>
            {cases.map(c => (
                <View key={c.id} testID={`tac-${c.id}`} style={{ width: 120, flexDirection: "row", backgroundColor: BG }}>
                    <Text numberOfLines={1} style={{ ...c.style, color: INK, width: 120 }}>3</Text>
                </View>
            ))}
        </View>,
    )
    magerie.flushLayout()
    advanceFrames(3)
    magerie.forceRender()
}

describe("text align: capTrim lines keep the left-aligned rows", () => {
    for (const fontSize of [11, 13]) {
        test(`fs ${fontSize}: centre and right sit on the left-aligned rows`, () => {
            const cases: Case[] = [
                { id: "left", style: { fontSize } },
                { id: "center", style: { fontSize, textAlign: "center" } },
                { id: "right", style: { fontSize, textAlign: "right" } },
                { id: "center-semibold", style: { fontSize, textAlign: "center", fontWeight: 600 } },
            ]
            mountCases(cases)
            const ref = inkRows("tac-left")
            expect(`left ink: ${ref ? "found" : "NONE"}`).toBe("left ink: found")
            if (!ref) return
            for (const c of cases.slice(1)) {
                const m = inkRows(`tac-${c.id}`)
                console.log(`TEXT-ALIGN-CAP fs=${fontSize} ${c.id} ink=${m?.top}..${m?.bottom} left=${ref.top}..${ref.bottom} (device px from box top)`)
                expect(`fs ${fontSize} ${c.id}: cap top at +${m?.top}`).toBe(`fs ${fontSize} ${c.id}: cap top at +${ref.top}`)
            }
        })
    }

    test("trim none: centre sits on the left-aligned rows too", () => {
        mountCases([
            { id: "left", style: { fontSize: 11, textBoxTrim: "none" } },
            { id: "center", style: { fontSize: 11, textBoxTrim: "none", textAlign: "center" } },
        ])
        const ref = inkRows("tac-left")
        const m = inkRows("tac-center")
        console.log(`TEXT-ALIGN-CAP trim-none center ink=${m?.top}..${m?.bottom} left=${ref?.top}..${ref?.bottom}`)
        expect(`trim none centre: cap top at +${m?.top}`).toBe(`trim none centre: cap top at +${ref?.top}`)
    })
})
