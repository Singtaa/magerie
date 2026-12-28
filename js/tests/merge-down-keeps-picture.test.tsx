// Merge Down must never change what the node shows, and Cmd+Z after it must
// bring the upper layer back in the node's OUTPUT.
//
// The merge drew the merged pixels at the LOWER layer's opacity and mode, so
// merging the pond's Multiply wash into its 47% outline layer turned the whole
// picture pale (Magerie Hero prep, 17 Oct). Undo restored the native layers,
// so the node's own preview looked right, but never registered the upper
// layer's texture with the pipeline again: the output, export and everything
// wired downstream left that layer out until the board was reopened.
//
// Real usePainting + useImageLayerSession + usePipeline, wired as NodeGraph and
// App wire them (layer-delete-undo.test.tsx is the same harness for Delete).

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import type { GraphNode, Connection, ContextMenuItem } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"
import { mergeDownBlocker } from "../src/nodes"
import { installChildGraphSyncProvider, getChildGraphId } from "../src/node-graph"
import type { SubgraphInternalGraph } from "../src/node-graph"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { mirrorLayerFilterGraphs } from "../src/app"

const NODE_ID = "img-merge"
const SIZE = 64
const FILTER_ID = "flt-invert"

/** A layer filter subgraph (in -> invert -> out), as live-filter-stroke-e2e builds it. */
function makeInvertFilterNode(): GraphNode {
    const subgraph: SubgraphInternalGraph = {
        nodes: [
            { id: "f-in", type: "image", label: "in", params: {}, exported: true },
            { id: "f-inv", type: "invert", label: "invert", params: { channels: "rgb" } },
            { id: "f-out", type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [
            { fromNodeId: "f-in", fromPortId: "out-image", toNodeId: "f-inv", toPortId: "in-image" },
            { fromNodeId: "f-inv", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" },
        ],
        layout: { "f-in": { x: 0, y: 0 }, "f-inv": { x: 200, y: 0 }, "f-out": { x: 400, y: 0 } },
    }
    return {
        id: FILTER_ID, type: "subgraph", x: 400, y: 0,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {}, subgraph,
    } as unknown as GraphNode
}

const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return { id, name: id, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false, ...overrides }
}

interface Rgb { r: number; g: number; b: number }

interface HarnessAPI {
    pipe: UsePipelineResult
    /** A hard round dab on `layerId`, registered with the pipeline as a
     *  committed stroke is (finalizeCommittedNodes). */
    paint: (layerId: string, color: Rgb, cx: number, cy: number, radius: number) => void
    layerAction: (action: LayerAction) => void
    openLayerMenu: (layerId: string) => ContextMenuItem[]
    undo: () => boolean
    redo: () => boolean
    layers: () => Layer[]
    historySize: () => number
    /** What the board shows for a painted node: the paint canvas's own
     *  composite of every visible layer. */
    shown: () => Uint8Array
    /** One layer's native pixels. */
    layerPixels: (layerId: string) => Uint8Array
}

let api: HarnessAPI | null = null

function Harness(props: { initialLayers: Layer[]; filterNode?: GraphNode }) {
    const { initialLayers, filterNode } = props
    const activeId = initialLayers[initialLayers.length - 1].id
    const initialNode = {
        id: NODE_ID, type: "image", x: 0, y: 0, width: 256, height: 256,
        params: { canvasWidth: SIZE, canvasHeight: SIZE, layers: initialLayers, activeLayerId: activeId },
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
        if (filterNode) {
            // The filter's native child graph, as useGraphHistory registers it at mount.
            installChildGraphSyncProvider()
            syncGraphToNativeShadow({ nodes: [initialNode, filterNode], connections: [] })
            if (!getChildGraphId(filterNode.id)) throw new Error("filter child graph not registered")
            mirrorLayerFilterGraphs(NODE_ID, initialLayers, id => (id === filterNode.id ? filterNode : undefined),
                { get: pipe.getNodeInstanceState, set: pipe.setNodeInstanceState })
        }
    }
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    // useGraphPipelineSync's mirror, which runs on every layer change.
    const mirrorFilters = useCallback((layers: ReadonlyArray<Layer>) => {
        const p = pipeRef.current
        mirrorLayerFilterGraphs(NODE_ID, layers, id => (id === filterNode?.id ? filterNode : undefined),
            { get: p.getNodeInstanceState, set: p.setNodeInstanceState }, id => p.engine.invalidateNodeOutput(id))
    }, [filterNode])
    const applyLayerSnapshot = useCallback((nodeId: string, layers: ReadonlyArray<Layer>, activeLayerId: string | undefined) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode) : n)
        latestNodesRef.current = next
        setNodes(next)
        pipeRef.current.updateNodeParams(nodeId, { layers: [...layers], activeLayerId } as Record<string, unknown>)
        mirrorFilters(layers)
    }, [mirrorFilters])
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
    // Once, at mount: later renders would hide every layer added since.
    const synced = useRef(false)
    if (!synced.current) {
        synced.current = true
        painting.getOrCreateBrushEngine(NODE_ID, undefined, SIZE, SIZE)
        painting.syncNativeLayersForNode(NODE_ID, initialLayers, activeId)
    }

    const menuItemsRef = useRef<ContextMenuItem[]>([])
    const onOpenContextMenuRef = useRef<((items: ContextMenuItem[], position: { x: number; y: number }) => void) | undefined>(
        (items) => { menuItemsRef.current = items })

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
        onOpenContextMenuRef,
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
        paint: (layerId, color, cx, cy, radius) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            const nid = entry?.layerMap.get(layerId)
            if (!entry || !nid) throw new Error(`no native layer for ${layerId}`)
            entry.session.setActiveLayer(nid)
            const opts = { size: 24, color: { ...color, a: 1 }, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal" as const, hardness: 1 }
            if (!entry.session.begin(nid, opts)) throw new Error("begin failed")
            entry.session.dab(cx, cy, radius, 1, 0)
            entry.session.commit()
            actionLog.append(painting.buildPaintAction(NODE_ID, [`${NODE_ID}:${layerId}`], "Paint stroke", "paint-stroke"))
            const tex = entry.session.layerTextureId(nid)
            if (!tex) throw new Error("no layer texture")
            onRegisterPaintCanvas(NODE_ID, tex, `paintCanvasTextureId:${layerId}`)
            pipeRef.current.updateNodeParams(NODE_ID, { paintVersion: Date.now() } as Record<string, unknown>)
        },
        layerAction: (action) => session.handleLayerAction(NODE_ID, action),
        openLayerMenu: (layerId) => {
            menuItemsRef.current = []
            session.handleLayerRowContextMenu(NODE_ID, layerId, { x: 0, y: 0 })
            return menuItemsRef.current
        },
        undo: () => actionLog.undo() !== null,
        redo: () => actionLog.redo() !== null,
        layers: () => (((latestNodesRef.current[0]?.params ?? {}) as { layers?: Layer[] }).layers ?? []),
        historySize: () => actionLog.getActionsByScope(`node:${NODE_ID}`).length,
        shown: () => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)!
            const canvas = magerie.canvas!.get(entry.session.canvasId)!
            return new Uint8Array(magerie.gpu!.readbackTexture(canvas.compositeTextureId())!.data)
        },
        layerPixels: (layerId) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)!
            const tex = entry.session.layerTextureId(entry.layerMap.get(layerId)!)!
            return new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)
        },
    }
    return <View testID="root" />
}

