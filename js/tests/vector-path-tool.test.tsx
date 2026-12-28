// Path tool tests (#350 Phase 1).
// Covers VectorPenOverlay capture -> fit -> commit, tool gating, action
// emission, the addVectorPath reducer + undo/redo, rehydration, and the
// document round-trip (annotations.paths survives save).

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
import { NodeGraph, useGraphActions, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { VectorPath } from "../src/graph-model"
import { paintToSolid } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const HARNESS_WIDTH = 800
const HARNESS_HEIGHT = 600

interface ActionLog {
    actions: NodeGraphAction[]
}

function makeEmptyGraph(): Graph {
    return { nodes: [], connections: [] }
}

function PathHarness({
    initialTool,
    log,
    seedPaths,
    vectorStyle,
}: {
    initialTool: DesignTool | null
    log?: ActionLog
    seedPaths?: VectorPath[]
    vectorStyle?: VectorPath["style"]
}) {
    const [graph, setGraph] = useState<Graph>(() =>
        seedPaths && seedPaths.length > 0
            ? { nodes: [], connections: [], annotations: { strokes: [], paths: seedPaths } }
            : makeEmptyGraph(),
    )

    const handleAction = useCallback((action: NodeGraphAction) => {
        if (log) log.actions.push(action)
        if (action.type === "addVectorPath") {
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: g.annotations?.strokes ?? [],
                    paths: [...(g.annotations?.paths ?? []), action.path],
                },
            }))
        }
    }, [log])

    const paths = graph.annotations?.paths ?? []
    const lastPath = paths[paths.length - 1]

    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="path-harness-root"
                        style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            activeDesignTool={initialTool}
                            vectorStyle={vectorStyle}
                        />
                        <Text testID="debug-path-count" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(paths.length)}
                        </Text>
                        <Text testID="debug-last-path-anchors" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(lastPath?.anchors.length ?? 0)}
                        </Text>
                        <Text testID="debug-last-path-id" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {lastPath?.id ?? ""}
                        </Text>
                        <Text testID="debug-last-path-first-x" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(lastPath?.anchors[0]?.x ?? 0)}
                        </Text>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function drawPath(points: Array<[number, number]>): void {
    if (points.length === 0) return
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; i++) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }], { flush: "none" })
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
}

// Overlay rendering

describe("VectorPenOverlay - Layer rendering", () => {
    test("vector-paths-layer and vector-input-layer mount with NodeGraph", () => {
        mountTestHarness(<PathHarness initialTool="path" />)
        advanceFrames(2)
        expect(elementExists("vector-paths-layer")).toBe(true)
        expect(elementExists("vector-input-layer")).toBe(true)
    })

    test("layers also mount when the path tool is inactive", () => {
        mountTestHarness(<PathHarness initialTool={null} />)
        advanceFrames(2)
        expect(elementExists("vector-paths-layer")).toBe(true)
        expect(elementExists("vector-input-layer")).toBe(true)
    })
})

// Drawing

describe("VectorPenOverlay - Drawing paths", () => {
    test("a drag over the canvas commits a fitted vector path", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="path" log={log} />)
        advanceFrames(2)

        drawPath([[120, 150], [140, 160], [160, 180], [200, 210]])
        advanceFrames(2)

        expect(getText("debug-path-count")).toBe("1")
        expect(Number(getText("debug-last-path-anchors"))).toBeGreaterThanOrEqual(2)

        const addActions = log.actions.filter(a => a.type === "addVectorPath")
        expect(addActions).toHaveLength(1)
    })

    test("the committed path renders as a native <Path>", () => {
        mountTestHarness(<PathHarness initialTool="path" />)
        advanceFrames(2)

        drawPath([[120, 150], [150, 180], [200, 210], [260, 200]])
        advanceFrames(2)

        const id = getText("debug-last-path-id")
        expect(id.length).toBeGreaterThan(0)
        expect(elementExists(`vector-path-${id}`)).toBe(true)
    })

    test("drawing several paths accumulates them", () => {
        mountTestHarness(<PathHarness initialTool="path" />)
        advanceFrames(2)

        drawPath([[100, 100], [140, 130]])
        advanceFrames(2)
        drawPath([[200, 200], [240, 240]])
        advanceFrames(2)
        drawPath([[300, 300], [360, 360]])
        advanceFrames(2)

        expect(getText("debug-path-count")).toBe("3")
    })

    test("first anchor lands in world coordinates (default viewport)", () => {
        mountTestHarness(<PathHarness initialTool="path" />)
        advanceFrames(2)

        drawPath([[150, 180], [220, 210], [280, 200]])
        advanceFrames(2)

        // Default viewport (0,0,scale=1): world == container, and the fit
        // interpolates endpoints exactly, so the first anchor x == 150.
        expect(getText("debug-last-path-first-x")).toBe("150")
    })

    test("a single tap does not commit a path (degenerate)", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="path" log={log} />)
        advanceFrames(2)

        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "up", x: 200, y: 200 },
        ])
        advanceFrames(2)

        expect(getText("debug-path-count")).toBe("0")
        expect(log.actions.filter(a => a.type === "addVectorPath")).toHaveLength(0)
    })
})

