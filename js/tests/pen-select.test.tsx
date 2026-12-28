// Pen Stroke Selection Tests
//
// Covers the Excalidraw-style stroke selection workflow on the Pointer tool:
// click to select, shift-click to toggle, box-select with partial overlap,
// drag-move, and Delete. Also verifies that pen drawing still takes precedence
// when the pen tool is active (strokes underneath don't hijack input).

import React, { useCallback, useMemo, useRef, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    getElement,
    elementExists,
    pressKey,
    click,
    getText,
    findText,
    pointerSequence,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphCommandBridge } from "../src/node-graph/types"
import type { PenStroke } from "../src/graph-model"
import type { DesignTool } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { strokeOverlapsRect, getStrokeBBox } from "../src/node-graph/penStrokeGeometry"

// Harness

const HARNESS_WIDTH = 800
const HARNESS_HEIGHT = 600

interface ActionLog {
    actions: NodeGraphAction[]
}

function makeSeedStrokes(): PenStroke[] {
    // Two non-overlapping horizontal strokes at known positions.
    // - stroke A: y=100, x=100..200  (hit by click at (150, 100))
    // - stroke B: y=300, x=100..200  (hit by click at (150, 300))
    return [
        {
            id: "stroke-a",
            points: [
                { x: 100, y: 100, pressure: 0.5 },
                { x: 140, y: 100, pressure: 0.5 },
                { x: 180, y: 100, pressure: 0.5 },
                { x: 200, y: 100, pressure: 0.5 },
            ],
            color: "#ffffff",
            size: 4,
        },
        {
            id: "stroke-b",
            points: [
                { x: 100, y: 300, pressure: 0.5 },
                { x: 140, y: 300, pressure: 0.5 },
                { x: 180, y: 300, pressure: 0.5 },
                { x: 200, y: 300, pressure: 0.5 },
            ],
            color: "#ffffff",
            size: 4,
        },
    ]
}

function SelectHarness({
    initialTool,
    log,
    seedStrokes,
}: {
    initialTool: DesignTool | null
    log?: ActionLog
    seedStrokes?: PenStroke[]
}) {
    const [graph, setGraph] = useState<Graph>(() => ({
        nodes: [],
        connections: [],
        annotations: { strokes: seedStrokes ?? [] },
    }))

    const handleAction = useCallback((action: NodeGraphAction) => {
        if (log) log.actions.push(action)
        // Mirror the subset of useGraphActions reducer cases that the tests exercise.
        if (action.type === "addStroke") {
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: [...(g.annotations?.strokes ?? []), action.stroke],
                },
            }))
        } else if (action.type === "removeStrokes") {
            const idSet = new Set(action.strokeIds)
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: (g.annotations?.strokes ?? []).filter(s => !idSet.has(s.id)),
                },
            }))
        } else if (action.type === "moveStrokes" && !action.interim) {
            if (action.dx === 0 && action.dy === 0) return
            const idSet = new Set(action.strokeIds)
            setGraph(g => ({
                ...g,
                annotations: {
                    ...g.annotations,
                    strokes: (g.annotations?.strokes ?? []).map(s =>
                        idSet.has(s.id)
                            ? { ...s, points: s.points.map(p => ({ ...p, x: p.x + action.dx, y: p.y + action.dy })) }
                            : s
                    ),
                },
            }))
        }
    }, [log])

    // Command + keybinding providers so Delete key dispatches through the
    // bridge to deleteSelectedStrokes. Mirrors the NodeGraphTestWrapper setup.
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }, [])
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const handleBridgeReady = useCallback((bridge: GraphCommandBridge | null) => {
        bridgeRef.current = bridge
    }, [])
    const getContext = useCallback((): AppCommandContext => {
        const bridge = bridgeRef.current
        return {
            timestamp: Date.now(),
            graphDelete: bridge ? () => bridge.deleteSelected() : undefined,
            graphSelectAll: bridge ? () => bridge.selectAll() : undefined,
            graphCopy: bridge ? () => bridge.copy() : undefined,
            graphCut: bridge ? () => bridge.cut() : undefined,
            graphPaste: bridge ? () => bridge.paste() : undefined,
            graphZoomToFit: bridge ? () => bridge.zoomToFit() : undefined,
            graphCancel: bridge ? () => bridge.cancel() : undefined,
            graphToggleMinimal: bridge ? () => bridge.toggleMinimalSelected() : undefined,
            graphRenameSelected: bridge ? () => bridge.renameSelected() : undefined,
            graphOpenOmniNodes: bridge ? () => bridge.openOmniNodes() : undefined,
            imageFitRatio: bridge ? () => bridge.imageFitRatio() : undefined,
            imageRealSize: bridge ? () => bridge.imageRealSize() : undefined,
            hasNodeSelection: bridge ? bridge.hasSelection() : false,
            hasDeletableSelection: bridge ? bridge.hasDeletableSelection() : false,
        }
    }, [])

    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <CommandProvider getContext={getContext} registry={registry}>
                        <KeybindingsProvider>
                            <View
                                testID="select-harness-root"
                                style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                            >
                                <NodeGraph
                                    initialGraph={graph}
                                    onAction={handleAction}
                                    activeDesignTool={initialTool}
                                    onBridgeReady={handleBridgeReady}
                                />
                                <Text testID="debug-stroke-count-harness" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(graph.annotations?.strokes.length ?? 0)}
                                </Text>
                            </View>
                        </KeybindingsProvider>
                    </CommandProvider>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function readSelectedStrokeIds(): string[] {
    try {
        return JSON.parse(findText("debug-selected-strokes") || "[]") as string[]
    } catch {
        return []
    }
}

