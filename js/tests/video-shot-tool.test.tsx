// Which tool a demo shot has in hand, and when.
//
// This is what decides whether a recorded frame shows the app's BRUSH RING or
// the recorder's drawn arrow, so it is worth pinning away from the recorder
// itself (which only registers under MAGERIE_RECORD and renders for minutes).
// See js/tests/video/tool.ts.

import { describe, test, expect, advanceFrames, mountWithProviders } from "./framework"
import React from "react"
import { View } from "magerie-react"
import { getText } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import { brushWindows, brushArms, stepSpan, toolBrush, SHOTS, checkInk, paintedNodes, inkReport, keyCode, testIdPoint, checkParams, paramReport, resolveNodeBoundBrush, armMismatch, armedLabel } from "./video"
import type { Shot, PointerStep, InkExtent, Target } from "./video"
import type { BrushSettings } from "../src/brush"
import { getBrushCategory, categoryParams, macroApplyEntries } from "../src/brush-simple"

const INK: BrushSettings = {
    size: 15, color: { r: 0.1, g: 0.11, b: 0.14 }, opacity: 1, spacing: 0.05, blendMode: "normal",
}
const FAT: BrushSettings = { ...INK, size: 34 }

const HOME = { kind: "xy" as const, x: 100, y: 100 }
const CANVAS = { kind: "canvas" as const, nodeId: "canvas", u: 0.5, v: 0.5 }
const PORT = { kind: "port" as const, nodeId: "canvas", portId: "out-image" }
const path = (s: number) => ({ u: s, v: s })

/** Only the fields brushWindows/brushArms read. Building a whole Shot here
 *  would test the fixture, not the rule. */
const shotOf = (duration: number, pointer: PointerStep[]): Shot =>
    ({ duration, pointer, brush: INK } as unknown as Shot)

