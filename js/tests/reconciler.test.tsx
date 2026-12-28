// Reconciler Tests
// Tests prop application, enum resolution, style mapping, and transition parsing

import React, { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    flushAll,
    click,
    advanceFrames,
    getText,
    getTextElement,
} from "./framework"

import {
    resolveFlexDirection,
    resolveJustifyContent,
    resolveAlignItems,
    resolveOverflow,
    resolvePosition,
    resolveStrokeCap,
    resolveStrokeJoin,
    resolveFillRule,
    resolveFontWeight,
    resolveResizeMode,
    parseAngle,
    parseTransformOrigin,
} from "../src/reconciler/enumResolvers"

import {
    parseTransition,
    parseTransitionString,
    ANIMATABLE_STYLE_PROPS,
} from "../src/reconciler/transitions"

// Enum Resolvers

describe("Reconciler - resolveFlexDirection", () => {
    test("resolves known flex directions", () => {
        expect(resolveFlexDirection("row")).toBe(magerie.FlexDirection.Row)
        expect(resolveFlexDirection("column")).toBe(magerie.FlexDirection.Column)
        expect(resolveFlexDirection("row-reverse")).toBe(magerie.FlexDirection.RowReverse)
        expect(resolveFlexDirection("column-reverse")).toBe(magerie.FlexDirection.ColumnReverse)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveFlexDirection(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveJustifyContent", () => {
    test("resolves all justify content values", () => {
        expect(resolveJustifyContent("flex-start")).toBe(magerie.Justify.FlexStart)
        expect(resolveJustifyContent("flex-end")).toBe(magerie.Justify.FlexEnd)
        expect(resolveJustifyContent("center")).toBe(magerie.Justify.Center)
        expect(resolveJustifyContent("space-between")).toBe(magerie.Justify.SpaceBetween)
        expect(resolveJustifyContent("space-around")).toBe(magerie.Justify.SpaceAround)
        expect(resolveJustifyContent("space-evenly")).toBe(magerie.Justify.SpaceEvenly)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveJustifyContent(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveAlignItems", () => {
    test("resolves all align items values", () => {
        expect(resolveAlignItems("flex-start")).toBe(magerie.Align.FlexStart)
        expect(resolveAlignItems("flex-end")).toBe(magerie.Align.FlexEnd)
        expect(resolveAlignItems("center")).toBe(magerie.Align.Center)
        expect(resolveAlignItems("stretch")).toBe(magerie.Align.Stretch)
        expect(resolveAlignItems("baseline")).toBe(magerie.Align.Baseline)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveAlignItems(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveOverflow", () => {
    test("resolves overflow values", () => {
        expect(resolveOverflow("visible")).toBe(magerie.Overflow.Visible)
        expect(resolveOverflow("hidden")).toBe(magerie.Overflow.Hidden)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveOverflow(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolvePosition", () => {
    test("resolves position values", () => {
        expect(resolvePosition("relative")).toBe(magerie.Position.Relative)
        expect(resolvePosition("absolute")).toBe(magerie.Position.Absolute)
        expect(resolvePosition("fixed")).toBe(magerie.Position.Fixed)
    })

    test("returns undefined for undefined input", () => {
        expect(resolvePosition(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveStrokeCap", () => {
    test("resolves stroke cap values", () => {
        expect(resolveStrokeCap("butt")).toBe(magerie.StrokeCap.Butt)
        expect(resolveStrokeCap("round")).toBe(magerie.StrokeCap.Round)
        expect(resolveStrokeCap("square")).toBe(magerie.StrokeCap.Square)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveStrokeCap(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveStrokeJoin", () => {
    test("resolves stroke join values", () => {
        expect(resolveStrokeJoin("miter")).toBe(magerie.StrokeJoin.Miter)
        expect(resolveStrokeJoin("round")).toBe(magerie.StrokeJoin.Round)
        expect(resolveStrokeJoin("bevel")).toBe(magerie.StrokeJoin.Bevel)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveStrokeJoin(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveFillRule", () => {
    test("resolves fill rule values", () => {
        expect(resolveFillRule("nonzero")).toBe(magerie.FillRule.NonZero)
        expect(resolveFillRule("evenodd")).toBe(magerie.FillRule.EvenOdd)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveFillRule(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveFontWeight", () => {
    test("resolves string font weights", () => {
        expect(resolveFontWeight("thin")).toBe(magerie.FontWeight.Thin)
        expect(resolveFontWeight("normal")).toBe(magerie.FontWeight.Regular)
        expect(resolveFontWeight("bold")).toBe(magerie.FontWeight.Bold)
        expect(resolveFontWeight("black")).toBe(magerie.FontWeight.Black)
    })

    test("resolves numeric font weights", () => {
        expect(resolveFontWeight(100)).toBe(magerie.FontWeight.Thin)
        expect(resolveFontWeight(400)).toBe(magerie.FontWeight.Regular)
        expect(resolveFontWeight(700)).toBe(magerie.FontWeight.Bold)
        expect(resolveFontWeight(900)).toBe(magerie.FontWeight.Black)
    })

    test("returns Regular for unknown numeric weight", () => {
        expect(resolveFontWeight(150 as 100)).toBe(magerie.FontWeight.Regular)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveFontWeight(undefined)).toBe(undefined)
    })
})

describe("Reconciler - resolveResizeMode", () => {
    test("resolves resize mode values", () => {
        expect(resolveResizeMode("cover")).toBe(magerie.ImageResizeMode.Cover)
        expect(resolveResizeMode("contain")).toBe(magerie.ImageResizeMode.Contain)
        expect(resolveResizeMode("stretch")).toBe(magerie.ImageResizeMode.Stretch)
        expect(resolveResizeMode("center")).toBe(magerie.ImageResizeMode.Center)
    })

    test("returns undefined for undefined input", () => {
        expect(resolveResizeMode(undefined)).toBe(undefined)
    })
})

// Angle and Transform Origin Parsing

describe("Reconciler - parseAngle", () => {
    test("parses degrees", () => {
        const result = parseAngle("180deg")
        expect(Math.abs(result - Math.PI)).toBeLessThan(0.001)
    })

    test("parses radians", () => {
        const result = parseAngle("3.14rad")
        expect(Math.abs(result - 3.14)).toBeLessThan(0.001)
    })

    test("defaults to degrees for bare number", () => {
        const result = parseAngle("90")
        expect(Math.abs(result - Math.PI / 2)).toBeLessThan(0.001)
    })
})

describe("Reconciler - parseTransformOrigin", () => {
    test("returns center for undefined", () => {
        const result = parseTransformOrigin(undefined)
        expect(result[0]).toBe(0.5)
        expect(result[1]).toBe(0.5)
    })

    test("accepts array format", () => {
        const result = parseTransformOrigin([0.3, 0.7])
        expect(result[0]).toBe(0.3)
        expect(result[1]).toBe(0.7)
    })

    test("parses percentage strings", () => {
        const result = parseTransformOrigin("25% 75%")
        expect(result[0]).toBe(0.25)
        expect(result[1]).toBe(0.75)
    })

    test("parses named positions", () => {
        const result = parseTransformOrigin("left top")
        expect(result[0]).toBe(0)
        expect(result[1]).toBe(0)
    })

    test("parses center keyword", () => {
        const result = parseTransformOrigin("center center")
        expect(result[0]).toBe(0.5)
        expect(result[1]).toBe(0.5)
    })

    test("parses right bottom", () => {
        const result = parseTransformOrigin("right bottom")
        expect(result[0]).toBe(1)
        expect(result[1]).toBe(1)
    })
})

// Transition Parsing

describe("Reconciler - parseTransitionString", () => {
    test("parses property with duration and easing", () => {
        const result = parseTransitionString("opacity 200ms ease-out")
        const config = result.get("opacity")

        expect(config).toBeDefined()
        expect(config!.duration).toBe(200)
        expect(config!.easing).toBe("easeOut")
        expect(config!.type).toBe("timing")
    })

    test("parses seconds as duration", () => {
        const result = parseTransitionString("opacity 0.5s")
        const config = result.get("opacity")

        expect(config).toBeDefined()
        expect(config!.duration).toBe(500)
    })

    test("parses all keyword to apply to all animatable props", () => {
        const result = parseTransitionString("all 300ms linear")

        for (const prop of ANIMATABLE_STYLE_PROPS) {
            expect(result.has(prop)).toBe(true)
        }
        expect(result.has("transform")).toBe(true)
    })

    test("parses multiple transitions separated by comma", () => {
        const result = parseTransitionString("opacity 200ms ease-out, backgroundColor 300ms linear")

        expect(result.has("opacity")).toBe(true)
        expect(result.has("backgroundColor")).toBe(true)
        expect(result.get("opacity")!.duration).toBe(200)
        expect(result.get("backgroundColor")!.duration).toBe(300)
    })

    test("parses property with non-default duration", () => {
        // The parser uses a heuristic: first ms token is duration, second is delay.
        // But the comparison `duration === 200` (default) means if the first token
        // is 200ms, the second token replaces it rather than being treated as delay.
        const result = parseTransitionString("opacity 400ms ease-out")
        const config = result.get("opacity")

        expect(config!.duration).toBe(400)
        expect(config!.delay).toBe(0)
    })

    test("parses single duration with default easing", () => {
        const result = parseTransitionString("opacity 150ms")
        const config = result.get("opacity")

        expect(config!.duration).toBe(150)
        expect(config!.easing).toBe("easeOut")
    })
})

describe("Reconciler - parseTransition", () => {
    test("returns empty map for undefined", () => {
        const result = parseTransition(undefined)
        expect(result.size).toBe(0)
    })

    test("parses spring shorthand", () => {
        const result = parseTransition("spring")

        for (const prop of ANIMATABLE_STYLE_PROPS) {
            const config = result.get(prop)
            expect(config).toBeDefined()
            expect(config!.type).toBe("spring")
            expect(config!.stiffness).toBe(180)
            expect(config!.damping).toBe(12)
        }
    })

    test("parses number as duration for all properties", () => {
        const result = parseTransition(300)

        for (const prop of ANIMATABLE_STYLE_PROPS) {
            const config = result.get(prop)
            expect(config).toBeDefined()
            expect(config!.duration).toBe(300)
            expect(config!.easing).toBe("easeOut")
            expect(config!.type).toBe("timing")
        }
    })

    test("parses object with per-property config", () => {
        const result = parseTransition({
            opacity: 200,
            transform: "spring",
            backgroundColor: { duration: 400, easing: "linear" },
        })

        expect(result.get("opacity")!.duration).toBe(200)
        expect(result.get("opacity")!.type).toBe("timing")

        expect(result.get("transform")!.type).toBe("spring")

        expect(result.get("backgroundColor")!.duration).toBe(400)
        expect(result.get("backgroundColor")!.easing).toBe("linear")
    })
})

describe("Reconciler - ANIMATABLE constants", () => {
    test("ANIMATABLE_STYLE_PROPS contains expected props", () => {
        expect(ANIMATABLE_STYLE_PROPS.has("opacity")).toBe(true)
        expect(ANIMATABLE_STYLE_PROPS.has("backgroundColor")).toBe(true)
        expect(ANIMATABLE_STYLE_PROPS.has("borderColor")).toBe(true)
        expect(ANIMATABLE_STYLE_PROPS.has("borderRadius")).toBe(true)
        expect(ANIMATABLE_STYLE_PROPS.has("borderWidth")).toBe(true)
    })
})

// Style Application via Reconciler (integration tests)

describe("Reconciler - View style props", () => {
    beforeEach(() => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                <View
                    testID="styled-box"
                    style={{
                        width: 100,
                        height: 50,
                        backgroundColor: "#ff0000",
                        borderRadius: 8,
                        opacity: 0.75,
                        padding: 10,
                    }}
                />
                <View
                    testID="flex-row"
                    style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                    }}
                >
                    <View testID="child-1" style={{ width: 30, height: 30, backgroundColor: "#00ff00" }} />
                    <View testID="child-2" style={{ width: 30, height: 30, backgroundColor: "#0000ff" }} />
                </View>
            </View>
        )
    })

    test("applies width and height", () => {
        const rect = getElement("styled-box").getScreenRect()
        expect(rect.width).toBe(100)
        expect(rect.height).toBe(50)
    })

    test("applies opacity", () => {
        const style = getElement("styled-box").getStyle("opacity")
        expect(style).toBe(0.75)
    })

    test("flex-row container lays out children horizontally", () => {
        const child1Rect = getElement("child-1").getScreenRect()
        const child2Rect = getElement("child-2").getScreenRect()

        // In a row layout, child-2 should be to the right of child-1
        expect(child2Rect.x).toBeGreaterThan(child1Rect.x)
    })

})

describe("Reconciler - Text style props", () => {
    beforeEach(() => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                <Text testID="styled-text" style={{ color: "#ffffff", fontSize: 16 }}>
                    Hello World
                </Text>
            </View>
        )
    })

    test("renders text content", () => {
        const el = getTextElement("styled-text")
        expect(el.getText()).toBe("Hello World")
    })
})

describe("Reconciler - Prop updates", () => {
    function ToggleComponent() {
        const [active, setActive] = useState(false)

        return (
            <View testID="root" style={{ flex: 1 }}>
                <Pressable
                    testID="toggle-target"
                    style={{
                        width: active ? 200 : 100,
                        height: 50,
                        backgroundColor: active ? "#00ff00" : "#ff0000",
                        opacity: active ? 1 : 0.5,
                    }}
                    onPress={() => setActive(!active)}
                >
                    <Text style={{ color: "#fff" }}>Toggle</Text>
                </Pressable>
                <Text testID="state-display" style={{ color: "#fff" }}>
                    {active ? "active" : "inactive"}
                </Text>
            </View>
        )
    }

    beforeEach(() => {
        mountTestHarness(<ToggleComponent />)
    })

    test("initial state renders correctly", () => {
        const rect = getElement("toggle-target").getScreenRect()
        expect(rect.width).toBe(100)
        expect(getText("state-display")).toBe("inactive")
    })

    test("style updates when state changes", () => {
        click("toggle-target")

        const rect = getElement("toggle-target").getScreenRect()
        expect(rect.width).toBe(200)
        expect(getText("state-display")).toBe("active")
    })

    test("opacity updates on state change", () => {
        // Before click: opacity 0.5
        const opacityBefore = getElement("toggle-target").getStyle("opacity")
        expect(opacityBefore).toBe(0.5)

        click("toggle-target")

        const opacityAfter = getElement("toggle-target").getStyle("opacity")
        expect(opacityAfter).toBe(1)
    })
})

describe("Reconciler - testID prop", () => {
    beforeEach(() => {
        mountTestHarness(
            <View testID="parent" style={{ flex: 1 }}>
                <View testID="child-a" style={{ width: 10, height: 10 }} />
                <Text testID="child-b" style={{ color: "#fff" }}>B</Text>
            </View>
        )
    })

    test("testID is set on View elements", () => {
        expect(getElement("parent")).toBeDefined()
        expect(getElement("child-a")).toBeDefined()
    })

    test("testID is set on Text elements", () => {
        expect(getElement("child-b")).toBeDefined()
    })

    test("testId (lowercase d) on raw intrinsic JSX emits a runtime warning", () => {
        // Direct intrinsic JSX (`<magerie-box>`) bypasses the typed `<View>`
        // wrapper that would otherwise drop the typo at the destructure step.
        // This is the path a dynamic prop spread can hit — the warning is the
        // last line of defense.
        const warnings: string[] = []
        const origWarn = console.warn
        console.warn = (...args: unknown[]) => {
            warnings.push(args.map(String).join(" "))
        }
        try {
            mountTestHarness(
                React.createElement("magerie-box", { testId: "typo", style: { flex: 1 } } as never)
            )
            expect(warnings.some(w => w.includes("testId") && w.includes("testID"))).toBe(true)
        } finally {
            console.warn = origWarn
        }
    })
})

describe("Reconciler - Event handlers", () => {
    function ClickCounter() {
        const [count, setCount] = useState(0)
        return (
            <View testID="root" style={{ flex: 1 }}>
                <Pressable
                    testID="click-target"
                    onPress={() => setCount(c => c + 1)}
                    style={{ width: 100, height: 50, backgroundColor: "#333" }}
                >
                    <Text style={{ color: "#fff" }}>Click me</Text>
                </Pressable>
                <Text testID="click-count" style={{ color: "#fff" }}>{count.toString()}</Text>
            </View>
        )
    }

    beforeEach(() => {
        mountTestHarness(<ClickCounter />)
    })

    test("onPress handler fires on click", () => {
        expect(getText("click-count")).toBe("0")

        click("click-target")
        expect(getText("click-count")).toBe("1")
    })

    test("multiple clicks accumulate", () => {
        click("click-target")
        click("click-target")
        click("click-target")

        expect(getText("click-count")).toBe("3")
    })
})

describe("Reconciler - Child management", () => {
    function DynamicChildren() {
        const [count, setCount] = useState(1)
        return (
            <View testID="root" style={{ flex: 1 }}>
                <Pressable
                    testID="add-btn"
                    onPress={() => setCount(c => c + 1)}
                    style={{ width: 50, height: 30, backgroundColor: "#333" }}
                >
                    <Text style={{ color: "#fff" }}>+</Text>
                </Pressable>
                <Pressable
                    testID="remove-btn"
                    onPress={() => setCount(c => Math.max(0, c - 1))}
                    style={{ width: 50, height: 30, backgroundColor: "#333" }}
                >
                    <Text style={{ color: "#fff" }}>-</Text>
                </Pressable>
                <View testID="container" style={{ flexDirection: "column" }}>
                    {Array.from({ length: count }, (_, i) => (
                        <View key={i} testID={`item-${i}`} style={{ width: 20, height: 20, backgroundColor: "#666" }} />
                    ))}
                </View>
                <Text testID="child-count" style={{ color: "#fff" }}>{count.toString()}</Text>
            </View>
        )
    }

    beforeEach(() => {
        mountTestHarness(<DynamicChildren />)
    })

    test("renders initial children", () => {
        expect(getElement("item-0")).toBeDefined()
        expect(getText("child-count")).toBe("1")
    })

    test("adds children on state change", () => {
        click("add-btn")

        expect(getElement("item-0")).toBeDefined()
        expect(getElement("item-1")).toBeDefined()
        expect(getText("child-count")).toBe("2")
    })

    test("removes children on state change", () => {
        click("add-btn")
        click("add-btn")
        expect(getText("child-count")).toBe("3")

        click("remove-btn")
        expect(getText("child-count")).toBe("2")
    })
})

describe("Reconciler - Absolute positioning", () => {
    beforeEach(() => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, width: 500, height: 500 }}>
                <View
                    testID="abs-box"
                    style={{
                        position: "absolute",
                        left: 50,
                        top: 100,
                        width: 60,
                        height: 40,
                        backgroundColor: "#ff0000",
                    }}
                />
            </View>
        )
    })

    test("absolute positioning places element at specified coordinates", () => {
        const rect = getElement("abs-box").getScreenRect()
        expect(rect.x).toBe(50)
        expect(rect.y).toBe(100)
        expect(rect.width).toBe(60)
        expect(rect.height).toBe(40)
    })
})

// Regression for #63: when a keyed parent changes, React may unmount
// the old subtree and mount the new one in either order. If the bindings'
// testID registry erases by key alone (no pointer compare), a mount-before-
// unmount order leaves the map pointing at a dead element, and the live one
// becomes unreachable via its testID.
describe("Reconciler - testID survives keyed parent re-mount (#63)", () => {
    function KeyedRemount() {
        const [group, setGroup] = useState<"a" | "b">("a")
        return (
            <View testID="root" style={{ flex: 1 }}>
                <Pressable
                    testID="toggle-btn"
                    onPress={() => setGroup(g => (g === "a" ? "b" : "a"))}
                    style={{ width: 50, height: 30, backgroundColor: "#333" }}
                >
                    <Text>toggle</Text>
                </Pressable>
                <View key={group} testID={`parent-${group}`}>
                    <Text testID="inner-child" style={{ color: "#fff" }}>{group}</Text>
                </View>
            </View>
        )
    }

    test("testID resolves to the live element after key change", () => {
        mountTestHarness(<KeyedRemount />)
        expect(getText("inner-child")).toBe("a")
        expect(getElement("parent-a")).toBeDefined()

        click("toggle-btn")

        // After the re-mount, the inner testID must still resolve — and to
        // the new element, not a stale pointer from the unmounted subtree.
        expect(getText("inner-child")).toBe("b")
        expect(getElement("parent-b")).toBeDefined()
    })

    test("setTestId on an element releases the prior registration", () => {
        function RenamedTestId() {
            const [name, setName] = useState("before")
            return (
                <View testID="root" style={{ flex: 1 }}>
                    <Pressable
                        testID="rename-btn"
                        onPress={() => setName(n => (n === "before" ? "after" : "before"))}
                        style={{ width: 50, height: 30, backgroundColor: "#333" }}
                    >
                        <Text>rename</Text>
                    </Pressable>
                    <Text testID={name} style={{ color: "#fff" }}>{name}</Text>
                </View>
            )
        }
        mountTestHarness(<RenamedTestId />)
        expect(getText("before")).toBe("before")

        click("rename-btn")

        expect(getText("after")).toBe("after")
        // The old testID is released — finding it should fall through to
        // elementExists=false rather than returning a dead pointer.
        expect(() => getElement("before")).toThrow()
    })
})