function clickAt(x: number, y: number, modifiers = 0): void {
    pointerSequence([
        { type: "down", x, y, ...(modifiers ? { modifiers } : undefined) },
        { type: "up", x, y, ...(modifiers ? { modifiers } : undefined) },
    ])
}

function dragFromTo(x1: number, y1: number, x2: number, y2: number, modifiers = 0): void {
    const opts = modifiers ? { modifiers } : undefined
    pointerSequence([{ type: "down", x: x1, y: y1, ...opts }])
    pointerSequence([{ type: "move", x: x2, y: y2, ...opts }])
    pointerSequence([{ type: "up", x: x2, y: y2, ...opts }])
}

// Click-select

describe("Pen stroke selection - click", () => {
    test("clicking a stroke with the Pointer tool selects it", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100) // on stroke-a
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])
    })

    test("clicking another stroke replaces selection", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100)
        advanceFrames(2)
        clickAt(150, 300)
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual(["stroke-b"])
    })

    test("shift+click toggles strokes in the selection", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100) // select stroke-a
        advanceFrames(2)
        clickAt(150, 300, magerie.Modifier.Shift) // add stroke-b
        advanceFrames(2)

        const ids = readSelectedStrokeIds()
        expect(ids.length).toBe(2)
        expect(ids.includes("stroke-a")).toBe(true)
        expect(ids.includes("stroke-b")).toBe(true)

        clickAt(150, 300, magerie.Modifier.Shift) // remove stroke-b
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])
    })

    test("clicking empty space clears stroke selection", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100) // select stroke-a
        advanceFrames(2)
        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])

        clickAt(500, 500) // empty background
        advanceFrames(2)
        expect(readSelectedStrokeIds()).toEqual([])
    })

    test("strokes are NOT selectable when the pen tool is active", () => {
        mountTestHarness(<SelectHarness initialTool="pen" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        // Click where stroke-a is drawn. With pen tool active, this should
        // start a new stroke rather than selecting the existing one.
        clickAt(150, 100)
        advanceFrames(2)

        // No stroke got selected
        expect(readSelectedStrokeIds()).toEqual([])
    })
})

// Delete

describe("Pen stroke selection - delete", () => {
    test("Delete key removes the selected stroke", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<SelectHarness initialTool="pointer" log={log} seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100)
        advanceFrames(2)
        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])

        magerie.setFocusByTestId("node-graph")
        pressKey("Delete", "Delete")
        advanceFrames(2)

        expect(getText("debug-stroke-count-harness")).toBe("1")
        expect(readSelectedStrokeIds()).toEqual([])
        const removes = log.actions.filter((a): a is Extract<NodeGraphAction, { type: "removeStrokes" }> =>
            a.type === "removeStrokes"
        )
        expect(removes).toHaveLength(1)
        expect(removes[0].strokeIds).toEqual(["stroke-a"])
    })

    test("Delete key removes multiple selected strokes in one action", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<SelectHarness initialTool="pointer" log={log} seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100)
        advanceFrames(2)
        clickAt(150, 300, magerie.Modifier.Shift)
        advanceFrames(2)
        expect(readSelectedStrokeIds().length).toBe(2)

        magerie.setFocusByTestId("node-graph")
        pressKey("Delete", "Delete")
        advanceFrames(2)

        expect(getText("debug-stroke-count-harness")).toBe("0")
        const removes = log.actions.filter(a => a.type === "removeStrokes")
        expect(removes).toHaveLength(1)
    })
})

