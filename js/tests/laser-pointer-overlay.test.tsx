// Laser Pointer Overlay Tests
// Covers stroke creation while drawing, fade-on-release lifecycle, multiple
// concurrent strokes, gating when the tool is inactive, and cleanup when the
// tool is deactivated mid-stroke.

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    pointerSequence,
    primaryModifier,
    getRect,
    readRegion,
} from "./framework"
import { clipboardPngSize, expectedCaptureEdge, visualTokens } from "./laser-capture-utils"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const HARNESS_WIDTH = 800
const HARNESS_HEIGHT = 600

// Needs to match FADE_DURATION_MS + cleanup buffer in LaserPointerOverlay.tsx.
const FADE_BUFFER_FRAMES = 60 // 60 * 16ms = 960ms — covers 800ms fade + 50ms buffer

function LaserHarness({ initialTool, graph, initialViewport }: { initialTool: DesignTool | null; graph?: Graph; initialViewport?: { x: number; y: number; scale: number } }) {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="laser-harness-root"
                        style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={graph ?? { nodes: [], connections: [] }}
                            activeDesignTool={initialTool}
                            initialViewport={initialViewport}
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

// Host that can switch the design tool from the outside, to exercise the
// mid-stroke deactivation effect.
function SwitchableLaserHarness({ initialTool }: { initialTool: DesignTool | null }) {
    const [tool] = useState<DesignTool | null>(initialTool)
    return <LaserHarness initialTool={tool} />
}

function drawStroke(points: Array<[number, number]>): void {
    if (points.length === 0) return
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; i++) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }], { flush: "none" })
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
}

function beginStroke(points: Array<[number, number]>): void {
    if (points.length === 0) return
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; i++) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }], { flush: "none" })
    }
    flushAll()
}

function countLaserStrokes(): number {
    const ids = magerie.getRegisteredTestIds?.() ?? []
    return ids.filter((id: string) => id.startsWith("laser-stroke-core-")).length
}

// Mounting

describe("LaserPointerOverlay - Layer mounting", () => {
    test("strokes layer and input layer mount when tool is active", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        expect(elementExists("laser-pointer-strokes-layer")).toBe(true)
        expect(elementExists("laser-pointer-input-layer")).toBe(true)
    })

    test("layers also mount when the tool is inactive (just passive)", () => {
        mountTestHarness(<LaserHarness initialTool={null} />)
        advanceFrames(2)
        expect(elementExists("laser-pointer-strokes-layer")).toBe(true)
        expect(elementExists("laser-pointer-input-layer")).toBe(true)
    })
})

// Drawing — active stroke visibility

describe("LaserPointerOverlay - Drawing", () => {
    test("a stroke is visible during an in-progress drag", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        expect(countLaserStrokes()).toBe(0)

        beginStroke([[150, 200], [170, 210], [200, 220]])
        advanceFrames(2)

        expect(countLaserStrokes()).toBe(1)
    })

    test("stroke persists immediately after pointer-up (fading, not yet removed)", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)

        drawStroke([[200, 200], [220, 210], [240, 220]])
        // Right after pointer-up the fade is just starting.
        expect(countLaserStrokes()).toBe(1)
    })
})

// Fade lifecycle

describe("LaserPointerOverlay - Fade lifecycle", () => {
    test("stroke is removed after the fade duration elapses", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)

        drawStroke([[150, 200], [170, 210], [200, 220]])
        expect(countLaserStrokes()).toBe(1)

        // Advance past fade duration + cleanup buffer.
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
    })

    test("multiple concurrent fading strokes are independent", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)

        // Draw three strokes with a small gap so React reconciles between them
        // but not enough for any to complete their fade (600ms).
        drawStroke([[100, 100], [120, 110]])
        advanceFrames(2)
        drawStroke([[200, 200], [220, 210]])
        advanceFrames(2)
        drawStroke([[300, 300], [320, 310]])
        advanceFrames(2)

        // All three should currently be on-screen and fading in parallel.
        expect(countLaserStrokes()).toBe(3)

        // After the fade window, all should be gone together.
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
    })

    test("drawing a new stroke before the previous has faded works", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)

        drawStroke([[100, 100], [120, 110]])
        // Partway through the first stroke's fade, draw a second one.
        advanceFrames(15) // ~240ms into the 600ms fade
        expect(countLaserStrokes()).toBe(1)

        drawStroke([[300, 300], [320, 310]])
        advanceFrames(2)
        // Both strokes coexist: the first is still mid-fade, the second just released.
        expect(countLaserStrokes()).toBe(2)
    })
})

