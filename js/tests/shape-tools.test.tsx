// Polygon and Star tools: drawn like Rectangle and Ellipse (a drag box, Shift
// for the regular form, Alt from the centre), with sides, points and depth
// from the left-rail ShapeToolbar through ShapeOptionsContext. The geometry
// is pinned in vector-shapes.test.tsx, snapping in frame-snap-e2e.test.tsx.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, elementExists, click, clickAt, getRect, clearInput, type, pressKey, getText, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { ShapeOptionsContext } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath, GraphNode } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { ShapeToolbar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { AppOverlayProvider } from "../src/components"
import { SettingsProvider } from "../src/settings"
import type { ShapeOptions } from "../src/vector"

const SHIFT = { modifiers: magerie.Modifier.Shift }

function mount(log: NodeGraphAction[], tool: DesignTool, options?: ShapeOptions, nodes: GraphNode[] = []) {
    magerie.setWindowSize?.(800, 600)
    const graph = <NodeGraphWithProviders
        initialGraph={{ nodes, connections: [] }}
        onAction={(a: NodeGraphAction) => log.push(a)}
        activeDesignTool={tool}
    />
    mountTestHarness(options ? <ShapeOptionsContext.Provider value={options}>{graph}</ShapeOptionsContext.Provider> : graph)
    advanceFrames(2)
}

function drag(from: [number, number], to: [number, number], m?: { modifiers: number }) {
    const modifiers = m?.modifiers
    pointerSequence([
        { type: "down", x: from[0], y: from[1], modifiers },
        { type: "move", x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2, modifiers },
        { type: "move", x: to[0], y: to[1], modifiers },
        { type: "up", x: to[0], y: to[1], modifiers },
    ])
    advanceFrames(2)
}