// Drag

describe("Pen stroke selection - drag", () => {
    test("dragging a stroke emits a final non-interim moveStrokes action", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<SelectHarness initialTool="pointer" log={log} seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        // Drag from a point ON stroke-a to a point 50px down. Default viewport
        // is (0, 0, 1), so world delta == screen delta.
        dragFromTo(150, 100, 150, 150)
        advanceFrames(2)

        const finals = log.actions.filter((a): a is Extract<NodeGraphAction, { type: "moveStrokes" }> =>
            a.type === "moveStrokes" && !a.interim
        )
        expect(finals.length).toBe(1)
        expect(finals[0].strokeIds).toEqual(["stroke-a"])
        expect(finals[0].dy).toBe(50)
    })

    test("drag emits exactly one moveStrokes action (no interims)", () => {
        // Interim moveStrokes would accumulate in the parent reducer and cause
        // the stroke to teleport far past the drop point on drag end. The
        // drag-preview visual is handled by local state; only the final
        // non-interim action reaches the parent.
        const log: ActionLog = { actions: [] }
        mountTestHarness(<SelectHarness initialTool="pointer" log={log} seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        dragFromTo(150, 100, 170, 130)
        advanceFrames(2)

        const moves = log.actions.filter(a => a.type === "moveStrokes")
        expect(moves.length).toBe(1)
        const m = moves[0] as Extract<NodeGraphAction, { type: "moveStrokes" }>
        expect(m.interim).toBe(false)
    })

    test("plain click with no drag emits no moveStrokes final", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<SelectHarness initialTool="pointer" log={log} seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        clickAt(150, 100)
        advanceFrames(2)

        // No movement → no final moveStrokes (selection-only interaction).
        const finals = log.actions.filter(a => a.type === "moveStrokes" && !a.interim)
        expect(finals.length).toBe(0)
    })

    test("drag through the real reducer lands at the expected position (no teleport)", () => {
        // Regression: an earlier build emitted per-frame interim moveStrokes
        // that the reducer applied cumulatively, so by drag-end the final
        // action was piled onto already-translated strokes and the stroke
        // teleported far past the drop point. This test drives the drag
        // through the real useGraphActions pipeline and asserts the final
        // stroke coordinates match a single translation.
        function HistoryHarness() {
            const { graph, handleAction } = useGraphActions({
                nodes: [],
                connections: [],
                annotations: { strokes: makeSeedStrokes() },
            })
            const strokes = graph.annotations?.strokes ?? []
            const strokeA = strokes.find(s => s.id === "stroke-a")
            return (
                <SettingsProvider>
                    <ThemeProvider>
                        <TooltipProvider>
                            <View
                                testID="history-harness-root"
                                style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                            >
                                <NodeGraph
                                    initialGraph={graph}
                                    onAction={handleAction}
                                    activeDesignTool="pointer"
                                />
                                <Text testID="debug-stroke-a-first-x" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(strokeA?.points[0]?.x ?? 0)}
                                </Text>
                                <Text testID="debug-stroke-a-first-y" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(strokeA?.points[0]?.y ?? 0)}
                                </Text>
                            </View>
                        </TooltipProvider>
                    </ThemeProvider>
                </SettingsProvider>
            )
        }

        mountTestHarness(<HistoryHarness />)
        advanceFrames(2)

        // stroke-a's first point starts at (100, 100). Drag from (150, 100)
        // to (180, 130) → delta (+30, +30). Final position expected: (130, 130).
        dragFromTo(150, 100, 180, 130)
        advanceFrames(2)

        expect(getText("debug-stroke-a-first-x")).toBe("130")
        expect(getText("debug-stroke-a-first-y")).toBe("130")
    })
})