// Tool gating

describe("LaserPointerOverlay - Tool gating", () => {
    test("no stroke is created when the tool is inactive", () => {
        mountTestHarness(<LaserHarness initialTool={null} />)
        advanceFrames(2)

        drawStroke([[150, 200], [170, 210], [200, 220]])
        advanceFrames(2)

        expect(countLaserStrokes()).toBe(0)
    })

    test("switching away from the tool does not leave laser strokes in active state forever", () => {
        // Start with the tool active and draw a stroke. Even after the fade
        // completes, no stroke should remain — the cleanup path must run.
        mountTestHarness(<SwitchableLaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)

        drawStroke([[150, 200], [170, 210]])
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
    })
})

// Cmd held: the strokes stay; Cmd released: the window goes to the clipboard
// as a PNG (no file), then they fade.

describe("LaserPointerOverlay - Alt holds, release copies the window", () => {
    test("strokes drawn with Alt held outlast the fade; releasing copies a PNG of the window, then they fade", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(1)
        drawStroke([[150, 200], [170, 210], [200, 220]])
        drawStroke([[300, 300], [330, 320], [360, 330]])
        advanceFrames(FADE_BUFFER_FRAMES)
        // Held: both still there, well past the normal fade.
        expect(countLaserStrokes()).toBe(2)

        const before = magerie.getClipboardChangeCount()
        magerie.injectModifierState(0)
        advanceFrames(1)
        expect(magerie.getClipboardChangeCount()).toBeGreaterThan(before)
        expect(magerie.hasClipboardImage()).toBe(true)
        const size = clipboardPngSize()
        expect(size).not.toBe(null)
        // The window at its device pixels, up to 2000 px on its longest edge
        // and 4,784 visual tokens: what a paste into Claude Code keeps.
        expect(Math.max(size!.width, size!.height)).toBe(expectedCaptureEdge())
        expect(visualTokens(size!)).toBeLessThan(4785)
        expect(Math.min(size!.width, size!.height)).toBeGreaterThan(100)

        // Then the strokes fade as usual.
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
    })

    test("Alt pressed and released with no stroke drawn leaves the clipboard alone", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        // Liveness: the same press with a stroke does copy (test above).
        const before = magerie.getClipboardChangeCount()
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(1)
        magerie.injectModifierState(0)
        advanceFrames(1)
        expect(magerie.getClipboardChangeCount()).toBe(before)
    })

    test("a stroke drawn before Alt goes down fades as usual and is not held", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        drawStroke([[150, 200], [170, 210], [200, 220]])
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
        const before = magerie.getClipboardChangeCount()
        magerie.injectModifierState(0)
        advanceFrames(1)
        expect(magerie.getClipboardChangeCount()).toBe(before)
    })
    test("an Alt-drag over a node draws: the node stays put and is not duplicated", () => {
        const graph = { nodes: [createGraphNode({ type: "math", id: "m0", x: 120, y: 120 })], connections: [] } as unknown as Graph
        mountTestHarness(<LaserHarness initialTool="laser-pointer" graph={graph} />)
        advanceFrames(2)
        const before = getRect("node-m0")
        const from = { x: before.x + before.width / 2, y: before.y + 20 }
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(1)
        const alt = magerie.Modifier.Alt
        pointerSequence([{ type: "down", x: from.x, y: from.y, modifiers: alt }], { flush: "none" })
        for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x: from.x + i * 30, y: from.y + i * 20, modifiers: alt }], { flush: "none" })
        pointerSequence([{ type: "up", x: from.x + 180, y: from.y + 120, modifiers: alt }])
        advanceFrames(FADE_BUFFER_FRAMES)
        // Held, so the stroke drawn over the node is still there.
        expect(countLaserStrokes()).toBe(1)
        const after = getRect("node-m0")
        expect([after.x, after.y]).toEqual([before.x, before.y])
        // An Alt-drag on a node otherwise drags a copy, which is then the
        // selection; here nothing was picked up or selected.
        const debug = getNodeGraphDebugState()
        expect(debug.selectedNodeIds).toEqual([])
        expect(debug.dragType).toBe("idle")
        magerie.injectModifierState(0)
        advanceFrames(FADE_BUFFER_FRAMES)
    })

    test("Cmd no longer holds: strokes drawn with it fade, and its release copies nothing", () => {
        mountTestHarness(<LaserHarness initialTool="laser-pointer" />)
        advanceFrames(2)
        // Liveness: the same strokes with Alt held stay (the first test).
        magerie.injectModifierState(primaryModifier())
        advanceFrames(1)
        drawStroke([[150, 200], [170, 210], [200, 220]])
        advanceFrames(FADE_BUFFER_FRAMES)
        expect(countLaserStrokes()).toBe(0)
        const before = magerie.getClipboardChangeCount()
        magerie.injectModifierState(0)
        advanceFrames(1)
        expect(magerie.getClipboardChangeCount()).toBe(before)
    })
})