describe("video shot tool windows", () => {
    test("the reach into a stroke is already holding the brush", () => {
        // The ring has to be on screen before the first dab, or the clip shows
        // an arrow flying in and a ring appearing out of nowhere.
        const w = brushWindows(shotOf(10, [
            { kind: "move", at: 0.25, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 0.95, dur: 0.42, node: "canvas", path, brush: INK },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].from).toBe(0.25)
    })

    test("consecutive strokes are ONE window, not one each", () => {
        // A painter does not re-pick the brush between strokes. Two windows
        // here would flicker the cursor arrow/ring/arrow/ring in the gaps.
        const w = brushWindows(shotOf(10, [
            { kind: "move", at: 0.25, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 0.95, dur: 0.42, node: "canvas", path, brush: INK },
            { kind: "move", at: 1.75, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 2.35, dur: 1.05, node: "canvas", path, brush: INK },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].from).toBe(0.25)
        expect(w[0].to).toBe(10)
    })

    test("a window closes BEFORE a wire drag, which must not start a stroke", () => {
        const w = brushWindows(shotOf(20, [
            { kind: "move", at: 0.4, dur: 0.6, to: CANVAS },
            { kind: "paint", at: 1.1, dur: 3.0, node: "canvas", path, brush: INK },
            { kind: "move", at: 4.3, dur: 0.6, to: HOME },
            { kind: "move", at: 5.3, dur: 0.7, to: PORT },
            { kind: "drag", at: 6.2, dur: 1.0, from: PORT, to: PORT },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].to).toBe(6.2)
        // Half-open: on the drag's own frame the tool is already `select`.
        const holding = (t: number) => w.some(x => t >= x.from && t < x.to)
        expect(holding(6.19)).toBe(true)
        expect(holding(6.2)).toBe(false)
    })

    test("a click closes it too - a stray dab would land under the menu", () => {
        const w = brushWindows(shotOf(20, [
            { kind: "move", at: 0.4, dur: 0.6, to: CANVAS },
            { kind: "paint", at: 1.1, dur: 2.5, node: "canvas", path, brush: INK },
            { kind: "move", at: 4.0, dur: 0.5, to: HOME },
            { kind: "click", at: 5.0, target: HOME },
        ]))
        expect(w[0].to).toBe(5.0)
    })

    test("painting resumes after the drag in its own window", () => {
        const w = brushWindows(shotOf(20, [
            { kind: "move", at: 0.4, dur: 0.6, to: CANVAS },
            { kind: "paint", at: 1.1, dur: 2.5, node: "canvas", path, brush: INK },
            { kind: "drag", at: 6.2, dur: 1.0, from: PORT, to: PORT },
            { kind: "move", at: 12.2, dur: 0.6, to: CANVAS },
            { kind: "paint", at: 13.0, dur: 2.5, node: "canvas", path, brush: INK },
        ]))
        expect(w).toHaveLength(2)
        expect(w[0]).toEqual({ from: 0.4, to: 6.2, tool: "brush" })
        expect(w[1]).toEqual({ from: 12.2, to: 20, tool: "brush" })
    })

    test("a shot that opens mid-stroke opens its window at the stroke", () => {
        const w = brushWindows(shotOf(10, [
            { kind: "paint", at: 0, dur: 4.2, node: "canvas", path, brush: INK },
        ]))
        expect(w[0].from).toBe(0)
    })

    test("the brush is loaded at the reach, not at the first dab", () => {
        // Arming late makes the ring resize under the hand at the moment the
        // stroke starts - very visible between the 15 and 34 radius brushes.
        const arms = brushArms(shotOf(10, [
            { kind: "move", at: 3.75, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 4.5, dur: 1.9, node: "canvas", path, brush: FAT },
        ]))
        expect(arms).toHaveLength(1)
        expect(arms[0].at).toBe(3.75)
        expect(arms[0].brush.size).toBe(34)
    })

    test("a paint step with no brush of its own arms the shot's", () => {
        const arms = brushArms(shotOf(10, [
            { kind: "move", at: 0.4, dur: 0.6, to: CANVAS },
            { kind: "paint", at: 1.1, dur: 2.0, node: "canvas", path },
        ]))
        expect(arms[0].brush.size).toBe(INK.size)
    })
})

describe("video shot tool windows: a key between the reach and the stroke", () => {
    // Found recording getting-started's "`]` twice, one fatter stroke". The
    // reach lookback was one step, so a key between the move and the paint hid
    // the reach: the arm fell back to the paint step's own time, and step 0
    // arms BEFORE the frame's keys run, so the arm overwrote what the keys had
    // just done. Nothing failed - the take reported three strokes and passed
    // every check, and the third one was simply not fatter.

    test("the arm still attaches to the REACH, not to the stroke", () => {
        const a = brushArms(shotOf(14, [
            { kind: "move",  at: 9.5,  dur: 0.5, to: CANVAS },
            { kind: "key",   at: 10.2, key: "]" },
            { kind: "key",   at: 10.5, key: "]" },
            { kind: "paint", at: 11.0, dur: 1.2, node: "canvas", path },
        ]))
        expect(a).toHaveLength(1)
        // 9.5, so the two keys land AFTER the arm and survive to the stroke.
        expect(a[0].at).toBe(9.5)
    })

    test("and the brush window opens at the reach, so the ring is up before the keys", () => {
        const w = brushWindows(shotOf(14, [
            { kind: "move",  at: 9.5,  dur: 0.5, to: CANVAS },
            { kind: "key",   at: 10.2, key: "]" },
            { kind: "paint", at: 11.0, dur: 1.2, node: "canvas", path },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].from).toBe(9.5)
    })

    test("a CLICK between them still ends the reach - it needs the select tool", () => {
        const a = brushArms(shotOf(14, [
            { kind: "move",  at: 9.5, dur: 0.5, to: CANVAS },
            { kind: "click", at: 10.2, target: HOME },
            { kind: "paint", at: 11.0, dur: 1.2, node: "canvas", path },
        ]))
        expect(a).toHaveLength(1)
        expect(a[0].at).toBe(11.0)
    })

    test("no reach at all still arms at the stroke", () => {
        const a = brushArms(shotOf(14, [
            { kind: "key",   at: 0.2, key: "b" },
            { kind: "paint", at: 1.0, dur: 1.0, node: "canvas", path },
        ]))
        expect(a).toHaveLength(1)
        expect(a[0].at).toBe(1.0)
    })
})

describe("video shot tool windows: a paint step can name its tool", () => {
    // The recorder forces the tool EVERY frame from these windows, so before
    // this a shot that pressed `H` had it yanked back to the brush on the very
    // next frame and recorded a brush stroke. The failure was silent: the take
    // reported a stroke and every check passed.

    test("a window carries the step's tool, defaulting to brush", () => {
        const w = brushWindows(shotOf(10, [
            { kind: "move", at: 0.3, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 1.0, dur: 1.0, node: "canvas", path },
        ]))
        expect(w[0].tool).toBe("brush")

        const h = brushWindows(shotOf(10, [
            { kind: "move", at: 0.3, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 1.0, dur: 1.0, node: "canvas", path, tool: "heal" },
        ]))
        expect(h[0].tool).toBe("heal")
    })

    test("a click does NOT close a heal window - Alt-click IS the gesture", () => {
        // heal/clone take their source anchor from an Alt-click, and
        // useNodeGraphPointerHandlers only takes that branch while the tool is
        // in hand. Closing the window at the click would drop the tool back to
        // select and the anchor would never be set, so the heal stroke that
        // follows paints nothing at all.
        const w = brushWindows(shotOf(12, [
            { kind: "move",  at: 1.0, dur: 0.5, to: CANVAS },
            { kind: "click", at: 2.0, target: CANVAS, mods: { alt: true } },
            { kind: "paint", at: 3.0, dur: 1.5, node: "canvas", path, tool: "heal" },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].tool).toBe("heal")
        expect(w[0].from).toBe(1.0)
        // Open ACROSS the click, which is the whole point.
        expect(w[0].to).toBeGreaterThan(2.0)
    })

    test("a click still closes a BRUSH window, which would take a stray dab", () => {
        const w = brushWindows(shotOf(12, [
            { kind: "move",  at: 1.0, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 1.8, dur: 0.8, node: "canvas", path },
            { kind: "click", at: 4.0, target: CANVAS },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].to).toBe(4.0)
    })

    test("two tools do not merge into one window", () => {
        const w = brushWindows(shotOf(14, [
            { kind: "move",  at: 0.3, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 1.0, dur: 1.0, node: "canvas", path },
            { kind: "move",  at: 3.0, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 4.0, dur: 1.0, node: "canvas", path, tool: "heal" },
        ]))
        expect(w).toHaveLength(2)
        expect(w[0].tool).toBe("brush")
        expect(w[1].tool).toBe("heal")
        // The brush window ends where the heal reach begins: no overlap, so
        // the tool changes once rather than fighting frame to frame.
        expect(w[0].to).toBe(3.0)
        expect(w[1].from).toBe(3.0)
    })
})

describe("video shot tool windows: a double-click (gap E)", () => {
    test("closes a brush window, like a click - it needs the select tool", () => {
        const w = brushWindows(shotOf(10, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 0.7, dur: 1.0, node: "canvas", path, brush: INK },
            { kind: "doubleClick", at: 3.0, target: HOME },
        ]))
        expect(w).toHaveLength(1)
        expect(w[0].to).toBe(3.0)
    })

    test("ends a reach, so a stroke after it arms at the stroke", () => {
        const arms = brushArms(shotOf(10, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "doubleClick", at: 0.8, target: HOME },
            { kind: "paint", at: 1.2, dur: 1.0, node: "canvas", path, brush: FAT },
        ]))
        expect(arms).toHaveLength(1)
        expect(arms[0].at).toBe(1.2)
    })

    test("even for heal, whose single Alt-click IS part of the gesture", () => {
        // Liveness for the case above: a plain click here would carry the
        // reach back to 0.2, which is what the anchor-tool rule is for.
        const viaClick = brushArms(shotOf(10, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "click", at: 0.8, target: CANVAS, mods: { alt: true } },
            { kind: "paint", at: 1.2, dur: 1.0, node: "canvas", path, brush: INK, tool: "heal" },
        ]))
        expect(viaClick[0].at).toBe(0.2)
        const viaDouble = brushArms(shotOf(10, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "doubleClick", at: 0.8, target: CANVAS },
            { kind: "paint", at: 1.2, dur: 1.0, node: "canvas", path, brush: INK, tool: "heal" },
        ]))
        expect(viaDouble[0].at).toBe(1.2)
    })
})