// Box-select (partial overlap)

describe("Pen stroke selection - bbox drag target", () => {
    test("dragging inside the selection BBox (off-stroke) moves the stroke", () => {
        // Regression: previously only the drawn stroke shape was a drag target,
        // so users couldn't pick up a selected stroke by clicking in its empty
        // interior/margin. The BBox now owns the drag surface.
        function HistoryHarness() {
            const { graph, handleAction } = useGraphActions({
                nodes: [],
                connections: [],
                annotations: { strokes: makeSeedStrokes() },
            })
            const strokes = graph.annotations?.strokes ?? []
            const strokeA = strokes.find(s => s.id === "stroke-a")
            return (
                <SettingsProvider>
                    <ThemeProvider>
                        <TooltipProvider>
                            <View
                                style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}
                            >
                                <NodeGraph
                                    initialGraph={graph}
                                    onAction={handleAction}
                                    activeDesignTool="pointer"
                                />
                                <Text testID="debug-stroke-a-first-x-bbox" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(strokeA?.points[0]?.x ?? 0)}
                                </Text>
                                <Text testID="debug-stroke-a-first-y-bbox" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(strokeA?.points[0]?.y ?? 0)}
                                </Text>
                            </View>
                        </TooltipProvider>
                    </ThemeProvider>
                </SettingsProvider>
            )
        }

        mountTestHarness(<HistoryHarness />)
        advanceFrames(2)

        clickAt(150, 100) // on stroke, selects
        advanceFrames(2)
        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])

        // Drag from the bbox centre to exercise the bbox drag surface.
        const bboxRect = getElement("pen-stroke-selection-stroke-a").getScreenRect()
        const midX = bboxRect.x + bboxRect.width / 2
        const midY = bboxRect.y + bboxRect.height / 2
        dragFromTo(midX, midY, midX, midY + 50)
        advanceFrames(2)

        // Stroke-a first point should have moved (+0, +50).
        expect(getText("debug-stroke-a-first-x-bbox")).toBe("100")
        expect(getText("debug-stroke-a-first-y-bbox")).toBe("150")
    })
})

