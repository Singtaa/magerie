// E2E regression: duplicate-layer thumbnail must reflect the cloned
// source pixels immediately, with no need to click another layer.
//
// Pre-fix order in `buildLayerOpAction.pushSnapshot()`:
//   1. syncNativeLayersForNode  (creates new native layer, empty pixels)
//   2. applyLayerSnapshot       (setNodes + emit layerOp → schedules
//                                React re-render of LayersPopover)
//   3. setPaintOverlayVersion   (additional render trigger)
//   4. forwardSideEffect:
//      - clonePixels             (writes source pixels onto new layer)
//      - updateLayerThumbnail    (captures thumb from new layer's tex)
//
// React's render fires after the event handler returns. The render
// sees the new layer in the list, calls `getLayerThumbnailTextureId`
// for it. If `updateLayerThumbnail` had already run (step 4), the
// cached thumb is correct. But the popover-side `getLayerThumbnailTextureId`
// can also run BEFORE step 4 — on the render queued by step 2's
// setNodes — at which point the cache is empty and the popover
// captures an empty thumb. Clicking another layer triggers a
// re-render that invalidates the stale cached entry.
//
// The fix runs `forwardSideEffect` BETWEEN the native sync and the
// React-visible update, so updateLayerThumbnail completes before any
// LayersPopover render fires. This test pins that ordering.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection, NodeGraphAction } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "img1"
const CANVAS_W = 64
const CANVAS_H = 64

function makeLayer(id: string, name: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id, name, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
        ...overrides,
    }
}

function makeNode(layers: Layer[], activeId?: string): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers,
            activeLayerId: activeId ?? layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

interface HarnessAPI {
    paintStrokeOnLayer: (layerId: string, color: { r: number; g: number; b: number }) => void
    duplicateLayer: (sourceLayerId: string) => string  // returns new layer id
    getThumbnailCenterPixel: (layerId: string) => { r: number; g: number; b: number; a: number } | null
    layerExists: (layerId: string) => boolean
    layerCount: () => number
    painting: () => UsePaintingResult
}

let api: HarnessAPI | null = null

function Harness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(initialLayers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

    // applyLayerSnapshot mimics what NodeGraph does in production:
    // updates the local "JS shadow" of the node's layers + emits a
    // `layerOp` upward. The test doesn't have a useGraphActions to
    // emit to; we just record the new state on latestNodesRef so
    // syncNativeLayersForNode reads from the post-snapshot state.
    const applyLayerSnapshot = useCallback((
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => {
        latestNodesRef.current = latestNodesRef.current.map(n =>
            n.id === nodeId
                ? { ...n, params: { ...n.params, layers: [...layers], activeLayerId } }
                : n
        )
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

    // Ensure the native session exists.
    painting.getOrCreateBrushEngine(`${NODE_ID}:${initialLayers[0]?.id ?? "L1"}`, undefined, CANVAS_W, CANVAS_H)

    const paintStrokeOnLayer = (layerId: string, color: { r: number; g: number; b: number }) => {
        const layerKey = `${NODE_ID}:${layerId}`
        painting.getOrCreateBrushEngine(layerKey, undefined, CANVAS_W, CANVAS_H)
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
        entry.session.dab(CANVAS_W / 2, CANVAS_H / 2, 18, 1, 0)
        entry.session.commit()
        const paintAction = painting.buildPaintAction(NODE_ID, [layerKey], "Paint stroke", "paint-stroke")
        actionLog.append(paintAction)
    }

    // Mirror what NodeGraph's `handleLayerAction` case "duplicate"
    // does — build a layer-op with a `forwardSideEffect` that clones
    // pixels and captures the thumbnail. This is the exact production
    // flow whose ordering caused the empty-thumbnail bug.
    const duplicateLayer = (sourceLayerId: string): string => {
        const currentLayers = latestNodesRef.current[0].params.layers as Layer[]
        const currentActiveId = latestNodesRef.current[0].params.activeLayerId as string | undefined
        const srcIdx = currentLayers.findIndex(l => l.id === sourceLayerId)
        if (srcIdx < 0) throw new Error(`layer ${sourceLayerId} not found`)
        const srcLayer = currentLayers[srcIdx]
        const newLayerId = `${sourceLayerId}-copy`
        const newLayer: Layer = makeLayer(newLayerId, `${srcLayer.name} copy`, {
            visible: srcLayer.visible,
            opacity: srcLayer.opacity,
            blendMode: srcLayer.blendMode,
            alphaLock: srcLayer.alphaLock,
            clippingMask: srcLayer.clippingMask,
        })
        const newLayers = [...currentLayers]
        newLayers.splice(srcIdx + 1, 0, newLayer)

        const forwardSideEffect = () => {
            const sessionEntry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!sessionEntry || !magerie.canvas) return
            const srcNativeLayerId = sessionEntry.layerMap.get(sourceLayerId)
            const dstNativeLayerId = sessionEntry.layerMap.get(newLayerId)
            if (srcNativeLayerId && dstNativeLayerId) {
                magerie.canvas.clonePixels(
                    sessionEntry.session.canvasId, srcNativeLayerId,
                    sessionEntry.session.canvasId, dstNativeLayerId,
                )
                painting.updateLayerThumbnail(NODE_ID, newLayerId)
            }
        }

        const op = painting.buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Duplicate layer",
            beforeLayers: currentLayers,
            beforeActiveId: currentActiveId,
            afterLayers: newLayers,
            afterActiveId: newLayerId,
            forwardSideEffect,
        })
        op.apply()
        actionLog.append(op)
        return newLayerId
    }

    const getThumbnailCenterPixel = (layerId: string) => {
        const thumbId = painting.getLayerThumbnailTextureId(NODE_ID, layerId)
        if (!thumbId) return null
        const pixels = magerie.gpu!.readbackTexture(thumbId)
        if (!pixels) return null
        const cx = Math.floor(pixels.width / 2)
        const cy = Math.floor(pixels.height / 2)
        const idx = (cy * pixels.width + cx) * 4
        return {
            r: pixels.data[idx],
            g: pixels.data[idx + 1],
            b: pixels.data[idx + 2],
            a: pixels.data[idx + 3],
        }
    }

    const layerExists = (layerId: string) =>
        (latestNodesRef.current[0].params.layers as Layer[]).some(l => l.id === layerId)
    const layerCount = () =>
        (latestNodesRef.current[0].params.layers as Layer[]).length

    api = {
        paintStrokeOnLayer,
        duplicateLayer,
        getThumbnailCenterPixel,
        layerExists,
        layerCount,
        painting: () => painting,
    }

    return <View testID="harness" style={{ width: 100, height: 100 }} />
}