function mounted(initialLayers: Layer[], filterNode?: GraphNode): HarnessAPI {
    if (!magerie.gpu || !magerie.pipeline) throw new Error("native bindings not bound")
    api = null
    mountTestHarness(<Harness initialLayers={initialLayers} filterNode={filterNode} />)
    if (!api) throw new Error("harness not mounted")
    return api
}

function mergeItem(items: ContextMenuItem[]): { label: string; disabled?: boolean } | undefined {
    for (const item of items) if ("onSelect" in item && item.id === "merge-down") return item
    return undefined
}

/** Execute the node and read its whole output. */
async function output(h: HarnessAPI): Promise<Uint8Array> {
    h.pipe.engine.invalidateNodeOutput(NODE_ID)
    await h.pipe.execute()
    await sleep(40)
    const out = h.pipe.getNodeOutput(NODE_ID, "out-image")
    const tex = out?.type === "image" ? (out.handle as unknown as { textureId: string }).textureId : ""
    const rb = tex ? magerie.gpu!.readbackTexture(tex) : undefined
    if (!rb || rb.width !== SIZE || rb.height !== SIZE) throw new Error("no node output to read")
    return new Uint8Array(rb.data)
}

/** The largest per-channel difference, with where it is. */
function maxDiff(a: Uint8Array, b: Uint8Array): string {
    let max = 0
    let at = -1
    for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i])
        if (d > max) { max = d; at = i }
    }
    if (max <= 2) return "same"
    const px = at >> 2
    return `differs by ${max} at (${px % SIZE}, ${Math.floor(px / SIZE)}): ${a.slice(px * 4, px * 4 + 4).join(",")} vs ${b.slice(px * 4, px * 4 + 4).join(",")}`
}