describe("Pen stroke selection - joint node+stroke drag", () => {
    // A mixed selection produced by box-select should drag as one group
    // regardless of whether the user grabs a node or a stroke.
    function makeNode(id: string, x: number, y: number) {
        return {
            id,
            type: "noise",
            x, y,
            width: 120,
            height: 80,
            label: id,
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" as const }],
        }
    }

    function JointHarness({ log }: { log?: ActionLog }) {
        const { graph, handleAction, undo } = useGraphActions({
            nodes: [makeNode("node-x", 350, 350)],
            connections: [],
            annotations: {
                strokes: [{
                    id: "stroke-j",
                    points: [
                        { x: 500, y: 350, pressure: 0.5 },
                        { x: 540, y: 350, pressure: 0.5 },
                        { x: 580, y: 350, pressure: 0.5 },
                    ],
                    color: "#ffffff",
                    size: 4,
                }],
            },
        })
        const handleActionSpy = useCallback((a: NodeGraphAction) => {
            if (log) log.actions.push(a)
            handleAction(a)
        }, [handleAction])
        const node = graph.nodes.find(n => n.id === "node-x")
        const stroke = graph.annotations?.strokes.find(s => s.id === "stroke-j")
        return (
            <SettingsProvider>
                <ThemeProvider>
                    <TooltipProvider>
                        <View style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}>
                            <NodeGraph
                                initialGraph={graph}
                                onAction={handleActionSpy}
                                activeDesignTool="pointer"
                            />
                            <Text testID="debug-node-x-x" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                {String(node?.x ?? 0)}
                            </Text>
                            <Text testID="debug-node-x-y" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                {String(node?.y ?? 0)}
                            </Text>
                            <Text testID="debug-stroke-j-x" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                {String(stroke?.points[0]?.x ?? 0)}
                            </Text>
                            <Text testID="debug-stroke-j-y" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                {String(stroke?.points[0]?.y ?? 0)}
                            </Text>
                            <Pressable testID="joint-undo-btn" style={{ position: "absolute", top: 0, right: 0, width: 40, height: 20 }} onPress={undo}>
                                <Text style={{ color: "#fff" }}>undo</Text>
                            </Pressable>
                        </View>
                    </TooltipProvider>
                </ThemeProvider>
            </SettingsProvider>
        )
    }

    test("box-select covers both; dragging a node moves both together", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<JointHarness log={log} />)
        advanceFrames(2)

        // Box-select a region covering both node-x and stroke-j.
        dragFromTo(340, 340, 600, 450)
        advanceFrames(2)

        const nodeIds: string[] = JSON.parse(
            getText("debug-selected-nodes") || "[]"
        )
        expect(nodeIds).toContain("node-x")
        expect(readSelectedStrokeIds()).toContain("stroke-j")

        // Drag from node-x's center by (+40, +40).
        const nodeRect = getElement("node-node-x").getScreenRect()
        const startX = nodeRect.x + nodeRect.width / 2
        const startY = nodeRect.y + nodeRect.height / 2
        dragFromTo(startX, startY, startX + 40, startY + 40)
        advanceFrames(2)

        // Both moved by the same delta → one moveSelection action.
        const finals = log.actions.filter(a => a.type === "moveSelection")
        expect(finals).toHaveLength(1)
        const m = finals[0] as Extract<NodeGraphAction, { type: "moveSelection" }>
        expect(m.nodeIds).toContain("node-x")
        expect(m.strokeIds).toContain("stroke-j")
        expect(m.dx).toBe(40)
        expect(m.dy).toBe(40)

        expect(Number(getText("debug-node-x-x"))).toBe(350 + 40)
        expect(Number(getText("debug-node-x-y"))).toBe(350 + 40)
        expect(Number(getText("debug-stroke-j-x"))).toBe(500 + 40)
        expect(Number(getText("debug-stroke-j-y"))).toBe(350 + 40)
    })

    test("box-select covers both; dragging a stroke's bbox moves both together", () => {
        const log: ActionLog = { actions: [] }
        mountTestHarness(<JointHarness log={log} />)
        advanceFrames(2)

        dragFromTo(340, 340, 600, 450)
        advanceFrames(2)

        const nodeIds: string[] = JSON.parse(
            getText("debug-selected-nodes") || "[]"
        )
        expect(nodeIds).toContain("node-x")
        expect(readSelectedStrokeIds()).toContain("stroke-j")

        // Grab the stroke's selection bbox and drag from its centre by (-30, +20).
        const bboxRect = getElement("pen-stroke-selection-stroke-j").getScreenRect()
        const startX = bboxRect.x + bboxRect.width / 2
        const startY = bboxRect.y + bboxRect.height / 2
        dragFromTo(startX, startY, startX - 30, startY + 20)
        advanceFrames(2)

        const finals = log.actions.filter(a => a.type === "moveSelection")
        expect(finals).toHaveLength(1)
        const m = finals[0] as Extract<NodeGraphAction, { type: "moveSelection" }>
        expect(m.nodeIds).toContain("node-x")
        expect(m.strokeIds).toContain("stroke-j")
        expect(m.dx).toBe(-30)
        expect(m.dy).toBe(20)

        expect(Number(getText("debug-node-x-x"))).toBe(350 - 30)
        expect(Number(getText("debug-node-x-y"))).toBe(350 + 20)
        expect(Number(getText("debug-stroke-j-x"))).toBe(500 - 30)
        expect(Number(getText("debug-stroke-j-y"))).toBe(350 + 20)
    })

    test("box-select group, click a stroke without dragging → reduces to that stroke", () => {
        mountTestHarness(<JointHarness />)
        advanceFrames(2)

        dragFromTo(340, 340, 600, 450)
        advanceFrames(2)
        expect(readSelectedStrokeIds().length).toBeGreaterThan(0)
        // Sanity: selection is mixed.
        const preNodes: string[] = JSON.parse(getText("debug-selected-nodes") || "[]")
        expect(preNodes).toContain("node-x")

        // Plain click on the stroke bbox (no drag).
        const bboxRect = getElement("pen-stroke-selection-stroke-j").getScreenRect()
        const bx = bboxRect.x + bboxRect.width / 2
        const by = bboxRect.y + bboxRect.height / 2
        clickAt(bx, by)
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual(["stroke-j"])
        const postNodes: string[] = JSON.parse(getText("debug-selected-nodes") || "[]")
        expect(postNodes).toEqual([])
    })

    test("box-select group, click a node without dragging → reduces to that node", () => {
        mountTestHarness(<JointHarness />)
        advanceFrames(2)

        dragFromTo(340, 340, 600, 450)
        advanceFrames(2)

        // Plain click on the node center (no drag).
        const nodeRect = getElement("node-node-x").getScreenRect()
        const nx = nodeRect.x + nodeRect.width / 2
        const ny = nodeRect.y + nodeRect.height / 2
        clickAt(nx, ny)
        advanceFrames(2)

        const postNodes: string[] = JSON.parse(getText("debug-selected-nodes") || "[]")
        expect(postNodes).toEqual(["node-x"])
        expect(readSelectedStrokeIds()).toEqual([])
    })

    test("undo after a joint drag restores both node AND stroke positions", () => {
        // Regression guard for the moveSelection reducer: one Cmd+Z must
        // revert the entire gesture (both node and stroke moved together
        // → both restored together).
        mountTestHarness(<JointHarness />)
        advanceFrames(2)

        // Box-select node-x + stroke-j, then drag from the node by (+30, +25).
        dragFromTo(340, 340, 600, 450)
        advanceFrames(2)
        const nodeRect = getElement("node-node-x").getScreenRect()
        const startX = nodeRect.x + nodeRect.width / 2
        const startY = nodeRect.y + nodeRect.height / 2
        dragFromTo(startX, startY, startX + 30, startY + 25)
        advanceFrames(2)

        // Sanity: both moved.
        expect(Number(getText("debug-node-x-x"))).toBe(380)
        expect(Number(getText("debug-stroke-j-x"))).toBe(530)

        // Undo — both should snap back to the originals in one step.
        click("joint-undo-btn")
        advanceFrames(2)
        expect(Number(getText("debug-node-x-x"))).toBe(350)
        expect(Number(getText("debug-node-x-y"))).toBe(350)
        expect(Number(getText("debug-stroke-j-x"))).toBe(500)
        expect(Number(getText("debug-stroke-j-y"))).toBe(350)
    })

})

