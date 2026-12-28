// Pen Tool Tests
// Covers PenOverlay drawing, tool gating, action emission, and stroke persistence
// shape.

import React, { useCallback, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    elementExists,
    click,
    getText,
    pointerSequence,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { NodeGraph, strokeToPolylinePath, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { PenStroke } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

// Harness

const HARNESS_WIDTH = 800
const HARNESS_HEIGHT = 600

interface ActionLog {
    actions: NodeGraphAction[]
}

function makeEmptyGraph(): Graph {
    return { nodes: [], connections: [] }
}

function PenHarness({
    initialTool,
    log,
    seedStrokes,
}: {
    initialTool: DesignTool | null
    log?: ActionLog
    seedStrokes?: PenStroke[]
}) {
    const [graph, setGraph] = useState<Graph>(() =>
        seedStrokes && seedStrokes.length > 0
            ? { nodes: [], connections: [], annotations: { strokes: seedStrokes } }
            : makeEmptyGraph(),
    )

    const handleAction = useCallback((action: NodeGraphAction) => {
        if (log) log.actions.push(action)
        // Mirror the useGraphActions applyAction behaviour just for the
        // annotation actions the pen tool emits. This lets us inspect the
        // resulting graph shape without pulling the full useGraphActions hook
        // into the test.
        if (action.type === "addStroke") {
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: [...(g.annotations?.strokes ?? []), action.stroke],
                },
            }))
        } else if (action.type === "removeStroke") {
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: (g.annotations?.strokes ?? []).filter(s => s.id !== action.strokeId),
                },
            }))
        }
    }, [log])

    const strokes = graph.annotations?.strokes ?? []
    const lastStroke = strokes[strokes.length - 1]

    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="pen-harness-root"
                        style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            activeDesignTool={initialTool}
                        />
                        <Text testID="debug-stroke-count" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(strokes.length)}
                        </Text>
                        <Text testID="debug-last-stroke-points" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(lastStroke?.points.length ?? 0)}
                        </Text>
                        <Text testID="debug-last-stroke-id" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {lastStroke?.id ?? ""}
                        </Text>
                        <Text testID="debug-last-stroke-first-x" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(lastStroke?.points[0]?.x ?? 0)}
                        </Text>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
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

// Overlay rendering

describe("PenOverlay - Layer rendering", () => {
    test("pen-strokes-layer and pen-input-layer mount with NodeGraph", () => {
        mountTestHarness(<PenHarness initialTool="pen" />)
        advanceFrames(2)
        expect(elementExists("pen-strokes-layer")).toBe(true)
        expect(elementExists("pen-input-layer")).toBe(true)
    })

    test("layers also mount when the design tool is inactive", () => {
        mountTestHarness(<PenHarness initialTool={null} />)
        advanceFrames(2)
        expect(elementExists("pen-strokes-layer")).toBe(true)
        expect(elementExists("pen-input-layer")).toBe(true)
    })
})

// Drawing

describe("PenOverlay - Drawing strokes", () => {
    test("a drag over the canvas commits a stroke", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PenHarness initialTool="pen" log={log} />)
        advanceFrames(2)

        drawStroke([[120, 150], [140, 160], [160, 180], [200, 210]])
        advanceFrames(2)

        expect(getText("debug-stroke-count")).toBe("1")
        expect(Number(getText("debug-last-stroke-points"))).toBeGreaterThan(0)
        expect(getText("debug-last-stroke-id").startsWith("stroke-")).toBe(true)

        const addActions = log.actions.filter(a => a.type === "addStroke")
        expect(addActions).toHaveLength(1)
    })

    test("drawing several strokes accumulates them", () => {
        mountTestHarness(<PenHarness initialTool="pen" />)
        advanceFrames(2)

        drawStroke([[100, 100], [110, 110]])
        advanceFrames(2)
        drawStroke([[200, 200], [220, 230]])
        advanceFrames(2)
        drawStroke([[300, 300], [340, 360]])
        advanceFrames(2)

        expect(getText("debug-stroke-count")).toBe("3")
    })

    test("first sampled point lands in world coordinates", () => {
        // With an empty graph and the default viewport (0, 0, scale=1), world
        // space equals container space, so pointer (150, 180) → stroke point
        // (150, 180).
        mountTestHarness(<PenHarness initialTool="pen" />)
        advanceFrames(2)

        drawStroke([[150, 180], [200, 200]])
        advanceFrames(2)

        expect(getText("debug-last-stroke-first-x")).toBe("150")
    })
})

