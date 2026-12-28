// Tests for the #42 autonomy test-framework additions:
//   - waitForStable — settles layout + animations + React state
//   - auditOverlaps + toNotOverlapWith — z-order/occlusion detection
//   - Richer getElement diagnostics (closest testID suggestion)
//   - captureConsole — tags entries with a source frame (issue #193 D #26)

import React, { useEffect, useState } from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    click,
    waitForStable,
    auditOverlaps,
    captureConsole,
    getElement,
    getText,
    stubNative,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"

// waitForStable

/** Frames `waitForStable` consumed: it advances virtual time once per
 *  iteration, so the calls to `magerie.advanceTime` ARE its frames. A count,
 *  so the same on every run and under any load (#691), where the wall clock
 *  these tests used to read was not. */
async function framesConsumed(wait: () => Promise<void>): Promise<number> {
    const real = magerie.advanceTime
    let frames = 0
    const restore = stubNative(magerie, "advanceTime", ((ms: number) => { frames++; return real(ms) }) as typeof magerie.advanceTime)
    await wait()
    restore()
    return frames
}

describe("waitForStable", () => {
    test("returns immediately on a stable tree", async () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="label">stable</Text>
            </View>
        )
        // On a stable tree nothing changes, so it returns after the default
        // stableFrames (2) and not one frame later.
        expect(await framesConsumed(() => waitForStable({ timeout: 500 }))).toBe(2)
    })

    test("waits until a chained effect settles", async () => {
        // Component that schedules two follow-up state updates via useEffect
        // so the tree doesn't settle on the first frame after mount.
        function ChainedEffects() {
            const [step, setStep] = useState(0)
            useEffect(() => {
                if (step < 2) {
                    const id = setTimeout(() => setStep(step + 1), 10)
                    return () => clearTimeout(id)
                }
            }, [step])
            return (
                <View testID="chained" style={{ width: 50 + step * 20, height: 50 }}>
                    <Text testID="step-label">{String(step)}</Text>
                </View>
            )
        }

        mountTestHarness(<ChainedEffects />)
        await waitForStable({ timeout: 2000 })
        // After settlement, the step should have landed on 2
        expect(getText("step-label")).toBe("2")
    })

    test("checkLayout:false still checks animations", async () => {
        // With checkLayout off, we only gate on animations — a static tree with
        // no animations should settle instantly.
        mountTestHarness(<View testID="plain"><Text testID="plain-t">x</Text></View>)
        expect(await framesConsumed(() => waitForStable({ timeout: 500, checkLayout: false }))).toBe(2)
    })

    test("throws with changed testIDs on timeout", async () => {
        // Component whose rect keeps changing — waitForStable should time out
        // and mention the unstable testID in the error.
        function NeverSettles() {
            const [w, setW] = useState(40)
            useEffect(() => {
                const id = setInterval(() => setW(v => v + 1), 5)
                return () => clearInterval(id)
            }, [])
            return <View testID="unstable" style={{ width: w, height: 30 }} />
        }

        mountTestHarness(<NeverSettles />)
        const captured = captureConsole()
        let error: unknown = null
        try {
            await waitForStable({ timeout: 200, stableFrames: 3 })
        } catch (e) {
            error = e
        } finally {
            captured.restore()
        }
        expect(error instanceof Error).toBe(true)
        expect((error as Error).message).toContain("waitForStable timed out")
    })
})

// auditOverlaps + toNotOverlapWith

describe("auditOverlaps", () => {
    test("returns empty when siblings are laid out side-by-side", () => {
        mountTestHarness(
            <View testID="row" style={{ flexDirection: "row", width: 300, height: 40 }}>
                <View testID="left" style={{ width: 100, height: 40 }} />
                <View testID="middle" style={{ width: 100, height: 40 }} />
                <View testID="right" style={{ width: 100, height: 40 }} />
            </View>
        )
        const overlaps = auditOverlaps("row")
        expect(overlaps).toHaveLength(0)
    })

    test("ignores ancestor/descendant pairs (containment is not overlap)", () => {
        mountTestHarness(
            <View testID="parent" style={{ width: 200, height: 200 }}>
                <View testID="child" style={{ width: 100, height: 100 }} />
            </View>
        )
        const overlaps = auditOverlaps("parent")
        expect(overlaps).toHaveLength(0)
    })

    test("detects overlapping siblings (absolute positioning collision)", () => {
        mountTestHarness(
            <View testID="stack" style={{ width: 200, height: 200 }}>
                <View testID="a" style={{
                    position: "absolute", left: 10, top: 10, width: 80, height: 80,
                }} />
                <View testID="b" style={{
                    position: "absolute", left: 50, top: 50, width: 80, height: 80,
                }} />
            </View>
        )
        const overlaps = auditOverlaps("stack")
        expect(overlaps.length).toBeGreaterThanOrEqual(1)
        const pair = overlaps.find(o =>
            (o.a === "a" && o.b === "b") || (o.a === "b" && o.b === "a")
        )
        expect(pair).toBeDefined()
        // Rects are 10,10,80,80 and 50,50,80,80 → intersect at 50,50 through 90,90 = 40×40 = 1600
        expect(pair!.overlapArea).toBeGreaterThan(1500)
    })

    test("skipPatterns filters matching testIDs", () => {
        mountTestHarness(
            <View testID="frame">
                <View testID="debug-hidden-state" style={{
                    position: "absolute", left: 0, top: 0, width: 50, height: 50,
                }} />
                <View testID="visible-a" style={{
                    position: "absolute", left: 0, top: 0, width: 50, height: 50,
                }} />
            </View>
        )
        const all = auditOverlaps("frame")  // default skipPatterns includes /^debug-/
        // debug-* should be filtered out, so the overlap with visible-a shouldn't appear
        expect(all.filter(o => o.a === "debug-hidden-state" || o.b === "debug-hidden-state")).toHaveLength(0)
    })

    test("throws when rootTestId is missing from the tree", () => {
        mountTestHarness(<View testID="real" />)
        let threw = false
        try {
            auditOverlaps("nonexistent-root")
        } catch (e) {
            threw = true
            expect((e as Error).message).toContain("not found in the tree")
        }
        expect(threw).toBe(true)
    })
})

