// FlatList Component Tests
// Tests the FlatList virtualized list component

import { useState } from "react"
import { View, Text } from "magerie-react"
import { FlatList } from "../src/components"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
    getText,
} from "./framework"

// Test Harness Component

interface Item {
    id: string
    title: string
}

interface FlatListState {
    items: Item[]
    scrollY: number
    scrollCount: number
}

function FlatListTestHarness() {
    const [state, setState] = useState<FlatListState>({
        items: [
            { id: "1", title: "Item 1" },
            { id: "2", title: "Item 2" },
            { id: "3", title: "Item 3" },
            { id: "4", title: "Item 4" },
            { id: "5", title: "Item 5" },
        ],
        scrollY: 0,
        scrollCount: 0,
    })

    const handleScroll = (e: { y: number; deltaY: number }) => {
        setState(s => ({
            ...s,
            scrollY: s.scrollY + e.deltaY,
            scrollCount: s.scrollCount + 1,
        }))
    }

    const renderItem = ({ item, index }: { item: Item; index: number }) => (
        <View
            testID={`flatlist-item-${index}`}
            style={{
                height: 40,
                backgroundColor: index % 2 === 0 ? "#2a2a3e" : "#1e1e32",
                justifyContent: "center",
                paddingHorizontal: 12,
            }}
        >
            <Text testID={`flatlist-item-text-${index}`} style={{ color: "#ffffff", fontSize: 14 }}>
                {item.title}
            </Text>
        </View>
    )

    return (
        <View testID="flatlist-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 10 }}>
            <FlatList
                testID="flatlist"
                data={state.items}
                renderItem={renderItem}
                keyExtractor={(item) => item.id}
                itemHeight={40}
                style={{ flex: 1, maxHeight: 200 }}
                onScroll={handleScroll}
            />
            {/* State display */}
            <View style={{ padding: 10, gap: 4 }}>
                <Text testID="item-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.items.length.toString()}
                </Text>
                <Text testID="scroll-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.scrollY.toString()}
                </Text>
                <Text testID="scroll-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.scrollCount.toString()}
                </Text>
            </View>
        </View>
    )
}

function EmptyListHarness() {
    const renderItem = () => null

    return (
        <View testID="empty-list-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 10 }}>
            <FlatList
                testID="empty-flatlist"
                data={[]}
                renderItem={renderItem}
                keyExtractor={(_, index) => String(index)}
                itemHeight={40}
                style={{ flex: 1, maxHeight: 200 }}
                ListEmptyComponent={
                    <View testID="empty-state" style={{ padding: 20 }}>
                        <Text testID="empty-text" style={{ color: "#888888", fontSize: 14 }}>
                            No items
                        </Text>
                    </View>
                }
            />
        </View>
    )
}

// Mount the test harness
function ensureFlatListMounted() {
    const harness = magerie.findElementByTestId("flatlist-harness")
    if (!harness) {
        mountTestHarness(<FlatListTestHarness />)
        advanceFrames(2)
    }
}

function ensureEmptyListMounted() {
    const harness = magerie.findElementByTestId("empty-list-harness")
    if (!harness) {
        mountTestHarness(<EmptyListHarness />)
        advanceFrames(2)
    }
}

// Tests

describe("FlatList - Item Rendering", () => {
    beforeEach(() => {
        ensureFlatListMounted()
    })

    test("item has correct height", () => {
        const rect = getRect("flatlist-item-0")
        expect(rect.height).toBe(40)
    })

    test("items are stacked vertically", () => {
        const rect0 = getRect("flatlist-item-0")
        const rect1 = getRect("flatlist-item-1")

        // Item 1 should be below item 0
        expect(rect1.y).toBeGreaterThan(rect0.y)
    })

    test("items are spaced by item height", () => {
        const rect0 = getRect("flatlist-item-0")
        const rect1 = getRect("flatlist-item-1")

        // Items should be 40px apart (item height)
        const gap = rect1.y - rect0.y
        expect(gap).toBe(40)
    })

    test("item text shows correct content", () => {
        const text = getText("flatlist-item-text-0")
        expect(text).toBe("Item 1")
    })
})

describe("FlatList - Container Layout", () => {
    beforeEach(() => {
        ensureFlatListMounted()
    })

    test("flatlist respects maxHeight", () => {
        const rect = getRect("flatlist")
        // maxHeight: 200 from style
        expect(rect.height).toBeLessThanOrEqual(200)
    })
})

describe("FlatList - Empty State", () => {
    beforeEach(() => {
        ensureEmptyListMounted()
    })

    test("empty text shows correct message", () => {
        const text = getText("empty-text")
        expect(text).toBe("No items")
    })
})

// #626: the JS window follows the NATIVE scroll direction

function BigList() {
    const items = Array.from({ length: 60 }, (_v, i) => ({ id: String(i), title: `Row ${i}` }))
    return (
        <View testID="biglist-root" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 10 }}>
            <FlatList
                testID="biglist"
                data={items}
                itemHeight={40}
                windowSize={3}
                style={{ height: 200 }}
                renderItem={({ item, index }: { item: { id: string; title: string }; index: number }) => (
                    <View testID={`biglist-item-${index}`} style={{ height: 40, justifyContent: "center" }}>
                        <Text style={{ color: "#ffffff", fontSize: 14 }}>{item.title}</Text>
                    </View>
                )}
            />
        </View>
    )
}

describe("FlatList - window follows the native scroll", () => {
    test("scrolling down (negative wheel delta) mounts rows past the first slice and unmounts the top", () => {
        mountTestHarness(<BigList />)
        advanceFrames(2)
        const has = (id: string) => !!magerie.findElementByTestId(id)
        expect(has("biglist-item-0")).toBe(true)
        expect(has("biglist-item-45")).toBe(false)
        // Scroll a long way down. Native direction: deltaY < 0 = down.
        for (let i = 0; i < 40; i++) magerie.injectScrollOnElement("biglist", 0, -40)
        advanceFrames(3)
        const list = getElement("biglist") as unknown as { getScrollOffset: () => { x: number; y: number } }
        // Liveness: the native box really scrolled down.
        expect(list.getScrollOffset().y > 400).toBe(true)
        // The JS window followed: a far row is mounted, the first row is not.
        expect(has("biglist-item-45")).toBe(true)
        expect(has("biglist-item-0")).toBe(false)
    })
})
