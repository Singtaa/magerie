// Action Bar 2: after a stroke, Cmd+Alt+digit binds the tool (docs/design/
// action-bar-2.md section 2, "After a stroke"). The last thing done was paint,
// so the digit binds the tool in hand with its brush and colour; pressing it
// picks them again, which is what replaying a stroke would have meant. After
// a command it binds the command, as before.
//
// The harness is the board's round trip (useGraphActions on the log the bar
// reads) with GraphContentArea's paint wiring: usePaintRecall, the tool mode
// derived from the active tool, one remembered preset per paint tool, and the
// colour. The stroke is a real one, painted on an Image node; the bind and
// the recall go through the command bridge, as the keys do.

import React, { useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, expectElement, skip, missing } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { paintStrokeOnNode, getActionBarState, raiseActionBar } from "./node-graph-utils"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode } from "../src/graph-model"
import type { ActionLog } from "../src/actions"
import type { ToolSlot } from "../src/action-bar"
import { usePaintRecall } from "../src/app"
import { refToString } from "../src/assets"
import { paintToolFor } from "../src/paint-tool-contract"
import { isBrushToolMode, type ActiveTool, type BrushToolMode, type ToolMode } from "../src/document"
import { TooltipProvider } from "../src/tooltip"

type Rgb = { r: number; g: number; b: number }
const RED: Rgb = { r: 1, g: 0, b: 0 }
const BLUE: Rgb = { r: 0, g: 0, b: 1 }

interface Host {
    log: ActionLog
    bridge: GraphCommandBridge | null
    activeTool: ActiveTool
    color: Rgb
    presets: Record<string, string>
    /** Which paint tool each preset load landed in. */
    loads: { tool: string; presetId: string }[]
    pickTool(tool: ActiveTool): void
    pickColor(color: Rgb): void
    pickPreset(tool: BrushToolMode, presetId: string): void
}

function image(id: string, x: number, y: number): GraphNode {
    const node = createGraphNode({ type: "image", id, x, y, width: 240, height: 240 })
    const layer = (lid: string) => ({ id: lid, name: lid, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
    return { ...node, params: { ...node.params, canvasWidth: 64, canvasHeight: 64, layers: [layer(`${id}-L1`)], activeLayerId: `${id}-L1` } } as GraphNode
}
const blur = (id: string, x: number, y: number) => createGraphNode({ type: "blur", id, x, y, width: 100 })

function Board({ initial, host, initialTool }: { initial: Graph; host: { current: Host | null }; initialTool: ActiveTool }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const [activeTool, setActiveTool] = useState<ActiveTool>(initialTool)
    const [color, setColor] = useState<Rgb>(RED)
    const [presets, setPresets] = useState<Record<string, string>>({ brush: "builtin:ink", eraser: "builtin:soft" })
    const loadsRef = useRef<{ tool: string; presetId: string }[]>([])
    // GraphContentArea's derivation: a paint tool is its own mode, anything else is select.
    const toolMode: ToolMode = isBrushToolMode(activeTool) ? activeTool : "select"

    const load = (presetId: string, tool?: ToolMode) => {
        const t = paintToolFor(tool ?? toolMode)
        loadsRef.current.push({ tool: t, presetId })
        setPresets(prev => ({ ...prev, [t]: presetId }))
    }
    const recall = usePaintRecall({
        toolMode,
        onActivateTool: setActiveTool,
        activePresetId: presets[paintToolFor(toolMode)],
        getColor: () => color,
        applyColor: setColor,
        applyPreset: load,
        applyBrushAsset: (ref, _snapshot, tool) => { load(refToString(ref), tool); return true },
    })

    host.current = {
        log: actionLog,
        bridge: bridgeRef.current,
        activeTool,
        color,
        presets,
        loads: loadsRef.current,
        pickTool: setActiveTool,
        pickColor: setColor,
        pickPreset: (tool, presetId) => setPresets(prev => ({ ...prev, [tool]: presetId })),
    }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
                toolMode={toolMode}
                activeDesignTool={isBrushToolMode(activeTool) ? null : "pointer"}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                toolSlots={recall.toolSlots}
                activeBrushPresetId={recall.activeBrushPresetId}
            />
        </TooltipProvider>
    )
}

function mount(initialTool: ActiveTool = "brush"): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board initial={{ nodes: [image("img", 120, 120), blur("a", 500, 120), blur("b", 640, 300)], connections: [] }} host={host} initialTool={initialTool} />)
    flushAll()
    advanceFrames(2)
    expect(host.current!.bridge).toBeTruthy()
    return host
}

