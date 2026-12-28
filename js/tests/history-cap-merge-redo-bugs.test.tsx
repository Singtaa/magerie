// Regression repro for two history-system bugs found in the architecture
// review (H1 + H2). Both drive the REAL production hooks — usePainting
// (buildPaintAction), useImageLayerSession (handleLayerAction "mergeDown",
// handleHistoryScrub) — wired together the same way NodeGraph wires them.
// No reimplementation of production logic in the harness (the M10 anti-
// pattern); the harness is pure glue + GPU readback.
//
// H1 — Budget divergence.
//   Paint undo has no step cap (#766), so the ledger can list more steps
//   than the canvas keeps once the shared history budget drops the oldest
//   pixel snapshots. Before the fix scrubbing to 0 advanced the ledger
//   cursor past snapshots the canvas could no longer restore: slider says
//   "fully reverted" while painted pixels remain on screen. The ledger now
//   drops those steps as the canvas does.
//
// H2 — mergeDown redo destroys a later same-canvas stroke.
//   mergeDown's forwardSideEffect runs `clonePixels` on EVERY redo, and
//   clonePixels -> PushPaintHistoryEntry unconditionally clears the canvas
//   redoStack. A merge followed by a paint stroke, undone twice then redone
//   twice, has its paint-stroke redo entry wiped during the merge redo, so
//   the stroke's pixels never come back though the ledger reports full redo.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting, useImageLayerSession } from "../src/node-graph/hooks"
import { SettingsProvider } from "../src/settings"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer, LayerAction } from "../src/nodes"

const NODE_ID = "img1"

function makeLayer(id: string, name: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id, name,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
        ...overrides,
    }
}

function makeNode(
    layers: Layer[],
    activeId: string,
    canvasW: number,
    canvasH: number,
): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: canvasW,
            canvasHeight: canvasH,
            layers,
            activeLayerId: activeId,
        },
    } as unknown as GraphNode
}

interface HarnessAPI {
    paintStrokeOnLayer: (layerId: string, color: { r: number; g: number; b: number }) => void
    mergeDown: (topLayerId: string) => void
    addLayer: () => void
    getLayers: () => Layer[]
    scrubTo: (target: number) => void
    inspectLayerCenter: (layerId: string) => { r: number; g: number; b: number; a: number } | null
    scopeSize: () => number
    scopeCursor: () => number
    canvasHistorySize: () => number
    canvasHistoryCursor: () => number
    undo: () => boolean
    redo: () => boolean
    limitNote: () => string | null
}

let api: HarnessAPI | null = null
/** The mounted harness, typed (`api = null` before a mount narrows the
 *  bare variable to `never` for the type checker). */
function mountedApi(): HarnessAPI {
    if (!api) throw new Error("harness not mounted")
    return api
}

