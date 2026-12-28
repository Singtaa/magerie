// React State Tests
// Tests useState, state updates, callback patterns, and component isolation

import { useState, useEffect } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getText,
} from "./framework"

// Test Harness Component

function StateTestHarness() {
    // Basic useState
    const [count, setCount] = useState(0)

    // useState with initial function
    const [lazyCount, setLazyCount] = useState(() => 100)

    // Multiple state values
    const [first, setFirst] = useState("hello")
    const [second, setSecond] = useState("world")

    // Object state
    const [obj, setObj] = useState({ x: 0, y: 0 })

    // Array state
    const [items, setItems] = useState<string[]>([])

    // Effect tracking
    const [effectCount, setEffectCount] = useState(0)
    const [mountCount, setMountCount] = useState(0)

    useEffect(() => {
        setMountCount(c => c + 1)
    }, [])

    useEffect(() => {
        setEffectCount(c => c + 1)
    }, [count])

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Basic counter */}
            <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                    testID="increment-btn"
                    onPress={() => setCount(c => c + 1)}
                    style={{ backgroundColor: "#e94560", padding: 10, borderRadius: 4 }}
                >
                    <Text style={{ color: "#fff" }}>+</Text>
                </Pressable>
                <Pressable
                    testID="decrement-btn"
                    onPress={() => setCount(c => c - 1)}
                    style={{ backgroundColor: "#e94560", padding: 10, borderRadius: 4 }}
                >
                    <Text style={{ color: "#fff" }}>-</Text>
                </Pressable>
                <Pressable
                    testID="reset-btn"
                    onPress={() => setCount(0)}
                    style={{ backgroundColor: "#0f3460", padding: 10, borderRadius: 4 }}
                >
                    <Text style={{ color: "#fff" }}>Reset</Text>
                </Pressable>
            </View>

            {/* Lazy initial state */}
            <Pressable
                testID="lazy-increment-btn"
                onPress={() => setLazyCount(c => c + 1)}
                style={{ backgroundColor: "#6d28d9", padding: 10, borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Lazy +</Text>
            </Pressable>

            {/* Multiple state updates */}
            <Pressable
                testID="swap-btn"
                onPress={() => {
                    setFirst(second)
                    setSecond(first)
                }}
                style={{ backgroundColor: "#059669", padding: 10, borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Swap</Text>
            </Pressable>

            {/* Object state */}
            <Pressable
                testID="move-btn"
                onPress={() => setObj(o => ({ x: o.x + 10, y: o.y + 5 }))}
                style={{ backgroundColor: "#0891b2", padding: 10, borderRadius: 4 }}
            >
                <Text style={{ color: "#fff" }}>Move</Text>
            </Pressable>

            {/* Array state */}
            <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                    testID="add-item-btn"
                    onPress={() => setItems(i => [...i, `item-${i.length}`])}
                    style={{ backgroundColor: "#d97706", padding: 10, borderRadius: 4 }}
                >
                    <Text style={{ color: "#fff" }}>Add</Text>
                </Pressable>
                <Pressable
                    testID="clear-items-btn"
                    onPress={() => setItems([])}
                    style={{ backgroundColor: "#dc2626", padding: 10, borderRadius: 4 }}
                >
                    <Text style={{ color: "#fff" }}>Clear</Text>
                </Pressable>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {count.toString()}
                </Text>
                <Text testID="lazy-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {lazyCount.toString()}
                </Text>
                <Text testID="first" style={{ color: "#ffffff", fontSize: 12 }}>
                    {first}
                </Text>
                <Text testID="second" style={{ color: "#ffffff", fontSize: 12 }}>
                    {second}
                </Text>
                <Text testID="obj-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {obj.x.toString()}
                </Text>
                <Text testID="obj-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {obj.y.toString()}
                </Text>
                <Text testID="items-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {items.length.toString()}
                </Text>
                <Text testID="effect-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {effectCount.toString()}
                </Text>
                <Text testID="mount-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {mountCount.toString()}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<StateTestHarness />)
    advanceFrames(2)
}

// Tests


describe("React State - Multiple State Values", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("multiple states can be updated together", () => {
        // Swap first and second
        magerie.injectClickOnElement("swap-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const first = getText("first")
        const second = getText("second")

        // After swap: first should be "world", second should be "hello"
        expect(first).toBe("world")
        expect(second).toBe("hello")
    })
})

describe("React State - Object State", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("object state initializes correctly", () => {
        const x = getText("obj-x")
        const y = getText("obj-y")

        expect(x).toBe("0")
        expect(y).toBe("0")
    })

    test("object state updates immutably", () => {
        const initialX = parseInt(getText("obj-x") ?? "0", 10)
        const initialY = parseInt(getText("obj-y") ?? "0", 10)

        magerie.injectClickOnElement("move-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const x = parseInt(getText("obj-x") ?? "0", 10)
        const y = parseInt(getText("obj-y") ?? "0", 10)

        expect(x).toBe(initialX + 10)
        expect(y).toBe(initialY + 5)
    })

    test("multiple object state updates accumulate", () => {
        const initialX = parseInt(getText("obj-x") ?? "0", 10)

        magerie.injectClickOnElement("move-btn")
        magerie.flushLayout()
        magerie.injectClickOnElement("move-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const x = parseInt(getText("obj-x") ?? "0", 10)
        expect(x).toBe(initialX + 20)
    })
})

describe("React State - Array State", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("multiple adds grow array correctly", () => {
        // Clear first
        magerie.injectClickOnElement("clear-items-btn")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("add-item-btn")
        magerie.flushLayout()
        magerie.injectClickOnElement("add-item-btn")
        magerie.flushLayout()
        magerie.injectClickOnElement("add-item-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const count = getText("items-count")
        expect(count).toBe("3")
    })

    test("clearing array resets to empty", () => {
        // Add some items first
        magerie.injectClickOnElement("add-item-btn")
        magerie.flushLayout()
        magerie.injectClickOnElement("add-item-btn")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("clear-items-btn")
        magerie.flushLayout()
        advanceFrames(1)

        const count = getText("items-count")
        expect(count).toBe("0")
    })
})

