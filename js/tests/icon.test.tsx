// Icon Component Tests
// Tests for the Icon component and icon registry API

import React from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    getRect,
    advanceFrames,
} from "./framework"
import { View } from "magerie-react"
import {
    Icon,
    registerIcon,
    registerIcons,
    hasIcon,
    listIcons,
    getIconViewBox,
    getIconPathCount,
} from "../src/components/Icon"

// A simple SVG for testing
const TEST_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2L2 12h3v8h6v-6h2v6h6v-8h3L12 2z"/></svg>'
const TEST_SVG_MULTI = '<svg viewBox="0 0 16 16"><path d="M0 0h8v8H0z"/><path d="M8 8h8v8H8z"/></svg>'

// Icon Registry Tests

describe("Icon Registry", () => {
    test("registerIcon registers an icon", () => {
        registerIcon("test-house", TEST_SVG)
        expect(hasIcon("test-house")).toBe(true)
    })

    test("hasIcon returns false for unregistered icon", () => {
        expect(hasIcon("nonexistent-icon-xyz")).toBe(false)
    })

    test("registerIcons registers multiple icons at once", () => {
        registerIcons({
            "test-multi-a": TEST_SVG,
            "test-multi-b": TEST_SVG_MULTI,
        })
        expect(hasIcon("test-multi-a")).toBe(true)
        expect(hasIcon("test-multi-b")).toBe(true)
    })

    test("listIcons returns registered icon names", () => {
        registerIcon("test-list-check", TEST_SVG)
        const icons = listIcons()
        expect(icons.includes("test-list-check")).toBe(true)
    })

    test("getIconViewBox returns dimensions for registered icon", () => {
        registerIcon("test-viewbox", TEST_SVG)
        const vb = getIconViewBox("test-viewbox")
        expect(vb).not.toBe(null)
        if (vb) {
            expect(vb.width).toBe(24)
            expect(vb.height).toBe(24)
            expect(vb.x).toBe(0)
            expect(vb.y).toBe(0)
        }
    })

    test("getIconViewBox returns null for unregistered icon", () => {
        const vb = getIconViewBox("nonexistent-icon-viewbox")
        expect(vb).toBe(null)
    })

    test("getIconPathCount returns path count", () => {
        registerIcon("test-pathcount-single", TEST_SVG)
        expect(getIconPathCount("test-pathcount-single")).toBe(1)

        registerIcon("test-pathcount-multi", TEST_SVG_MULTI)
        expect(getIconPathCount("test-pathcount-multi")).toBe(2)
    })

    test("getIconPathCount returns 0 for unregistered icon", () => {
        expect(getIconPathCount("nonexistent-icon-pathcount")).toBe(0)
    })
})

// SVG Shape Primitive Tests (B2)

