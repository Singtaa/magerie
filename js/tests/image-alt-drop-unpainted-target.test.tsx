// Alt-drop onto an Image node nobody has painted yet (hero-video prep, 5 Oct).
//
// The native paint session is created lazily, on the first stroke. The
// compositeImage pre-flight required that session, so an alt-drop onto a
// fresh node, a dropped import or a just-opened document did nothing at all:
// no pixels, no undo entry, no message. An agent saw it as "alt-drag never
// finds a drop target"; a person saw a drop that silently didn't happen.
// The case now materializes the session first, as "duplicate" does.
//
// Drives the REAL hooks (usePainting + useImageLayerSession, wired the way
// NodeGraph wires them, same harness shape as history-cap-merge-redo-bugs);
// the only stub is the playback store that hands over the source's output
// texture. Liveness: the source texture exists and the target has NO
// session before the drop.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"

const TARGET = "img-target"
const SOURCE = "img-source"
const W = 32
const H = 32
const SRC = 8

function makeLayer(id: string): Layer {
    return {
        id, name: "Layer 1",
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function targetNode(): GraphNode {
    return {
        id: TARGET, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: { canvasWidth: W, canvasHeight: H, layers: [makeLayer("L1")], activeLayerId: "L1" },
    } as unknown as GraphNode
}

interface Api {
    drop: () => void
    hasSession: () => boolean
    centerPixel: () => { r: number; g: number; b: number; a: number } | null
    scopeSize: () => number
}

let api: Api | null = null

function Harness({ sourceTex }: { sourceTex: string }) {
    const [nodes, setNodes] = useState<GraphNode[]>([targetNode()])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeLayerId: string | undefined) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode) : n)
        latestNodesRef.current = next
        setNodes(next)
    }, [])
    // The source's executed output, the way the pipeline publishes it.
    const playbackStore = useMemo(() => {
        const snap = { nodeOutputTextures: new Map([[SOURCE, sourceTex]]) }
        return { getSnapshot: () => snap, subscribe: () => () => {} }
    }, [sourceTex])

    const painting = usePainting({
        latestNodesRef, latestConnectionsRef, docContext: null, screenToWorld,
        handleParamChange, applyLayerSnapshot, actionLog,
    })
    // Deliberately NO getOrCreateBrushEngine here: the target is unpainted.

    const selectedNodeIdsRef = useRef<Set<string>>(new Set())
    const session = useImageLayerSession({
        nodes, latestNodesRef, actionLog, selectedNodeIdsRef,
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
        lassoSelectionRef: { current: null },
        onOpenContextMenuRef: { current: undefined },
        filterDropTarget: null,
        layersPopoverNodeIdsRef: { current: new Set() },
        handleLayerActionRef: { current: () => {} },
        dispatchImageAction: () => {},
        commitThumbnailDropRef: { current: () => {} },
        containerBounds: { current: { x: 0, y: 0 } },
        updateContainerBounds: () => {},
    } as unknown as Parameters<typeof useImageLayerSession>[0])

    api = {
        drop: () => session.handleLayerAction(TARGET, { type: "compositeImage", layerId: "L1", sourceNodeId: SOURCE } as LayerAction),
        hasSession: () => painting.nativeSessionsRef.current.has(TARGET),
        centerPixel: () => {
            const entry = painting.nativeSessionsRef.current.get(TARGET)
            const nid = entry?.layerMap.get("L1")
            const tex = nid ? entry!.session.layerTextureId(nid) : null
            const px = tex ? magerie.gpu!.readbackTexture(tex) : null
            if (!px) return null
            const i = ((H / 2) * px.width + W / 2) * 4
            return { r: px.data[i], g: px.data[i + 1], b: px.data[i + 2], a: px.data[i + 3] }
        },
        scopeSize: () => actionLog.getActionsByScope(`node:${TARGET}`).length,
    }
    return <View testID="root" />
}

describeIf(!!magerie.gpu && !!magerie.canvas, "Alt-drop composite onto an unpainted Image node", () => {
    test("the drop lands: pixels on the target layer and one undo entry", () => {
        const rgba = new Uint8Array(SRC * SRC * 4)
        for (let i = 0; i < SRC * SRC; i++) rgba.set([255, 0, 0, 255], i * 4)
        const sourceTex = magerie.gpu!.createTextureFromRGBA(rgba, SRC, SRC)
        try {
            api = null
            mountTestHarness(<Harness sourceTex={sourceTex} />)
            if (!api) throw new Error("harness not mounted")
            const a = api as Api
            // Liveness: a real source, and the target really has no session.
            expect(magerie.gpu!.hasTexture(sourceTex)).toBe(true)
            expect(a.hasSession()).toBe(false)

            a.drop()

            expect(a.hasSession()).toBe(true)
            expect(a.scopeSize()).toBe(1)
            const c = a.centerPixel()
            expect(c?.r).toBe(255)
            expect(c?.a).toBe(255)
        } finally {
            magerie.gpu!.releaseTexture(sourceTex)
        }
    })
})
