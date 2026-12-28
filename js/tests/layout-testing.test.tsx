// Tests for layout & style testing utilities
// Verifies: expectElement matchers (toBeVisible, toHaveRect, toHaveStyle,
// toBeInsideOf, toBeAlignedWith, toBeRightOf, toBeBelowOf, toHaveNonZeroSize,
// toMeetWCAG) and auditLayout

import React from "react"
import { View, Text, Path } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    expectElement,
    auditLayout,
    elementExists,
} from "./framework"

// Test Components

function BasicLayout() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <View testID="header" style={{
                height: 40,
                backgroundColor: "#2a2a4e",
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 12,
                borderRadius: 6,
            }}>
                <Text testID="title" style={{ color: "#ffffff", fontSize: 16, fontWeight: 700 }}>
                    Title
                </Text>
            </View>
            <View testID="content" style={{ flex: 1, marginTop: 10 }}>
                <View testID="card" style={{
                    width: 200,
                    height: 100,
                    backgroundColor: "#3a3a5e",
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: "#555",
                }}>
                    <Text testID="card-text" style={{ color: "#cccccc", fontSize: 14, padding: 10 }}>
                        Card content
                    </Text>
                </View>
            </View>
        </View>
    )
}

function ContrastIssues() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text testID="good-text" style={{ color: "#ffffff", fontSize: 14 }}>
                High contrast
            </Text>
            <Text testID="bad-text" style={{ color: "#333333", fontSize: 14 }}>
                Low contrast
            </Text>
        </View>
    )
}

function CollapsedElement() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <View testID="visible-box" style={{ width: 100, height: 50, backgroundColor: "#333" }} />
            {/* This View has no content, no height — will collapse */}
            <View testID="collapsed-box" style={{ width: 100 }} />
        </View>
    )
}

function NestedContainment() {
    return (
        <View testID="outer" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <View testID="inner" style={{
                width: 200,
                height: 200,
                backgroundColor: "#2a2a4e",
                padding: 20,
            }}>
                <View testID="child" style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#e94560",
                }} />
            </View>
        </View>
    )
}

function AlignmentTest() {
    return (
        <View testID="root" style={{
            flex: 1,
            backgroundColor: "#1a1a2e",
            padding: 20,
        }}>
            <View testID="row" style={{
                flexDirection: "row",
                alignItems: "center",
                height: 40,
                gap: 10,
            }}>
                <View testID="icon-box" style={{ width: 20, height: 20, backgroundColor: "#e94560" }} />
                <Text testID="label" style={{ color: "#fff", fontSize: 14 }}>
                    Label
                </Text>
            </View>
        </View>
    )
}

function PositionalLayout() {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <View testID="col" style={{ gap: 8 }}>
                <View testID="top-box" style={{ width: 100, height: 40, backgroundColor: "#e94560" }} />
                <View testID="bottom-box" style={{ width: 100, height: 40, backgroundColor: "#3b82f6" }} />
            </View>
            <View testID="row" style={{ flexDirection: "row", gap: 12, marginTop: 10 }}>
                <View testID="left-box" style={{ width: 60, height: 30, backgroundColor: "#e94560" }} />
                <View testID="right-box" style={{ width: 60, height: 30, backgroundColor: "#3b82f6" }} />
            </View>
        </View>
    )
}

// expectElement — toBeVisible

