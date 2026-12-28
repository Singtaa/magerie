// A layer op that rewrites a layer's pixels bumps the node's paintVersion (#774).
//
// The native canvas changes a layer's texture IN PLACE, so the Image node's
// per-layer filter sub-cache (executeWithLayers) learns of new pixels only
// from params.paintVersion, which every pixel writer bumps through
// onPaintStroke: a stroke, its undo and redo, a fill, a lasso commit. Merge
// down and composite image (an Alt-drop) rewrote a layer through the canvas
// history and re-registered the SAME texture id with no bump. While the
// sub-cache never hit under the native engine (#774) nobody saw it; with the
// cache hitting, a filter on the merged-into layer kept its pre-merge output.
//
// Drives the real usePainting + useImageLayerSession, wired as NodeGraph
// wires them (the history-cap-merge-redo-bugs harness), and records every
// onPaintStroke.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"
import type { PlaybackStore } from "../src/pipeline"

const NODE_ID = "img1"
const SOURCE_ID = "src-img"
const SIZE = 64

function makeLayer(id: string): Layer {
    return {
        id, name: id,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

interface HarnessAPI {
    paint: (layerId: string) => void
    layerAction: (action: LayerAction) => void
    /** Versions onPaintStroke reported for the node, in order. */
    bumps: () => number[]
    undo: () => boolean
    redo: () => boolean
    layerIds: () => string[]
    /** Actions in the node's history scope. */
    scopeSize: () => number
}

let api: HarnessAPI | null = null

function Harness({ playbackStore }: { playbackStore?: PlaybackStore }) {
    const initialLayers = [makeLayer("L1"), makeLayer("L2")]
    const [nodes, setNodes] = useState<GraphNode[]>([{
        id: NODE_ID, type: "image", x: 0, y: 0, width: 256, height: 256,
        params: { canvasWidth: SIZE, canvasHeight: SIZE, layers: initialLayers, activeLayerId: "L1" },
    } as unknown as GraphNode])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const bumpsRef = useRef<number[]>([])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeLayerId: string | undefined) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode) : n)
        latestNodesRef.current = next
        setNodes(next)
    }, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange: () => {},
        applyLayerSnapshot,
        actionLog,
        onPaintStroke: (nodeId: string, version: number) => { if (nodeId === NODE_ID) bumpsRef.current.push(version) },
    })
    painting.getOrCreateBrushEngine(NODE_ID, undefined, SIZE, SIZE)
    painting.syncNativeLayersForNode(NODE_ID, initialLayers, "L1")

    const session = useImageLayerSession({
        nodes,
        latestNodesRef,
        actionLog,
        selectedNodeIdsRef: useRef(new Set<string>()),
        playbackStore,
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

    api = {
        paint: (layerId: string) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            const nid = entry?.layerMap.get(layerId)
            if (!entry || !nid) throw new Error(`no native layer for ${layerId}`)
            entry.session.setActiveLayer(nid)
            const opts = { size: 24, color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal" as const, hardness: 1 }
            if (!entry.session.begin(nid, opts)) throw new Error("begin failed")
            entry.session.dab(SIZE / 2, SIZE / 2, SIZE, 1, 0)
            entry.session.commit()
            actionLog.append(painting.buildPaintAction(NODE_ID, [`${NODE_ID}:${layerId}`], "Paint stroke", "paint-stroke"))
        },
        layerAction: (action: LayerAction) => session.handleLayerAction(NODE_ID, action),
        bumps: () => [...bumpsRef.current],
        undo: () => actionLog.undo() !== null,
        redo: () => actionLog.redo() !== null,
        layerIds: () => (((latestNodesRef.current[0]?.params ?? {}) as { layers?: Layer[] }).layers ?? []).map(l => l.id),
        scopeSize: () => actionLog.getActionsByScope(`node:${NODE_ID}`).length,
    }
    return <View testID="root" />
}

function mounted(playbackStore?: PlaybackStore): HarnessAPI {
    api = null
    mountTestHarness(<Harness playbackStore={playbackStore} />)
    if (!api) throw new Error("harness not mounted")
    return api
}

/** apply, undo and redo of `op` each bump paintVersion once more than the
 *  last bump before it. `applied` is the liveness check for the op itself. */
function expectBumpsAcross(h: HarnessAPI, op: () => void, applied: () => boolean): void {
    const before = h.bumps().length
    op()
    expect(applied()).toBe(true)
    expect(h.bumps().length).toBe(before + 1)
    expect(h.undo()).toBe(true)
    expect(h.bumps().length).toBe(before + 2)
    expect(h.redo()).toBe(true)
    expect(h.bumps().length).toBe(before + 3)
    // Versions only grow: the sub-cache key never repeats an older one.
    const versions = h.bumps()
    for (let i = 1; i < versions.length; i++) expect(versions[i]).toBeGreaterThan(versions[i - 1])
}

describe("a layer op that rewrites pixels bumps paintVersion (#774)", () => {
    test("merge down: its apply, undo and redo", () => {
        const h = mounted()
        h.paint("L1")
        h.paint("L2")
        const actions = h.scopeSize()
        expectBumpsAcross(h, () => h.layerAction({ type: "mergeDown", layerId: "L2" } as LayerAction),
            () => h.layerIds().join(",") === "L1" && h.scopeSize() === actions + 1)
    })

    test("composite image (an Alt-drop): its apply, undo and redo", () => {
        const source = magerie.gpu!.createBlankTexture(16, 16, 0, 0, 1, 1)
        const store = {
            getSnapshot: () => ({ nodeOutputTextures: new Map([[SOURCE_ID, source]]) }),
            subscribe: () => () => {},
        } as unknown as PlaybackStore
        try {
            const h = mounted(store)
            h.paint("L1")
            const actions = h.scopeSize()
            expectBumpsAcross(h, () => h.layerAction({ type: "compositeImage", layerId: "L1", sourceNodeId: SOURCE_ID } as LayerAction),
                () => h.scopeSize() === actions + 1)
        } finally {
            magerie.gpu!.releaseTexture(source)
        }
    })

    test("a layer op that leaves pixels alone does not bump (add layer)", () => {
        const h = mounted()
        h.paint("L1")
        const before = h.bumps().length
        h.layerAction({ type: "add" } as LayerAction)
        // Liveness: the layer was added.
        expect(h.layerIds().length).toBe(3)
        expect(h.bumps().length).toBe(before)
    })
})
