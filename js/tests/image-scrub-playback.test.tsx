// Image-node history scrubber playback — comprehensive e2e regression
// coverage.
//
// Pins behaviour reported by user:
//   Reg A — Set layer opacity, scrub back through the opacity change,
//           scrub forward. Layer pixels must be intact and opacity
//           must restore to its scrubbed/live value at each step.
//   Reg B — Multi-step history (paint + add layer + paint + layer-op
//           layer-op...). Scrub 6→0→6. Every layer must exist with
//           its painted pixels intact at the end.
//
// The harness reproduces the relevant pieces of NodeGraph's flow:
//   - usePainting attached with a real ActionLog.
//   - Layer ops appended as `graph-snapshot` Actions whose apply/revert
//     mutate `latestNodesRef` + call `syncNativeLayersForNode` — exactly
//     what NodeGraph's `initialGraph` sync effect does on undo/redo
//     propagation.
//   - Paint strokes appended via `buildPaintAction` against the live
//     native session's commit.
//   - Scrub via the same scope-filtered actionLog walk that
//     `NodeGraph.handleHistoryScrub` performs.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { Action } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "img1"
const CANVAS_W = 64
const CANVAS_H = 64

function makeLayer(id: string, name: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id, name,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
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
    addLayer: (id: string, name: string) => void
    deleteLayer: (layerId: string) => void
    setOpacity: (layerId: string, opacity: number) => void
    paintStrokeOnLayer: (layerId: string, color: { r: number; g: number; b: number }) => void
    scrubTo: (target: number) => void
    inspectLayer: (layerId: string) => {
        exists: boolean
        opacity?: number
        visible?: boolean
        centerAlpha?: number
        centerR?: number
        centerG?: number
        centerB?: number
        nativeLayerId?: string
    }
    layerCount: () => number
    scopeSize: () => number
    scopeCursor: () => number
    compositeAlphaAt: (x: number, y: number) => number
    compositeRgbAt: (x: number, y: number) => { r: number; g: number; b: number; a: number }
    painting: () => UsePaintingResult
}

let api: HarnessAPI | null = null

