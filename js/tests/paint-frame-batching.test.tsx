// #488 P2a — per-frame dab batching: regression pins.
//
// continueStroke must NOT pay a dab batch (stamp + composite) per pointer
// move. Moves only QUEUE samples; the display-synced strokeFrame loop
// drains the queue in ONE batch per frame, and endStroke drains the
// remainder before commit. This is the amplifier fix for the field-
// reported slow-motion strokes: with stroke-time coalescing off, a
// mid-stroke main-thread stall (autosave bake, timelapse capture, GC)
// left hundreds of queued pointer events that each paid a full stamp +
// multi-layer composite on drain, so the stroke replayed in slow motion.
//
// Pins (drives the REAL usePainting begin/continue/endStroke path):
//   1. Zero batches while queueing: a synchronous burst of N moves adds
//      NO dab batches (pre-P2a behavior: one batch per move).
//   2. Frame drain: one advanceFrames tick stamps the queued samples
//      (composite shows paint along the early path) with batches bounded
//      by frames, not by N.
//   3. endStroke drain: samples queued after the last frame tick still
//      land at commit (no sample loss without a single rAF tick).

import React, { useCallback, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { isGPUAvailable } from "../src/pipeline"
import { getDabBatchDebugCount } from "../src/canvas"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const NODE_ID = "img-batch"
const CANVAS = 256

function makeLayer(id: string): Layer {
    return {
        id, name: id,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(layers: Layer[]): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: CANVAS, height: CANVAS,
        params: {
            canvasWidth: CANVAS,
            canvasHeight: CANVAS,
            layers,
            activeLayerId: layers[0].id,
        },
    } as unknown as GraphNode
}

interface HarnessAPI {
    begin: (x: number, y: number) => void
    move: (x: number, y: number) => boolean
    end: () => void
    /** RGBA of the node's live composite texture at canvas coords. */
    compositePixel: (x: number, y: number) => { r: number; g: number; b: number; a: number }
}

let api: HarnessAPI | null = null

function Harness() {
    const [nodes] = useState<GraphNode[]>([makeNode([makeLayer("L1")])])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback(() => {}, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])

    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS, CANVAS)
    painting.syncNativeLayersForNode(NODE_ID, latestNodesRef.current[0].params!.layers as Layer[], "L1")

    api = {
        begin: (x, y) => painting.beginStroke(x, y, 1, 1),
        move: (x, y) => painting.continueStroke(x, y, 1),
        end: () => painting.endStroke(),
        compositePixel: (x, y) => {
            const entry = painting.nativeSessionsRef.current.get(NODE_ID)
            if (!entry) throw new Error("no native session")
            const pixels = magerie.gpu!.readbackTexture(entry.session.currentTextureId)
            if (!pixels) throw new Error("composite readback failed")
            const idx = (Math.round(y) * pixels.width + Math.round(x)) * 4
            return { r: pixels.data[idx], g: pixels.data[idx + 1], b: pixels.data[idx + 2], a: pixels.data[idx + 3] }
        },
    }

    return <View testID="paint-batch-harness" style={{ width: 400, height: 300 }} />
}

describeIf(isGPUAvailable(), "paint frame batching (#488 P2a)", () => {
    test("pointer-move bursts queue without batching; frame + endStroke drains stamp them all", () => {
        api = null
        mountTestHarness(<Harness />)
        flushAll()
        if (!api) throw new Error("harness api not ready")
        const h = api as HarnessAPI

        h.begin(40, 128)

        // ── Pin 1: a synchronous 12-move burst adds ZERO dab batches.
        //    (Pre-P2a: continueStroke ran begin/endDabBatch per move, so
        //    this delta was >= 12.)
        const c0 = getDabBatchDebugCount()
        for (let x = 48; x <= 136; x += 8) {
            if (!h.move(x, 128)) throw new Error("continueStroke returned false - stroke not live")
        }
        const c1 = getDabBatchDebugCount()
        expect(c1 - c0).toBe(0)

        // ── Pin 2: real frames (forceRender runs App::Update, which fires
        //    the strokeFrame rAF - advanceFrames only ticks timers) drain
        //    the whole queue in batches bounded by FRAMES (not by move
        //    count), and the composite shows paint along the early path.
        magerie.forceRender()
        magerie.forceRender()
        const c2 = getDabBatchDebugCount()
        expect(c2 - c1).toBeGreaterThan(0)
        expect(c2 - c1).toBeLessThan(6)
        expect(h.compositePixel(64, 128).a).toBeGreaterThan(0)

        // ── Pin 3: samples queued AFTER the last frame tick still land,
        //    via the endStroke drain (no rAF between burst and pen-up).
        for (let x = 144; x <= 232; x += 8) h.move(x, 128)
        const c3 = getDabBatchDebugCount()
        expect(c3 - c2).toBe(0)
        h.end()
        flushAll()
        expect(h.compositePixel(200, 128).a).toBeGreaterThan(0)
        // Whole line present post-commit: start, middle, end.
        expect(h.compositePixel(48, 128).a).toBeGreaterThan(0)
        expect(h.compositePixel(140, 128).a).toBeGreaterThan(0)
        expect(h.compositePixel(228, 128).a).toBeGreaterThan(0)
    })
})