describe("video shot tool windows: a held stroke (gap D)", () => {
    test("the brush stays in hand through the hold, to the lift", () => {
        // A window that closed at `at + dur` would hand the tool back to
        // `select` while the pen is still down, under QuickShape's dwell.
        const held = brushWindows(shotOf(4, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 0.7, dur: 1.0, node: "canvas", path, brush: INK, hold: 1.1 },
            { kind: "click", at: 2.5, target: HOME },
        ]))
        // A click authored INSIDE the hold does not take the pen out of hand
        // mid-dwell: the window runs to the lift at 0.7 + 1.0 + 1.1.
        expect(held).toHaveLength(1)
        expect(held[0].to).toBe(2.8)
        // Liveness: without the hold, the same click DOES end the window.
        const plain = brushWindows(shotOf(4, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 0.7, dur: 1.0, node: "canvas", path, brush: INK },
            { kind: "click", at: 2.5, target: HOME },
        ]))
        expect(plain[0].to).toBe(2.5)
        expect(stepSpan({ kind: "paint", at: 0.7, dur: 1.0, node: "canvas", path, hold: 1.1 })).toBe(2.1)
    })

    test("no hold is no change", () => {
        expect(stepSpan({ kind: "paint", at: 0, dur: 1.0, node: "canvas", path })).toBe(1.0)
        expect(stepSpan({ kind: "move", at: 0, dur: 0.6, to: HOME })).toBe(0.6)
    })
})