// Gating

describe("PenOverlay - Tool gating", () => {
    test("pointer input does not create strokes when the pen tool is inactive", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PenHarness initialTool={null} log={log} />)
        advanceFrames(2)

        drawStroke([[120, 150], [140, 160], [160, 180]])
        advanceFrames(2)

        expect(getText("debug-stroke-count")).toBe("0")
        expect(log.actions.filter(a => a.type === "addStroke")).toHaveLength(0)
    })
})

// Initial graph rehydration

describe("PenOverlay - Initial graph rehydration", () => {
    test("pre-existing strokes from initialGraph render on mount", () => {
        const strokes: PenStroke[] = [
            {
                id: "seed-1",
                points: [
                    { x: 10, y: 10, pressure: 0.5 },
                    { x: 30, y: 30, pressure: 0.5 },
                    { x: 50, y: 45, pressure: 0.5 },
                ],
                color: "#ff00ff",
                size: 6,
            },
            {
                id: "seed-2",
                points: [
                    { x: 100, y: 100, pressure: 0.5 },
                    { x: 140, y: 120, pressure: 0.5 },
                ],
                color: "#00ffff",
                size: 4,
            },
        ]
        mountTestHarness(<PenHarness initialTool="pen" seedStrokes={strokes} />)
        advanceFrames(2)

        expect(getText("debug-stroke-count")).toBe("2")
    })
})

// Persistence shape

describe("Graph annotations - shape", () => {
    test("addStroke action carries a stroke with points, color, and size", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PenHarness initialTool="pen" log={log} />)
        advanceFrames(2)

        drawStroke([[100, 100], [150, 160]])
        advanceFrames(2)

        const addActions = log.actions.filter((a): a is Extract<NodeGraphAction, { type: "addStroke" }> => a.type === "addStroke")
        expect(addActions).toHaveLength(1)

        const stroke = addActions[0].stroke
        expect(typeof stroke.id).toBe("string")
        expect(stroke.id.length).toBeGreaterThan(0)
        expect(stroke.color.startsWith("#")).toBe(true)
        expect(stroke.size).toBeGreaterThan(0)
        expect(Array.isArray(stroke.points)).toBe(true)
        expect(stroke.points.length).toBeGreaterThanOrEqual(2)
        // Each point has x, y, pressure
        for (const p of stroke.points) {
            expect(typeof p.x).toBe("number")
            expect(typeof p.y).toBe("number")
        }
    })
})

// strokeToPolylinePath - lightweight preview path

describe("strokeToPolylinePath", () => {
    test("empty stroke returns empty string", () => {
        const stroke: PenStroke = { id: "empty", points: [], color: "#fff", size: 4 }
        expect(strokeToPolylinePath(stroke)).toBe("")
    })

    test("single point renders as zero-length line (round-cap dot)", () => {
        const stroke: PenStroke = {
            id: "dot",
            points: [{ x: 10, y: 20 }],
            color: "#fff",
            size: 4,
        }
        expect(strokeToPolylinePath(stroke)).toBe("M 10 20 L 10 20")
    })

    test("two points render as a single line", () => {
        const stroke: PenStroke = {
            id: "line",
            points: [{ x: 10, y: 20 }, { x: 30, y: 40 }],
            color: "#fff",
            size: 4,
        }
        expect(strokeToPolylinePath(stroke)).toBe("M 10 20 L 30 40")
    })

    test("3+ points smooth via quadratic Béziers through midpoints", () => {
        const stroke: PenStroke = {
            id: "smooth",
            points: [
                { x: 10, y: 20 },
                { x: 30, y: 40 },
                { x: 50, y: 30 },
            ],
            color: "#fff",
            size: 4,
        }
        // M P0 Q P1 mid(P1,P2) L P2
        // mid((30,40),(50,30)) = (40, 35)
        expect(strokeToPolylinePath(stroke)).toBe("M 10 20 Q 30 40 40 35 L 50 30")
    })

    test("path has one Q block covering the middle samples", () => {
        const stroke: PenStroke = {
            id: "multi",
            points: [
                { x: 0, y: 0 },
                { x: 10, y: 0 },
                { x: 20, y: 10 },
                { x: 30, y: 10 },
                { x: 40, y: 20 },
            ],
            color: "#fff",
            size: 4,
        }
        const d = strokeToPolylinePath(stroke)
        // Sanity: one M, one Q, one L
        expect((d.match(/M/g) || []).length).toBe(1)
        expect((d.match(/Q/g) || []).length).toBe(1)
        expect((d.match(/L/g) || []).length).toBe(1)
        // Ends at the final sample
        expect(d.endsWith("L 40 20")).toBe(true)
    })

})

