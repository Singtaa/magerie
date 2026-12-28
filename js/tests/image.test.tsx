// Image Component Tests
// Tests the Image component for rendering, layout, and interactions

import { useState } from "react"
import { View, Image, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    click,
    getRect,
    mountTestHarness,
    getText,
} from "./framework"

// Test Harness Component

interface ImageState {
    pressCount: number
    lastResizeMode: string
}

function ImageTestHarness() {
    const [state, setState] = useState<ImageState>({
        pressCount: 0,
        lastResizeMode: "cover",
    })

    const handlePress = () => {
        setState(s => ({ ...s, pressCount: s.pressCount + 1 }))
    }

    return (
        <View testID="image-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Basic image with fixed dimensions */}
            <Image
                testID="basic-image"
                source="test-image.png"
                style={{ width: 100, height: 80 }}
            />

            {/* Image with cover resize mode (default) */}
            <Image
                testID="cover-image"
                source="test-image.png"
                style={{ width: 120, height: 90 }}
                resizeMode="cover"
            />

            {/* Image with contain resize mode */}
            <Image
                testID="contain-image"
                source="test-image.png"
                style={{ width: 120, height: 90 }}
                resizeMode="contain"
            />

            {/* Image with stretch resize mode */}
            <Image
                testID="stretch-image"
                source="test-image.png"
                style={{ width: 120, height: 90 }}
                resizeMode="stretch"
            />

            {/* Image with center resize mode */}
            <Image
                testID="center-image"
                source="test-image.png"
                style={{ width: 120, height: 90 }}
                resizeMode="center"
            />

            {/* Image with border radius */}
            <Image
                testID="rounded-image"
                source="test-image.png"
                style={{ width: 80, height: 80, borderRadius: 40 }}
            />

            {/* Image with tint color */}
            <Image
                testID="tinted-image"
                source="test-image.png"
                style={{ width: 80, height: 80, tintColor: "#ff0000" }}
            />

            {/* Pressable image */}
            <Image
                testID="pressable-image"
                source="test-image.png"
                style={{ width: 100, height: 100 }}
                onPress={handlePress}
            />

            {/* State display */}
            <Text testID="press-count" style={{ color: "#ffffff", fontSize: 12 }}>
                {state.pressCount.toString()}
            </Text>
        </View>
    )
}

// Tests

describe("Image - Layout", () => {
    beforeEach(() => {
        mountTestHarness(<ImageTestHarness />)
        advanceFrames(2)
    })

    test("basic image has correct dimensions", () => {
        const rect = getRect("basic-image")
        expect(rect.width).toBe(100)
        expect(rect.height).toBe(80)
    })

    test("cover image has correct dimensions", () => {
        const rect = getRect("cover-image")
        expect(rect.width).toBe(120)
        expect(rect.height).toBe(90)
    })

    test("rounded image has correct dimensions", () => {
        const rect = getRect("rounded-image")
        expect(rect.width).toBe(80)
        expect(rect.height).toBe(80)
    })

    test("images are positioned vertically in column layout", () => {
        const basicRect = getRect("basic-image")
        const coverRect = getRect("cover-image")

        // Cover image should be below basic image
        expect(coverRect.y).toBeGreaterThan(basicRect.y)
    })
})

describe("Image - Interactions", () => {
    beforeEach(() => {
        mountTestHarness(<ImageTestHarness />)
        advanceFrames(2)
    })

    test("onPress fires when image is clicked", () => {
        expect(getText("press-count")).toBe("0")

        click("pressable-image")

        expect(getText("press-count")).toBe("1")
    })

    test("multiple clicks on pressable image work", () => {
        expect(getText("press-count")).toBe("0")

        click("pressable-image")
        click("pressable-image")
        click("pressable-image")

        expect(getText("press-count")).toBe("3")
    })
})

describe("Image - Style Properties", () => {
    beforeEach(() => {
        mountTestHarness(<ImageTestHarness />)
        advanceFrames(2)
    })

    test("tinted image has correct dimensions", () => {
        const rect = getRect("tinted-image")
        expect(rect.width).toBe(80)
        expect(rect.height).toBe(80)
    })
})
