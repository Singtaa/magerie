// The text draw caches. A frame that draws text it drew before must not
// shape it again, and must land on the same device pixels as the frame that
// shaped it. Mac: the shaped-line cache (#1116 follow-up); before it,
// CoreTextEngine::Draw built an attributed string and a CTLine for every
// atlas Text element on every frame, 37% of a 286-node board frame. Windows:
// the built-layout cache (#1321); before it, DirectWriteEngine::Draw built an
// IDWriteTextLayout for every run on every frame, about a quarter of a
// text-heavy board's walk at equal clock.

import React from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    getRect,
    readRegion,
    diffPixels,
    inkBounds,
} from "./framework"
import { View, Text, flushSync } from "../src/magerie-react"

// Unique sizes so nothing else on screen shares these lines.
const PROBES: Array<{ id: string; text: string; style: Record<string, unknown> }> = [
    { id: "tlc-plain", text: "Gaussian Blur radius", style: { fontSize: 23 } },
    { id: "tlc-underline", text: "Underlined label", style: { fontSize: 21, textDecorationLine: "underline" } },
    { id: "tlc-fallback", text: "Arrow → 漢字 mix", style: { fontSize: 19 } },
    { id: "tlc-centered", text: "Centered", style: { fontSize: 17, textAlign: "center", width: 260 } },
    { id: "tlc-kerned", text: "Spaced out", style: { fontSize: 15, letterSpacing: 1.5 } },
]

function Probes() {
    return (
        <View testID="tlc-root" style={{ flex: 1, backgroundColor: "#181818", padding: 16, gap: 10 }}>
            {PROBES.map(p => (
                <View key={p.id} style={{ alignSelf: "flex-start" }}>
                    <Text testID={p.id} style={{ color: "#f0f0f0", ...p.style }}>{p.text}</Text>
                </View>
            ))}
        </View>
    )
}

// One box around every probe (plus 2 pt for the AA edges and the
// underline): readRegion renders a frame and reads it, so one read is one
// frame.
function probesArea() {
    const rects = PROBES.map(p => getRect(p.id))
    const x = Math.min(...rects.map(r => r.x)) - 2, y = Math.min(...rects.map(r => r.y)) - 2
    const right = Math.max(...rects.map(r => r.x + r.width)) + 2
    const bottom = Math.max(...rects.map(r => r.y + r.height)) + 2
    return { x, y, width: right - x, height: bottom - y }
}

function cache() {
    const s = magerie.debugTextLineCache()
    if (!s) throw new Error("text line cache stats unavailable")
    return s
}

describe("text draw cache (#1116, #1321)", () => {
    test("a frame that redraws the same text shapes nothing, and draws the same pixels as the frame that shaped it", () => {
        mountTestHarness(<Probes />)
        advanceFrames(3)

        const area = probesArea()

        // The shaping frame: an empty cache, so every atlas line shapes.
        const s0 = magerie.debugTextLineCache(true)
        if (!s0) throw new Error("text line cache stats unavailable")
        const shapedPixels = readRegion(area, { device: true })
        const s1 = cache()
        // Liveness: the probes were shaped (Mac: reached the atlas path) and stored.
        expect(s1.shaped - s0.shaped).toBeGreaterThanOrEqual(PROBES.length)
        expect(s1.entries).toBeGreaterThanOrEqual(PROBES.length)

        // The cached frame: same scene, served from the cache.
        const cachedPixels = readRegion(area, { device: true })
        const s2 = cache()
        expect(s2.shaped - s1.shaped).toBe(0)
        expect(s2.hits - s1.hits).toBeGreaterThanOrEqual(PROBES.length)

        expect(diffPixels(shapedPixels, cachedPixels).count).toBe(0)
        // Liveness for the pixel claim: the frame painted glyphs, not only
        // the root's #181818 fill.
        expect(inkBounds(shapedPixels, { background: { r: 0x18, g: 0x18, b: 0x18 }, tolerance: 8 })).not.toBe(null)
    })

    test("the cache stays inside its budget", () => {
        mountTestHarness(<Probes />)
        advanceFrames(2)
        magerie.forceRender()
        const s = cache()
        expect(s.budgetBytes).toBeGreaterThan(0)
        expect(s.bytes).toBeLessThanOrEqual(s.budgetBytes)
        expect(s.bytes).toBeGreaterThan(0)
    })
})

