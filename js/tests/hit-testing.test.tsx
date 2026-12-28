import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, getElement, getRect, flushAll } from "./framework"
import { View, Text } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { Path } from "../src/components"

// hitSlop Tests

describe("hitSlop", () => {
    test("element with hitSlop expands hit area", () => {
        let clickCount = 0

        function App() {
            return (
                <View style={{ flex: 1, padding: 50 }}>
                    <View
                        testID="small-button"
                        style={{
                            width: 20,
                            height: 20,
                            backgroundColor: "#e94560",
                            hitSlop: 10,
                        }}
                        onPointerDown={() => { clickCount++ }}
                    />
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const elem = getElement("small-button")
        const rect = elem.getScreenRect()

        // Click outside the visual bounds but within hitSlop
        // Element is 20x20, hitSlop is 10, so clickable area is 40x40
        clickCount = 0

        // Click 5 pixels to the left of the visual element
        const leftOfElement = rect.x - 5
        magerie.injectClick(leftOfElement, rect.y + rect.height / 2)
        expect(clickCount).toBe(1)

        // Click 5 pixels above the visual element
        const aboveElement = rect.y - 5
        magerie.injectClick(rect.x + rect.width / 2, aboveElement)
        expect(clickCount).toBe(2)

        // Click way outside (beyond hitSlop) - should not trigger
        magerie.injectClick(rect.x - 20, rect.y)
        expect(clickCount).toBe(2)
    })

    test("hitSlop works for hover events", () => {
        let hoverCount = 0
        let leaveCount = 0

        function App() {
            return (
                <View style={{ flex: 1, padding: 50 }}>
                    <View
                        testID="hover-target"
                        style={{
                            width: 20,
                            height: 20,
                            backgroundColor: "#e94560",
                            hitSlop: 15,
                        }}
                        onPointerEnter={() => { hoverCount++ }}
                        onPointerLeave={() => { leaveCount++ }}
                    />
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const elem = getElement("hover-target")
        const rect = elem.getScreenRect()

        // Hover outside visual bounds but within hitSlop
        hoverCount = 0
        leaveCount = 0

        const result = magerie.injectHoverOnElement("hover-target")
        expect(result).toBe(true)
        expect(hoverCount).toBe(1)
    })

    test("hitSlop value of 0 uses exact bounds", () => {
        let clickCount = 0

        function App() {
            return (
                <View style={{ flex: 1, padding: 50 }}>
                    <View
                        testID="exact-button"
                        style={{
                            width: 20,
                            height: 20,
                            backgroundColor: "#e94560",
                            hitSlop: 0,
                        }}
                        onPointerDown={() => { clickCount++ }}
                    />
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const elem = getElement("exact-button")
        const rect = elem.getScreenRect()

        clickCount = 0

        // Click just outside the element - should not trigger
        magerie.injectClick(rect.x - 1, rect.y + rect.height / 2)
        expect(clickCount).toBe(0)

        // Click inside the element - should trigger
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        expect(clickCount).toBe(1)
    })
})

// overflow: visible Tests

describe("overflow: visible hit testing", () => {
    test("children outside parent bounds are hittable when overflow is visible", () => {
        let childClicked = false

        function App() {
            return (
                <View style={{ flex: 1, padding: 100 }}>
                    <View
                        testID="parent"
                        style={{
                            width: 50,
                            height: 50,
                            backgroundColor: "#2a2a3e",
                            overflow: "visible",
                        }}
                    >
                        <View
                            testID="overflow-child"
                            style={{
                                position: "absolute",
                                left: 60,  // Child is positioned outside parent bounds
                                top: 0,
                                width: 30,
                                height: 30,
                                backgroundColor: "#e94560",
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const child = getElement("overflow-child")
        const childRect = child.getScreenRect()

        childClicked = false

        // Click on the child that's outside the parent's bounds
        magerie.injectClick(childRect.x + childRect.width / 2, childRect.y + childRect.height / 2)

        expect(childClicked).toBe(true)
    })

    test("children outside parent bounds are NOT hittable when overflow is hidden", () => {
        let childClicked = false

        function App() {
            return (
                <View style={{ flex: 1, padding: 100 }}>
                    <View
                        testID="parent-hidden"
                        style={{
                            width: 50,
                            height: 50,
                            backgroundColor: "#2a2a3e",
                            overflow: "hidden",
                        }}
                    >
                        <View
                            testID="clipped-child"
                            style={{
                                position: "absolute",
                                left: 60,  // Child is positioned outside parent bounds
                                top: 0,
                                width: 30,
                                height: 30,
                                backgroundColor: "#e94560",
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const child = getElement("clipped-child")
        const childRect = child.getScreenRect()

        childClicked = false

        // Click where the child would be - but it's clipped by parent
        magerie.injectClick(childRect.x + childRect.width / 2, childRect.y + childRect.height / 2)

        expect(childClicked).toBe(false)
    })

    test("children inside parent bounds are hittable regardless of overflow", () => {
        let childClicked = false

        function App() {
            return (
                <View style={{ flex: 1, padding: 100 }}>
                    <View
                        testID="parent-any"
                        style={{
                            width: 100,
                            height: 100,
                            backgroundColor: "#2a2a3e",
                            overflow: "hidden",
                        }}
                    >
                        <View
                            testID="inside-child"
                            style={{
                                width: 50,
                                height: 50,
                                backgroundColor: "#e94560",
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const child = getElement("inside-child")
        const childRect = child.getScreenRect()

        childClicked = false
        magerie.injectClick(childRect.x + childRect.width / 2, childRect.y + childRect.height / 2)

        expect(childClicked).toBe(true)
    })
})

// Combined hitSlop and overflow Tests

describe("hitSlop with overflow", () => {
    test("hitSlop works with overflow: visible", () => {
        let childClicked = false

        function App() {
            return (
                <View style={{ flex: 1, padding: 100 }}>
                    <View
                        testID="parent-visible"
                        style={{
                            width: 100,
                            height: 100,
                            backgroundColor: "#2a2a3e",
                            overflow: "visible",
                        }}
                    >
                        <View
                            testID="slop-child"
                            style={{
                                width: 20,
                                height: 20,
                                backgroundColor: "#e94560",
                                hitSlop: 10,
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        const child = getElement("slop-child")
        const childRect = child.getScreenRect()

        childClicked = false

        // Click in the hitSlop area (outside visual bounds)
        magerie.injectClick(childRect.x - 5, childRect.y + childRect.height / 2)

        expect(childClicked).toBe(true)
    })
})

// pointerEvents Tests

describe("pointerEvents", () => {
    test("pointerEvents: none makes element transparent to clicks", () => {
        let overlayClicked = false
        let backgroundClicked = false

        function App() {
            return (
                <View style={{ flex: 1, position: "relative" }}>
                    {/* Background that should receive clicks */}
                    <View
                        testID="background"
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: 200,
                            height: 200,
                            backgroundColor: "#2a2a3e",
                        }}
                        onPointerDown={() => { backgroundClicked = true }}
                    />
                    {/* Overlay with pointerEvents: none - should NOT block clicks */}
                    <View
                        testID="overlay"
                        style={{
                            position: "absolute",
                            top: 50,
                            left: 50,
                            width: 100,
                            height: 100,
                            backgroundColor: "#e94560",
                            pointerEvents: "none",
                        }}
                        onPointerDown={() => { overlayClicked = true }}
                    />
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        // Click on the overlay position - should go through to background
        magerie.injectClick(100, 100)

        expect(overlayClicked).toBe(false)
        expect(backgroundClicked).toBe(true)
    })

    test("pointerEvents: none also blocks children", () => {
        let childClicked = false
        let backgroundClicked = false

        function App() {
            return (
                <View style={{ flex: 1, position: "relative" }}>
                    {/* Background */}
                    <View
                        testID="background"
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: 200,
                            height: 200,
                            backgroundColor: "#2a2a3e",
                        }}
                        onPointerDown={() => { backgroundClicked = true }}
                    />
                    {/* Container with pointerEvents: none */}
                    <View
                        style={{
                            position: "absolute",
                            top: 50,
                            left: 50,
                            width: 100,
                            height: 100,
                            pointerEvents: "none",
                        }}
                    >
                        {/* Child should also be transparent */}
                        <View
                            testID="child"
                            style={{
                                width: 50,
                                height: 50,
                                backgroundColor: "#4fc3f7",
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        // Click on the child position - should go through to background
        magerie.injectClick(75, 75)

        expect(childClicked).toBe(false)
        expect(backgroundClicked).toBe(true)
    })

    test("pointerEvents: auto on child overrides parent none (CSS inheritance)", () => {
        let childClicked = false
        let backgroundClicked = false

        function App() {
            return (
                <View style={{ flex: 1, position: "relative" }}>
                    {/* Background */}
                    <View
                        testID="background"
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: 200,
                            height: 200,
                            backgroundColor: "#2a2a3e",
                        }}
                        onPointerDown={() => { backgroundClicked = true }}
                    />
                    {/* Container with pointerEvents: none */}
                    <View
                        style={{
                            position: "absolute",
                            top: 50,
                            left: 50,
                            width: 100,
                            height: 100,
                            pointerEvents: "none",
                        }}
                    >
                        {/* Child explicitly sets pointerEvents: auto — should be hittable */}
                        <View
                            testID="child-auto"
                            style={{
                                width: 50,
                                height: 50,
                                backgroundColor: "#4fc3f7",
                                pointerEvents: "auto",
                            }}
                            onPointerDown={() => { childClicked = true }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()

        // Click on the child with explicit auto - should hit the child
        magerie.injectClick(75, 75)

        expect(childClicked).toBe(true)
        expect(backgroundClicked).toBe(false)
    })
})

// pointerEvents modes (#630)
//
// "none"     = this element AND its subtree are transparent, unless a child
//              explicitly sets "auto" (CSS-style inheritance).
// "box-none" = this element is transparent, its children are hit-tested
//              normally (React Native semantics; the 50 in-tree sites meant
//              this and got "auto" before #630).
// Each case is anchored on a sibling BEHIND the wrapper so "transparent"
// resolves to a named element rather than to nothing.

describe("pointerEvents modes (#630)", () => {
    function Scene({ mode, childMode }: { mode: "auto" | "none" | "box-none"; childMode?: "auto" }) {
        return (
            <View style={{ flex: 1 }}>
                <View testID="behind" style={{ position: "absolute", left: 0, top: 0, width: 300, height: 300, backgroundColor: "#222222" }} />
                <View
                    testID="wrapper"
                    style={{ position: "absolute", left: 0, top: 0, width: 300, height: 300, pointerEvents: mode }}
                >
                    <View
                        testID="child"
                        style={{ position: "absolute", left: 100, top: 100, width: 50, height: 50, backgroundColor: "#e94560", pointerEvents: childMode }}
                    />
                </View>
            </View>
        )
    }

    function hits(mode: "auto" | "none" | "box-none", childMode?: "auto") {
        mountTestHarness(<Scene mode={mode} childMode={childMode} />)
        magerie.flushLayout()
        const child = getRect("child")
        return {
            onChild: magerie.hitTestAt(child.x + 25, child.y + 25),
            offChild: magerie.hitTestAt(child.x - 40, child.y - 40),   // inside wrapper, outside child
        }
    }

    test("auto: wrapper is a hit target, child wins on top of it", () => {
        expect(hits("auto")).toEqual({ onChild: "child", offChild: "wrapper" })
    })

    test("none: wrapper AND plain child are transparent; an explicit auto child re-enables", () => {
        expect(hits("none")).toEqual({ onChild: "behind", offChild: "behind" })
        expect(hits("none", "auto")).toEqual({ onChild: "child", offChild: "behind" })
    })

    test("box-none: wrapper is transparent, plain child stays hittable", () => {
        expect(hits("box-none")).toEqual({ onChild: "child", offChild: "behind" })
    })
})

// A transformed element is hit where it draws (#1001).
// An ancestor prunes its subtree against the union of its children's boxes;
// a child's own transform has to be in that union, or a press outside the
// child's UNTRANSFORMED box never reaches it (a quarter-turned Frame group's
// image was pressable only in its middle, #993).

describe("a transformed element is hit where it draws (#1001)", () => {
    // 100 x 40 at 190, 190 turned a quarter about its centre (240, 210): it
    // draws at x 220..260, y 160..260. (240, 170) is outside its unturned box.
    function Turned({ rotate }: { rotate: string }) {
        return (
            <View style={{ position: "absolute", left: 0, top: 0, width: 1000, height: 800 }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
                    <View testID="turned-kid" style={{ position: "absolute", left: 190, top: 190, width: 100, height: 40, backgroundColor: "#ff0000", transform: [{ rotate }] }} onPointerDown={() => {}} />
                </View>
            </View>
        )
    }

    test("a turned child of a 0x0 wrapper, outside its unturned box", () => {
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<Turned rotate="90deg" />)
        flushAll()
        // Liveness: inside both boxes.
        expect(magerie.hitTestPath(240, 210).includes("turned-kid")).toBe(true)
        expect(magerie.hitTestPath(240, 170).includes("turned-kid")).toBe(true)
        expect(magerie.hitTestPath(240, 250).includes("turned-kid")).toBe(true)
        // Outside the drawn shape, inside the unturned box: not hit.
        expect(magerie.hitTestPath(200, 210).includes("turned-kid")).toBe(false)
    })

    test("an unturned child of a turned 0x0 wrapper (a Frame group's shape)", () => {
        magerie.setWindowSize(1100, 900)
        // The wrapper turns a quarter about its own point (300, 300): the
        // child's 300..400 x 300..340 draws at x 260..300, y 300..400.
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 1000, height: 800 }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
                    <View style={{ position: "absolute", left: 300, top: 300, width: 0, height: 0, transform: [{ rotate: "90deg" }] }}>
                        <View testID="group-kid" style={{ position: "absolute", left: 0, top: 0, width: 100, height: 40, backgroundColor: "#ff0000" }} onPointerDown={() => {}} />
                    </View>
                </View>
            </View>,
        )
        flushAll()
        expect(magerie.hitTestPath(280, 380).includes("group-kid")).toBe(true)
        expect(magerie.hitTestPath(350, 320).includes("group-kid")).toBe(false)
    })

    test("a drawn box that does not touch the layout box at all (a turned group's text)", () => {
        magerie.setWindowSize(1100, 900)
        // Laid out at 100..150 x 100..150; turned a quarter about its top-left
        // and moved 300 right, it draws at x 350..400, y 100..150. No ancestor
        // box held any of that, so no press reached it (#993's text).
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 1000, height: 800 }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
                    <View testID="moved-kid" style={{ position: "absolute", left: 100, top: 100, width: 50, height: 50, backgroundColor: "#ff0000", transform: [{ translateX: 300 }, { rotate: "90deg" }], transformOrigin: [0, 0] }} onPointerDown={() => {}} />
                </View>
            </View>,
        )
        flushAll()
        expect(magerie.hitTestPath(375, 125).includes("moved-kid")).toBe(true)
        expect(magerie.hitTestPath(125, 125).includes("moved-kid")).toBe(false)
    })

    test("a turn changed with no relayout (90 to 45 degrees) is hit where it now draws", () => {
        magerie.setWindowSize(1100, 900)
        let setRotate: (r: string) => void = () => {}
        function App() {
            const [rotate, set] = useState("90deg")
            setRotate = set
            return <Turned rotate={rotate} />
        }
        mountTestHarness(<App />)
        flushAll()
        expect(magerie.hitTestPath(240, 170).includes("turned-kid")).toBe(true)
        setRotate("45deg")
        flushAll()
        // 31.8 along the turned length from the centre: inside only the 45 degree
        // shape (outside the 90 degree one and the unturned box).
        expect(magerie.hitTestPath(272, 242).includes("turned-kid")).toBe(true)
        expect(magerie.hitTestPath(240, 170).includes("turned-kid")).toBe(false)
    })

    test("a 0x0 path's shape is reached past a layer that also holds a sized element (#1002)", () => {
        magerie.setWindowSize(1100, 900)
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 1000, height: 800 }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
                    <View style={{ position: "absolute", left: 100, top: 100, width: 30, height: 30, backgroundColor: "#00ff00" }} />
                    <Path testID="layer-path" d="M 300 300 L 340 300 L 340 340 L 300 340 Z" style={{ position: "absolute", left: 0, top: 0, fill: "#ff0000" }} onPointerDown={() => {}} />
                </View>
            </View>,
        )
        flushAll()
        expect(magerie.hitTestPath(320, 320).includes("layer-path")).toBe(true)
        expect(magerie.hitTestPath(360, 320).includes("layer-path")).toBe(false)
    })

    test("a SharedValue-bound translate is hit where it draws", () => {
        magerie.setWindowSize(1100, 900)
        function App() {
            const tx = useSharedValue(300)
            return (
                <View style={{ position: "absolute", left: 0, top: 0, width: 1000, height: 800 }}>
                    <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
                        <View testID="slid-kid" style={{ position: "absolute", left: 100, top: 100, width: 100, height: 40, backgroundColor: "#ff0000" }} sharedTransform={{ translateX: tx.id }} onPointerDown={() => {}} />
                    </View>
                </View>
            )
        }
        mountTestHarness(<App />)
        flushAll()
        // Laid out at 100..200, drawn at 400..500.
        expect(magerie.hitTestPath(450, 120).includes("slid-kid")).toBe(true)
        expect(magerie.hitTestPath(150, 120).includes("slid-kid")).toBe(false)
    })
})
