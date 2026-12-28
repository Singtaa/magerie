// auditLayout's reach checks (#922 M19): a control cut off by an ancestor
// that hides overflow and does not scroll ("clipped"), content a scroller can
// never bring into view ("unreachable"), and a check that throws reported as
// "audit-error" instead of being swallowed. Plus forEachWindowSize, the sweep
// that runs an audit at several window sizes.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, auditLayout, forEachWindowSize, getRect, stubNative } from "./framework"
import type { LayoutIssue } from "./framework"

const ofCategory = (issues: LayoutIssue[], category: string) => issues.filter(i => i.category === category)

/** A 200x100 frame that hides overflow, a child at `top` inside it. */
function Clipper({ top, scrolls, contentHeight }: { top: number; scrolls?: boolean; contentHeight?: number }) {
    return (
        <View testID="m19-root" style={{ width: 400, height: 400, padding: 20 }}>
            <View
                testID="m19-frame"
                style={{ width: 200, height: 100, overflow: "hidden", backgroundColor: "#202020" }}
                scrollEnabled={scrolls}
                contentSize={scrolls ? { width: 200, height: contentHeight ?? 100 } : undefined}
            >
                <View testID="m19-control" style={{ position: "absolute", left: 10, top, width: 80, height: 40, backgroundColor: "#4080ff" }} />
            </View>
        </View>
    )
}

describe("auditLayout reach checks (#922 M19)", () => {
    test("a control half cut off by a frame that does not scroll is clipped", () => {
        mountTestHarness(<Clipper top={80} />)
        flushAll()
        // Liveness: the control really does hang past the frame's bottom edge.
        const frame = getRect("m19-frame")
        const control = getRect("m19-control")
        expect(control.y + control.height).toBeGreaterThan(frame.y + frame.height + 10)

        const clipped = ofCategory(auditLayout("m19-root", { checkClipped: true }), "clipped")
        expect(clipped.map(i => `${i.severity} ${i.testId}`)).toEqual(["error m19-control"])
        expect(clipped[0].message).toContain("m19-frame")
    })

    test("the same control fully inside the frame is not", () => {
        mountTestHarness(<Clipper top={20} />)
        flushAll()
        expect(ofCategory(auditLayout("m19-root", { checkClipped: true }), "clipped")).toHaveLength(0)
    })

    test("the reach checks are opt-in", () => {
        mountTestHarness(<Clipper top={80} />)
        flushAll()
        const issues = auditLayout("m19-root")
        expect(ofCategory(issues, "clipped").length + ofCategory(issues, "unreachable").length).toBe(0)
    })

    test("below a scroller's viewport but inside its content: reachable, so neither", () => {
        mountTestHarness(<Clipper top={150} scrolls contentHeight={300} />)
        flushAll()
        const issues = auditLayout("m19-root", { checkClipped: true })
        expect(ofCategory(issues, "clipped")).toHaveLength(0)
        expect(ofCategory(issues, "unreachable")).toHaveLength(0)
    })

    test("past a scroller's content size: unreachable", () => {
        // Content 120 tall: the control at 150-190 can never scroll into view.
        mountTestHarness(<Clipper top={150} scrolls contentHeight={120} />)
        flushAll()
        const issues = auditLayout("m19-root", { checkClipped: true })
        const unreachable = ofCategory(issues, "unreachable")
        expect(unreachable.map(i => `${i.severity} ${i.testId}`)).toEqual(["error m19-control"])
        expect(unreachable[0].message).toContain("m19-frame")
        expect(ofCategory(issues, "clipped")).toHaveLength(0)
    })

    test("scrolled to the end, content still reachable is not reported", () => {
        mountTestHarness(<Clipper top={150} scrolls contentHeight={300} />)
        flushAll()
        magerie.findElementByTestId("m19-frame")!.setScrollOffset(0, 200)
        flushAll()
        expect(ofCategory(auditLayout("m19-root", { checkClipped: true }), "unreachable")).toHaveLength(0)
    })

    test("a check that throws is reported as audit-error, not swallowed", () => {
        mountTestHarness(
            <View testID="m19-root" style={{ width: 120, padding: 8 }}>
                <Text testID="m19-wrapped">A long label that has to wrap onto a second line here</Text>
            </View>
        )
        flushAll()
        // The cap-trim check measures the wrapped Text; make the engine throw.
        const restore = stubNative(magerie, "measureText", (() => { throw new Error("text engine down") }) as typeof magerie.measureText)
        let issues: LayoutIssue[]
        try {
            issues = auditLayout("m19-root")
        } finally {
            restore()
        }
        const errors = ofCategory(issues, "audit-error")
        expect(errors.length).toBeGreaterThan(0)
        expect(errors[0].severity).toBe("error")
        expect(errors[0].testId).toBe("m19-wrapped")
        expect(errors[0].message).toContain("text engine down")
    })
})

/** The window's size, as its root element lays out. */
function windowSize(): string {
    magerie.flushLayout()
    const root = magerie.snapshotElementTree()!
    return `${Math.round(root.rect.w)}x${Math.round(root.rect.h)}`
}

describe("forEachWindowSize (#922 M19)", () => {
    test("runs the body at each size, then puts the window back", () => {
        mountTestHarness(<View testID="m19-fill" style={{ flex: 1 }} />)
        flushAll()
        const before = windowSize()
        const seen: string[] = []
        forEachWindowSize([[1024, 640], [1100, 700]], (w, h) => {
            seen.push(`${w}x${h}: ${windowSize()}`)
        })
        expect(seen).toEqual(["1024x640: 1024x640", "1100x700: 1100x700"])
        expect(windowSize()).toBe(before)
    })

    test("puts the window back when the body throws", () => {
        mountTestHarness(<View testID="m19-fill" style={{ flex: 1 }} />)
        flushAll()
        const before = windowSize()
        let threw = false
        try {
            forEachWindowSize([[1024, 640]], () => { throw new Error("audit failed at this size") })
        } catch (e) {
            threw = e instanceof Error && e.message.includes("1024x640") && e.message.includes("audit failed at this size")
        }
        expect(threw).toBe(true)
        expect(windowSize()).toBe(before)
    })
})