describe("video shot tool windows: the tool's forced blend (PAINT_TOOL_BLEND)", () => {
    test("a heal stroke arms the heal blend, whatever the shot's brush says", () => {
        // The app forces it on every tool change. Armed as given, an `H`
        // stroke with a "normal" brush painted the brush colour under the
        // heal cursor (seen in the retouch take).
        const arms = brushArms(shotOf(4, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 0.7, dur: 1.0, node: "canvas", path, brush: INK, tool: "heal" },
        ]))
        expect(arms[0].tool).toBe("heal")
        expect(INK.blendMode).toBe("normal")
        expect(toolBrush(arms[0].tool, arms[0].brush).blendMode).toBe("heal")
    })

    test("the brush tool forces nothing, so every brush clip arms exactly what it did", () => {
        expect(toolBrush("brush", INK)).toEqual(INK)
        expect(toolBrush("eraser", INK).blendMode).toBe("erase")
        expect(toolBrush("clone", INK).blendMode).toBe("clone")
        // Size, colour and opacity are the stroke's; only the mode is forced.
        expect(toolBrush("smudge", FAT).size).toBe(FAT.size)
    })
})

describe("video shot tool windows: registered shots", () => {
    // Every shot that paints must hold the brush while it does, or that clip
    // records with an arrow where the brush should be.
    for (const [name, shot] of Object.entries(SHOTS)) {
        const paints = shot.pointer.filter(p => p.kind === "paint")
        if (paints.length === 0) continue
        test(`${name}: every stroke is inside a brush window`, () => {
            const w = brushWindows(shot)
            for (const p of paints as Array<Extract<PointerStep, { kind: "paint" }>>) {
                const covered = w.some(x => p.at >= x.from && p.at + p.dur <= x.to)
                expect(`${p.at}:${covered}`).toBe(`${p.at}:true`)
            }
        })

        test(`${name}: no window is open across a drag, or across a click unless the tool anchors`, () => {
            const w = brushWindows(shot)
            for (const st of shot.pointer) {
                if (st.kind !== "drag" && st.kind !== "click" && st.kind !== "doubleClick") continue
                const covering = w.filter(x => st.at >= x.from && st.at < x.to)
                // A drag must never sit inside a window: it would start a
                // stroke instead of a wire. A click must not either, EXCEPT
                // for heal and clone, whose Alt-click is how they set their
                // source anchor and needs the tool in hand.
                const allowed = st.kind === "click"
                    ? covering.every(x => x.tool === "heal" || x.tool === "clone")
                    : covering.length === 0
                expect(`${st.kind}@${st.at}:${allowed}`).toBe(`${st.kind}@${st.at}:true`)
            }
        })
    }
})

describe("video shot canvas seed", () => {
    test("stroke-feel takes the white series default", () => {
        // A white-background Image node looks better, so a shot that
        // says nothing gets white; only a glow clip opts back into dark.
        expect(SHOTS["stroke-feel"].canvasSeed?.rgba).toBe(undefined)
    })

    test("the glow clips still opt out, because a glow needs a dark ground", () => {
        expect(SHOTS["add-a-glow"].canvasSeed?.rgba?.[0]).toBeLessThan(0.2)
        expect(SHOTS["make-a-repeating-pattern"].canvasSeed?.rgba?.[0]).toBeLessThan(0.2)
    })

    test("every shot that paints declares a seed, and one that does not may skip it", () => {
        // A stroke has nothing to start from without the anchor texture, and a
        // take with no seed and no paint steps is a board clip, not a broken
        // one. Both halves matter: the second is why `canvasSeed` is optional.
        //
        // A canvas the TAKE made (`{ created: "image" }`) is the exception:
        // it does not exist before frame 0 to be seeded, and it needs no seed,
        // because a fresh Image node bootstraps its own white bottom layer on
        // first execute. So the rule is about canvases the SHOT wrote.
        for (const [name, shot] of Object.entries(SHOTS)) {
            const paints = shot.pointer.some(p => p.kind === "paint" && typeof p.node === "string")
            if (!paints) continue
            expect(`${name}:${shot.canvasSeed !== undefined}`).toBe(`${name}:true`)
        }
        // Liveness: the loop above passes for free if SHOTS has no painting
        // clip left in it.
        const painting = Object.values(SHOTS).filter(s => s.pointer.some(p => p.kind === "paint"))
        expect(painting.length).toBeGreaterThan(0)
    })

    test("stroke-feel's ink is DARK, so it is visible on the white seed", () => {
        // The same clip on a dark canvas used near-white ink; leaving that
        // behind would have recorded an empty canvas that still passed the
        // recorder's own uniform-output check.
        const paints = SHOTS["stroke-feel"].pointer
            .filter(p => p.kind === "paint") as Array<Extract<PointerStep, { kind: "paint" }>>
        expect(paints.length).toBeGreaterThan(0)
        for (const p of paints) {
            const c = (p.brush ?? SHOTS["stroke-feel"].brush).color
            const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
            expect(`${lum < 0.6}`).toBe("true")
        }
    })
})

// Ink verification (#667)
//
// The failure this exists for: a take truncates its strokes and reports as
// good, because every other number is computed from the INJECTED positions
// (which were fine) or satisfied by a single surviving dab. Measured on the
// stall repro: box essentially unchanged, frac 0.075 -> 0.046.