// A cache key that misses a field draws the old text after that field
// changes: stale text on screen. Each case draws A long enough to cache it,
// switches the same element to B, and reads the frame; then it empties the
// cache and reads B again, built fresh. The two must be the same pixels.
// Comparing against a fresh build (not "the pixels changed") matters: a field
// that also moves the draw origin (lineHeight) changes the frame even when
// the layout drawn is stale.
//
// Windows only: every DirectWrite draw goes through the one layout cache, so
// its counters prove A was served from it. The Mac draws most of these cases
// (wrapped, decorated, segmented, bold) from its rendered-texture cache,
// which debugTextLineCache does not count, so the liveness check cannot hold
// there; its texture key misses a moved segment boundary (#1337).
type Probe = { label: string; style?: Record<string, unknown>; props?: Record<string, unknown>; text: React.ReactNode }

const LONG = "Cache keys must hold every field the layout reads when it is built"
const CASES: Array<{ field: string; a: Probe; b: Probe }> = [
    { field: "text", a: { label: "t", text: "Key probe text" }, b: { label: "t", text: "Key probe text!" } },
    { field: "fontFamily", a: { label: "t", text: "Key probe text" }, b: { label: "t", style: { fontFamily: "monospace" }, text: "Key probe text" } },
    { field: "fontSize", a: { label: "t", style: { fontSize: 19 }, text: "Key probe text" }, b: { label: "t", style: { fontSize: 20 }, text: "Key probe text" } },
    { field: "fontWeight", a: { label: "t", text: "Key probe text" }, b: { label: "t", style: { fontWeight: 700 }, text: "Key probe text" } },
    { field: "fontStyle", a: { label: "t", text: "Key probe text" }, b: { label: "t", style: { fontStyle: "italic" }, text: "Key probe text" } },
    { field: "letterSpacing", a: { label: "t", text: "Key probe text" }, b: { label: "t", style: { letterSpacing: 2 }, text: "Key probe text" } },
    { field: "lineHeight", a: { label: "t", style: { width: 260, lineHeight: 24 }, text: LONG }, b: { label: "t", style: { width: 260, lineHeight: 31 }, text: LONG } },
    { field: "textAlign", a: { label: "t", style: { width: 360, textAlign: "center" }, text: "Key probe text" }, b: { label: "t", style: { width: 360, textAlign: "right" }, text: "Key probe text" } },
    { field: "textDecoration", a: { label: "t", style: { textDecorationLine: "underline" }, text: "Key probe text" }, b: { label: "t", style: { textDecorationLine: "line-through" }, text: "Key probe text" } },
    { field: "maxWidth", a: { label: "t", style: { width: 300 }, text: LONG }, b: { label: "t", style: { width: 230 }, text: LONG } },
    { field: "overflow", a: { label: "t", style: { width: 200, textOverflow: "clip" }, props: { numberOfLines: 1 }, text: LONG }, b: { label: "t", style: { width: 200, textOverflow: "ellipsis" }, props: { numberOfLines: 1 }, text: LONG } },
    { field: "numberOfLines", a: { label: "t", style: { width: 200 }, props: { numberOfLines: 0 }, text: LONG }, b: { label: "t", style: { width: 200 }, props: { numberOfLines: 1 }, text: LONG } },
    // Not in the key: applied per draw. Pinned so the cache never freezes them.
    { field: "color", a: { label: "t", text: "Key probe text" }, b: { label: "t", style: { color: "#ff6040" }, text: "Key probe text" } },
    // The segmented overload: each segment's range and overrides are keyed;
    // its color and the opacity are set on the segment's brush every draw.
    // A segment's own textDecoration is keyed too, but only the spreadsheet
    // sets one (nested Text carries weight, size, style and color).
    {
        field: "segment fontWeight",
        a: { label: "s", text: [<Text key="a" style={{ fontWeight: 400 }}>Key</Text>, " probe text"] },
        b: { label: "s", text: [<Text key="a" style={{ fontWeight: 700 }}>Key</Text>, " probe text"] },
    },
    {
        field: "segment fontSize",
        a: { label: "s", text: [<Text key="a" style={{ fontSize: 19 }}>Key</Text>, " probe text"] },
        b: { label: "s", text: [<Text key="a" style={{ fontSize: 24 }}>Key</Text>, " probe text"] },
    },
    {
        field: "segment fontStyle",
        a: { label: "s", text: [<Text key="a" style={{ fontStyle: "normal" }}>Key</Text>, " probe text"] },
        b: { label: "s", text: [<Text key="a" style={{ fontStyle: "italic" }}>Key</Text>, " probe text"] },
    },
    {
        field: "segment range",
        a: { label: "s", text: [<Text key="a" style={{ fontWeight: 700 }}>Key</Text>, " probe text"] },
        b: { label: "s", text: [<Text key="a" style={{ fontWeight: 700 }}>Key p</Text>, "robe text"] },
    },
    {
        field: "segment color",
        a: { label: "s", text: [<Text key="a" style={{ color: "#40c0ff" }}>Key</Text>, " probe text"] },
        b: { label: "s", text: [<Text key="a" style={{ color: "#ffc040" }}>Key</Text>, " probe text"] },
    },
]