function Harness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(initialLayers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        actionLog,
    })

    // Ensure the native session exists from the start so the test
    // doesn't rely on a paint dab to lazily create it.
    painting.getOrCreateBrushEngine(`${NODE_ID}:${initialLayers[0]?.id ?? "L1"}`, undefined, CANVAS_W, CANVAS_H)

    const writeLayers = (next: Layer[], activeId?: string) => {
        latestNodesRef.current = [makeNode(next, activeId)]
        painting.syncNativeLayersForNode(NODE_ID, next, activeId)
    }

    const addLayer = (id: string, name: string) => {
        const before = [...latestNodesRef.current[0].params.layers]
        const beforeActive = latestNodesRef.current[0].params.activeLayerId
        const newLayer = makeLayer(id, name)
        const after = [...before, newLayer]
        writeLayers(after, id)
        actionLog.append({
            id: `add-${id}-${Date.now()}-${Math.random()}`,
            scope: `node:${NODE_ID}`,
            kind: "graph-snapshot",
            label: `Add ${name}`,
            timestamp: Date.now(),
            apply: () => writeLayers(after, id),
            revert: () => writeLayers(before, beforeActive),
        })
    }

    const deleteLayer = (layerId: string) => {
        const before = [...latestNodesRef.current[0].params.layers]
        const beforeActive = latestNodesRef.current[0].params.activeLayerId
        if (before.length <= 1) throw new Error("can't delete the last layer")
        const idx = before.findIndex(l => l.id === layerId)
        if (idx < 0) throw new Error(`layer ${layerId} not found`)
        const after = before.filter(l => l.id !== layerId)
        // Mirror NodeGraph's case "delete" — call disposeLayerEngine
        // then write the new layers + activeId. The dispose is the
        // path that previously hard-removed the native layer; we want
        // to prove the soft variant preserves pixels through undo.
        painting.disposeLayerEngine(NODE_ID, layerId)
        const newActiveId = beforeActive === layerId ? after[Math.min(idx, after.length - 1)].id : beforeActive
        writeLayers(after, newActiveId)
        actionLog.append({
            id: `delete-${layerId}-${Date.now()}-${Math.random()}`,
            scope: `node:${NODE_ID}`,
            kind: "graph-snapshot",
            label: `Delete layer`,
            timestamp: Date.now(),
            apply: () => {
                painting.disposeLayerEngine(NODE_ID, layerId)
                writeLayers(after, newActiveId)
            },
            revert: () => writeLayers(before, beforeActive),
        })
    }

    const setOpacity = (layerId: string, opacity: number) => {
        const before = [...latestNodesRef.current[0].params.layers]
        const activeId = latestNodesRef.current[0].params.activeLayerId
        const after = before.map(l => l.id === layerId ? { ...l, opacity } : l)
        writeLayers(after, activeId)
        actionLog.append({
            id: `op-${layerId}-${Date.now()}-${Math.random()}`,
            scope: `node:${NODE_ID}`,
            kind: "graph-snapshot",
            label: `Set opacity`,
            timestamp: Date.now(),
            apply: () => writeLayers(after, activeId),
            revert: () => writeLayers(before, activeId),
        })
    }

    const paintStrokeOnLayer = (layerId: string, color: { r: number; g: number; b: number }) => {
        const layerKey = `${NODE_ID}:${layerId}`
        // Ensure the native session knows about this layer.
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

    const scrubTo = (target: number) => {
        const scope = `node:${NODE_ID}` as const
        const scopeActions = actionLog.getActionsByScope(scope)
        const clamped = Math.max(0, Math.min(target, scopeActions.length))
        let scopeCursor = actionLog.getCursorByScope(scope)
        let safety = actionLog.getActions().length * 2
        while (scopeCursor > clamped && safety-- > 0) {
            if (!actionLog.undo()) break
            scopeCursor = actionLog.getCursorByScope(scope)
        }
        while (scopeCursor < clamped && safety-- > 0) {
            if (!actionLog.redo()) break
            scopeCursor = actionLog.getCursorByScope(scope)
        }
    }

    const inspectLayer = (layerId: string) => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) return { exists: false }
        const nid = entry.layerMap.get(layerId)
        if (!nid) return { exists: false }
        const handle = magerie.canvas!.get(entry.session.canvasId)
        const props = handle?.getLayerProps(nid)
        const tex = entry.session.layerTextureId(nid)
        if (!tex) return { exists: true, opacity: props?.opacity, visible: props?.visible, nativeLayerId: nid }
        const pixels = magerie.gpu!.readbackTexture(tex)
        if (!pixels) return { exists: true, opacity: props?.opacity, visible: props?.visible, nativeLayerId: nid }
        const idx = (Math.floor(CANVAS_H / 2) * pixels.width + Math.floor(CANVAS_W / 2)) * 4
        return {
            exists: true,
            opacity: props?.opacity,
            visible: props?.visible,
            centerR: pixels.data[idx],
            centerG: pixels.data[idx + 1],
            centerB: pixels.data[idx + 2],
            centerAlpha: pixels.data[idx + 3],
            nativeLayerId: nid,
        }
    }

    const layerCount = () => latestNodesRef.current[0].params.layers.length
    const scopeSize = () => actionLog.getActionsByScope(`node:${NODE_ID}`).length
    const scopeCursor = () => actionLog.getCursorByScope(`node:${NODE_ID}`)

    const compositeRgbAt = (x: number, y: number) => {
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) return { r: 0, g: 0, b: 0, a: 0 }
        const tex = entry.session.compositeTextureId
        if (!tex) return { r: 0, g: 0, b: 0, a: 0 }
        const pixels = magerie.gpu!.readbackTexture(tex)
        if (!pixels) return { r: 0, g: 0, b: 0, a: 0 }
        const idx = (y * pixels.width + x) * 4
        return {
            r: pixels.data[idx],
            g: pixels.data[idx + 1],
            b: pixels.data[idx + 2],
            a: pixels.data[idx + 3],
        }
    }
    const compositeAlphaAt = (x: number, y: number) => compositeRgbAt(x, y).a

    api = {
        addLayer, deleteLayer, setOpacity, paintStrokeOnLayer, scrubTo, inspectLayer,
        layerCount, scopeSize, scopeCursor, compositeAlphaAt, compositeRgbAt,
        painting: () => painting,
    }

    return <View testID="root" />
}

