// layoutKeysChanged walks the keys each style holds, not all 37 layout keys (#793).
//
// It decides, for every element a commit updates with a style, whether the
// commit needs a Yoga pass (#760 phase 1). The old version asked each of the
// 37 LAYOUT_KEYS of both styles, resolving array styles once per key: on a
// 160-node board that was a fifth of the JS of one graph action. The new one
// must answer exactly as the old one did. The old algorithm is kept here as
// the reference and both run over hand-picked cases and generated pairs.

import { describe, test, expect } from "./framework"
import { layoutKeysChanged } from "../src/reconciler"

const LAYOUT_KEYS = [
    "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "marginHorizontal", "marginVertical",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "paddingHorizontal", "paddingVertical",
    "position", "top", "left", "right", "bottom",
    "flex", "flexGrow", "flexShrink", "flexBasis",
    "flexDirection", "justifyContent", "alignItems", "alignSelf", "flexWrap",
    "gap", "display",
]

/** The pre-#793 algorithm, verbatim. */
function referenceStyleValue(style: unknown, key: string): unknown {
    if (!style || typeof style !== "object") return undefined
    if (Array.isArray(style)) {
        for (let i = style.length - 1; i >= 0; i--) {
            const v = referenceStyleValue(style[i], key)
            if (v !== undefined) return v
        }
        return undefined
    }
    return (style as Record<string, unknown>)[key]
}

function referenceChanged(oldStyle: unknown, newStyle: unknown): boolean {
    for (const key of LAYOUT_KEYS) {
        if (referenceStyleValue(oldStyle, key) !== referenceStyleValue(newStyle, key)) return true
    }
    return false
}

// Deterministic generator (mulberry32).
function rng(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6D2B79F5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const KEYS = [...LAYOUT_KEYS.slice(0, 12), "backgroundColor", "opacity", "borderRadius", "transform"]
const VALUES: unknown[] = [undefined, 0, 1, 10, "auto", "50%", "row", null]

function randomFlat(r: () => number): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    const n = Math.floor(r() * 5)
    for (let i = 0; i < n; i++) out[KEYS[Math.floor(r() * KEYS.length)]] = VALUES[Math.floor(r() * VALUES.length)]
    return out
}

function randomStyle(r: () => number, depth = 0): unknown {
    const pick = r()
    if (pick < 0.08) return undefined
    if (pick < 0.12) return false
    if (pick < 0.65 || depth >= 2) return randomFlat(r)
    const parts: unknown[] = []
    const n = 1 + Math.floor(r() * 3)
    for (let i = 0; i < n; i++) parts.push(randomStyle(r, depth + 1))
    return parts
}

/** A copy of a style with one value changed, so pairs are often equal or near. */
function mutate(style: unknown, r: () => number): unknown {
    if (Array.isArray(style)) return style.map(p => (r() < 0.3 ? mutate(p, r) : p))
    if (!style || typeof style !== "object") return r() < 0.5 ? style : randomFlat(r)
    const out = { ...(style as Record<string, unknown>) }
    if (r() < 0.6) out[KEYS[Math.floor(r() * KEYS.length)]] = VALUES[Math.floor(r() * VALUES.length)]
    return out
}

describe("layoutKeysChanged answers as the 37-key walk did (#793)", () => {
    const shared = { width: 10, backgroundColor: "red" }
    const cases: Array<[string, unknown, unknown]> = [
        ["same object", shared, shared],
        ["equal literals", { width: 10, color: "red" }, { width: 10, color: "red" }],
        ["paint-only change", { width: 10, backgroundColor: "red" }, { width: 10, backgroundColor: "blue" }],
        ["layout value change", { width: 10 }, { width: 11 }],
        ["key added", { width: 10 }, { width: 10, height: 5 }],
        ["key removed", { width: 10, height: 5 }, { width: 10 }],
        ["undefined vs absent", { width: 10, height: undefined }, { width: 10 }],
        ["no style to style", undefined, { width: 10 }],
        ["no style to paint-only style", undefined, { opacity: 0.5 }],
        ["array last wins", [{ width: 10 }, { width: 20 }], { width: 20 }],
        ["array: undefined does not override", [{ width: 10 }, { width: undefined }], { width: 10 }],
        ["array with falsy entries", [false, null, { width: 10 }, undefined], { width: 10 }],
        ["nested arrays", [[{ width: 10 }, [{ height: 5 }]], { width: 20 }], { width: 20, height: 5 }],
        ["array vs flat, changed", [{ width: 10 }, { flex: 1 }], { width: 10, flex: 2 }],
        ["null value", { width: null }, { width: undefined }],
    ]
    test("hand-picked cases", () => {
        const wrong: string[] = []
        for (const [name, a, b] of cases) {
            for (const [x, y] of [[a, b], [b, a]]) {
                if (layoutKeysChanged(x, y) !== referenceChanged(x, y)) wrong.push(name)
            }
        }
        expect(wrong.join(", ")).toBe("")
    })

    test("liveness: the cases include both answers", () => {
        const answers = new Set(cases.map(([, a, b]) => referenceChanged(a, b)))
        expect([...answers].sort().join(",")).toBe("false,true")
    })

    test("4000 generated pairs, half of them near-equal", () => {
        const r = rng(793)
        let changed = 0
        const wrong: string[] = []
        for (let i = 0; i < 4000; i++) {
            const a = randomStyle(r)
            const b = i % 2 === 0 ? mutate(a, r) : randomStyle(r)
            const want = referenceChanged(a, b)
            if (want) changed++
            if (layoutKeysChanged(a, b) !== want && wrong.length < 5) wrong.push(`${JSON.stringify(a)} -> ${JSON.stringify(b)}: want ${want}`)
        }
        expect(wrong.join("; ")).toBe("")
        // Liveness: the generator produces both answers in quantity.
        expect(changed > 800 && changed < 3200 ? "mixed" : `changed ${changed} of 4000`).toBe("mixed")
    })
})