function added(log: NodeGraphAction[]): VectorPath {
    const adds = log.filter((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
    expect(adds).toHaveLength(1)
    return adds[0].path
}

const bounds = (p: VectorPath): number[] => {
    const xs = p.anchors.map(a => a.x)
    const ys = p.anchors.map(a => a.y)
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(v => Math.round(v * 1000) / 1000)
}

describe("shape tools - polygon", () => {
    test("the polygon tool drags out a closed triangle filling the drag box", () => {
        const log: NodeGraphAction[] = []
        mount(log, "polygon")
        drag([100, 100], [300, 220])
        const p = added(log)
        expect(p.closed).toBe(true)
        expect(p.anchors).toHaveLength(3)
        expect(p.anchors.every(a => a.corner === true)).toBe(true)
        expect(bounds(p)).toEqual([100, 100, 300, 220])
    })

    test("it draws the sides the context gives", () => {
        const log: NodeGraphAction[] = []
        mount(log, "polygon", { sides: 6 })
        drag([100, 100], [300, 220])
        expect(added(log).anchors).toHaveLength(6)
    })

    test("Shift draws it regular: every side the same length", () => {
        const log: NodeGraphAction[] = []
        mount(log, "polygon", { sides: 5 })
        drag([100, 100], [300, 160], SHIFT)
        const a = added(log).anchors
        const e = a.map((p, i) => { const q = a[(i + 1) % a.length]; return Math.hypot(q.x - p.x, q.y - p.y) })
        expect(e.every(l => Math.abs(l - e[0]) < 1e-3)).toBe(true)
    })

    test("a preview follows the drag before the release", () => {
        const log: NodeGraphAction[] = []
        mount(log, "polygon")
        pointerSequence([
            { type: "down", x: 100, y: 100 },
            { type: "move", x: 240, y: 200 },
        ])
        advanceFrames(2)
        expect(elementExists("vector-current-path")).toBe(true)
        pointerSequence([{ type: "up", x: 240, y: 200 }])
    })
})

describe("shape tools - the W x H label while drawing", () => {
    // A Frame at (100, 100), 400 x 300, so the draw has a snap session and
    // its live label (world = screen).
    const vf: GraphNode = {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
    const fmt = (v: number) => String(Math.round(v * 10) / 10)

    test("a Shift hexagon's label is the box it commits (the sides reach the label too)", () => {
        // Red before: the label drew a default triangle, 80 x 69.3, under
        // a hexagon that commits 80 x 92.4.
        const log: NodeGraphAction[] = []
        mount(log, "polygon", { sides: 6 }, [vf])
        const modifiers = SHIFT.modifiers
        pointerSequence([
            { type: "down", x: 260, y: 340, modifiers },
            { type: "move", x: 300, y: 350, modifiers },
            { type: "move", x: 340, y: 360, modifiers },
        ])
        const shown = getText("frame-size-label-text")
        pointerSequence([{ type: "up", x: 340, y: 360, modifiers }])
        const b = bounds(added(log))
        expect(shown).toBe(`${fmt(b[2] - b[0])} × ${fmt(b[3] - b[1])}`)
    })
})

describe("shape tools - star", () => {
    test("the star tool drags out a closed five-point star filling the drag box", () => {
        const log: NodeGraphAction[] = []
        mount(log, "star")
        drag([100, 100], [300, 300])
        const p = added(log)
        expect(p.closed).toBe(true)
        expect(p.anchors).toHaveLength(10)
        expect(bounds(p)).toEqual([100, 100, 300, 300])
    })

    test("it draws the points and depth the context gives", () => {
        const log: NodeGraphAction[] = []
        mount(log, "star", { points: 8, innerRatio: 0.5 })
        drag([100, 100], [300, 300], SHIFT)
        const a = added(log).anchors
        expect(a).toHaveLength(16)
        const tips = a.filter((_, i) => i % 2 === 0)
        const cx = tips.reduce((t, p) => t + p.x, 0) / tips.length
        const cy = tips.reduce((t, p) => t + p.y, 0) / tips.length
        const R = Math.hypot(tips[0].x - cx, tips[0].y - cy)
        expect(Math.abs(Math.hypot(a[1].x - cx, a[1].y - cy) / R - 0.5) < 1e-3).toBe(true)
    })
})

function ToolbarHarness({ variant, log }: { variant: "polygon" | "star"; log: Partial<ShapeOptions>[] }) {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <AppOverlayProvider>
                    <View style={{ width: 400, height: 800 }}>
                        <ShapeToolbar
                            variant={variant}
                            options={{ sides: 5, points: 5, innerRatio: 0.382 }}
                            onChange={p => log.push(p)}
                            titlebarHeight={0}
                        />
                    </View>
                </AppOverlayProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("shape tools - left rail", () => {
    test("the polygon rail offers sides and sets the one pressed", () => {
        const log: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="polygon" log={log} />)
        for (const n of [3, 4, 5, 6, 8]) expect(elementExists(`shape-toolbar-sides-${n}`)).toBe(true)
        expect(elementExists("shape-toolbar-points-5")).toBe(false)
        click("shape-toolbar-sides-6")
        expect(log).toEqual([{ sides: 6 }])
    })

    test("the star rail offers points and depths and sets the one pressed", () => {
        const log: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="star" log={log} />)
        for (const n of [4, 5, 6, 8]) expect(elementExists(`shape-toolbar-points-${n}`)).toBe(true)
        expect(elementExists("shape-toolbar-sides-3")).toBe(false)
        click("shape-toolbar-points-8")
        click("shape-toolbar-depth-0.55")
        expect(log).toEqual([{ points: 8 }, { innerRatio: 0.55 }])
    })

    // The field under the presets: any count, through the shared NumberControl.
    const typeOver = (valueTestID: string, text: string) => {
        const r = getRect(valueTestID)
        clickAt(r.x + r.width / 2, r.y + r.height / 2)
        flushAll(); advanceFrames(2); flushAll()
        expect(elementExists("number-control-edit")).toBe(true)
        clearInput("number-control-edit")
        type("number-control-edit", text)
        pressKey("Enter", "Enter")
        flushAll(); advanceFrames(2); flushAll()
    }

    test("the field takes a count the presets don't offer: 7 sides, 12 points", () => {
        const log: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="polygon" log={log} />)
        typeOver("shape-toolbar-sides-value", "7")
        expect(log).toEqual([{ sides: 7 }])
        const starLog: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="star" log={starLog} />)
        typeOver("shape-toolbar-points-value", "12")
        expect(starLog).toEqual([{ points: 12 }])
    })

    test("the field rounds, and clamps to 3 to 60", () => {
        const log: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="polygon" log={log} />)
        typeOver("shape-toolbar-sides-value", "100")
        typeOver("shape-toolbar-sides-value", "2")
        typeOver("shape-toolbar-sides-value", "6.4")
        expect(log).toEqual([{ sides: 60 }, { sides: 3 }, { sides: 6 }])
    })

    test("the field takes math: 4+3 is 7 sides, *2 doubles the shown 5", () => {
        const log: Partial<ShapeOptions>[] = []
        mountTestHarness(<ToolbarHarness variant="polygon" log={log} />)
        typeOver("shape-toolbar-sides-value", "4+3")
        typeOver("shape-toolbar-sides-value", "*2")
        expect(log).toEqual([{ sides: 7 }, { sides: 10 }])
    })
})