describe("Pen stroke selection - drag interruption", () => {
    // Verifies the cancel-drag flow used for both OS-initiated capture loss
    // and tool-switch-mid-drag. The drag should leave no stranded state and
    // strokes should snap back to their pre-drag positions.

    test("tool-switch mid-drag aborts cleanly and reverts the stroke", () => {
        // The harness exposes setTool via a module-level ref so the test can
        // flip the design tool without going through pointer events — the
        // test framework's injectClickOnElement uses pointerId=0, the same
        // id used by manual injectPointerEvent, so a button click would race
        // with the in-progress capture and corrupt the gesture state.
        // Production tool-switch is keyboard-driven, which doesn't have this
        // problem, but the simulated path needs to skip the pointer system.
        let setToolExternal: ((t: DesignTool) => void) | null = null
        function ToolSwitchHarness() {
            const [tool, setTool] = useState<DesignTool>("pointer")
            setToolExternal = setTool
            const { graph, handleAction } = useGraphActions({
                nodes: [],
                connections: [],
                annotations: { strokes: makeSeedStrokes() },
            })
            const stroke = graph.annotations?.strokes.find(s => s.id === "stroke-a")
            return (
                <SettingsProvider>
                    <ThemeProvider>
                        <TooltipProvider>
                            <View style={{ width: HARNESS_WIDTH, height: HARNESS_HEIGHT, backgroundColor: "#101020" }}>
                                <NodeGraph
                                    initialGraph={graph}
                                    onAction={handleAction}
                                    activeDesignTool={tool}
                                />
                                <Text testID="dbg-stroke-a-y" style={{ position: "absolute", left: -9999, top: -9999 }}>
                                    {String(stroke?.points[0]?.y ?? 0)}
                                </Text>
                            </View>
                        </TooltipProvider>
                    </ThemeProvider>
                </SettingsProvider>
            )
        }

        mountTestHarness(<ToolSwitchHarness />)
        advanceFrames(2)

        // Select stroke-a, then begin a drag without releasing.
        clickAt(150, 100)
        advanceFrames(2)
        const bboxRect = getElement("pen-stroke-selection-stroke-a").getScreenRect()
        const sx = bboxRect.x + bboxRect.width / 2
        const sy = bboxRect.y + bboxRect.height / 2
        pointerSequence([{ type: "down", x: sx, y: sy }])
        pointerSequence([{ type: "move", x: sx, y: sy + 80 }])
        advanceFrames(2)

        // graph (authoritative) is unchanged because no interim action flows
        // during a stroke drag — only local NodeGraph state has shifted.
        expect(Number(getText("dbg-stroke-a-y"))).toBe(100)

        // Mid-drag: flip to the pen tool. PenOverlay's effect detects the
        // tool transition + live drag and aborts cleanly via cancelStrokeDrag.
        setToolExternal!("pen")
        flushAll()
        advanceFrames(2)

        // Stroke must remain at the original position — no commit happened,
        // and the local in-flight translation was reverted by the cancel.
        expect(Number(getText("dbg-stroke-a-y"))).toBe(100)

        // A trailing pointer-up should be a no-op (capture was released and
        // the strokes layer is no longer interactive). Must not crash or
        // re-engage drag state.
        pointerSequence([{ type: "up", x: sx, y: sy + 80 }])
        expect(Number(getText("dbg-stroke-a-y"))).toBe(100)
    })
})