function Harness(props: {
    initialLayers: Layer[]
    canvasW: number
    canvasH: number
}) {
    const { initialLayers, canvasW, canvasH } = props
    const firstActive = initialLayers[0]?.id ?? "L1"

    const [nodes, setNodes] = useState<GraphNode[]>([
        makeNode(initialLayers, firstActive, canvasW, canvasH),
    ])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

    // applyLayerSnapshot — same role as NodeGraph's: write the layer
    // snapshot into the canonical node list (state + ref). Passed to BOTH
    // usePainting and useImageLayerSession, exactly like production.
    const applyLayerSnapshot = useCallback((
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => {
        const next = latestNodesRef.current.map(n =>
            n.id === nodeId
                ? ({ ...n, params: { ...n.params, layers: [...layers], activeLayerId } } as GraphNode)
                : n,
        )
        latestNodesRef.current = next
        setNodes(next)
    }, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
    })

    // Materialize the native session + both initial layers up front.
    painting.getOrCreateBrushEngine(NODE_ID, undefined, canvasW, canvasH)
    painting.syncNativeLayersForNode(NODE_ID, initialLayers, firstActive)

    // ── useImageLayerSession: stub every NodeGraph-owned option; the
    //    paths under test (handleLayerAction mergeDown, handleHistoryScrub,
    //    the retention-cap effect) only need the painting surface + refs.
    const selectedNodeIdsRef = useRef<Set<string>>(new Set())
    const lassoSelectionRef = useRef<null>(null)
    const onOpenContextMenuRef = useRef<undefined>(undefined)
    const layersPopoverNodeIdsRef = useRef<Set<string>>(new Set())
    const handleLayerActionRef = useRef<(nodeId: string, action: LayerAction) => void>(() => {})
    const commitThumbnailDropRef = useRef<() => void>(() => {})
    const containerBounds = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

    const session = useImageLayerSession({
        nodes,
        latestNodesRef,
        actionLog,
        selectedNodeIdsRef,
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
        onRegisterPaintCanvas: () => {},
        onClearPaintCanvas: () => {},
        setFillPicker: () => {},
        setLassoSelection: () => {},
        lassoSelectionRef: lassoSelectionRef as React.MutableRefObject<null>,
        onOpenContextMenuRef: onOpenContextMenuRef as React.MutableRefObject<undefined>,
        filterDropTarget: null,
        layersPopoverNodeIdsRef,
        handleLayerActionRef,
        dispatchImageAction: () => {},
        commitThumbnailDropRef: commitThumbnailDropRef as unknown as React.MutableRefObject<never>,
        containerBounds,
        updateContainerBounds: () => {},
    } as unknown as Parameters<typeof useImageLayerSession>[0])

    const paintStrokeOnLayer = (layerId: string, color: { r: number; g: number; b: number }) => {
        const layerKey = `${NODE_ID}:${layerId}`
        painting.getOrCreateBrushEngine(layerKey, undefined, canvasW, canvasH)
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("no native session")
        const nid = entry.layerMap.get(layerId)
        if (!nid) throw new Error(`no native layer for ${layerId}`)
        entry.session.setActiveLayer(nid)
        const opts = {
            size: 24, color: { ...color, a: 1 }, opacity: 1, flow: 1, spacing: 0.1,
            blendMode: "normal" as const, hardness: 1,
        }
        if (!entry.session.begin(nid, opts)) throw new Error("begin failed")
        // Span the WHOLE canvas (radius reaches every corner) so the undo
        // snapshot is full-canvas, not bbox-cropped (P1a). H1 needs each entry
        // at ~W*H*4 so 50 strokes still exceed the 512MB byte cap and the
        // canvas evicts below the ledger; the centred dab also keeps the
        // canvas centre painted, which H2 inspects.
        entry.session.dab(canvasW / 2, canvasH / 2, Math.min(canvasW, canvasH), 1, 0)
        entry.session.commit()
        const paintAction = painting.buildPaintAction(NODE_ID, [layerKey], "Paint stroke", "paint-stroke")
        actionLog.append(paintAction)
    }

    const inspectLayerCenter = (layerId: string) => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) return null
        const nid = entry.layerMap.get(layerId)
        if (!nid) return null
        const tex = entry.session.layerTextureId(nid)
        if (!tex) return null
        const pixels = magerie.gpu!.readbackTexture(tex)
        if (!pixels) return null
        const cx = Math.floor(canvasW / 2)
        const cy = Math.floor(canvasH / 2)
        const idx = (cy * pixels.width + cx) * 4
        return { r: pixels.data[idx], g: pixels.data[idx + 1], b: pixels.data[idx + 2], a: pixels.data[idx + 3] }
    }

    const canvasHandle = () => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        return entry ? magerie.canvas!.get(entry.session.canvasId) : null
    }

    api = {
        paintStrokeOnLayer,
        mergeDown: (topLayerId: string) => session.handleLayerAction(NODE_ID, { type: "mergeDown", layerId: topLayerId } as LayerAction),
        addLayer: () => session.handleLayerAction(NODE_ID, { type: "add" } as LayerAction),
        getLayers: () => (((latestNodesRef.current[0]?.params ?? {}) as { layers?: Layer[] }).layers ?? []),
        scrubTo: (target: number) => session.handleHistoryScrub(NODE_ID, target),
        inspectLayerCenter,
        scopeSize: () => actionLog.getActionsByScope(`node:${NODE_ID}`).length,
        scopeCursor: () => actionLog.getCursorByScope(`node:${NODE_ID}`),
        // historySize() = undoStack + redoStack (total, conserved across
        // undo/redo); historyCursor() = undoStack size (the position).
        canvasHistorySize: () => canvasHandle()?.historySize() ?? 0,
        canvasHistoryCursor: () => canvasHandle()?.historyCursor() ?? 0,
        undo: () => actionLog.undo() !== null,
        redo: () => actionLog.redo() !== null,
        limitNote: () => session.getHistoryLimitNote(NODE_ID),
    }

    return <View testID="root" />
}