describe("#151 Phase 2: duplicated layer's thumbnail reflects cloned pixels immediately", () => {
    test("after duplicate, the new layer's thumbnail center is non-transparent (= source pixels)", () => {
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "L1")]} />)
        if (!api) throw new Error("harness not mounted")

        // Paint a fully-opaque red stroke at the canvas center.
        // (Note: don't read L1's thumb before painting — that captures
        // an empty cached thumb that won't be invalidated until something
        // touches L1's pixels via a tracked path. The point of THIS test
        // is the duped layer's thumb, not L1's cache-invalidation.)
        api.paintStrokeOnLayer("L1", { r: 255, g: 0, b: 0 })

        // Duplicate L1 — the duped layer's thumbnail must show the
        // cloned red stroke immediately, NOT a transparent checker.
        const newLayerId = api.duplicateLayer("L1")
        expect(api.layerExists(newLayerId)).toBe(true)
        expect(api.layerCount()).toBe(2)

        const dupedThumb = api.getThumbnailCenterPixel(newLayerId)
        if (!dupedThumb) throw new Error("duped layer thumb missing")
        // The duplicate cloned pixels from L1, so the thumb should
        // mirror L1's center pixel (alpha non-zero, red dominant).
        // Pre-fix: alpha was 0 here — empty thumb from the wrong-order
        // capture.
        expect(dupedThumb.a).toBeGreaterThan(200)
        expect(dupedThumb.r).toBeGreaterThan(200)
    })

    test("duped layer thumb matches source thumb without a subsequent select", () => {
        // Stricter than the previous test: bit-exact match (modulo
        // mipmap/resize rounding). Catches partial-clone bugs where
        // the thumb shows non-empty pixels but a different color than
        // the source (e.g. captured from layer 0 instead of source).
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "L1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 50, g: 200, b: 100 })  // green stroke
        const src = api.getThumbnailCenterPixel("L1")
        if (!src) throw new Error("L1 thumb missing after paint")

        const newId = api.duplicateLayer("L1")
        const dup = api.getThumbnailCenterPixel(newId)
        if (!dup) throw new Error("duped thumb missing")

        // RGB channel values should match the source (allow ±2 for
        // resize rounding — `magerie.gpu.resizeTexture` to 64×64 may
        // pick up sub-pixel artifacts at the stroke's edge).
        expect(Math.abs(dup.r - src.r)).toBeLessThan(3)
        expect(Math.abs(dup.g - src.g)).toBeLessThan(3)
        expect(Math.abs(dup.b - src.b)).toBeLessThan(3)
        expect(Math.abs(dup.a - src.a)).toBeLessThan(3)
    })

    test("setActiveLayerTexture refreshes the thumbnail (lasso transform + delete-selection paths)", () => {
        // setActiveLayerTexture is the central "the layer's pixels
        // just changed" entry point. It's called by:
        //   • commitFloatingBufferWithTransform (lasso transform commit)
        //   • deleteSelectionContents (lasso delete)
        //   • setActiveLayerTextureFromPainting wrapper from V-drag
        // Pre-fix, none of these paths refreshed the thumbnail —
        // updateLayerThumbnail was only called from buildPaintAction
        // (paint strokes) and from applyLayerSwaps (undo/redo). The
        // user would see the stale pre-swap thumb until they painted
        // another stroke or undid/redid the swap.
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "L1")]} />)
        if (!api) throw new Error("harness not mounted")

        // Paint red on L1 so the initial state has identifiable pixels.
        api.paintStrokeOnLayer("L1", { r: 255, g: 0, b: 0 })
        const beforeSwap = api.getThumbnailCenterPixel("L1")
        if (!beforeSwap) throw new Error("L1 thumb missing after paint")
        expect(beforeSwap.r).toBeGreaterThan(200)

        // Build a fresh blue texture and swap it in via
        // setActiveLayerTexture — the same call lasso transform's
        // commit uses internally per destination layer.
        const gpu = magerie.gpu!
        const blueTex = gpu.createBlankTexture(CANVAS_W, CANVAS_H, 0, 0, 1, 1)
        if (!blueTex) throw new Error("createBlankTexture failed")
        api.painting().setActiveLayerTexture(NODE_ID, blueTex)

        // Re-read the thumb: must show blue, not the cached red.
        const afterSwap = api.getThumbnailCenterPixel("L1")
        if (!afterSwap) throw new Error("L1 thumb missing after swap")
        expect(afterSwap.b).toBeGreaterThan(200)
        expect(afterSwap.r).toBeLessThan(50)
    })

    test("forwardSideEffect runs BEFORE applyLayerSnapshot — pins the render-order fix", () => {
        // Structural check: instrumenting both callbacks reveals the
        // call order. Pre-fix: applyLayerSnapshot fired first
        // (triggering a popover render against an empty thumb cache);
        // post-fix: forwardSideEffect runs in between
        // syncNativeLayersForNode and applyLayerSnapshot, so the
        // popover renders only after updateLayerThumbnail has captured
        // the cloned pixels. This is the smallest test that catches
        // the bug deterministically — the rendered-popover test above
        // doesn't because the unit-test harness doesn't flush an
        // intermediate render between setNodes and the next sync call.
        const order: string[] = []
        let runOpRef: (() => void) | null = null

        function ProbeHarness() {
            const latestNodesRef = useRef<GraphNode[]>([makeNode([makeLayer("L1", "L1")])])
            const latestConnectionsRef = useRef<Connection[]>([])
            const actionLog = useMemo(() => new ActionLog(), [])
            const handleParamChange = useCallback(() => {}, [])
            const screenToWorld = useCallback(() => ({ x: 0, y: 0 }), [])

            const applyLayerSnapshot = useCallback((
                nodeId: string,
                layers: ReadonlyArray<Layer>,
                activeLayerId: string | undefined,
            ) => {
                order.push("applyLayerSnapshot")
                latestNodesRef.current = latestNodesRef.current.map(n =>
                    n.id === nodeId
                        ? { ...n, params: { ...n.params, layers: [...layers], activeLayerId } }
                        : n
                )
            }, [])

            const painting = usePainting({
                latestNodesRef, latestConnectionsRef,
                docContext: null, screenToWorld, handleParamChange, applyLayerSnapshot, actionLog,
            })

            painting.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, CANVAS_W, CANVAS_H)

            // Expose the op-runner so the test can invoke it outside
            // render (calling apply() during render would set state
            // and recurse).
            runOpRef = () => {
                const op = painting.buildLayerOpAction({
                    rawNodeId: NODE_ID,
                    label: "probe",
                    beforeLayers: [makeLayer("L1", "L1")],
                    beforeActiveId: "L1",
                    afterLayers: [makeLayer("L1", "L1"), makeLayer("L2", "L2")],
                    afterActiveId: "L2",
                    forwardSideEffect: () => order.push("forwardSideEffect"),
                })
                op.apply()
            }

            return <View testID="order-probe" style={{ width: 100, height: 100 }} />
        }

        mountTestHarness(<ProbeHarness />)
        if (!runOpRef) throw new Error("runOpRef not wired")
        runOpRef()

        // Critical contract: forwardSideEffect must complete BEFORE
        // applyLayerSnapshot writes the new layer state. Otherwise the
        // setNodes inside applyLayerSnapshot schedules a render that
        // can read an empty thumb cache (because updateLayerThumbnail
        // inside forwardSideEffect hasn't run yet). Reverse this order
        // by editing `pushSnapshot` in usePainting.ts and watch this
        // assertion fail.
        const sideEffectIdx = order.indexOf("forwardSideEffect")
        const snapshotIdx = order.indexOf("applyLayerSnapshot")
        if (sideEffectIdx < 0 || snapshotIdx < 0 || sideEffectIdx >= snapshotIdx) {
            throw new Error(`order was: ${JSON.stringify(order)}`)
        }
        expect(sideEffectIdx).toBeGreaterThanOrEqual(0)
        expect(snapshotIdx).toBeGreaterThanOrEqual(0)
        expect(sideEffectIdx).toBeLessThan(snapshotIdx)
    })
})