describe("Pen stroke selection - box-select", () => {
    test("a box that overlaps only part of a stroke still selects it", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        // stroke-a is at y=100 from x=100 to x=200. A box from (170, 60) to
        // (250, 140) covers only the RIGHT portion of the stroke, not its
        // full bbox. Partial-overlap selection should still pick it up.
        // Start the box in empty space so NodeGraph treats it as box-select.
        dragFromTo(260, 60, 170, 140)
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual(["stroke-a"])
    })

    test("a box enclosing both strokes selects both", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        dragFromTo(50, 50, 260, 350)
        advanceFrames(2)

        const ids = readSelectedStrokeIds()
        expect(ids.length).toBe(2)
        expect(ids.includes("stroke-a")).toBe(true)
        expect(ids.includes("stroke-b")).toBe(true)
    })

    test("a box far from any stroke selects nothing", () => {
        mountTestHarness(<SelectHarness initialTool="pointer" seedStrokes={makeSeedStrokes()} />)
        advanceFrames(2)

        dragFromTo(500, 500, 700, 550)
        advanceFrames(2)

        expect(readSelectedStrokeIds()).toEqual([])
    })
})

// Geometry helpers (unit tests)

describe("penStrokeGeometry - getStrokeBBox", () => {
    test("bbox pads by size/2 on each side", () => {
        const stroke: PenStroke = {
            id: "s",
            points: [
                { x: 100, y: 100 },
                { x: 200, y: 150 },
            ],
            color: "#fff",
            size: 10,
        }
        const bbox = getStrokeBBox(stroke)
        expect(bbox.minX).toBe(95)
        expect(bbox.minY).toBe(95)
        expect(bbox.maxX).toBe(205)
        expect(bbox.maxY).toBe(155)
    })
})

describe("penStrokeGeometry - strokeOverlapsRect", () => {
    const stroke: PenStroke = {
        id: "s",
        points: [
            { x: 100, y: 100 },
            { x: 200, y: 100 },
        ],
        color: "#fff",
        size: 4,
    }

    test("rect far away does not overlap", () => {
        expect(strokeOverlapsRect(stroke, { minX: 500, minY: 500, maxX: 600, maxY: 600 })).toBe(false)
    })

    test("rect containing a point overlaps", () => {
        expect(strokeOverlapsRect(stroke, { minX: 140, minY: 90, maxX: 160, maxY: 110 })).toBe(true)
    })

    test("rect that a segment crosses without containing either endpoint overlaps", () => {
        // A tiny rect crossing the middle of the horizontal stroke, with both
        // stroke endpoints outside.
        expect(strokeOverlapsRect(stroke, { minX: 145, minY: 95, maxX: 155, maxY: 105 })).toBe(true)
    })

    test("single-point stroke inside rect overlaps", () => {
        const dot: PenStroke = {
            id: "dot",
            points: [{ x: 120, y: 120 }],
            color: "#fff",
            size: 4,
        }
        expect(strokeOverlapsRect(dot, { minX: 100, minY: 100, maxX: 140, maxY: 140 })).toBe(true)
    })
})
