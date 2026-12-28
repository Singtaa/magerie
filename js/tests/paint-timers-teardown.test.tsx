// Paint and brush timers do not outlive their owner (#897).
//
// Every JS timer runs on one clock that later tests move, so a timer a test
// leaves pending fires inside another test (#897: a 3 s grace ran out in
// 25 ms). The runner now releases each test's tree at its end, and what
// stays pending after that belongs to the module that made it. Each case
// here drives the real owner, tears it down at the moment its timer is
// pending, and asserts that nothing made at that module's setTimeout is
// left, and that the deferred work it owed was not lost.
//
// A timer is told apart by its site (timerSites.ts): the first frame of the
// call that made it. Each case learns its module's frame once, from a probe
// timer the module makes on an otherwise idle clock.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, flushAll, timerMark, timersLeftSince } from "./framework"
import type { LeftTimer } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph, type ToolMode } from "../src/node-graph"
import { deferStrokeEndUpdate, enqueueBrushRegen } from "../src/node-graph/testing"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { paintStrokeOnNode } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()
const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas

/** The first frame of a site: the line that called setTimeout. */
const frameOfSite = (site: string): string => site.split(" < ")[0]

/** The frame `make` sets its timer at, learned from one probe timer; the
 *  probe is fired before this returns. */
function timerFrameOf(make: () => void): string {
    const mark = timerMark()
    make()
    const made = timersLeftSince(mark)
    expect(`probe timers made: ${made.length}`).toBe("probe timers made: 1")
    expect(made[0].site !== "", "the probe timer has a site").toBe(true)
    advanceFrames(2)
    return frameOfSite(made[0].site)
}

function pendingAt(frame: string, mark: number): LeftTimer[] {
    return timersLeftSince(mark).filter(t => frameOfSite(t.site) === frame)
}

interface PaintBoardProps {
    graph: Graph
    toolModeRef: { current: ToolMode }
    onPaintStroke: (nodeId: string, version: number) => void
}

function PaintBoard({ graph, toolModeRef, onPaintStroke }: PaintBoardProps) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    toolModeRef.current = toolMode
    const graphRef = useRef(graph).current
    const handleAction = useCallback(() => { /* not under test */ }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 700 }}>
                    <Pressable testID="set-brush-mode" onPress={() => setToolMode("brush")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                        <NodeGraph initialGraph={graphRef} onAction={handleAction} toolMode={toolMode} onPaintStroke={onPaintStroke} />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** A board with one Image node, in brush mode. */
function mountPaintBoard(nodeId: string, onPaintStroke: (nodeId: string, version: number) => void): void {
    const toolModeRef = { current: "select" as ToolMode }
    const graph: Graph = { nodes: [createGraphNode({ type: "image", x: 160, y: 120, id: nodeId })], connections: [] }
    mountTestHarness(<PaintBoard graph={graph} toolModeRef={toolModeRef} onPaintStroke={onPaintStroke} />)
    advanceFrames(2)
    magerie.injectClickOnElement("set-brush-mode")
    flushAll()
    expect(`tool: ${toolModeRef.current}`).toBe("tool: brush")
    advanceFrames(2)
}

/** A board with one Brush node whose preview stroke is recorded: mounting
 *  it queues the node's preview regen. */
function mountBrushBoard(nodeId: string): void {
    const node = createGraphNode({ type: "brush", id: nodeId, x: 160, y: 120 })
    const points = Array.from({ length: 12 }, (_, i) => ({ x: 0.1 + i * 0.07, y: 0.5 + 0.2 * Math.sin(i / 2), pressure: 0.8 }))
    node.params = { ...node.params, previewStroke: { points, sizeRatio: 1, aspect: 1, opacity: 1, strokeId: "teardown-regen" } }
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(<PaintBoard graph={graph} toolModeRef={{ current: "select" }} onPaintStroke={() => { /* not under test */ }} />)
}

/** The real usePainting + useImageLayerSession, wired as NodeGraph wires
 *  them (layer-op-paint-version's harness), on one two-layer Image node. */
let layerAction: ((action: LayerAction) => void) | null = null

function LayerSessionBoard() {
    const SIZE = 64
    const layer = (id: string): Layer => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })
    const initialLayers = [layer("L1"), layer("L2")]
    const [nodes, setNodes] = useState<GraphNode[]>([{
        id: "teardown-layers", type: "image", x: 0, y: 0, width: 256, height: 256,
        params: { canvasWidth: SIZE, canvasHeight: SIZE, layers: initialLayers, activeLayerId: "L1" },
    } as unknown as GraphNode])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeLayerId: string | undefined) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode) : n)
        latestNodesRef.current = next
        setNodes(next)
    }, [])
    const painting = usePainting({
        latestNodesRef, latestConnectionsRef, docContext: null, screenToWorld,
        handleParamChange: () => {}, applyLayerSnapshot, actionLog,
    })
    painting.getOrCreateBrushEngine("teardown-layers", undefined, SIZE, SIZE)
    painting.syncNativeLayersForNode("teardown-layers", initialLayers, "L1")
    const session = useImageLayerSession({
        nodes, latestNodesRef, actionLog,
        selectedNodeIdsRef: useRef(new Set<string>()),
        isStroking: painting.isStroking,
        applyLayerSnapshot,
        buildLayerOpAction: painting.buildLayerOpAction,
        updateLayerThumbnail: painting.updateLayerThumbnail,
        disposeLayerEngine: painting.disposeLayerEngine,
        recompositeNode: painting.recompositeNode,
        getLayerThumbnailTextureId: painting.getLayerThumbnailTextureId,
        paintOverlayVersion: painting.paintOverlayVersion,
        nativeSessionsRef: painting.nativeSessionsRef,
        resolveSession: painting.resolveSession,
        getOrCreateBrushEngine: painting.getOrCreateBrushEngine,
        getFilteredTexture: painting.getFilteredTexture,
        onRegisterPaintCanvas: () => {},
        onClearPaintCanvas: () => {},
        setFillPicker: () => {},
        setLassoSelection: () => {},
        lassoSelectionRef: useRef(null),
        onOpenContextMenuRef: useRef(undefined),
        filterDropTarget: null,
        layersPopoverNodeIdsRef: useRef(new Set<string>()),
        handleLayerActionRef: useRef<(nodeId: string, action: LayerAction) => void>(() => {}),
        dispatchImageAction: () => {},
        commitThumbnailDropRef: useRef(() => {}),
        containerBounds: useRef({ x: 0, y: 0 }),
        updateContainerBounds: () => {},
    } as unknown as Parameters<typeof useImageLayerSession>[0])
    layerAction = action => session.handleLayerAction("teardown-layers", action)
    return <View testID="root" />
}