describe("SVG Shape Primitives", () => {
    test("circle element is parsed as a path", () => {
        registerIcon("test-circle", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>')
        expect(getIconPathCount("test-circle")).toBe(1)
    })

    test("ellipse element is parsed as a path", () => {
        registerIcon("test-ellipse", '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="10" ry="6"/></svg>')
        expect(getIconPathCount("test-ellipse")).toBe(1)
    })

    test("rect element is parsed as a path", () => {
        registerIcon("test-rect", '<svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20"/></svg>')
        expect(getIconPathCount("test-rect")).toBe(1)
    })

    test("rounded rect element is parsed as a path", () => {
        registerIcon("test-rrect", '<svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="3"/></svg>')
        expect(getIconPathCount("test-rrect")).toBe(1)
    })

    test("line element is parsed as a path", () => {
        registerIcon("test-line", '<svg viewBox="0 0 24 24"><line x1="2" y1="2" x2="22" y2="22"/></svg>')
        expect(getIconPathCount("test-line")).toBe(1)
    })

    test("polyline element is parsed as a path", () => {
        registerIcon("test-polyline", '<svg viewBox="0 0 24 24"><polyline points="1,2 3,4 5,6 7,8"/></svg>')
        expect(getIconPathCount("test-polyline")).toBe(1)
    })

    test("polygon element is parsed as a path", () => {
        registerIcon("test-polygon", '<svg viewBox="0 0 24 24"><polygon points="12,2 22,22 2,22"/></svg>')
        expect(getIconPathCount("test-polygon")).toBe(1)
    })

    test("mixed shape elements produce correct path count", () => {
        registerIcon("test-mixed-shapes",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<rect x="8" y="8" width="8" height="8"/>' +
            '<line x1="4" y1="4" x2="20" y2="20"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-mixed-shapes")).toBe(3)
    })

    test("paths and shapes can coexist", () => {
        registerIcon("test-path-and-shapes",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2L2 22h20z"/>' +
            '<circle cx="12" cy="14" r="3"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-path-and-shapes")).toBe(2)
    })

    test("circle with zero radius produces no path", () => {
        registerIcon("test-zero-circle", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="0"/></svg>')
        expect(getIconPathCount("test-zero-circle")).toBe(0)
    })

    test("rect with zero dimensions produces no path", () => {
        registerIcon("test-zero-rect", '<svg viewBox="0 0 24 24"><rect x="2" y="2" width="0" height="20"/></svg>')
        expect(getIconPathCount("test-zero-rect")).toBe(0)
    })
})

// SVG Group (<g>) Tests

describe("SVG Group (<g>) Support", () => {
    test("g element wrapping shapes produces correct path count", () => {
        registerIcon("test-g-basic",
            '<svg viewBox="0 0 24 24">' +
            '<g>' +
            '<circle cx="6" cy="12" r="4"/>' +
            '<circle cx="18" cy="12" r="4"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-basic")).toBe(2)
    })

    test("nested g elements work", () => {
        registerIcon("test-g-nested",
            '<svg viewBox="0 0 24 24">' +
            '<g>' +
            '<g>' +
            '<rect x="2" y="2" width="20" height="20"/>' +
            '</g>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-nested")).toBe(1)
    })

    test("g element inherits fill from svg", () => {
        // SVG has fill="none", stroke="currentColor" — the Lucide pattern
        registerIcon("test-g-inherit",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<g>' +
            '<circle cx="12" cy="12" r="10"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-inherit")).toBe(1)
    })

    test("g attributes override svg defaults", () => {
        registerIcon("test-g-override",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">' +
            '<g fill="#ff0000">' +
            '<rect x="2" y="2" width="20" height="20"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-override")).toBe(1)
    })

    test("items outside and inside g both parsed", () => {
        registerIcon("test-g-mixed",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="4" cy="4" r="2"/>' +
            '<g>' +
            '<rect x="8" y="8" width="8" height="8"/>' +
            '</g>' +
            '<line x1="20" y1="20" x2="24" y2="24"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-mixed")).toBe(3)
    })
})

// SVG Transform Tests (B3)

describe("SVG Transform Support", () => {
    test("icon with translate transform is parsed", () => {
        registerIcon("test-transform-translate",
            '<svg viewBox="0 0 24 24">' +
            '<rect x="0" y="0" width="10" height="10" transform="translate(5,5)"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-translate")).toBe(1)
    })

    test("icon with scale transform is parsed", () => {
        registerIcon("test-transform-scale",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="6" cy="6" r="3" transform="scale(2)"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-scale")).toBe(1)
    })

    test("icon with rotate transform is parsed", () => {
        registerIcon("test-transform-rotate",
            '<svg viewBox="0 0 24 24">' +
            '<rect x="2" y="2" width="20" height="20" transform="rotate(45, 12, 12)"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-rotate")).toBe(1)
    })

    test("icon with matrix transform is parsed", () => {
        registerIcon("test-transform-matrix",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M0 0h24v24H0z" transform="matrix(1,0,0,1,0,0)"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-matrix")).toBe(1)
    })

    test("g element with transform applies to children", () => {
        registerIcon("test-transform-g",
            '<svg viewBox="0 0 24 24">' +
            '<g transform="translate(2, 2)">' +
            '<circle cx="10" cy="10" r="5"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-g")).toBe(1)
    })

    test("compound transforms are supported", () => {
        registerIcon("test-transform-compound",
            '<svg viewBox="0 0 24 24">' +
            '<rect x="0" y="0" width="10" height="10" transform="translate(7,7) scale(1)"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-transform-compound")).toBe(1)
    })

    test("transform on icon renders with non-zero dimensions", () => {
        registerIcon("test-transform-render",
            '<svg viewBox="0 0 24 24">' +
            '<g transform="translate(2, 2)">' +
            '<rect x="0" y="0" width="20" height="20"/>' +
            '</g>' +
            '</svg>'
        )

        mountTestHarness(
            <Icon testID="transformed-icon" name="test-transform-render" size={24} />
        )
        advanceFrames(2)

        const rect = getRect("transformed-icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

// currentColor Inheritance Tests (B4)

describe("currentColor Inheritance", () => {
    test("multi-path icon with mixed currentColor and explicit fill", () => {
        registerIcon("test-mixed-color",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2L2 22h20z" fill="currentColor"/>' +
            '<circle cx="12" cy="14" r="3" fill="#ff0000"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-mixed-color")).toBe(2)
    })

    test("icon with currentColor stroke and explicit fill paths", () => {
        registerIcon("test-stroke-color",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<path d="M12 8v8" stroke="#ff0000"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-stroke-color")).toBe(2)
    })

    test("icon renders with currentColor override", () => {
        registerIcon("test-render-currentColor",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2L2 22h20z" fill="currentColor"/>' +
            '<rect x="8" y="14" width="8" height="4" fill="#ff0000"/>' +
            '</svg>'
        )

        mountTestHarness(
            <Icon testID="color-icon" name="test-render-currentColor" size={24} color="#00ff00" />
        )
        advanceFrames(2)

        const rect = getRect("color-icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })

    test("g element passes currentColor to children", () => {
        registerIcon("test-g-currentColor",
            '<svg viewBox="0 0 24 24">' +
            '<g fill="currentColor">' +
            '<circle cx="6" cy="12" r="4"/>' +
            '<circle cx="18" cy="12" r="4"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-currentColor")).toBe(2)
    })
})

// Lucide-style Icon Tests (real-world patterns)

describe("Lucide-style Icon Patterns", () => {
    test("Lucide circle icon parses correctly", () => {
        // Lucide "circle" icon pattern
        registerIcon("test-lucide-circle",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-lucide-circle")).toBe(1)
    })

    test("Lucide eye icon with mixed elements", () => {
        // Simplified version of Lucide's eye icon
        registerIcon("test-lucide-eye",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/>' +
            '<circle cx="12" cy="12" r="3"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-lucide-eye")).toBe(2)
    })

    test("Lucide square icon with rect element", () => {
        registerIcon("test-lucide-square",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-lucide-square")).toBe(1)
    })

    test("Lucide activity icon with polyline", () => {
        registerIcon("test-lucide-activity",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-lucide-activity")).toBe(1)
    })

    test("complex icon with path, circle, line renders", () => {
        registerIcon("test-complex-icon",
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<circle cx="11" cy="11" r="8"/>' +
            '<line x1="21" y1="21" x2="16.65" y2="16.65"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-complex-icon")).toBe(2)

        mountTestHarness(
            <Icon testID="complex-icon" name="test-complex-icon" size={24} color="#ffffff" />
        )
        advanceFrames(2)

        const rect = getRect("complex-icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

// Icon Accessibility Tests (B6)

describe("Icon Accessibility", () => {
    test("accessibilityLabel prop is accepted", () => {
        registerIcon("test-a11y-icon", TEST_SVG)

        mountTestHarness(
            <Icon
                testID="a11y-icon"
                name="test-a11y-icon"
                accessibilityLabel="Home"
            />
        )
        advanceFrames(2)

        // Verify the icon renders correctly with the label
        const rect = getRect("a11y-icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

// Review Fix Tests — nested <g>, fill-rule, malformed SVG, display:none

describe("Nested <g> Groups (Fix #3)", () => {
    test("3-level nested g elements parse correctly", () => {
        registerIcon("test-g-deep",
            '<svg viewBox="0 0 24 24">' +
            '<g>' +
            '<g>' +
            '<g>' +
            '<circle cx="12" cy="12" r="5"/>' +
            '</g>' +
            '</g>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-deep")).toBe(1)
    })

    test("sibling g elements with nested children", () => {
        registerIcon("test-g-siblings",
            '<svg viewBox="0 0 24 24">' +
            '<g><circle cx="4" cy="12" r="3"/></g>' +
            '<g><circle cx="12" cy="12" r="3"/></g>' +
            '<g><circle cx="20" cy="12" r="3"/></g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-siblings")).toBe(3)
    })

    test("nested g elements with shapes between closing tags", () => {
        registerIcon("test-g-between",
            '<svg viewBox="0 0 24 24">' +
            '<g>' +
            '<g><circle cx="6" cy="12" r="3"/></g>' +
            '<rect x="10" y="10" width="4" height="4"/>' +
            '</g>' +
            '<line x1="20" y1="2" x2="20" y2="22"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-between")).toBe(3)
    })
})

describe("fill-rule Support (Fix #4)", () => {
    test("icon with fill-rule evenodd is parsed", () => {
        registerIcon("test-fillrule-evenodd",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2L2 22h20z" fill-rule="evenodd" fill="currentColor"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-fillrule-evenodd")).toBe(1)
    })

    test("icon with fill-rule in style attribute is parsed", () => {
        registerIcon("test-fillrule-style",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2L2 22h20z" style="fill-rule:evenodd" fill="currentColor"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-fillrule-style")).toBe(1)
    })

    test("fill-rule evenodd icon renders at correct size", () => {
        registerIcon("test-fillrule-render",
            '<svg viewBox="0 0 24 24">' +
            '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4z" fill-rule="evenodd" fill="currentColor"/>' +
            '</svg>'
        )

        mountTestHarness(
            <Icon testID="evenodd-icon" name="test-fillrule-render" size={24} color="#ffffff" />
        )
        advanceFrames(2)

        const rect = getRect("evenodd-icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })
})

describe("display/visibility Handling (Fix #12)", () => {
    test("display=none element is skipped", () => {
        registerIcon("test-display-none",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<rect x="2" y="2" width="20" height="20" display="none"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-display-none")).toBe(1)
    })

    test("visibility=hidden element is skipped", () => {
        registerIcon("test-vis-hidden",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<rect x="2" y="2" width="20" height="20" visibility="hidden"/>' +
            '</svg>'
        )
        expect(getIconPathCount("test-vis-hidden")).toBe(1)
    })

    test("display=none on g element skips all children", () => {
        registerIcon("test-g-display-none",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<g display="none">' +
            '<rect x="2" y="2" width="20" height="20"/>' +
            '<line x1="2" y1="2" x2="22" y2="22"/>' +
            '</g>' +
            '</svg>'
        )
        expect(getIconPathCount("test-g-display-none")).toBe(1)
    })
})

describe("Malformed SVG Robustness (Fix #2)", () => {
    test("empty string produces no paths", () => {
        registerIcon("test-empty-svg", "")
        expect(getIconPathCount("test-empty-svg")).toBe(0)
    })

    test("garbage input produces no paths", () => {
        registerIcon("test-garbage", "not svg at all")
        expect(getIconPathCount("test-garbage")).toBe(0)
    })

    test("svg with no elements produces no paths", () => {
        registerIcon("test-empty-body", '<svg viewBox="0 0 24 24"></svg>')
        expect(getIconPathCount("test-empty-body")).toBe(0)
    })

    test("svg with empty path d produces no paths", () => {
        registerIcon("test-empty-path", '<svg viewBox="0 0 24 24"><path d=""/></svg>')
        expect(getIconPathCount("test-empty-path")).toBe(0)
    })
})

// Icon Component Rendering Tests

describe("Icon Component - Rendering", () => {
    beforeEach(() => {
        registerIcon("test-render-icon", TEST_SVG)
    })

    test("Icon renders with name prop", () => {
        mountTestHarness(
            <Icon testID="icon" name="test-render-icon" />
        )
        advanceFrames(2)

        const rect = getRect("icon")
        expect(rect.width).toBeGreaterThan(0)
        expect(rect.height).toBeGreaterThan(0)
    })

    test("Icon uses default size of 24", () => {
        mountTestHarness(
            <Icon testID="icon" name="test-render-icon" />
        )
        advanceFrames(2)

        const rect = getRect("icon")
        expect(rect.width).toBe(24)
        expect(rect.height).toBe(24)
    })

    test("size prop is applied", () => {
        mountTestHarness(
            <View style={{ flexDirection: "row" }}>
                <Icon testID="icon-16" name="test-render-icon" size={16} />
                <Icon testID="icon-32" name="test-render-icon" size={32} />
            </View>
        )
        advanceFrames(2)

        const rect16 = getRect("icon-16")
        const rect32 = getRect("icon-32")
        expect(rect16.width).toBe(16)
        expect(rect16.height).toBe(16)
        expect(rect32.width).toBe(32)
        expect(rect32.height).toBe(32)
    })

    test("multiple icons render side by side", () => {
        registerIcon("test-side-a", TEST_SVG)
        registerIcon("test-side-b", TEST_SVG_MULTI)

        mountTestHarness(
            <View style={{ flexDirection: "row" }}>
                <Icon testID="icon-a" name="test-side-a" size={20} />
                <Icon testID="icon-b" name="test-side-b" size={20} />
            </View>
        )
        advanceFrames(2)

        const rectA = getRect("icon-a")
        const rectB = getRect("icon-b")
        // Both should render
        expect(rectA.width).toBe(20)
        expect(rectB.width).toBe(20)
        // B should be to the right of A
        expect(rectB.x).toBeGreaterThan(rectA.x)
    })

    test("shape-based icon renders at correct size", () => {
        registerIcon("test-shape-render",
            '<svg viewBox="0 0 24 24">' +
            '<circle cx="12" cy="12" r="10"/>' +
            '<rect x="8" y="8" width="8" height="8"/>' +
            '</svg>'
        )

        mountTestHarness(
            <Icon testID="shape-icon" name="test-shape-render" size={32} />
        )
        advanceFrames(2)

        const rect = getRect("shape-icon")
        expect(rect.width).toBe(32)
        expect(rect.height).toBe(32)
    })
})