// Shape drag-out (#350 Phase 3)

describe("VectorPenOverlay - shape drag-out", () => {
    function shapeOf(log: ActionLog): VectorPath {
        const adds = log.actions.filter((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
        expect(adds).toHaveLength(1)
        return adds[0].path
    }

    test("rect tool drags out a closed 4-anchor rectangle", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="rect" log={log} />)
        advanceFrames(2)
        drawPath([[100, 100], [300, 200]])
        advanceFrames(2)
        const p = shapeOf(log)
        expect(p.anchors).toHaveLength(4)
        expect(p.closed).toBe(true)
    })

    test("ellipse tool drags out a closed 4-anchor ellipse", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="ellipse" log={log} />)
        advanceFrames(2)
        drawPath([[100, 100], [300, 220]])
        advanceFrames(2)
        const p = shapeOf(log)
        expect(p.anchors).toHaveLength(4)
        expect(p.closed).toBe(true)
        // Ellipse anchors carry handles (curved), unlike a rect.
        expect(p.anchors.some(a => a.inDx !== 0 || a.inDy !== 0 || a.outDx !== 0 || a.outDy !== 0)).toBe(true)
    })

    test("line tool drags out a 2-anchor open path", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="line" log={log} />)
        advanceFrames(2)
        drawPath([[120, 120], [260, 200]])
        advanceFrames(2)
        const p = shapeOf(log)
        expect(p.anchors).toHaveLength(2)
        expect(p.closed).toBe(false)
        expect([p.anchors[0].x, p.anchors[0].y]).toEqual([120, 120])
        expect([p.anchors[1].x, p.anchors[1].y]).toEqual([260, 200])
    })

    test("a drawn shape uses the current vectorStyle", () => {
        const log: ActionLog = { actions: [] }
        const style = { fill: "#ff0000", stroke: "#00ff00", strokeWidth: 5 }
        mountTestHarness(<PathHarness initialTool="rect" log={log} vectorStyle={style} />)
        advanceFrames(2)
        drawPath([[100, 100], [220, 180]])
        advanceFrames(2)
        const p = shapeOf(log)
        expect(p.style.fill).toBe("#ff0000")
        expect(p.style.stroke).toBe("#00ff00")
        expect(p.style.strokeWidth).toBe(5)
    })

    test("a click without a drag commits no shape", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="rect" log={log} />)
        advanceFrames(2)
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "up", x: 201, y: 201 },
        ])
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("0")
        expect(log.actions.filter(a => a.type === "addVectorPath")).toHaveLength(0)
    })
})

// Gating

describe("VectorPenOverlay - Tool gating", () => {
    test("pointer input does not create paths when the path tool is inactive", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool={null} log={log} />)
        advanceFrames(2)

        drawPath([[120, 150], [140, 160], [160, 180]])
        advanceFrames(2)

        expect(getText("debug-path-count")).toBe("0")
        expect(log.actions.filter(a => a.type === "addVectorPath")).toHaveLength(0)
    })
})

// Persistence shape