/** Shrink the shared history budget so this canvas keeps about `steps`
 *  undo steps: every entry goes straight to the spill file (GPU and memory
 *  budgets 0), and the disk budget fits `steps` entries the size of the
 *  first `probe` strokes' average. Pass the strokes already painted. */
function budgetForSteps(steps: number, probe: number): void {
    magerie.canvas!.settleHistory()
    const t = magerie.canvas!.historyTiers()!
    expect(t.diskBytes).toBeGreaterThan(0)
    magerie.canvas!.setHistoryBudgets({ gpu: 0, memory: 0, disk: Math.floor(t.diskBytes / probe * steps) })
}

const SPILL_ALL = { gpu: 0, memory: 0, disk: 2 ** 40 }

/** A stroke after the frames between strokes ran: the app's per-frame
 *  drain moves and drops history then, and the append that follows
 *  reconciles the ledger with it. */
function strokeAfterFrames(h: HarnessAPI, color: { r: number; g: number; b: number }): void {
    magerie.canvas!.settleHistory()
    h.paintStrokeOnLayer("L1", color)
}
const DROPPED_NOTE = "Older steps were dropped to make room."

describe("History bug H1: the history budget must not desync the scrubber", () => {
    test("the budget drops old steps: scrub-back floors at the canvas's oldest step, cursor stays in lock-step with pixels", () => {
        api = null
        // Paint undo has no step cap (#766): the ledger would keep every
        // stroke while the shared history budget drops the canvas's oldest
        // pixel snapshots. That is the divergence H1 fixed: the ledger must
        // drop them too.
        magerie.canvas!.setHistoryBudgets(SPILL_ALL)
        try {
            mountTestHarness(
                <Harness initialLayers={[makeLayer("L1", "Layer 1")]} canvasW={512} canvasH={512} />,
            )
            const h = mountedApi()

            const STROKES = 50
            const PROBE = 5
            for (let i = 0; i < PROBE; i++) h.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })
            expect(h.limitNote()).toBe(null)
            budgetForSteps(12, PROBE)
            for (let i = PROBE; i < STROKES; i++) strokeAfterFrames(h, { r: 1, g: 0, b: 0 })

            // The canvas dropped down to its budget, and the ledger dropped
            // the steps it can no longer restore as each append landed: it
            // holds exactly what the canvas holds, never more.
            const retained = h.canvasHistoryCursor()
            expect(retained).toBeLessThan(STROKES)
            expect(retained).toBeGreaterThan(5)
            expect(h.scopeSize()).toBe(retained)
            // The History popover says why history starts there.
            expect(h.limitNote()).toBe(DROPPED_NOTE)

            expect(h.inspectLayerCenter("L1")!.a).toBeGreaterThan(200) // painted, opaque

            // Scrub all the way back to 0 via the real production scrubber.
            h.scrubTo(0)

            // The cursor walks back exactly as far as the canvas can restore.
            expect(h.scopeCursor()).toBe(0)
            // The canvas undo stack drained completely; the total history
            // is conserved (snapshots moved undo->redo, none lost).
            expect(h.canvasHistoryCursor()).toBe(0)
            expect(h.canvasHistorySize()).toBe(retained)
            // Pixels agree with the floored cursor (the oldest retained
            // state is still painted). No desync.
            expect(h.inspectLayerCenter("L1")!.a).toBeGreaterThan(200)

            // Forward replay restores the painting, refills the canvas undo
            // stack, and returns the cursor to the end.
            h.scrubTo(STROKES)
            expect(h.scopeCursor()).toBe(retained)
            expect(h.canvasHistoryCursor()).toBe(retained)
            expect(h.inspectLayerCenter("L1")!.a).toBeGreaterThan(200)
        } finally {
            magerie.canvas!.setHistoryBudgets(null)
        }
    })
})

