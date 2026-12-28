// SVG Multi-Subpath Tests
// Tests that multi-subpath paths are parsed and rendered correctly

import { View, Path, Svg } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
} from "./framework"
import { getPathBounds } from "./node-graph-utils"

// Node.js cube logo path (3 subpaths representing 3 faces)
const NODE_LOGO_PATH = "M21.393,22.622l-5.073-2.92V13.3l5.073,2.925Zm-5.7-6.4v6.4l-5.073-2.92V13.3Zm5.392-3.4-5.077,2.924L10.93,12.819l5.077-2.929Z"

// Full folder-node SVG
const FOLDER_NODE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
    <path d="M27.5,7H14.586L12.5,4.914A2,2,0,0,0,11.086,4.5H4.5A2.5,2.5,0,0,0,2,7V25a2.5,2.5,0,0,0,2.5,2.5h23A2.5,2.5,0,0,0,30,25V9.5A2.5,2.5,0,0,0,27.5,7Z" style="fill:#8ebf55"/>
    <path d="${NODE_LOGO_PATH}" style="fill:#fff"/>
</svg>`

// Simple 2-subpath test: two separate triangles
const TWO_TRIANGLES = "M0,0 L10,0 L5,10 Z M20,0 L30,0 L25,10 Z"

// Three squares in a row
const THREE_SQUARES = "M0,0 L10,0 L10,10 L0,10 Z M15,0 L25,0 L25,10 L15,10 Z M30,0 L40,0 L40,10 L30,10 Z"

function MultiPathTestHarness() {
    return (
        <View testID="multipath-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Two triangles as single path */}
            <Path
                testID="two-triangles"
                d={TWO_TRIANGLES}
                style={{ fill: "#ff6666", position: "absolute", left: 20, top: 50 }}
            />

            {/* Three squares as single path */}
            <Path
                testID="three-squares"
                d={THREE_SQUARES}
                style={{ fill: "#66ff66", position: "absolute", left: 20, top: 80 }}
            />

            {/* Node.js cube logo */}
            <Path
                testID="node-logo"
                d={NODE_LOGO_PATH}
                style={{ fill: "#ffffff", position: "absolute", left: 20, top: 120 }}
            />

            {/* Svg component with folder-node */}
            <View testID="svg-container" style={{ position: "absolute", left: 20, top: 180, width: 64, height: 64 }}>
                <Svg testID="folder-node-svg" source={FOLDER_NODE_SVG} width={64} height={64} />
            </View>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<MultiPathTestHarness />)
    advanceFrames(2)
}

describe("Multi-Subpath Path Rendering", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("two triangles has correct bounding width", () => {
        const bounds = getPathBounds("two-triangles")
        expect(bounds).not.toBe(null)
        // Two triangles: first at x=0-10, second at x=20-30
        // Total width should be ~30 pixels
        expect(bounds!.width).toBeGreaterThanOrEqual(28)
        expect(bounds!.width).toBeLessThanOrEqual(32)
    })

    test("three squares has correct bounding width", () => {
        const bounds = getPathBounds("three-squares")
        expect(bounds).not.toBe(null)
        // Three squares: 0-10, 15-25, 30-40 = total width 40
        expect(bounds!.width).toBeGreaterThanOrEqual(38)
        expect(bounds!.width).toBeLessThanOrEqual(42)
    })

    test("node logo has non-zero dimensions", () => {
        const bounds = getPathBounds("node-logo")
        expect(bounds).not.toBe(null)
        // The logo spans x: ~10.6 to ~21.4 and y: ~4.9 to ~22.6
        // Verify the path has positive area (not degenerate)
        expect(bounds!.width).toBeGreaterThan(0)
        expect(bounds!.height).toBeGreaterThan(0)
    })

    test("svg container has correct dimensions", () => {
        const rect = getRect("svg-container")
        expect(rect.width).toBe(64)
        expect(rect.height).toBe(64)
    })
})

describe("Multi-Subpath Path Geometry", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("multi-subpath paths are visible (have renderable content)", () => {
        // If the path has no visible content, its path bounds would be degenerate
        const twoTriangles = getPathBounds("two-triangles")
        const threeSquares = getPathBounds("three-squares")
        const nodeLogo = getPathBounds("node-logo")

        // All should have positive area
        expect(twoTriangles).not.toBe(null)
        expect(threeSquares).not.toBe(null)
        expect(nodeLogo).not.toBe(null)
        expect(twoTriangles!.width * twoTriangles!.height).toBeGreaterThan(0)
        expect(threeSquares!.width * threeSquares!.height).toBeGreaterThan(0)
        expect(nodeLogo!.width * nodeLogo!.height).toBeGreaterThan(0)
    })
})