// Undo/redo through useGraphActions

function PenHarnessWithHistory() {
    const { graph, handleAction, undo, redo } = useGraphActions(makeEmptyGraph())
    const strokes = graph.annotations?.strokes ?? []
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="pen-harness-root"
                        style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            activeDesignTool="pen"
                        />
                        <Text testID="debug-stroke-count" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(strokes.length)}
                        </Text>
                        <Pressable testID="undo-btn" style={{ position: "absolute", top: 0, left: 0, width: 40, height: 20 }} onPress={undo}>
                            <Text style={{ color: "#fff" }}>undo</Text>
                        </Pressable>
                        <Pressable testID="redo-btn" style={{ position: "absolute", top: 0, left: 50, width: 40, height: 20 }} onPress={redo}>
                            <Text style={{ color: "#fff" }}>redo</Text>
                        </Pressable>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("Pen strokes - undo/redo", () => {
    test("undo removes the most recent stroke, redo restores it", () => {
        mountTestHarness(<PenHarnessWithHistory />)
        advanceFrames(2)

        // Draw two strokes — use coordinates outside the undo/redo buttons at top-left
        drawStroke([[200, 200], [220, 220]])
        advanceFrames(2)
        drawStroke([[300, 300], [320, 320]])
        advanceFrames(2)
        expect(getText("debug-stroke-count")).toBe("2")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("debug-stroke-count")).toBe("1")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("debug-stroke-count")).toBe("0")

        click("redo-btn")
        advanceFrames(2)
        expect(getText("debug-stroke-count")).toBe("1")

        click("redo-btn")
        advanceFrames(2)
        expect(getText("debug-stroke-count")).toBe("2")
    })
})

// JSON round-trip - strokes are save/load safe

describe("Graph annotations - JSON round-trip", () => {
    test("annotations survive JSON serialize/deserialize with identity preserved", () => {
        const original: Graph = {
            nodes: [],
            connections: [],
            annotations: {
                strokes: [
                    {
                        id: "s1",
                        points: [
                            { x: 10, y: 20, pressure: 0.7 },
                            { x: 30, y: 40 },
                            { x: 55, y: 35, pressure: 0.4 },
                        ],
                        color: "#ff0000",
                        size: 5,
                    },
                    {
                        id: "s2",
                        points: [{ x: 100, y: 100 }, { x: 150, y: 150 }],
                        color: "#00ff00cc",
                        size: 3,
                    },
                ],
            },
        }

        const json = JSON.stringify(original)
        const restored = JSON.parse(json) as Graph

        expect(restored.annotations?.strokes).toHaveLength(2)
        expect(restored.annotations?.strokes[0].id).toBe("s1")
        expect(restored.annotations?.strokes[0].points).toHaveLength(3)
        expect(restored.annotations?.strokes[0].points[0].x).toBe(10)
        expect(restored.annotations?.strokes[0].points[0].pressure).toBe(0.7)
        expect(restored.annotations?.strokes[0].points[1].pressure).toBe(undefined)
        expect(restored.annotations?.strokes[0].color).toBe("#ff0000")
        expect(restored.annotations?.strokes[0].size).toBe(5)
        expect(restored.annotations?.strokes[1].id).toBe("s2")
        expect(restored.annotations?.strokes[1].color).toBe("#00ff00cc")
    })
})