describe("Image-node scrubber playback — regression coverage", () => {
    test("Reg A: paint + setOpacity + scrub-back + scrub-forward keeps layer pixels intact", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        // Establish baseline.
        expect(api.layerCount()).toBe(1)
        const baseline = api.inspectLayer("L1")
        expect(baseline.exists).toBe(true)
        expect(baseline.centerAlpha).toBe(0) // blank

        // 1. Paint a red stroke on L1.
        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })
        const afterPaint = api.inspectLayer("L1")
        expect(afterPaint.centerR ?? 0).toBeGreaterThan(100)
        expect(afterPaint.centerAlpha ?? 0).toBeGreaterThan(100)
        const paintedR = afterPaint.centerR!
        const paintedG = afterPaint.centerG!
        const paintedB = afterPaint.centerB!
        const paintedA = afterPaint.centerAlpha!

        // 2. Set L1 opacity to 0.5.
        api.setOpacity("L1", 0.5)
        expect(api.scopeSize()).toBe(2)
        expect(api.scopeCursor()).toBe(2)
        const afterOpacity = api.inspectLayer("L1")
        expect(afterOpacity.opacity).toBeCloseTo(0.5, 2)
        // Layer pixels (per-layer texture) are NOT affected by opacity —
        // opacity is a composite-time prop, not painted into the layer.
        expect(afterOpacity.centerR).toBe(paintedR)
        expect(afterOpacity.centerG).toBe(paintedG)
        expect(afterOpacity.centerB).toBe(paintedB)
        expect(afterOpacity.centerAlpha).toBe(paintedA)

        // 3. Scrub back to 1 (before opacity change, after paint).
        api.scrubTo(1)
        expect(api.scopeCursor()).toBe(1)
        const afterScrub1 = api.inspectLayer("L1")
        // Layer must still exist with painted pixels.
        expect(afterScrub1.exists).toBe(true)
        expect(afterScrub1.centerR).toBe(paintedR)
        expect(afterScrub1.centerG).toBe(paintedG)
        expect(afterScrub1.centerB).toBe(paintedB)
        expect(afterScrub1.centerAlpha).toBe(paintedA)
        // Opacity reverted.
        expect(afterScrub1.opacity).toBeCloseTo(1.0, 2)

        // 4. Scrub forward to 2 (re-apply opacity change).
        api.scrubTo(2)
        expect(api.scopeCursor()).toBe(2)
        const afterScrubBack = api.inspectLayer("L1")
        expect(afterScrubBack.exists).toBe(true)
        expect(afterScrubBack.centerR).toBe(paintedR)
        expect(afterScrubBack.centerG).toBe(paintedG)
        expect(afterScrubBack.centerB).toBe(paintedB)
        expect(afterScrubBack.centerAlpha).toBe(paintedA)
        expect(afterScrubBack.opacity).toBeCloseTo(0.5, 2)
    })

    test("Reg B: paint + add-layer + paint + 3 layer-ops, scrub 6→0→6 keeps all layers", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        // Build a 6-action history with paint AND layer ops.
        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })    // 1: paint L1 red
        api.addLayer("L2", "Layer 2")                          // 2: add L2
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })    // 3: paint L2 green
        api.setOpacity("L2", 0.5)                              // 4: L2 opacity 0.5
        api.setOpacity("L1", 0.7)                              // 5: L1 opacity 0.7
        api.setOpacity("L2", 0.3)                              // 6: L2 opacity 0.3

        expect(api.scopeSize()).toBe(6)
        expect(api.scopeCursor()).toBe(6)
        expect(api.layerCount()).toBe(2)

        // Capture live state.
        const liveL1 = api.inspectLayer("L1")
        const liveL2 = api.inspectLayer("L2")
        expect(liveL1.centerR ?? 0).toBeGreaterThan(100)
        expect(liveL2.centerG ?? 0).toBeGreaterThan(100)
        expect(liveL1.opacity).toBeCloseTo(0.7, 2)
        expect(liveL2.opacity).toBeCloseTo(0.3, 2)

        // Scrub all the way back to 0.
        api.scrubTo(0)
        expect(api.scopeCursor()).toBe(0)

        // Scrub all the way forward to 6.
        api.scrubTo(6)
        expect(api.scopeCursor()).toBe(6)

        // Verify both layers still exist with their painted pixels.
        const restoredL1 = api.inspectLayer("L1")
        const restoredL2 = api.inspectLayer("L2")

        expect(restoredL1.exists).toBe(true)
        expect(restoredL1.centerR ?? 0).toBeGreaterThan(100)
        expect(restoredL1.opacity).toBeCloseTo(0.7, 2)

        expect(restoredL2.exists).toBe(true)
        expect(restoredL2.centerG ?? 0).toBeGreaterThan(100)
        expect(restoredL2.opacity).toBeCloseTo(0.3, 2)
    })

    test("Reg B simplified: add-layer + paint + scrub-back + scrub-forward keeps Layer 2 pixels", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })   // 1
        api.addLayer("L2", "Layer 2")                          // 2
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })   // 3

        expect(api.scopeSize()).toBe(3)
        const liveL2 = api.inspectLayer("L2")
        const greenG = liveL2.centerG!
        expect(greenG).toBeGreaterThan(100)

        api.scrubTo(0)
        api.scrubTo(3)

        const restoredL2 = api.inspectLayer("L2")
        expect(restoredL2.exists).toBe(true)
        // Without preservation, Layer 2's native pixels get destroyed
        // when the "add layer" undo removes the layer. Redoing creates
        // a NEW empty native layer.
        expect(restoredL2.centerG).toBe(greenG)
    })

    test("Reg A multi-layer: paint L1+L2, setOpacity L2 mid-stream, scrub-back keeps L2 painted", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })   // 1
        api.addLayer("L2", "Layer 2")                          // 2
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })   // 3
        api.setOpacity("L2", 0.5)                              // 4

        const liveL2 = api.inspectLayer("L2")
        const paintedG = liveL2.centerG!
        expect(paintedG).toBeGreaterThan(100)
        expect(liveL2.opacity).toBeCloseTo(0.5, 2)

        // Scrub back to BEFORE the opacity change (still has L2 painted).
        api.scrubTo(3)
        const at3 = api.inspectLayer("L2")
        expect(at3.exists).toBe(true)
        expect(at3.centerG).toBe(paintedG)
        expect(at3.opacity).toBeCloseTo(1.0, 2)

        // Forward.
        api.scrubTo(4)
        const at4 = api.inspectLayer("L2")
        expect(at4.exists).toBe(true)
        expect(at4.centerG).toBe(paintedG)
        expect(at4.opacity).toBeCloseTo(0.5, 2)
    })

    test("scrubbing back through opacity-only history keeps layer pixels untouched", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })  // 1
        const paintedR = api.inspectLayer("L1").centerR!
        api.setOpacity("L1", 0.5)                            // 2

        // Scrub back across just the opacity change.
        api.scrubTo(1)

        const at1 = api.inspectLayer("L1")
        expect(at1.exists).toBe(true)
        // Pixels intact, opacity reverted.
        expect(at1.centerR).toBe(paintedR)
        expect(at1.opacity).toBeCloseTo(1.0, 2)
    })

    test("delete layer + Cmd+Z restores the layer with its painted pixels", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        // Paint L1, add L2, paint L2 green.
        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })
        api.addLayer("L2", "Layer 2")
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })

        const liveL2 = api.inspectLayer("L2")
        const greenG = liveL2.centerG!
        expect(greenG).toBeGreaterThan(100)
        expect(api.layerCount()).toBe(2)

        // Delete L2 (explicit user-initiated delete — runs through
        // disposeLayerEngine which used to hard-remove the native
        // layer). Now JS-side count drops to 1; native layer + pixels
        // should still be alive (soft).
        api.deleteLayer("L2")
        expect(api.layerCount()).toBe(1)

        // Cmd+Z (undo the delete via actionLog).
        api.scrubTo(api.scopeCursor() - 1)

        // JS layer is back AND its painted pixels survived the
        // round trip. This is the assertion that failed before the
        // disposeLayerEngine soft-fix.
        expect(api.layerCount()).toBe(2)
        const restoredL2 = api.inspectLayer("L2")
        expect(restoredL2.exists).toBe(true)
        expect(restoredL2.centerG).toBe(greenG)
    })

    test("layer thumbnails: new layer starts blank, doesn't alias to Layer 1", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })   // L1 has red
        api.addLayer("L2", "Layer 2")                          // L2 added blank

        // Thumbnail texture ids must NOT collide.
        const painting = api.painting()
        const thumb1 = painting.getLayerThumbnailTextureId(NODE_ID, "L1")
        const thumb2 = painting.getLayerThumbnailTextureId(NODE_ID, "L2")
        if (thumb1 && thumb2) {
            expect(thumb1).not.toBe(thumb2)
            // L1 thumbnail has red center; L2 thumbnail is transparent.
            const t1 = magerie.gpu!.readbackTexture(thumb1)!
            const t2 = magerie.gpu!.readbackTexture(thumb2)!
            const idx1 = (Math.floor(t1.height / 2) * t1.width + Math.floor(t1.width / 2)) * 4
            const idx2 = (Math.floor(t2.height / 2) * t2.width + Math.floor(t2.width / 2)) * 4
            expect(t1.data[idx1 + 0]).toBeGreaterThan(100)  // L1 thumb: red
            expect(t2.data[idx2 + 3]).toBe(0)                // L2 thumb: transparent
        }
    })

    test("layer thumbnails: thumbnails update as you paint, persist through scrub-back+forward", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer("L1", "Layer 1")]} />)
        if (!api) throw new Error("harness not mounted")

        api.paintStrokeOnLayer("L1", { r: 1, g: 0, b: 0 })   // 1
        api.addLayer("L2", "Layer 2")                          // 2
        api.paintStrokeOnLayer("L2", { r: 0, g: 1, b: 0 })   // 3

        const painting = api.painting()
        painting.updateLayerThumbnail(NODE_ID, "L1")
        painting.updateLayerThumbnail(NODE_ID, "L2")
        const liveThumb1 = painting.getLayerThumbnailTextureId(NODE_ID, "L1")
        const liveThumb2 = painting.getLayerThumbnailTextureId(NODE_ID, "L2")
        expect(liveThumb1).toBeDefined()
        expect(liveThumb2).toBeDefined()

        // Scrub all the way back, then forward.
        api.scrubTo(0)
        api.scrubTo(3)

        // Thumbnails should still resolve to valid textures.
        painting.updateLayerThumbnail(NODE_ID, "L1")
        painting.updateLayerThumbnail(NODE_ID, "L2")
        const restoredThumb1 = painting.getLayerThumbnailTextureId(NODE_ID, "L1")
        const restoredThumb2 = painting.getLayerThumbnailTextureId(NODE_ID, "L2")
        expect(restoredThumb1).toBeDefined()
        expect(restoredThumb2).toBeDefined()
        if (restoredThumb1) expect(magerie.gpu!.hasTexture(restoredThumb1)).toBe(true)
        if (restoredThumb2) expect(magerie.gpu!.hasTexture(restoredThumb2)).toBe(true)

        // L2's thumbnail still shows green (its painted state restored).
        if (restoredThumb2) {
            const t2 = magerie.gpu!.readbackTexture(restoredThumb2)!
            const idx = (Math.floor(t2.height / 2) * t2.width + Math.floor(t2.width / 2)) * 4
            expect(t2.data[idx + 1]).toBeGreaterThan(100) // green channel
        }
    })
})