// The board laser is a pointer, not ink: its stroke looks the same at any
// zoom. The strokes sit inside the board's scale, so a width or a pad in board
// units would grow and shrink with it.

/** Draws left to right along screen row `y` and keeps the pointer down, so the
 *  stroke stays at full strength while it is read. Moves 18 ms of WALL clock
 *  apart: the overlay keeps a point at most every 16 ms by Date.now(), which
 *  the test clock does not move (laser-capture-views.test.tsx). */
function holdHorizontalStroke(y: number): void {
    pointerSequence([{ type: "down", x: 200, y }], { flush: "none" })
    for (let i = 1; i <= 8; i++) {
        const t0 = Date.now()
        while (Date.now() - t0 < 18) { /* spin: the gate reads Date.now() */ }
        pointerSequence([{ type: "move", x: 200 + i * 50, y }])
    }
    advanceFrames(2)
}

function releaseStroke(y: number): void {
    pointerSequence([{ type: "up", x: 600, y }])
    advanceFrames(FADE_BUFFER_FRAMES)
}

/** Across the stroke at x = 400, every device pixel from 20 points above its
 *  centre to 20 below: how many rows the white core covers, and each row's
 *  redness (red over the larger of green and blue), the glow's profile. */
function strokeProfile(y: number): { core: number; red: number[] } {
    const px = readRegion({ x: 400, y: y - 20, width: 1, height: 40 }, { device: true })
    let core = 0
    const red: number[] = []
    for (let row = 0; row < px.height; row++) {
        const p = px.at(0, row)
        if (Math.min(p.r, p.g, p.b) > 200) core++
        red.push(Math.max(0, p.r - Math.max(p.g, p.b)))
    }
    return { core, red }
}

function profileAtZoom(scale: number, y: number): { core: number; red: number[] } {
    mountTestHarness(<LaserHarness initialTool="laser-pointer" initialViewport={{ x: 0, y: 0, scale }} />)
    advanceFrames(2)
    holdHorizontalStroke(y)
    expect(countLaserStrokes()).toBe(1)
    const profile = strokeProfile(y)
    releaseStroke(y)
    return profile
}

function maxRowDifference(a: number[], b: number[]): number {
    let max = 0
    for (let i = 0; i < Math.max(a.length, b.length); i++) max = Math.max(max, Math.abs((a[i] ?? 0) - (b[i] ?? 0)))
    return max
}

describe("LaserPointerOverlay - the stroke is the same size at any zoom", () => {
    test("the core covers the same screen rows at zoom 0.5, 1 and 3", () => {
        const at1 = profileAtZoom(1, 300)
        // Liveness: the read crosses the drawn core.
        expect(at1.core).toBeGreaterThan(0)
        for (const scale of [0.5, 3]) {
            const at = profileAtZoom(scale, 300)
            expect(Math.abs(at.core - at1.core)).toBeLessThanOrEqual(1)
        }
    })

    test("the glow reaches as far on screen at zoom 0.5, 1 and 3", () => {
        const at1 = profileAtZoom(1, 300)
        expect(Math.max(...at1.red)).toBeGreaterThan(60)
        for (const scale of [0.5, 3]) {
            expect(maxRowDifference(profileAtZoom(scale, 300).red, at1.red)).toBeLessThanOrEqual(24)
        }
    })

    test("at the farthest zoom out, a stroke near its box's edge keeps the whole glow", () => {
        // Board y 3880 at zoom 0.05 is screen row 194, 40 board units below a
        // 128-unit line: an old box, padded in board units, started at that line.
        const y = 194
        const near = profileAtZoom(0.05, y)
        const at1 = profileAtZoom(1, y)
        expect(Math.max(...at1.red)).toBeGreaterThan(60)
        expect(maxRowDifference(near.red, at1.red)).toBeLessThanOrEqual(24)
    })
})
