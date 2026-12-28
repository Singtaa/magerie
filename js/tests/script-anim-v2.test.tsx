// magerie.anim text-effects toolkit + magerie.text.layout unit tests (2026-07).
//
// Same contract as script-anim.test: every anim helper is a pure function of
// its arguments (bake == Play), so identical args MUST give identical results.
// Pins the documented shapes the EA demo effects build on: spring's settle and
// damping split, stagger's per-index offsets, cycle's three modes, cueAt's
// boundary/gap semantics, spreadCues' length-weighted spans, and layout's
// alignment / contiguous-index / whitespace-gap contracts.

import { describe, test, expect } from "./framework"
import { scriptAnim, scriptText } from "../src/nodes/scriptapi"
import { CanvasRenderingContext2DRecorder } from "../src/canvas2d"

const { spring, stagger, cycle, cueAt, spreadCues } = scriptAnim

describe("magerie.anim.spring", () => {
    test("0 before start, settles at 1, deterministic", () => {
        expect(spring(0)).toBe(0)
        expect(spring(-1)).toBe(0)
        expect(Math.abs(spring(10) - 1) < 1e-3).toBe(true)
        expect(spring(0.37, { frequency: 2.2, damping: 0.5 })).toBe(spring(0.37, { frequency: 2.2, damping: 0.5 }))
    })

    test("underdamped overshoots; critically damped never does", () => {
        let maxBouncy = 0
        let maxCritical = 0
        for (let t = 0; t <= 3; t += 0.005) {
            maxBouncy = Math.max(maxBouncy, spring(t, { damping: 0.3 }))
            maxCritical = Math.max(maxCritical, spring(t, { damping: 1 }))
        }
        expect(maxBouncy > 1.05).toBe(true)
        expect(maxCritical <= 1 + 1e-9).toBe(true)
    })
})

describe("magerie.anim.stagger", () => {
    test("item i starts each*i later; both saturate at 1", () => {
        const opts = { each: 0.1, duration: 0.3, ease: "linear" as const }
        expect(stagger(0.15, 0, opts)).toBe(0.5)
        expect(stagger(0.15, 1, opts) < 0.5).toBe(true)
        expect(stagger(0.05, 1, opts)).toBe(0)
        expect(stagger(5, 0, opts)).toBe(1)
        expect(stagger(5, 9, opts)).toBe(1)
    })

    test("ease accepts a name or a custom function; duration 0 is a step", () => {
        const linear = stagger(0.2, 0, { each: 0, duration: 0.4, ease: "linear" })
        const custom = stagger(0.2, 0, { each: 0, duration: 0.4, ease: (t) => t * t })
        expect(linear).toBe(0.5)
        expect(custom).toBe(0.25)
        expect(stagger(0.01, 0, { each: 0, duration: 0 })).toBe(1)
        expect(stagger(-0.01, 0, { each: 0, duration: 0 })).toBe(0)
    })
})

describe("magerie.anim.cycle", () => {
    test("loop saws 0..1; pingpong triangles; sine is smooth 0->1->0", () => {
        expect(cycle(0.25, { period: 1 })).toBe(0.25)
        expect(cycle(1.25, { period: 1 })).toBe(0.25)
        expect(cycle(0.25, { period: 1, mode: "pingpong" })).toBe(0.5)
        expect(cycle(0.75, { period: 1, mode: "pingpong" })).toBe(0.5)
        expect(Math.abs(cycle(0.5, { period: 1, mode: "sine" }) - 1) < 1e-9).toBe(true)
        expect(Math.abs(cycle(1.0, { period: 1, mode: "sine" })) < 1e-9).toBe(true)
        // negative time wraps instead of going negative
        expect(cycle(-0.25, { period: 1 })).toBe(0.75)
        expect(cycle(5, { period: 0 })).toBe(0)
    })
})

describe("magerie.anim.cueAt", () => {
    const cues = [
        { start: 0.0, end: 0.5, text: "a" },
        { start: 0.5, end: 1.0, text: "b" },
        { start: 1.5, end: 2.0, text: "c" },   // gap 1.0..1.5
    ]

    test("selects the covering cue with in-cue progress", () => {
        expect(cueAt(0.25, cues)).toEqual({ index: 0, progress: 0.5 })
        expect(cueAt(0.5, cues).index).toBe(1)   // boundary belongs to the next cue
        expect(cueAt(1.75, cues)).toEqual({ index: 2, progress: 0.5 })
    })

    test("gaps, before-first, and after-last resolve to index -1; the final end is inclusive", () => {
        expect(cueAt(-0.1, cues).index).toBe(-1)
        expect(cueAt(1.2, cues).index).toBe(-1)
        expect(cueAt(2.5, cues).index).toBe(-1)
        // exactly the last cue's end keeps the highlight on the final frame
        expect(cueAt(2.0, cues).index).toBe(2)
    })
})

