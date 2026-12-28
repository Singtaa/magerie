// Undoing a layer delete brings the layer back in the node's OUTPUT.
//
// Deleting a layer drops its pipeline instance state (paintCanvasTextureId:
// <layer>) and soft-hides its native layer; undo un-hides the native layer,
// so the node's own preview (the native composite) looks restored. But the
// texture was never registered with the pipeline again, so the Image node's
// output, what downstream nodes, export and the rest of the board read,
// composited the layer as empty until its next paint. Save finds a layer's
// pixels by that same key (bakePaintedTextures enumerates
// paintCanvasTextureId:<layer>), so a save after the undo kept the layer's
// last-saved pixels, or none: the restored layer came back blank on reopen.
//
// Real usePainting + useImageLayerSession + usePipeline, wired as NodeGraph
// and App wire them: onRegisterPaintCanvas / onClearPaintCanvas write the
// pipeline's instance state, and a layer snapshot updates the node's params.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"

const NODE_ID = "img-del"
const SIZE = 64

const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

function makeLayer(id: string): Layer {
    return { id, name: id, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false }
}

interface HarnessAPI {
    pipe: UsePipelineResult
    /** Paint the centre of `layerId` blue and register it with the pipeline,
     *  as a committed stroke does (finalizeCommittedNodes). */
    paintBlue: (layerId: string) => void
    layerAction: (action: LayerAction) => void
    undo: () => boolean
    redo: () => boolean
    layerIds: () => string[]
}

let api: HarnessAPI | null = null

function Harness() {
    const initialLayers = [makeLayer("L1"), makeLayer("L2")]
    const initialNode = {
        id: NODE_ID, type: "image", x: 0, y: 0, width: 256, height: 256,
        params: { canvasWidth: SIZE, canvasHeight: SIZE, layers: initialLayers, activeLayerId: "L2" },
    } as unknown as GraphNode
    const [nodes, setNodes] = useState<GraphNode[]>([initialNode])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const pipeRef = useRef(pipe)
    pipeRef.current = pipe
    const graphSet = useRef(false)
    if (!graphSet.current) {
        graphSet.current = true
        pipe.setGraph([{ ...initialNode, params: initialNode.params } as unknown as ExecutableNode], [])
    }
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeLayerId: string | undefined) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode) : n)
        latestNodesRef.current = next
        setNodes(next)
        pipeRef.current.updateNodeParams(nodeId, { layers: [...layers], activeLayerId } as Record<string, unknown>)
    }, [])
    const onRegisterPaintCanvas = useCallback((nodeId: string, textureId: string, stateKey?: string) => {
        pipeRef.current.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
    }, [])
    const onClearPaintCanvas = useCallback((nodeId: string, stateKey?: string) => {
        pipeRef.current.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", undefined)
        pipeRef.current.engine.invalidateNodeOutput(nodeId)
    }, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange: () => {},
        applyLayerSnapshot,
        actionLog,
        onRegisterPaintCanvas,
        getNodeInstanceState: pipe.getNodeInstanceState,
        setNodeInstanceState: pipe.setNodeInstanceState,
        onPaintStroke: (nodeId: string, version: number) => {
            pipeRef.current.updateNodeParams(nodeId, { paintVersion: version } as Record<string, unknown>)
        },
    } as unknown as Parameters<typeof usePainting>[0])
    painting.getOrCreateBrushEngine(NODE_ID, undefined, SIZE, SIZE)
    painting.syncNativeLayersForNode(NODE_ID, initialLayers, "L2")

    const session = useImageLayerSession({
        nodes,
        latestNodesRef,
        actionLog,
        selectedNodeIdsRef: useRef(new Set<string>()),
        playbackStore: undefined,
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
        onRegisterPaintCanvas,
        onClearPaintCanvas,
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

    api = {
        pipe,
        paintBlue: (layerId: string) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            const nid = entry?.layerMap.get(layerId)
            if (!entry || !nid) throw new Error(`no native layer for ${layerId}`)
            entry.session.setActiveLayer(nid)
            const opts = { size: 24, color: { r: 0, g: 0, b: 1, a: 1 }, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal" as const, hardness: 1 }
            if (!entry.session.begin(nid, opts)) throw new Error("begin failed")
            entry.session.dab(SIZE / 2, SIZE / 2, SIZE / 2, 1, 0)
            entry.session.commit()
            actionLog.append(painting.buildPaintAction(NODE_ID, [`${NODE_ID}:${layerId}`], "Paint stroke", "paint-stroke"))
            const tex = entry.session.layerTextureId(nid)
            if (!tex) throw new Error("no layer texture")
            onRegisterPaintCanvas(NODE_ID, tex, `paintCanvasTextureId:${layerId}`)
            pipeRef.current.updateNodeParams(NODE_ID, { paintVersion: Date.now() } as Record<string, unknown>)
        },
        layerAction: (action: LayerAction) => session.handleLayerAction(NODE_ID, action),
        undo: () => actionLog.undo() !== null,
        redo: () => actionLog.redo() !== null,
        layerIds: () => (((latestNodesRef.current[0]?.params ?? {}) as { layers?: Layer[] }).layers ?? []).map(l => l.id),
    }
    return <View testID="root" />
}

/** Execute the node and read its output's centre pixel. */
async function outputCentre(h: HarnessAPI): Promise<{ r: number; g: number; b: number; a: number }> {
    h.pipe.engine.invalidateNodeOutput(NODE_ID)
    await h.pipe.execute()
    await sleep(40)
    const out = h.pipe.getNodeOutput(NODE_ID, "out-image")
    const tex = out?.type === "image" ? (out.handle as unknown as { textureId: string }).textureId : ""
    const rb = tex ? magerie.gpu!.readbackTexture(tex) : undefined
    if (!rb) throw new Error("no node output to read")
    const i = ((rb.height >> 1) * rb.width + (rb.width >> 1)) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

const isBlue = (p: { r: number; g: number; b: number }) => p.b > 180 && p.r < 80 && p.g < 80

describe("undoing a layer delete restores the layer in the node's output", () => {
    test("paint L2 blue, delete it, undo: the output shows the blue again (and redo hides it)", async () => {
        if (!magerie.gpu || !magerie.pipeline) throw new Error("native bindings not bound")
        api = null
        mountTestHarness(<Harness />)
        if (!api) throw new Error("harness not mounted")
        const h: HarnessAPI = api
        await outputCentre(h)
        h.paintBlue("L2")
        // Liveness: the blue reached the output.
        expect(isBlue(await outputCentre(h))).toBe(true)

        h.layerAction({ type: "delete", layerId: "L2" } as LayerAction)
        expect(h.layerIds().join(",")).toBe("L1")
        expect(isBlue(await outputCentre(h))).toBe(false)

        expect(h.undo()).toBe(true)
        expect(h.layerIds().join(",")).toBe("L1,L2")
        const restored = await outputCentre(h)
        expect(isBlue(restored) ? "blue" : `not blue (${restored.r},${restored.g},${restored.b},${restored.a})`).toBe("blue")
        // What save enumerates for the layer.
        expect(typeof h.pipe.getNodeInstanceState<string>(NODE_ID, "paintCanvasTextureId:L2")).toBe("string")

        expect(h.redo()).toBe(true)
        expect(isBlue(await outputCentre(h))).toBe(false)
    })
})