const HEALTHY: InkExtent = { minU: 0.23, minV: 0.27, maxU: 0.79, maxV: 0.71, frac: 0.141 }
/** The measured stall repro on a FULL take: the box is identical to a healthy
 *  one's, and only the coverage moved (0.141 -> 0.126). */
const THINNED: InkExtent = { minU: 0.23, minV: 0.27, maxU: 0.79, maxV: 0.71, frac: 0.126 }
/** Every stroke reduced to a stub at its press point. */
const STUB: InkExtent = { minU: 0.25, minV: 0.38, maxU: 0.34, maxV: 0.47, frac: 0.012 }

const inkShot = (verifyInk?: Shot["verifyInk"]): Shot => ({
    duration: 10,
    verifyInk,
    pointer: [{ kind: "paint", at: 1, dur: 1, node: "canvas", path, brush: INK }],
} as unknown as Shot)

const WANT = { canvas: { minFrac: 0.135, minSpanU: 0.52, minSpanV: 0.40 } }

describe("video take ink verification", () => {
    test("a healthy take passes", () => {
        expect(checkInk(inkShot(WANT), "canvas", HEALTHY).kind).toBe("ok")
    })

    test("THE case: a thinned stroke fails on frac, with the box intact", () => {
        // A box check alone would call this take good - its box is the SAME
        // box a healthy take leaves. frac is the only thing that moved.
        expect(THINNED.maxU - THINNED.minU).toBeGreaterThan(WANT.canvas.minSpanU)
        expect(THINNED.maxV - THINNED.minV).toBeGreaterThan(WANT.canvas.minSpanV)
        const v = checkInk(inkShot(WANT), "canvas", THINNED)
        expect(v.kind).toBe("short")
        expect(v.kind === "short" && v.why.includes("frac=")).toBe(true)
    })

    test("a stubbed take fails on both frac and span", () => {
        const v = checkInk(inkShot(WANT), "canvas", STUB)
        expect(v.kind).toBe("short")
        expect(v.kind === "short" && v.why.includes("spanU")).toBe(true)
        expect(v.kind === "short" && v.why.includes("spanV")).toBe(true)
    })

    test("a canvas with no output at all is short, not ok", () => {
        expect(checkInk(inkShot(WANT), "canvas", null).kind).toBe("short")
    })

    test("a shot that declares nothing reads UNVERIFIED, never ok", () => {
        // The point of the nag: silence must not look like a passing check.
        expect(checkInk(inkShot(undefined), "canvas", STUB).kind).toBe("unverified")
    })

    test("a deliberately cut-short take is PARTIAL, not a failure", () => {
        // MAGERIE_RECORD_SECONDS is the iteration loop; it is MEANT to be
        // missing strokes.
        expect(checkInk(inkShot(WANT), "canvas", STUB, true).kind).toBe("partial")
    })

    test("the report LEADS with INK-SHORTFALL so it cannot be skimmed past", () => {
        const shot = inkShot(WANT)
        const measured = new Map<string, InkExtent | null>([["canvas", THINNED]])
        const line = inkReport([checkInk(shot, "canvas", THINNED)], measured)
        expect(line.startsWith("INK-SHORTFALL(")).toBe(true)
        expect(line.includes("canvas: frac=0.126<0.135")).toBe(true)
        // A good take says nothing extra.
        const okLine = inkReport([checkInk(shot, "canvas", HEALTHY)], new Map([["canvas", HEALTHY]]))
        expect(okLine.startsWith("ink[")).toBe(true)
        expect(okLine.includes("SHORTFALL")).toBe(false)
    })

    test("paintedNodes lists each painted canvas once, in first-touch order", () => {
        const shot = {
            pointer: [
                { kind: "paint", at: 0, dur: 1, node: "b", path, brush: INK },
                { kind: "paint", at: 2, dur: 1, node: "a", path, brush: INK },
                { kind: "paint", at: 4, dur: 1, node: "b", path, brush: INK },
            ],
        } as unknown as Shot
        expect(paintedNodes(shot)).toEqual(["b", "a"])
    })

    test("stroke-feel declares its thresholds, measured off a take", () => {
        // A registered shot with no verifyInk records unguarded. stroke-feel
        // is the one shot re-recorded since #667, so it is the one pinned.
        const want = SHOTS["stroke-feel"].verifyInk?.canvas
        expect(want).not.toBe(undefined)
        expect(checkInk(SHOTS["stroke-feel"], "canvas", HEALTHY).kind).toBe("ok")
        expect(checkInk(SHOTS["stroke-feel"], "canvas", THINNED).kind).toBe("short")
    })
})

// Gap A: a `key` step on PointerStep
//
// `magerie.injectKeyboardEvent` takes BOTH a key and a physical `code`, and a
// wrong code is a keystroke that silently does nothing - no error, no event,
// just a beat of the clip that does not happen. So the derivation is pinned,
// and pinned against a real shortcut rather than against itself.