/** Step frames until a timer made at `frame` is pending (at most `limit`). */
function stepUntilPending(frame: string, mark: number, limit = 60): LeftTimer[] {
    for (let i = 0; i < limit; i++) {
        const pending = pendingAt(frame, mark)
        if (pending.length > 0) return pending
        advanceFrames(1)
    }
    return pendingAt(frame, mark)
}

describeIf(nativeReady, "paint and brush timers do not outlive their owner (#897)", () => {
    test("a stroke end's deferred updates run when the board unmounts, and leave no timer", () => {
        const frame = timerFrameOf(() => deferStrokeEndUpdate(() => { /* probe */ }))
        const strokes: string[] = []
        mountPaintBoard("teardown-img", (nodeId, version) => strokes.push(`${nodeId}@${version}`))
        const mark = timerMark()
        paintStrokeOnNode("teardown-img", 120, 60)
        // Liveness: the stroke end deferred its updates, and they have not run.
        const pending = stepUntilPending(frame, mark)
        expect(`stroke-end timers pending before the unmount: ${pending.length}`).toBe("stroke-end timers pending before the unmount: 1")
        const ranBefore = strokes.length
        // The board goes (a document switch, a closed window, a test's end)
        // in the tick between the pen-up and its deferred updates.
        mountTestHarness(<View />)
        expect(`stroke-end timers left after the unmount: ${pendingAt(frame, mark).length}`).toBe("stroke-end timers left after the unmount: 0")
        // The update it owed (the paint version that marks the document
        // dirty) ran instead of being lost.
        expect(`onPaintStroke calls: before ${ranBefore}, after ${strokes.length}`).toBe(`onPaintStroke calls: before ${ranBefore}, after ${ranBefore + 1}`)
    })

    test("a Brush node's queued preview regen leaves no drain timer once the node unmounts", () => {
        const frame = timerFrameOf(() => enqueueBrushRegen("teardown-regen-probe", () => { /* probe */ }))
        const mark = timerMark()
        mountBrushBoard("teardown-brush")
        // Liveness: the mounted brush queued its regen and the drain is waiting.
        const pending = stepUntilPending(frame, mark, 4)
        expect(`regen drains pending before the unmount: ${pending.length}`).toBe("regen drains pending before the unmount: 1")
        // The node goes before its regen runs: the job is cancelled, and the
        // drain that would run it must go with it.
        mountTestHarness(<View />)
        expect(`regen drains left after the unmount: ${pendingAt(frame, mark).length}`).toBe("regen drains left after the unmount: 0")
    })

    test("a layer filter's delayed recomposite leaves no timer once its board unmounts", () => {
        layerAction = null
        mountTestHarness(<LayerSessionBoard />)
        if (!layerAction) throw new Error("layer session board not mounted")
        const mark = timerMark()
        ;(layerAction as (action: LayerAction) => void)({ type: "setFilter", layerId: "L1", filterNodeId: "teardown-blur" })
        // Liveness: the filter set its recomposite, ~250 ms out (the
        // pipeline's time to cache the filtered textures).
        const recomposites = timersLeftSince(mark).filter(t => t.dueInMs > 200 && t.dueInMs <= 250)
        expect(`recomposites pending before the unmount: ${recomposites.length}`).toBe("recomposites pending before the unmount: 1")
        const frame = frameOfSite(recomposites[0].site)
        // The board goes first: the next board to show the node syncs its
        // layers on adopt, so the recomposite is not owed, and its timer goes.
        mountTestHarness(<View />)
        expect(`recomposites left after the unmount: ${pendingAt(frame, mark).length}`).toBe("recomposites left after the unmount: 0")
    })
})