describe("magerie.anim.spreadCues", () => {
    test("word cues tile the duration exactly, weighted by character count", () => {
        const cues = spreadCues("a bb cccc", { start: 1, duration: 7 })
        expect(cues.map(c => c.text)).toEqual(["a", "bb", "cccc"])
        expect(cues[0].start).toBe(1)
        expect(cues[2].end).toBe(8)
        // adjacent (no gaps), and longer words hold longer
        expect(cues[0].end).toBe(cues[1].start)
        expect(cues[1].end).toBe(cues[2].start)
        const span = (c: { start: number; end: number }) => c.end - c.start
        expect(span(cues[2]) > span(cues[1])).toBe(true)
        expect(span(cues[1]) > span(cues[0])).toBe(true)
    })

    test("char mode, empty text, and zero duration degrade safely", () => {
        expect(spreadCues("ab", { duration: 1, by: "char" }).length).toBe(2)
        expect(spreadCues("", { duration: 1 })).toEqual([])
        expect(spreadCues("hi there", { duration: 0 })).toEqual([])
    })

    test("word indices line up with layout word slots (the karaoke pairing)", () => {
        const line = "WE ARE  LIVE"   // double space collapses in both
        const cues = spreadCues(line, { duration: 2 })
        const ctx = new CanvasRenderingContext2DRecorder({ width: 640, height: 200 })
        ctx.font = "bold 32px sans-serif"
        const slots = scriptText.layout(ctx, line, { x: 0, y: 100, by: "word" })
        expect(cues.map(c => c.text)).toEqual(slots.map(s => s.text))
    })
})

describe("magerie.text.layout", () => {
    function makeCtx(): CanvasRenderingContext2DRecorder {
        const ctx = new CanvasRenderingContext2DRecorder({ width: 640, height: 200 })
        ctx.font = "bold 32px sans-serif"
        return ctx
    }

    test("char slots advance by measured width; whitespace advances but yields no slot", () => {
        const ctx = makeCtx()
        const slots = scriptText.layout(ctx, "AB C", { x: 10, y: 50 })
        expect(slots.map(s => s.text)).toEqual(["A", "B", "C"])
        expect(slots.map(s => s.index)).toEqual([0, 1, 2])
        expect(slots[0].x).toBe(10)
        expect(Math.abs(slots[1].x - (10 + slots[0].width)) < 1e-6).toBe(true)
        // C sits past B plus the measured space width
        const spaceW = ctx.measureText(" ").width
        expect(Math.abs(slots[2].x - (slots[1].x + slots[1].width + spaceW)) < 1e-6).toBe(true)
        expect(slots.every(s => s.y === 50)).toBe(true)
        expect(slots.every(s => s.width > 0)).toBe(true)
    })

    test("center alignment brackets the anchor; right alignment ends at it", () => {
        const ctx = makeCtx()
        const centered = scriptText.layout(ctx, "MM", { x: 100, y: 0, align: "center" })
        const total = centered[1].x + centered[1].width - centered[0].x
        expect(Math.abs((centered[0].x + total / 2) - 100) < 1e-6).toBe(true)
        const right = scriptText.layout(ctx, "MM", { x: 100, y: 0, align: "right" })
        expect(Math.abs(right[1].x + right[1].width - 100) < 1e-6).toBe(true)
    })

    test("letterSpacing widens the rhythm; word mode groups words", () => {
        const ctx = makeCtx()
        const tight = scriptText.layout(ctx, "AB", { x: 0, y: 0 })
        const wide = scriptText.layout(ctx, "AB", { x: 0, y: 0, letterSpacing: 5 })
        expect(Math.abs(wide[1].x - (tight[1].x + 5)) < 1e-6).toBe(true)
        const words = scriptText.layout(ctx, "HELLO BRAVE WORLD", { x: 0, y: 0, by: "word" })
        expect(words.map(w => w.text)).toEqual(["HELLO", "BRAVE", "WORLD"])
        expect(words.map(w => w.index)).toEqual([0, 1, 2])
    })

    test("single-line slots report line 0 (back-compat shape)", () => {
        const ctx = makeCtx()
        const slots = scriptText.layout(ctx, "AB", { x: 0, y: 10 })
        expect(slots.every(s => s.line === 0 && s.y === 10)).toBe(true)
    })
})