describe("video shot key steps", () => {
    test("letters and digits derive their physical code", () => {
        expect(keyCode("b")).toBe("KeyB")
        expect(keyCode("B")).toBe("KeyB")
        expect(keyCode("7")).toBe("Digit7")
    })

    test("the named keys a board shortcut actually uses", () => {
        expect(keyCode("Enter")).toBe("Enter")
        expect(keyCode("Tab")).toBe("Tab")
        expect(keyCode(" ")).toBe("Space")
        // The flipbook's "." and the brush-size "[" / "]".
        expect(keyCode(".")).toBe("Period")
        expect(keyCode("[")).toBe("BracketLeft")
        expect(keyCode("]")).toBe("BracketRight")
    })

    test("an unknown key falls through unchanged, for a shot to override", () => {
        expect(keyCode("F13")).toBe("F13")
    })

    test("a key step is INSTANTANEOUS, so it never becomes the active step", () => {
        // It has no `dur`. Treating it like a timed step would make the frame
        // loop select it and then read `.dur` off it as undefined.
        const w = brushWindows(shotOf(10, [
            { kind: "move", at: 0.25, dur: 0.5, to: CANVAS },
            { kind: "paint", at: 0.95, dur: 0.42, node: "canvas", path, brush: INK },
            { kind: "key", at: 2.0, key: "]" },
        ]))
        expect(w).toHaveLength(1)
        // A key does not need `select` back, so it does not close the window:
        // pressing "]" to fatten the brush happens mid-painting.
        expect(w[0].to).toBe(10)
    })
})

describe("video shot key steps reach the board", () => {
    test("a derived code drives a real NodeGraph shortcut", () => {
        // Tab opens the Omni menu: handled inside NodeGraph, no modifiers,
        // and the menu is its probe. (A bare "h" was the probe until #703
        // removed that raw handler.) This pins REACHABILITY - that a
        // key step's event lands on NodeGraph's own handlers, which is what
        // gap A is for. It does NOT pin the code derivation: this particular
        // handler reads `e.key`, so it fires with any code. The derivation is
        // pinned by the unit tests above, and matters for handlers that read
        // `e.code` instead.
        // App's providers: Tab is a board binding, which needs the KeybindingsProvider.
        mountWithProviders(
            <View style={{ flex: 1 }}>
                <NodeGraph initialGraph={{
                    nodes: [createGraphNode({ type: "image", id: "n1", x: 60, y: 60 })],
                    connections: [],
                }} />
            </View>
        )
        // Liveness first: the menu has to be closed before the key, or "it
        // opened" is a claim about nothing.
        expect(magerie.findElementByTestId("omni-menu") == null).toBe(true)
        magerie.injectKeyboardEvent("down", "Tab", keyCode("Tab"), 0)
        magerie.injectKeyboardEvent("up", "Tab", keyCode("Tab"), 0)
        advanceFrames(2)
        expect(magerie.findElementByTestId("omni-menu") != null).toBe(true)
    })
})

// testId targets (./video/target.ts)
//
// The rule a drag inside one control depends on: a slider track and the
// tone-curve canvas are each ONE element, so without a point inside the rect
// both drags press and release in the same place and change nothing.

describe("video shot testId targets", () => {
    const RECT = { x: 100, y: 200, width: 400, height: 40 }

    test("a bare testId target is the centre, exactly as before", () => {
        // Through a Target, not an inline literal: a step that names no u/v is
        // what every shot written before this one holds.
        const bare: Target = { kind: "testId", testId: "param-track-blur-radius" }
        const p = testIdPoint(RECT, bare)
        expect(`${p.x},${p.y}`).toBe("300,220")
    })

    test("u/v land a press somewhere else inside the same control", () => {
        const p = testIdPoint(RECT, { u: 0.25, v: 0.5 })
        expect(`${p.x},${p.y}`).toBe("200,220")
    })

    test("a drag within one control has two DISTINCT endpoints", () => {
        // The failure this exists to stop: from and to resolving to the same
        // point, which presses and releases on the spot.
        const from = testIdPoint(RECT, { u: 0.12, v: 0.5 })
        const to = testIdPoint(RECT, { u: 0.86, v: 0.5 })
        expect(`${to.x - from.x}`).toBe("296")
    })
})

// Params the take must end on (Shot.verifyParams)
//
// The failure: a `click` target that is RENDERED but outside the camera frame
// resolves by testID, so the pointer is injected past the edge of the
// composition and hits nothing. `unresolvedTargets` is 0 and every other
// number in the report stays green. Measured on a `generators` take whose Type
// menu opened below a cropped frame.

const paramShot = (verifyParams?: Shot["verifyParams"]): Shot =>
    ({ verifyParams } as unknown as Shot)