/** A real stroke on the Image node; true when it left a paint step. */
function stroke(host: { current: Host | null }): boolean {
    const before = host.current!.log.getCursor()
    paintStrokeOnNode("img", 80, 40)
    advanceFrames(5)
    flushAll()
    const log = host.current!.log
    const top = log.getActions()[log.getCursor() - 1]
    return log.getCursor() > before && (top?.kind === "paint-stroke" || top?.kind === "paint-group")
}

function bind(host: { current: Host | null }, slot: number): void {
    host.current!.bridge!.bindCommandSlot(slot)
    flushAll()
}

function recall(host: { current: Host | null }, slot: number): void {
    host.current!.bridge!.recallActionBarSlot(slot)
    flushAll()
}

const slotAt = (i: number) => getActionBarState().slots[i] as ToolSlot | { kind: string } | null

describe("Action Bar 2 - Cmd+Alt+digit after a stroke binds the tool", () => {
    test("after a stroke: the tool with its brush and colour, drawn on the cell", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("brush")
        // Liveness: the stroke is a real paint step.
        expect(stroke(host)).toBe(true)
        bind(host, 4)
        expect(slotAt(4)).toEqual({ kind: "tool", tool: "brush", label: "Brush", color: RED, brush: { presetId: "builtin:ink" } })
        raiseActionBar()
        expectElement("action-bar-slot-4-icon").toBeVisible()
    })

    test("the digit picks them again: the tool, its brush and the colour, from anywhere", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("brush")
        expect(stroke(host)).toBe(true)
        bind(host, 4)
        // Move away from all three.
        host.current!.pickPreset("brush", "builtin:pencil")
        host.current!.pickColor(BLUE)
        host.current!.pickTool("pointer")
        flushAll()
        recall(host, 4)
        expect({ tool: host.current!.activeTool, color: host.current!.color, brush: host.current!.presets.brush })
            .toEqual({ tool: "brush", color: RED, brush: "builtin:ink" })
    })

    test("an Eraser slot loads its brush into the Eraser, not the tool in hand", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("eraser")
        expect(stroke(host)).toBe(true)
        bind(host, 2)
        expect(slotAt(2)).toEqual({ kind: "tool", tool: "eraser", label: "Eraser", color: RED, brush: { presetId: "builtin:soft" } })
        host.current!.pickTool("brush")
        host.current!.pickPreset("eraser", "builtin:hard")
        flushAll()
        const loadsBefore = host.current!.loads.length
        recall(host, 2)
        expect(host.current!.loads.slice(loadsBefore)).toEqual([{ tool: "eraser", presetId: "builtin:soft" }])
        expect(host.current!.activeTool).toBe("eraser")
        // The Brush's own preset is untouched.
        expect(host.current!.presets.brush).toBe("builtin:ink")
    })

    test("a bind is not a step of the work: binding twice after a stroke binds the tool twice", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("brush")
        expect(stroke(host)).toBe(true)
        bind(host, 4)
        bind(host, 5)
        expect([slotAt(4)?.kind, slotAt(5)?.kind]).toEqual(["tool", "tool"])
    })

    test("after a command it binds the command; undo the command and the stroke is last again", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("brush")
        expect(stroke(host)).toBe(true)
        host.current!.pickTool("pointer")
        flushAll()
        host.current!.bridge!.setSelection(["a", "b"])
        flushAll()
        host.current!.bridge!.alignMembers("left")
        flushAll()
        bind(host, 6)
        expect(slotAt(6)?.kind).toBe("command")
        // Back to the brush, and the align undone: the stroke is the last step.
        host.current!.log.undo() // the bind
        host.current!.log.undo() // the align
        host.current!.pickTool("brush")
        flushAll()
        bind(host, 6)
        expect(slotAt(6)?.kind).toBe("tool")
    })

    test("after a stroke with no paint tool in hand, it binds the last command, or nothing", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        const host = mount("brush")
        expect(stroke(host)).toBe(true)
        host.current!.pickTool("pointer")
        flushAll()
        const cursor = host.current!.log.getCursor()
        bind(host, 7)
        expect(slotAt(7)).toBe(null)
        expect(host.current!.log.getCursor()).toBe(cursor)
    })
})