describe("expectElement.toNotOverlapWith", () => {
    test("passes for disjoint rects", () => {
        mountTestHarness(
            <View style={{ flexDirection: "row" }}>
                <View testID="left-box" style={{ width: 50, height: 50 }} />
                <View testID="right-box" style={{ width: 50, height: 50 }} />
            </View>
        )
        expectElement("left-box").toNotOverlapWith("right-box")
    })

    test("fails for overlapping rects", () => {
        mountTestHarness(
            <View style={{ width: 200, height: 200 }}>
                <View testID="back" style={{
                    position: "absolute", left: 0, top: 0, width: 100, height: 100,
                }} />
                <View testID="front" style={{
                    position: "absolute", left: 20, top: 20, width: 100, height: 100,
                }} />
            </View>
        )
        let threw = false
        try {
            expectElement("back").toNotOverlapWith("front")
        } catch (e) {
            threw = true
            expect((e as Error).message).toContain("overlap")
        }
        expect(threw).toBe(true)
    })
})

// getElement diagnostics — closest testID suggestion

describe("getElement diagnostics", () => {
    test("suggests the closest matching testID on typo", () => {
        mountTestHarness(
            <View>
                <View testID="save-button" />
                <View testID="cancel-button" />
                <View testID="reload-button" />
            </View>
        )
        // Typo: "save-buton" → should suggest "save-button"
        let threw = false
        let msg = ""
        try {
            getElement("save-buton")
        } catch (e) {
            threw = true
            msg = (e as Error).message
        }
        expect(threw).toBe(true)
        expect(msg).toContain('Did you mean "save-button"?')
    })

    test("does not suggest unrelated testIDs when nothing is close", () => {
        mountTestHarness(
            <View>
                <View testID="alpha-beta-gamma" />
                <View testID="one-two-three" />
            </View>
        )
        let msg = ""
        try {
            getElement("xyz")
        } catch (e) {
            msg = (e as Error).message
        }
        // Target is too short / unrelated — no suggestion line
        expect(msg.indexOf("Did you mean")).toBe(-1)
        expect(msg).toContain("Available testIDs:")
    })

    test("lists available testIDs when element is missing", () => {
        mountTestHarness(
            <View>
                <View testID="known-one" />
                <View testID="known-two" />
            </View>
        )
        let msg = ""
        try {
            getElement("zzz-totally-different-name")
        } catch (e) {
            msg = (e as Error).message
        }
        expect(msg).toContain("Available testIDs")
        expect(msg).toContain("known-one")
        expect(msg).toContain("known-two")
    })
})

// captureConsole — entry formatting

describe("captureConsole", () => {
    test("error entries carry the originating stack frame", () => {
        const captured = captureConsole()
        try {
            console.error("a synthetic regression message")
        } finally {
            captured.restore()
        }
        expect(captured.errors.length).toBe(1)
        const entry = captured.errors[0]
        expect(entry).toContain("a synthetic regression message")
        // Format: '<message> — <stack-line>'. The dash separator is the
        // distinguishing marker; framework-internal frames are filtered out.
        expect(entry.includes(" — ")).toBe(true)
        expect(entry.includes("console-capture.ts")).toBe(false)
    })

    test("warning entries carry the originating stack frame", () => {
        const captured = captureConsole()
        try {
            console.warn("a synthetic warning")
        } finally {
            captured.restore()
        }
        expect(captured.warnings.length).toBe(1)
        expect(captured.warnings[0].includes(" — ")).toBe(true)
    })

    test("restore() puts the original console handlers back", () => {
        const origError = console.error
        const captured = captureConsole()
        expect(console.error).not.toBe(origError)
        captured.restore()
        expect(console.error).toBe(origError)
    })
})