describe("Cmd+Z past the canvas's oldest snapshot (#766 P1-2)", () => {
    test("undo stops where the pixels stop, and redo brings back the stroke the ledger names", () => {
        api = null
        // Same divergence as H1, through Cmd+Z / Cmd+Shift+Z (ActionLog undo
        // / redo) instead of the scrubber.
        magerie.canvas!.setHistoryBudgets(SPILL_ALL)
        try {
            mountTestHarness(
                <Harness initialLayers={[makeLayer("L1", "Layer 1")]} canvasW={512} canvasH={512} />,
            )
            const h = mountedApi()
            const STROKES = 50
            const PROBE = 5
            // Stroke k paints the centre red = k/60, so the centre names the
            // last stroke applied.
            const red = (k: number) => Math.round(255 * k / 60)
            for (let k = 1; k <= PROBE; k++) h.paintStrokeOnLayer("L1", { r: k / 60, g: 0.5, b: 0 })
            budgetForSteps(12, PROBE)
            for (let k = PROBE + 1; k <= STROKES; k++) strokeAfterFrames(h, { r: k / 60, g: 0.5, b: 0 })
            const retained = h.canvasHistoryCursor()
            // Liveness: the canvas really dropped below the 50 strokes.
            expect(retained).toBeLessThan(STROKES)
            // The ledger claims only what the canvas can restore.
            expect(h.scopeSize()).toBe(retained)
            expect(h.scopeCursor()).toBe(retained)

            // Press Cmd+Z more times than there are strokes.
            let undone = 0
            for (let i = 0; i < STROKES + 5; i++) if (h.undo()) undone++
            // Every undo that moved the ledger moved the pixels.
            expect(undone).toBe(retained)
            expect(h.scopeCursor()).toBe(0)
            expect(h.canvasHistoryCursor()).toBe(0)
            const floorStroke = STROKES - retained
            expect(Math.abs(h.inspectLayerCenter("L1")!.r - red(floorStroke))).toBeLessThanOrEqual(1)

            // One redo: the ledger and the pixels both step to the next stroke.
            expect(h.redo()).toBe(true)
            expect(h.scopeCursor()).toBe(1)
            expect(Math.abs(h.inspectLayerCenter("L1")!.r - red(floorStroke + 1))).toBeLessThanOrEqual(1)
            // Redo to the end lands on the last stroke.
            while (h.redo()) { /* walk */ }
            expect(h.scopeCursor()).toBe(retained)
            expect(h.canvasHistoryCursor()).toBe(retained)
            expect(Math.abs(h.inspectLayerCenter("L1")!.r - red(STROKES))).toBeLessThanOrEqual(1)
        } finally {
            magerie.canvas!.setHistoryBudgets(null)
        }
    })
})