/** Pixels where the output is not transparent, so a picture test has a picture. */
function opaqueCount(px: Uint8Array): number {
    let n = 0
    for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++
    return n
}

const RED: Rgb = { r: 0.9, g: 0.2, b: 0.1 }
const TEAL: Rgb = { r: 0.2, g: 0.7, b: 0.7 }
const BLUE: Rgb = { r: 0.1, g: 0.2, b: 0.9 }
const GREEN: Rgb = { r: 0.1, g: 0.8, b: 0.2 }

describe("mergeDownBlocker: when one layer can hold the pair", () => {
    const L = (id: string, o: Partial<Layer> = {}) => makeLayer(id, o)
    test("the bottom layer has nothing to merge into", () => {
        expect(mergeDownBlocker([L("a"), L("b")], 0)).toBe("bottom")
        expect(mergeDownBlocker([L("a"), L("b")], 2)).toBe("bottom")
    })
    test("a pair on nothing visible merges in any mode and opacity", () => {
        expect(mergeDownBlocker([L("a", { opacity: 0.47 }), L("b", { blendMode: "multiply" })], 1)).toBe(null)
        expect(mergeDownBlocker([L("x", { visible: false }), L("a", { blendMode: "screen" }), L("b", { blendMode: "overlay" })], 2)).toBe(null)
    })
    test("over a shown layer, both must be Normal; opacity is free", () => {
        expect(mergeDownBlocker([L("x"), L("a", { opacity: 0.5 }), L("b", { opacity: 0.3 })], 2)).toBe(null)
        expect(mergeDownBlocker([L("x"), L("a", { blendMode: "multiply" }), L("b")], 2)).toBe("blendModeBelow")
        expect(mergeDownBlocker([L("x"), L("a"), L("b", { blendMode: "multiply" })], 2)).toBe("blendMode")
    })
    test("hidden layers and clips outside the pair are refused", () => {
        expect(mergeDownBlocker([L("a", { visible: false }), L("b")], 1)).toBe("hidden")
        expect(mergeDownBlocker([L("a"), L("b", { visible: false })], 1)).toBe("hidden")
        expect(mergeDownBlocker([L("x"), L("a", { clippingMask: true }), L("b")], 2)).toBe("clipped")
        expect(mergeDownBlocker([L("a"), L("b"), L("c", { clippingMask: true })], 1)).toBe("clipped")
        // A clip on the upper layer clips to the lower one: inside the pair.
        expect(mergeDownBlocker([L("a"), L("b", { clippingMask: true })], 1)).toBe(null)
    })
})