describe("expectElement.toBeVisible", () => {
    beforeEach(() => {
        mountTestHarness(<BasicLayout />)
    })

    test("passes for visible element", () => {
        expectElement("header").toBeVisible()
    })

    test("passes for nested visible element", () => {
        expectElement("card").toBeVisible()
    })

    test("negation: .not.toBeVisible works", () => {
        // header IS visible, so .not should throw
        let threw = false
        try {
            expectElement("header").not.toBeVisible()
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})

// expectElement — toHaveNonZeroSize

describe("expectElement.toHaveNonZeroSize", () => {
    beforeEach(() => {
        mountTestHarness(<CollapsedElement />)
    })

    test("passes for element with explicit size", () => {
        expectElement("visible-box").toHaveNonZeroSize()
    })

    test("fails for collapsed element", () => {
        let threw = false
        try {
            expectElement("collapsed-box").toHaveNonZeroSize()
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })

    test("negation works for collapsed element", () => {
        expectElement("collapsed-box").not.toHaveNonZeroSize()
    })
})

// expectElement — toHaveRect

describe("expectElement.toHaveRect", () => {
    beforeEach(() => {
        mountTestHarness(<BasicLayout />)
    })

    test("exact height match", () => {
        expectElement("header").toHaveRect({ height: 40 })
    })

    test("min/max width constraint", () => {
        expectElement("card").toHaveRect({ width: { min: 100, max: 300 } })
    })

    test("exact width match", () => {
        expectElement("card").toHaveRect({ width: 200, height: 100 })
    })

    test("fails on wrong dimensions", () => {
        let threw = false
        try {
            expectElement("card").toHaveRect({ width: 999 })
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})

// expectElement — toHaveStyle

describe("expectElement.toHaveStyle", () => {
    beforeEach(() => {
        mountTestHarness(<BasicLayout />)
    })

    test("matches background color", () => {
        expectElement("card").toHaveStyle({ backgroundColor: "#3a3a5e" })
    })

    test("matches border properties", () => {
        expectElement("card").toHaveStyle({ borderRadius: 8, borderWidth: 1 })
    })

    test("case-insensitive hex comparison", () => {
        expectElement("card").toHaveStyle({ backgroundColor: "#3A3A5E" })
    })

    test("fails on wrong color", () => {
        let threw = false
        try {
            expectElement("card").toHaveStyle({ backgroundColor: "#ff0000" })
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})

// expectElement — toBeInsideOf

describe("expectElement.toBeInsideOf", () => {
    beforeEach(() => {
        mountTestHarness(<NestedContainment />)
    })

    test("child inside parent", () => {
        expectElement("child").toBeInsideOf("inner")
    })

    test("child inside grandparent", () => {
        expectElement("child").toBeInsideOf("outer")
    })
})

// expectElement — toBeAlignedWith

describe("expectElement.toBeAlignedWith", () => {
    beforeEach(() => {
        mountTestHarness(<AlignmentTest />)
    })

    test("icon and label vertically centered", () => {
        expectElement("icon-box").toBeAlignedWith("label", "centerY")
    })
})

// expectElement — toBeRightOf / toBeBelowOf

describe("expectElement.toBeRightOf", () => {
    beforeEach(() => {
        mountTestHarness(<PositionalLayout />)
    })

    test("right box is right of left box", () => {
        expectElement("right-box").toBeRightOf("left-box")
    })

    test("right box has expected gap from left box", () => {
        expectElement("right-box").toBeRightOf("left-box", 12)
    })

    test("left box is NOT right of right box", () => {
        expectElement("left-box").not.toBeRightOf("right-box")
    })
})

describe("expectElement.toBeBelowOf", () => {
    beforeEach(() => {
        mountTestHarness(<PositionalLayout />)
    })

    test("bottom box is below top box", () => {
        expectElement("bottom-box").toBeBelowOf("top-box")
    })

    test("bottom box has expected gap from top box", () => {
        expectElement("bottom-box").toBeBelowOf("top-box", 8)
    })

    test("top box is NOT below bottom box", () => {
        expectElement("top-box").not.toBeBelowOf("bottom-box")
    })
})

// expectElement — toMeetWCAG

describe("expectElement.toMeetWCAG", () => {
    beforeEach(() => {
        mountTestHarness(<ContrastIssues />)
    })

    test("white on dark passes AA", () => {
        expectElement("good-text").toMeetWCAG("AA")
    })

    test("dark on dark fails AA", () => {
        let threw = false
        try {
            expectElement("bad-text").toMeetWCAG("AA")
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })

    test("negation: .not.toMeetWCAG for low contrast", () => {
        expectElement("bad-text").not.toMeetWCAG("AA")
    })
})

// expectElement — nonexistent element throws

describe("expectElement error handling", () => {
    beforeEach(() => {
        mountTestHarness(<BasicLayout />)
    })

    test("throws on nonexistent element", () => {
        let threw = false
        try {
            expectElement("nonexistent")
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })

    test("throws on nonexistent even with .not", () => {
        // This is intentional: .not still requires the element to exist.
        // Use elementExists() for conditional rendering checks.
        let threw = false
        try {
            expectElement("nonexistent").not.toBeVisible()
        } catch {
            threw = true
        }
        expect(threw).toBe(true)
    })
})

// auditLayout

describe("auditLayout", () => {
    test("clean layout returns no errors", () => {
        mountTestHarness(<BasicLayout />)
        const issues = auditLayout("root")
        const errors = issues.filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("detects collapsed element", () => {
        mountTestHarness(<CollapsedElement />)
        const issues = auditLayout("root")
        const collapsed = issues.filter(i => i.category === "collapsed")
        expect(collapsed.length).toBeGreaterThan(0)
        expect(collapsed.some(i => i.testId === "collapsed-box")).toBe(true)
    })

    test("detects contrast issues", () => {
        mountTestHarness(<ContrastIssues />)
        const issues = auditLayout("root")
        const contrast = issues.filter(i => i.category === "contrast")
        expect(contrast.some(i => i.testId === "bad-text")).toBe(true)
    })

    test("respects skipPatterns for debug elements", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                <Text testID="debug-state" style={{ color: "#fff", position: "absolute", left: -9999 }}>
                    debug info
                </Text>
            </View>
        )
        const issues = auditLayout("root")
        const debugIssues = issues.filter(i => i.testId === "debug-state")
        expect(debugIssues).toHaveLength(0)
    })

    test("can disable specific checks", () => {
        mountTestHarness(<ContrastIssues />)
        const issues = auditLayout("root", { checkContrast: false })
        const contrast = issues.filter(i => i.category === "contrast")
        expect(contrast).toHaveLength(0)
    })

    test("can scope audit to subtree", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
                <View testID="panel-a" style={{ width: 200, height: 100 }}>
                    <View testID="collapsed-a" style={{ width: 100 }} />
                </View>
                <View testID="panel-b" style={{ width: 200, height: 100 }}>
                    <View testID="collapsed-b" style={{ width: 100 }} />
                </View>
            </View>
        )
        const collapsed = (scope: string) => auditLayout(scope).filter(i => i.category === "collapsed").map(i => i.testId)
        expect(collapsed("root")).toContain("collapsed-b")
        expect(collapsed("panel-a")).toContain("collapsed-a")
        expect(collapsed("panel-a")).not.toContain("collapsed-b")
    })

    test("throws on nonexistent root testId", () => {
        mountTestHarness(<BasicLayout />)
        let threw = false
        try {
            auditLayout("nonexistent-panel")
        } catch (e) {
            threw = true
            expect((e as Error).message).toContain("nonexistent-panel")
        }
        expect(threw).toBe(true)
    })

    test("does not flag Path elements as collapsed", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                <Path
                    testID="my-path"
                    d="M 0 0 L 100 100"
                    style={{ stroke: "#fff", strokeWidth: 2 }}
                />
            </View>
        )
        const issues = auditLayout("root")
        const pathCollapsed = issues.filter(i => i.testId === "my-path" && i.category === "collapsed")
        expect(pathCollapsed).toHaveLength(0)
    })
})