describe("Paint undo has no step cap (#766)", () => {
    test("after 60 strokes the ledger and the canvas hold all 60, and all 60 undo", () => {
        api = null
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "Layer 1")]} canvasW={256} canvasH={256} />
            </SettingsProvider>,
        )
        const h = mountedApi()
        for (let k = 1; k <= 60; k++) h.paintStrokeOnLayer("L1", { r: k / 70, g: 0.5, b: 0 })
        // Before #766 the Canvas Undo Steps setting capped this at 20.
        expect(h.scopeSize()).toBe(60)
        expect(h.canvasHistoryCursor()).toBe(60)
        expect(h.limitNote()).toBe(null)
        let undone = 0
        while (h.undo()) undone++
        expect(undone).toBe(60)
        expect(h.inspectLayerCenter("L1")!.a).toBe(0)
    })
})

describe("History bug H2: mergeDown redo destroys a later same-canvas stroke", () => {
    test("paint, merge, paint, scrub back 2 then forward 2 — the post-merge stroke must return", () => {
        api = null
        mountTestHarness(
            <Harness
                initialLayers={[makeLayer("L1", "Layer 1"), makeLayer("L2", "Layer 2")]}
                canvasW={64}
                canvasH={64}
            />,
        )
        if (!api) throw new Error("harness not mounted")

        // 1: paint L1 red, 2: paint L2 green.
        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })
        // 3: merge L2 down onto L1 (L1 center becomes the merged result).
        api.mergeDown("L2")
        // 4: paint L1 blue on top of the merged result.
        api.paintStrokeOnLayer("L1", { r: 0, g: 0, b: 1 })

        expect(api.scopeSize()).toBe(4)
        expect(api.scopeCursor()).toBe(4)
        const live = api.inspectLayerCenter("L1")
        expect(live!.b).toBeGreaterThan(150) // blue stroke is live

        // Scrub back across the blue stroke and the merge...
        api.scrubTo(2)
        // ...then forward again to the end.
        api.scrubTo(4)

        expect(api.scopeCursor()).toBe(4) // ledger: fully redone
        const restored = api.inspectLayerCenter("L1")
        // Correct behavior: the blue stroke is back. Bug: the merge redo's
        // clonePixels cleared the canvas redoStack, so session.redo() of the
        // blue stroke no-ops and the center is the merged (green) pixels.
        expect(restored!.b).toBeGreaterThan(150)
    })
})

describe("History scrubber floor: layer ops don't consume canvas history", () => {
    test("add layer, paint on it, scrub to 0 — the floor must not clamp at the layer op", () => {
        api = null
        mountTestHarness(
            <Harness
                initialLayers={[makeLayer("L1", "Layer 1")]}
                canvasW={64}
                canvasH={64}
            />,
        )
        if (!api) throw new Error("harness not mounted")

        // Add a layer (ledger 1/1), then paint one stroke on it (2/2).
        api.addLayer()
        const layers = api.getLayers()
        expect(layers.length).toBe(2)
        const newLayerId = layers.find(l => l.id !== "L1")!.id
        api.paintStrokeOnLayer(newLayerId, { r: 0, g: 1, b: 0 })

        expect(api.scopeSize()).toBe(2)
        expect(api.scopeCursor()).toBe(2)
        // Only the STROKE consumed a canvas paint-history entry; the
        // add-layer op restores via its layer snapshot.
        expect(api.canvasHistoryCursor()).toBe(1)
        expect(api.inspectLayerCenter(newLayerId)!.a).toBeGreaterThan(200)

        // Scrub all the way to 0. The old floor formula
        // (scopeCursor - canvas historyCursor = 2 - 1) clamped this at 1,
        // treating the fully-restorable add-layer entry as an evicted pixel
        // snapshot — the reported "can only scrub back to 1/2" bug.
        api.scrubTo(0)
        expect(api.scopeCursor()).toBe(0)
        expect(api.getLayers().length).toBe(1)     // added layer gone
        expect(api.canvasHistoryCursor()).toBe(0)  // stroke undone

        // Forward replay restores both the layer and the stroke.
        api.scrubTo(2)
        expect(api.scopeCursor()).toBe(2)
        expect(api.getLayers().length).toBe(2)
        expect(api.inspectLayerCenter(newLayerId)!.a).toBeGreaterThan(200)
    })
})