describe("Merge Down keeps the picture", () => {
    test("a Multiply layer merged into a 47% layer at the bottom: the output is unchanged", async () => {
        const h = mounted([makeLayer("L1", { opacity: 0.47 }), makeLayer("L2", { blendMode: "multiply" })])
        // Overlapping dabs leave four regions: L1 only, L2 only, both, neither.
        h.paint("L1", RED, 26, 26, 18)
        h.paint("L2", TEAL, 38, 38, 18)
        const before = await output(h)
        expect(opaqueCount(before)).toBeGreaterThan(500)

        h.layerAction({ type: "mergeDown", layerId: "L2" } as LayerAction)
        expect(h.layers().map(l => `${l.id}@${l.opacity}/${l.blendMode}`).join(",")).toBe("L1@1/normal")
        expect(maxDiff(before, await output(h))).toBe("same")
    })

    test("two Normal layers over a shown layer: the output is unchanged", async () => {
        const h = mounted([makeLayer("L1"), makeLayer("L2", { opacity: 0.5 }), makeLayer("L3", { opacity: 0.6 })])
        h.paint("L1", BLUE, 32, 32, 30)
        h.paint("L2", RED, 24, 24, 16)
        h.paint("L3", GREEN, 40, 36, 16)
        const before = await output(h)

        h.layerAction({ type: "mergeDown", layerId: "L3" } as LayerAction)
        expect(h.layers().map(l => `${l.id}@${l.opacity}/${l.blendMode}`).join(",")).toBe("L1@1/normal,L2@1/normal")
        expect(maxDiff(before, await output(h))).toBe("same")
    })

    test("Cmd+Z brings the upper layer back in the output, and redo merges again", async () => {
        const h = mounted([makeLayer("L1", { opacity: 0.47 }), makeLayer("L2", { blendMode: "multiply" })])
        h.paint("L1", RED, 26, 26, 18)
        h.paint("L2", TEAL, 38, 38, 18)
        const before = await output(h)
        h.layerAction({ type: "mergeDown", layerId: "L2" } as LayerAction)
        const merged = await output(h)

        expect(h.undo()).toBe(true)
        expect(h.layers().map(l => `${l.id}@${l.opacity}/${l.blendMode}`).join(",")).toBe("L1@0.47/normal,L2@1/multiply")
        expect(typeof h.pipe.getNodeInstanceState<string>(NODE_ID, "paintCanvasTextureId:L2")).toBe("string")
        expect(maxDiff(before, await output(h))).toBe("same")

        expect(h.redo()).toBe(true)
        expect(h.layers().map(l => l.id).join(",")).toBe("L1")
        expect(maxDiff(merged, await output(h))).toBe("same")
    })
})

describe("Merge Down bakes a layer's filter in", () => {
    for (const filtered of ["L2", "L1"] as const) {
        test(`the filter on ${filtered === "L2" ? "the upper" : "the lower"} layer: the output is unchanged, and Cmd+Z brings the filter back`, async () => {
            const at = (id: string) => (id === filtered ? { filterNodeId: FILTER_ID } : {})
            const h = mounted([makeLayer("L1", at("L1")), makeLayer("L2", { opacity: 0.6, ...at("L2") })], makeInvertFilterNode())
            h.paint("L1", BLUE, 26, 26, 18)
            h.paint("L2", RED, 38, 38, 18)
            const before = await output(h)
            // Liveness: the filter ran, so the merge has a filtered texture to bake.
            expect(typeof h.pipe.getNodeInstanceState<string>(NODE_ID, `filteredTextureId:${filtered}`)).toBe("string")

            h.layerAction({ type: "mergeDown", layerId: "L2" } as LayerAction)
            expect(h.layers().map(l => `${l.id}@${l.opacity}/${l.filterNodeId ?? "-"}`).join(",")).toBe("L1@1/-")
            expect(maxDiff(before, await output(h))).toBe("same")

            expect(h.undo()).toBe(true)
            expect(h.layers().find(l => l.id === filtered)?.filterNodeId).toBe(FILTER_ID)
            expect(maxDiff(before, await output(h))).toBe("same")
        })
    }
})

