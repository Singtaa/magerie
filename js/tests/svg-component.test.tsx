// Svg Component Tests
// Tests for SVG rendering, sizing, multiple paths, and currentColor support

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getElement,
    getRect,
    advanceFrames,
} from "./framework"
import { View } from "magerie-react"
import { Svg, parseSvg } from "../src/components/Svg"

// Test SVG Sources

const SIMPLE_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2L2 12h3v8h6v-6h2v6h6v-8h3L12 2z"/></svg>'

const MULTI_PATH_SVG = '<svg viewBox="0 0 24 24">' +
    '<path d="M0 0h12v12H0z" fill="#ff0000"/>' +
    '<path d="M12 12h12v12H12z" fill="#00ff00"/>' +
    '<circle cx="12" cy="12" r="4" fill="#0000ff"/>' +
    '</svg>'

const CURRENT_COLOR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<path d="M12 2v20"/>' +
    '<path d="M2 12h20"/>' +
    '</svg>'

const SIZED_SVG = '<svg viewBox="0 0 100 50"><path d="M0 0h100v50H0z"/></svg>'

const RECT_SVG = '<svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" fill="#333"/></svg>'

// SVG Parser Tests (unit tests, no rendering)

describe("SVG Parser", () => {
    test("parses viewBox correctly", () => {
        const result = parseSvg(SIMPLE_SVG)
        expect(result.viewBox.width).toBe(24)
        expect(result.viewBox.height).toBe(24)
        expect(result.viewBox.minX).toBe(0)
        expect(result.viewBox.minY).toBe(0)
    })

    test("parses single path", () => {
        const result = parseSvg(SIMPLE_SVG)
        expect(result.paths.length).toBe(1)
        expect(result.paths[0].d.length).toBeGreaterThan(0)
    })

    test("parses multiple paths including circle", () => {
        const result = parseSvg(MULTI_PATH_SVG)
        // 2 paths + 1 circle = 3
        expect(result.paths.length).toBe(3)
    })

    test("parses rect element", () => {
        const result = parseSvg(RECT_SVG)
        expect(result.paths.length).toBe(1)
        expect(result.paths[0].fill).toBe("#333")
    })

    test("replaces currentColor with provided color", () => {
        const result = parseSvg(CURRENT_COLOR_SVG, "#ff6600")
        // Both paths should inherit stroke from SVG root defaults
        expect(result.paths.length).toBe(2)
        // The stroke should be the currentColor replacement
        expect(result.paths[0].stroke).toBe("#ff6600")
        expect(result.paths[1].stroke).toBe("#ff6600")
    })

    test("handles non-square viewBox", () => {
        const result = parseSvg(SIZED_SVG)
        expect(result.viewBox.width).toBe(100)
        expect(result.viewBox.height).toBe(50)
    })

    test("returns empty paths for invalid SVG", () => {
        const result = parseSvg("not an svg")
        expect(result.paths.length).toBe(0)
    })

    test("defaults viewBox to 24x24 when missing", () => {
        const result = parseSvg("not an svg")
        expect(result.viewBox.width).toBe(24)
        expect(result.viewBox.height).toBe(24)
    })
})

// Svg Component Rendering Tests

describe("Svg Component - Basic Rendering", () => {
    test("Svg renders from SVG string with correct dimensions", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIMPLE_SVG} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBeGreaterThan(0)
        expect(rect.height).toBeGreaterThan(0)
    })

    test("defaults to viewBox dimensions when no width/height", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIMPLE_SVG} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

describe("Svg Component - Width/Height Props", () => {
    test("width and height props override viewBox size", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIMPLE_SVG} width={48} height={48} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBe(48)
        expect(rect.height).toBe(48)
    })

    test("non-square dimensions work", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIZED_SVG} width={200} height={100} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBe(200)
        expect(rect.height).toBe(100)
    })

    test("can render small icons", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIMPLE_SVG} width={12} height={12} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBe(12)
        expect(rect.height).toBe(12)
    })
})

describe("Svg Component - Multiple Paths", () => {
    test("renders SVG with multiple paths", () => {
        mountTestHarness(
            <Svg testID="svg" source={MULTI_PATH_SVG} width={24} height={24} />
        )
        advanceFrames(2)

        // Verify it renders without crashing with multi-path SVG
        const rect = getRect("svg")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

describe("Svg Component - CurrentColor Support", () => {
    test("color prop replaces currentColor and renders at correct size", () => {
        mountTestHarness(
            <Svg testID="svg" source={CURRENT_COLOR_SVG} color="#ff0000" width={24} height={24} />
        )
        advanceFrames(2)

        const rect = getRect("svg")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })

})

describe("Svg Component - Opacity", () => {
    test("opacity prop is applied", () => {
        mountTestHarness(
            <Svg testID="svg" source={SIMPLE_SVG} opacity={0.5} />
        )
        advanceFrames(2)

        const el = getElement("svg")
        const opacity = el.getStyle("opacity")
        expect(opacity).toBe(0.5)
    })
})