describe("Vector paths - action shape", () => {
    test("addVectorPath carries anchors, closed flag, and a style", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<PathHarness initialTool="path" log={log} />)
        advanceFrames(2)

        drawPath([[100, 100], [150, 160], [210, 150]])
        advanceFrames(2)

        const addActions = log.actions.filter((a): a is Extract<NodeGraphAction, { type: "addVectorPath" }> => a.type === "addVectorPath")
        expect(addActions).toHaveLength(1)

        const path = addActions[0].path
        expect(typeof path.id).toBe("string")
        expect(path.id.length).toBeGreaterThan(0)
        expect(path.closed).toBe(false)
        expect(path.anchors.length).toBeGreaterThanOrEqual(2)
        expect(paintToSolid(path.style.stroke).startsWith("#")).toBe(true)
        expect(path.style.strokeWidth).toBeGreaterThan(0)
        for (const a of path.anchors) {
            expect(typeof a.x).toBe("number")
            expect(typeof a.y).toBe("number")
            expect(typeof a.inDx).toBe("number")
            expect(typeof a.outDx).toBe("number")
        }
    })
})

// Initial graph rehydration

describe("VectorPenOverlay - Initial graph rehydration", () => {
    test("pre-existing paths from initialGraph render on mount", () => {
        const paths: VectorPath[] = [
            {
                id: "seed-path-1",
                anchors: [
                    { x: 10, y: 10, inDx: 0, inDy: 0, outDx: 10, outDy: 0 },
                    { x: 50, y: 30, inDx: -10, inDy: 0, outDx: 0, outDy: 0 },
                ],
                closed: false,
                style: { fill: "none", stroke: "#ff00ff", strokeWidth: 3 },
            },
        ]
        mountTestHarness(<PathHarness initialTool="path" seedPaths={paths} />)
        advanceFrames(2)

        expect(getText("debug-path-count")).toBe("1")
        expect(elementExists("vector-path-seed-path-1")).toBe(true)
    })
})

// Undo/redo through the real useGraphActions reducer

function PathHarnessWithHistory() {
    const { graph, handleAction, undo, redo } = useGraphActions(makeEmptyGraph())
    const paths = graph.annotations?.paths ?? []
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View
                        testID="path-harness-root"
                        style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                    >
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            activeDesignTool="path"
                        />
                        <Text testID="debug-path-count" style={{ position: "absolute", left: -9999, top: -9999, color: "#fff" }}>
                            {String(paths.length)}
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

describe("Vector paths - undo/redo", () => {
    test("undo removes the most recent path, redo restores it", () => {
        mountTestHarness(<PathHarnessWithHistory />)
        advanceFrames(2)

        // Draw two paths away from the undo/redo buttons at top-left.
        drawPath([[200, 200], [240, 230]])
        advanceFrames(2)
        drawPath([[300, 300], [350, 340]])
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("2")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("1")

        click("undo-btn")
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("0")

        click("redo-btn")
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("1")

        click("redo-btn")
        advanceFrames(2)
        expect(getText("debug-path-count")).toBe("2")
    })
})

// Document round-trip - paths survive graphToDocumentGraph

describe("Vector paths - document round-trip", () => {
    const samplePath: VectorPath = {
        id: "rt-1",
        anchors: [
            { x: 10, y: 20, inDx: 0, inDy: 0, outDx: 12, outDy: 4 },
            { x: 80, y: 60, inDx: -10, inDy: -6, outDx: 0, outDy: 0, corner: true },
        ],
        closed: false,
        style: { fill: "none", stroke: "#33ccff", strokeWidth: 2, strokeCap: "round" },
    }

    test("graphToDocumentGraph carries annotations.paths when present", () => {
        const graph: Graph = { nodes: [], connections: [], annotations: { strokes: [], paths: [samplePath] } }
        const doc = graphToDocumentGraph(graph)
        expect(doc.annotations?.paths).toHaveLength(1)
        expect(doc.annotations?.paths?.[0].id).toBe("rt-1")
    })

    test("a graph with no strokes and no paths omits annotations", () => {
        const graph: Graph = { nodes: [], connections: [], annotations: { strokes: [], paths: [] } }
        const doc = graphToDocumentGraph(graph)
        expect(doc.annotations).toBeUndefined()
    })

    test("paths survive JSON serialize/deserialize with identity preserved", () => {
        const json = JSON.stringify({ nodes: [], connections: [], annotations: { strokes: [], paths: [samplePath] } })
        const restored = JSON.parse(json) as Graph
        const p = restored.annotations?.paths?.[0]
        expect(p?.id).toBe("rt-1")
        expect(p?.anchors).toHaveLength(2)
        expect(p?.anchors[1].corner).toBe(true)
        expect(p?.style.stroke).toBe("#33ccff")
        expect(p?.style.strokeCap).toBe("round")
    })
})