describe("magerie.text.layout — multi-line", () => {
    function makeCtx(): CanvasRenderingContext2DRecorder {
        const ctx = new CanvasRenderingContext2DRecorder({ width: 640, height: 400 })
        ctx.font = "bold 32px sans-serif"
        return ctx
    }

    test("explicit newlines break lines; default lineHeight derives from ctx.font px", () => {
        const ctx = makeCtx()
        const slots = scriptText.layout(ctx, "AA\nBB", { x: 0, y: 100, by: "word" })
        expect(slots.map(s => s.text)).toEqual(["AA", "BB"])
        expect(slots.map(s => s.line)).toEqual([0, 1])
        expect(slots[0].y).toBe(100)
        expect(slots[1].y).toBe(100 + 32 * 1.25)
        // indices stay contiguous across the block
        expect(slots.map(s => s.index)).toEqual([0, 1])
    })

    test("explicit lineHeight wins; blank lines advance y without slots", () => {
        const ctx = makeCtx()
        const slots = scriptText.layout(ctx, "A\n\nB", { x: 0, y: 0, lineHeight: 50 })
        expect(slots.length).toBe(2)
        expect(slots[0].y).toBe(0)
        expect(slots[1].y).toBe(100)   // line index 2
        expect(slots[1].line).toBe(2)
    })

    test("maxWidth wraps at word boundaries; each line aligns independently", () => {
        const ctx = makeCtx()
        // Width that fits exactly two of the three equal words per line
        const wordW = ctx.measureText("MMM").width
        const spaceW = ctx.measureText(" ").width
        const twoWords = wordW * 2 + spaceW
        const slots = scriptText.layout(ctx, "MMM MMM MMM", {
            x: 300, y: 0, by: "word", align: "center", maxWidth: twoWords + 1,
        })
        expect(slots.map(s => s.line)).toEqual([0, 0, 1])
        // Line 1 (single word) centers on x independently of line 0
        const solo = slots[2]
        expect(Math.abs((solo.x + solo.width / 2) - 300) < 1e-6).toBe(true)
        // Line 0 (two words) brackets the same anchor
        const line0Width = slots[1].x + slots[1].width - slots[0].x
        expect(Math.abs((slots[0].x + line0Width / 2) - 300) < 1e-6).toBe(true)
    })

    test("char mode wraps at word boundaries; an over-wide word keeps its own line", () => {
        const ctx = makeCtx()
        const wordW = ctx.measureText("AAAA").width
        const slots = scriptText.layout(ctx, "AAAA BB", { x: 0, y: 0, maxWidth: wordW + 1 })
        // "AAAA" chars on line 0, "BB" chars wrapped to line 1
        expect(slots.filter(s => s.line === 0).map(s => s.text).join("")).toBe("AAAA")
        expect(slots.filter(s => s.line === 1).map(s => s.text).join("")).toBe("BB")
        // Narrower than the word itself: it still occupies one line, unhyphenated
        const tight = scriptText.layout(ctx, "AAAA BB", { x: 0, y: 0, maxWidth: wordW / 2 })
        expect(tight.filter(s => s.line === 0).map(s => s.text).join("")).toBe("AAAA")
    })

    test("unparseable font without explicit lineHeight throws a pointed error (single line unaffected)", () => {
        const ctx = makeCtx()
        ;(ctx as { font: string }).font = "weird-font-token"
        // Single line: lineHeight never needed
        expect(scriptText.layout(ctx, "AB", { x: 0, y: 0 }).length).toBe(2)
        let threw = ""
        try {
            scriptText.layout(ctx, "A\nB", { x: 0, y: 0 })
        } catch (e) {
            threw = e instanceof Error ? e.message : String(e)
        }
        expect(threw.includes("lineHeight")).toBe(true)
        // Explicit lineHeight resolves it
        expect(scriptText.layout(ctx, "A\nB", { x: 0, y: 0, lineHeight: 40 }).length).toBe(2)
    })

    test("determinism: identical args give identical slot geometry", () => {
        const ctx = makeCtx()
        const opts = { x: 20, y: 30, by: "word" as const, maxWidth: 200, align: "center" as const }
        const a = scriptText.layout(ctx, "ONE TWO THREE FOUR", opts)
        const b = scriptText.layout(ctx, "ONE TWO THREE FOUR", opts)
        expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    })
})