describe("video take param verification", () => {
    test("a take that landed on the declared value passes", () => {
        const v = checkParams(paramShot({ noise: { type: "turbulence" } }), () => "turbulence")
        expect(v.map(x => x.ok).join()).toBe("true")
    })

    test("THE case: the click resolved, the param never moved", () => {
        // What the menu-off-frame take actually produced: still on the value
        // it started from.
        const v = checkParams(paramShot({ noise: { type: "turbulence" } }), () => "simplex")
        expect(v[0].ok).toBe(false)
        expect(v[0].got).toBe("simplex")
    })

    test("numbers compare as strings, so a slider landing reads the same way", () => {
        const v = checkParams(paramShot({ grade: { midtoneR: 0.64 } }), () => 0.64)
        expect(v.map(x => x.ok).join()).toBe("true")
    })

    test("a shot that declares nothing contributes nothing to the report", () => {
        expect(paramReport(checkParams(paramShot(undefined), () => 1))).toBe("")
    })

    test("the report LEADS with PARAM-MISMATCH so it cannot be skimmed past", () => {
        const line = paramReport(checkParams(paramShot({ noise: { type: "turbulence" } }), () => "simplex"))
        expect(line.startsWith("PARAM-MISMATCH(")).toBe(true)
        expect(line.includes("want turbulence, got simplex")).toBe(true)
    })

    test("a clean run still prints the values, so the beat is visible in the line", () => {
        const line = paramReport(checkParams(paramShot({ noise: { type: "turbulence" } }), () => "turbulence"))
        expect(line).toBe("params[noise.type=turbulence] ")
    })

    test("every registered shot that declares params names ones its steps touch", () => {
        // Liveness for the loop below: a verifyParams pointing at a node the
        // shot never adds would pass by being compared against undefined.
        let checked = 0
        for (const [name, shot] of Object.entries(SHOTS)) {
            for (const node of Object.keys(shot.verifyParams ?? {})) {
                checked++
                const known = Object.keys(shot.layout).includes(node)
                    || shot.pointer.some(p => p.kind === "paint" && p.node === node)
                    || shot.verifyOutputs.includes(node)
                expect(`${name}.${node}:${known}`).toBe(`${name}.${node}:true`)
            }
        }
        expect(checked).toBeGreaterThan(0)
    })
})

// A stroke's brush taken from a Brush node (./video/brushNode.ts)
//
// The `brushes` clip is ABOUT the Brush node: click a chip, paint. It is only
// honest if the stroke paints what the node holds when the brush is picked
// up, so these pin that the resolution is the app's own `node:<id>` rule, and
// that a stroke whose chip click did not land says so.

/** A Brush node as the graph holds it after a chip click (`categoryParams` is
 *  exactly what the click commits), optionally with macros moved after. */
function brushNodeOn(category: string, macros: Record<string, number> = {}) {
    const cat = getBrushCategory(category)!
    const params: Record<string, unknown> = { ...createGraphNode({ type: "brush", x: 0, y: 0, id: "b" }).params, ...categoryParams(cat) }
    for (const [key, t] of Object.entries(macros)) {
        for (const e of macroApplyEntries(cat, key, t, params.simpleMacros as Record<string, number>)) params[e.paramKey] = e.value
    }
    return { id: "b", type: "brush", params }
}
const graphOf = (...nodes: Array<{ id: string; type: string; params?: unknown }>) => ({ nodes, connections: [] })
const noTex = () => undefined
/** Tool state with a shape of its own, to prove the node's replaces it. */
const TOOL_STATE: BrushSettings = { ...INK, size: 30, opacity: 0.8, shapeTexturePath: "tool-only.png" }