describe("Merge Down is refused where one layer can't keep the picture", () => {
    test("a layer over a Multiply layer with a layer showing below: disabled in the menu, and the action changes nothing", async () => {
        const h = mounted([makeLayer("L1"), makeLayer("L2", { blendMode: "multiply" }), makeLayer("L3", { opacity: 0.6 })])
        h.paint("L1", BLUE, 32, 32, 30)
        h.paint("L2", TEAL, 24, 24, 16)
        h.paint("L3", RED, 40, 36, 16)
        const before = await output(h)

        // The menu path ran (liveness), and names why.
        const blocked = mergeItem(h.openLayerMenu("L3"))
        expect(blocked?.label).toBe("Merge Down (needs Normal below)")
        expect(blocked?.disabled).toBe(true)
        // The same menu on a layer that can merge offers it.
        const allowed = mergeItem(h.openLayerMenu("L2"))
        expect(allowed?.label).toBe("Merge Down")
        expect(allowed?.disabled).toBe(false)

        const steps = h.historySize()
        h.layerAction({ type: "mergeDown", layerId: "L3" } as LayerAction)
        expect(h.historySize()).toBe(steps)
        expect(h.layers().map(l => l.id).join(",")).toBe("L1,L2,L3")
        expect(maxDiff(before, await output(h))).toBe("same")
    })
})

// The 3D editor's UV Layout is a guide (its lines must never reach the game):
// it shows where the node is painted and is left out of the node's output, so
// a Material, and Export glb, never see it. Adding it again replaces the
// guide instead of stacking another.
describe("A guide layer: shown while painting, left out of the output", () => {
    /** A black square of side 8 at (x, y) on transparency, as a picture to add. */
    function picture(x: number, y: number): string {
        const px = new Uint8Array(SIZE * SIZE * 4)
        for (let j = y; j < y + 8; j++) for (let i = x; i < x + 8; i++) px[(j * SIZE + i) * 4 + 3] = 255
        return magerie.gpu!.createTextureFromRGBA(px, SIZE, SIZE)
    }
    const alphaAt = (px: Uint8Array, x: number, y: number) => px[(y * SIZE + x) * 4 + 3]

    test("the guide goes on top, locked, keeps the active layer; the board shows it and the output does not", async () => {
        const h = mounted([makeLayer("L1")])
        h.paint("L1", RED, 20, 20, 10)
        const before = await output(h)
        expect(opaqueCount(before)).toBeGreaterThan(100)

        h.layerAction({ type: "addPicture", name: "UV Layout", textureId: picture(44, 44), guide: true })
        const layers = h.layers()
        expect(layers.map(l => l.name)).toEqual(["L1", "UV Layout"])
        const guide = layers[1]
        expect([guide.guide, guide.locked, guide.visible]).toEqual([true, true, true])

        // The board, from the paint canvas: the square is there.
        expect(alphaAt(h.shown(), 47, 47)).toBe(255)
        // The output: the same picture as before, no square.
        const after = await output(h)
        expect(alphaAt(after, 47, 47)).toBe(0)
        expect(maxDiff(before, after)).toBe("same")

        // A guide merged would reach the output, so Merge Down refuses it.
        const blocked = mergeItem(h.openLayerMenu(guide.id))
        expect(blocked?.label).toBe("Merge Down (guide layer)")
        expect(blocked?.disabled).toBe(true)
    })

    test("adding it again replaces the guide's picture, one layer, one undo step back to the first", async () => {
        const h = mounted([makeLayer("L1")])
        h.paint("L1", RED, 20, 20, 10)
        h.layerAction({ type: "addPicture", name: "UV Layout", textureId: picture(44, 44), guide: true })
        const first = h.layers()[1]
        const steps = h.historySize()

        h.layerAction({ type: "addPicture", name: "UV Layout", textureId: picture(4, 44), guide: true })
        expect(h.layers().map(l => l.name)).toEqual(["L1", "UV Layout"])
        expect(h.layers()[1].id).toBe(first.id)
        expect(h.historySize()).toBe(steps + 1)
        const now = h.layerPixels(first.id)
        expect([alphaAt(now, 7, 47), alphaAt(now, 47, 47)]).toEqual([255, 0])

        expect(h.undo()).toBe(true)
        const back = h.layerPixels(first.id)
        expect([alphaAt(back, 7, 47), alphaAt(back, 47, 47)]).toEqual([0, 255])
        expect(h.redo()).toBe(true)
        const again = h.layerPixels(first.id)
        expect([alphaAt(again, 7, 47), alphaAt(again, 47, 47)]).toEqual([255, 0])
    })
})
