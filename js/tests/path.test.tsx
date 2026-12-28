// Path Component Tests
// Tests the Path component for rendering, layout, and interactions

import { useState } from "react"
import { View, Path, Text } from "magerie-react"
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

interface PathState {
    pressCount: number
}

function PathTestHarness() {
    const [state, setState] = useState<PathState>({
        pressCount: 0,
    })

    const handlePress = () => {
        setState(s => ({ ...s, pressCount: s.pressCount + 1 }))
    }

    return (
        <View testID="path-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Simple line path */}
            <Path
                testID="line-path"
                d="M 0 0 L 100 50"
                style={{
                    width: 100,
                    height: 50,
                    stroke: "#e94560",
                    strokeWidth: 2,
                }}
            />

            {/* Rectangle path */}
            <Path
                testID="rect-path"
                d="M 0 0 L 80 0 L 80 60 L 0 60 Z"
                style={{
                    width: 80,
                    height: 60,
                    stroke: "#22c55e",
                    strokeWidth: 1,
                    fill: "#22c55e33",
                }}
            />

            {/* Triangle path */}
            <Path
                testID="triangle-path"
                d="M 40 0 L 80 60 L 0 60 Z"
                style={{
                    width: 80,
                    height: 60,
                    fill: "#3b82f6",
                }}
            />

            {/* Bezier curve path */}
            <Path
                testID="bezier-path"
                d="M 0 50 Q 50 0 100 50"
                style={{
                    width: 100,
                    height: 50,
                    stroke: "#f97316",
                    strokeWidth: 3,
                }}
            />

            {/* Cubic bezier path */}
            <Path
                testID="cubic-path"
                d="M 0 25 C 25 0 75 50 100 25"
                style={{
                    width: 100,
                    height: 50,
                    stroke: "#8b5cf6",
                    strokeWidth: 2,
                }}
            />

            {/* Path with stroke cap */}
            <Path
                testID="round-cap-path"
                d="M 10 25 L 90 25"
                style={{
                    width: 100,
                    height: 50,
                    stroke: "#ec4899",
                    strokeWidth: 10,
                    strokeCap: "round",
                }}
            />

            {/* Path with stroke join */}
            <Path
                testID="round-join-path"
                d="M 0 40 L 40 0 L 80 40"
                style={{
                    width: 80,
                    height: 40,
                    stroke: "#06b6d4",
                    strokeWidth: 6,
                    strokeJoin: "round",
                }}
            />

            {/* Pressable path */}
            <Path
                testID="pressable-path"
                d="M 0 0 L 100 0 L 100 50 L 0 50 Z"
                style={{
                    width: 100,
                    height: 50,
                    fill: "#e94560",
                }}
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

describe("Path - Interactions", () => {
    beforeEach(() => {
        mountTestHarness(<PathTestHarness />)
        advanceFrames(2)
    })

    test("onPress fires when path is clicked", () => {
        expect(getText("press-count")).toBe("0")

        click("pressable-path")

        expect(getText("press-count")).toBe("1")
    })

    test("multiple clicks on pressable path work", () => {
        expect(getText("press-count")).toBe("0")

        click("pressable-path")
        click("pressable-path")
        click("pressable-path")

        expect(getText("press-count")).toBe("3")
    })
})