describe("video shot brush from a Brush node", () => {
    test("an arm carries the step's fromBrushNode, and a step without one arms as before", () => {
        const arms = brushArms(shotOf(10, [
            { kind: "move", at: 0.2, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 0.7, dur: 0.5, node: "canvas", path, brush: INK, fromBrushNode: { nodeId: "b", category: "ink" } },
            { kind: "move", at: 1.4, dur: 0.4, to: CANVAS },
            { kind: "paint", at: 1.9, dur: 0.5, node: "canvas", path, brush: FAT },
        ]))
        expect(arms).toHaveLength(2)
        expect(arms[0].at).toBe(0.2)
        expect(arms[0].fromBrushNode?.category).toBe("ink")
        expect(arms[1].fromBrushNode).toBe(undefined)
        expect(arms[1].brush.size).toBe(FAT.size)
    })

    test("the node supplies the brush; the tool keeps size, colour and opacity", () => {
        const armed = resolveNodeBoundBrush(graphOf(brushNodeOn("watercolor")), "b", TOOL_STATE, noTex)!
        expect(armed.category).toBe("watercolor")
        expect(armed.brush.shapeTexturePath).toBe("assets/brush-shapes/water-blotch-1.jpg")
        expect(armed.brush.renderingMode).toBe("uniformBlending")
        expect(armed.brush.size).toBe(30)
        expect(armed.brush.opacity).toBe(0.8)
        expect(armed.brush.color).toEqual(INK.color)
    })

    test("two categories resolve to two different brushes", () => {
        const pencil = resolveNodeBoundBrush(graphOf(brushNodeOn("pencil")), "b", TOOL_STATE, noTex)!
        const ink = resolveNodeBoundBrush(graphOf(brushNodeOn("ink")), "b", TOOL_STATE, noTex)!
        expect(pencil.brush.shapeTexturePath).toBe("assets/brush-shapes/brick-1.png")
        expect(pencil.brush.grainTexturePath).toBe("assets/brush-grains/graphite.jpg")
        // Ink's tip is the procedural circle: no shape at all, and the tool's
        // own shape must not leak through in its place.
        expect(ink.brush.shapeTexturePath).toBe(undefined)
        expect(ink.brush.dynamics?.size?.max).toBe(0.8)
    })

    test("a macro moved on the node reaches the next stroke", () => {
        const damp = resolveNodeBoundBrush(graphOf(brushNodeOn("watercolor")), "b", TOOL_STATE, noTex)!
        const soaked = resolveNodeBoundBrush(graphOf(brushNodeOn("watercolor", { wetness: 1 })), "b", TOOL_STATE, noTex)!
        expect(damp.macros?.wetness).toBe(0.5)
        expect(soaked.macros?.wetness).toBe(1)
        expect(damp.brush.dilution).toBe(0.325)
        expect(soaked.brush.dilution).toBe(0.55)
    })

    test("no brush node, or a node of another type, resolves to nothing", () => {
        expect(resolveNodeBoundBrush(graphOf(), "b", TOOL_STATE, noTex)).toBe(null)
        expect(resolveNodeBoundBrush(graphOf({ id: "b", type: "image", params: {} }), "b", TOOL_STATE, noTex)).toBe(null)
    })

    test("the node holding the expected category is not a mismatch", () => {
        const armed = resolveNodeBoundBrush(graphOf(brushNodeOn("ink")), "b", TOOL_STATE, noTex)
        expect(armMismatch(3.4, { nodeId: "b", category: "ink" }, armed)).toBe(null)
        expect(armedLabel(3.4, armed).startsWith("ink(")).toBe(true)
    })

    test("THE case: a chip click that did not land is a mismatch, not a quiet stand-in", () => {
        // The node still holds what it opened on. An authored brush would have
        // painted Ink here anyway; the node-bound one paints Marker and says so.
        const armed = resolveNodeBoundBrush(graphOf(brushNodeOn("marker")), "b", TOOL_STATE, noTex)
        expect(armMismatch(3.4, { nodeId: "b", category: "ink" }, armed)).toBe("b@3.4s: want ink got marker")
        expect(armMismatch(3.4, { nodeId: "b", category: "ink" }, null)).toBe("b@3.4s: no brush node")
    })

    test("brushes: the take starts on a node that fails every stroke's expectation", () => {
        // Liveness for the gate on the real shot: resolved against the shot's
        // OWN opening graph, before any chip is clicked, every stroke's arm is
        // a mismatch. So a take that reports none got there by its clicks.
        const shot = SHOTS["brushes"]
        const added: Array<{ id: string; type: string; params?: unknown }> = []
        shot.setup({ dispatch: (a: { type: string; node?: { id: string; type: string; params?: unknown } }) => {
            if (a.type === "addNode" && a.node) added.push(a.node)
        }, setCaption: () => {} })
        const arms = brushArms(shot).filter(a => a.fromBrushNode)
        expect(arms.length).toBe(4)
        for (const a of arms) {
            const armed = resolveNodeBoundBrush(graphOf(...added), a.fromBrushNode!.nodeId, a.brush, noTex)
            expect(armed?.category).toBe("marker")
            expect(armMismatch(a.at, a.fromBrushNode!, armed) !== null).toBe(true)
        }
    })

    for (const [name, shot] of Object.entries(SHOTS)) {
        const fromNode = brushArms(shot).filter(a => a.fromBrushNode)
        if (fromNode.length === 0) continue
        test(`${name}: every category a stroke expects was clicked before its arm`, () => {
            // A stroke expecting a category nothing clicks can only pass a take
            // if the node already held it, which is the brush standing in for
            // the click the clip claims to show.
            const unclicked: string[] = []
            let prev: string | undefined
            for (const a of fromNode) {
                const want = a.fromBrushNode!
                if (want.category !== prev) {
                    const chip = `brush-cat-${want.category}-${want.nodeId}`
                    const clicked = shot.pointer.some(p => p.kind === "click" && p.at < a.at
                        && p.target.kind === "testId" && p.target.testId === chip)
                    if (!clicked) unclicked.push(`${want.category}@${a.at}`)
                }
                prev = want.category
            }
            expect(unclicked).toEqual([])
        })
    }
})