let setProbe: ((p: Probe) => void) | null = null
let setOpacity: ((o: number) => void) | null = null

function KeyProbe({ initial }: { initial: Probe }) {
    const [p, setP] = React.useState(initial)
    const [opacity, setO] = React.useState(1)
    setProbe = setP
    setOpacity = setO
    return (
        <View testID="tlk-root" style={{ flex: 1, backgroundColor: "#181818", padding: 16 }}>
            <View testID="tlk-area" style={{ width: 420, height: 96, backgroundColor: "#181818", opacity }}>
                <View style={{ alignSelf: "flex-start" }}>
                    <Text testID="tlk-probe" style={{ color: "#f0f0f0", fontSize: 17, ...p.style }} {...p.props}>{p.text}</Text>
                </View>
            </View>
        </View>
    )
}

// Draw `a`, switch to `b` in place, and compare that frame with `b` drawn
// from an empty cache. Each readRegion draws one frame.
function expectNotStale(a: Probe, b: Probe, change: () => void) {
    mountTestHarness(<KeyProbe initial={a} />)
    advanceFrames(2)
    readRegion("tlk-area", { device: true })  // builds A
    const before = cache()
    const aPixels = readRegion("tlk-area", { device: true })
    // Liveness: A's redraw came from the cache, so B can only be fresh if the
    // key told them apart.
    expect(cache().hits - before.hits).toBeGreaterThan(0)

    change()
    advanceFrames(2)
    const switched = readRegion("tlk-area", { device: true })

    const cleared = magerie.debugTextLineCache(true)!
    const fresh = readRegion("tlk-area", { device: true })
    // Liveness: the fresh frame built B again rather than reusing a picture.
    expect(cache().shaped - cleared.shaped).toBeGreaterThan(0)
    expect(diffPixels(switched, fresh).count).toBe(0)
    // Liveness for the claim: B draws differently from A.
    expect(diffPixels(aPixels, fresh).count).toBeGreaterThan(0)
}

describeIf(magerie.platform === "windows", "text draw cache keys (#1321)", () => {
    for (const c of CASES) {
        test(`a changed ${c.field} is drawn fresh, never from the cached ${c.a.label === "s" ? "segmented " : ""}layout`, () => {
            expectNotStale(c.a, c.b, () => flushSync(() => setProbe!(c.b)))
        })
    }

    test("a changed opacity recolors cached segmented text", () => {
        const p: Probe = { label: "s", text: [<Text key="a" style={{ color: "#40c0ff" }}>Key</Text>, " probe text"] }
        expectNotStale(p, p, () => flushSync(() => setOpacity!(0.5)))
    })
}, { platformGated: magerie.platform !== "windows" })
