// The cache of rasterized text (CoreTextTextures.mm): wrapped and many-coloured
// text gets a texture of its own. It was bounded by count alone (512), so a
// paragraph that changes as someone speaks held about 5 MB more every minute.

import React from "react"
import { describeIf, test, expect, skip, missing, platform, mountTestHarness, advanceFrames, getRect, readRegion, inkBounds } from "./framework"
import { View, Text, flushSync } from "../src/magerie-react"
import { isGPUAvailable } from "../src/pipeline"

const WORDS = "the post on the right is much thicker than the one on the left and I like the roof "

// About 300 x 400 pt of wrapped text: about 2 MB at 2x.
const paragraph = (n: number) => `Take ${n}. ${WORDS.repeat(8)}`

let show: (n: number) => void = () => {}

function Talk() {
    const [n, setN] = React.useState(0)
    show = setN
    return (
        <View testID="ttc-root" style={{ flex: 1, backgroundColor: "black", padding: 16 }}>
            <Text testID="ttc-talk" style={{ width: 300, fontSize: 19, color: "white" }}>{paragraph(n)}</Text>
        </View>
    )
}

function Page({ count }: { count: number }) {
    return (
        <View testID="ttc-page" style={{ flex: 1, backgroundColor: "black" }}>
            {Array.from({ length: count }, (_, i) => (
                <Text key={i} testID={`ttc-page-${i}`} style={{ position: "absolute", left: (i % 8) * 20, top: Math.floor(i / 8) * 20, width: 300, fontSize: 19, color: "white" }}>{paragraph(1000 + i)}</Text>
            ))}
        </View>
    )
}

const MB = 1048576

describeIf(isGPUAvailable(), "Text texture cache", () => {
    test("a paragraph that keeps changing holds no more graphics memory than the budget", () => {
        const live = magerie._liveAllocationsForTests
        if (!live || live().gpuBytes < 0) return skip(missing("live-allocations"))
        mountTestHarness(<Talk />)
        advanceFrames(3)
        const before = live().gpuBytes
        for (let n = 1; n <= 120; n++) {
            flushSync(() => show(n))
            magerie.forceRender()
        }
        const grew = (live().gpuBytes - before) / MB
        expect(grew < 45 ? "within the budget" : `${grew.toFixed(0)} MB held for 120 changes`).toBe("within the budget")

        const cache = magerie.debugTextTextureCache?.()
        if (cache) {
            // Liveness: the changes were rasterized, and the budget was reached.
            expect(cache.drawn).toBeGreaterThanOrEqual(120)
            expect(cache.bytes).toBeGreaterThan(cache.budgetBytes / 2)
            expect(cache.bytes).toBeLessThanOrEqual(cache.budgetBytes)
        }

        const ink = inkBounds(readRegion(getRect("ttc-talk"), { device: true }), { background: { r: 0, g: 0, b: 0 }, tolerance: 8 })
        expect(ink).not.toBe(null)
    })

    test("text on screen past the budget is rasterized once, not on every frame", () => {
        const stats = magerie.debugTextTextureCache?.()
        if (!stats) return skip(platform("macos", "only Core Text rasterizes text into textures of its own"))
        mountTestHarness(<Page count={40} />)
        advanceFrames(3)
        magerie.forceRender()
        const first = magerie.debugTextTextureCache()!
        // Liveness: the page alone is more than the budget.
        expect(first.bytes).toBeGreaterThan(first.budgetBytes)
        for (let i = 0; i < 5; i++) magerie.forceRender()
        expect(magerie.debugTextTextureCache()!.drawn).toBe(first.drawn)
    })
})
