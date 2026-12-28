// A painted Image node and a paced stroke on it, for the Record Mode
// live-pointer tests (determinism-live-pointer, record-live-pointer): the
// stroke a person draws under macOS 26 event pacing, which live-pointer
// catch-up (node-graph/hooks/paintLivePointer.ts) judges against the physical
// pointer, recorded and replayed.

import React, { useCallback, useRef, useState } from "react"
import { View } from "magerie-react"
import { mountTestHarness, flushAll, readTexture, wallSleep } from "./framework"
import type { Pixels } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/nodes"

const CANVAS = 256

export interface Painter {
    begin: (x: number, y: number) => void
    move: (x: number, y: number, injected: boolean) => boolean
    end: () => void
    stroking: () => boolean
    /** The node's composite. */
    pixels: () => Pixels
}

let painter: Painter | null = null

function PainterBoard({ nodeId }: { nodeId: string }) {
    const [nodes] = useState<GraphNode[]>([{
        id: nodeId, type: "image", x: 0, y: 0, width: CANVAS, height: CANVAS,
        params: {
            canvasWidth: CANVAS, canvasHeight: CANVAS,
            layers: [{ id: "L1", name: "L1", visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false } satisfies Layer],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode])
    const latestNodesRef = useRef<GraphNode[]>(nodes)
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
    } as unknown as Parameters<typeof usePainting>[0])

    painting.getOrCreateBrushEngine(nodeId, undefined, CANVAS, CANVAS)
    painting.syncNativeLayersForNode(nodeId, latestNodesRef.current[0].params!.layers as Layer[], "L1")

    painter = {
        begin: (x, y) => painting.beginStroke(x, y, 1, 1),
        // Raw coords are container coords (identity screenToWorld, no offset).
        move: (x, y, injected) => painting.continueStroke(x, y, 1, undefined, 0, 0, undefined, x, y, injected),
        end: () => painting.endStroke(),
        stroking: () => painting.isStroking(),
        pixels: () => {
            const entry = painting.nativeSessionsRef.current.get(nodeId)
            if (!entry) throw new Error("no native session")
            return readTexture(entry.session.currentTextureId)
        },
    }
    return <View testID={`live-take-${nodeId}`} style={{ width: 400, height: 300 }} />
}

/** An Image node to paint, on a board of its own. */
export function mountPainter(nodeId: string): Painter {
    painter = null
    mountTestHarness(<PainterBoard nodeId={nodeId} />)
    flushAll()
    if (!painter) throw new Error("painter board not ready")
    return painter
}

export type LivePointer = { x: number, y: number, buttons?: number } | null

/**
 * A paced stroke as a person draws it: healthy samples, then a delivery stall
 * while the cursor runs on (synthesis), a stale sample from the backlog
 * (dropped), the stream back, then the button up before the Up (force-ended).
 * `live` moves the physical pointer; a replay has none (null) and sends the
 * samples injected. `frame` is one frame of the board clock.
 */
export async function pacedStroke(p: Painter, live: ((at: LivePointer) => void) | null, frame: (ms?: number) => void): Promise<void> {
    const injected = live === null
    p.begin(40, 128)
    for (let x = 48; x <= 80; x += 8) {
        live?.({ x, y: 128, buttons: 1 })
        p.move(x, 128, injected)
        frame()
    }
    // Stall: no events, the cursor runs on. Catch-up's staleness gate reads
    // the wall clock, so the recording waits it out.
    if (live) await wallSleep(60)
    frame(60)
    for (let x = 96; x <= 200; x += 26) {
        live?.({ x, y: 128, buttons: 1 })
        frame()
    }
    // The backlog's stale sample, far behind the cursor.
    p.move(100, 60, injected)
    frame()
    // The stream is back near the cursor.
    live?.({ x: 204, y: 128, buttons: 1 })
    p.move(204, 128, injected)
    frame()
    // The button is up; the Up is still queued.
    for (let i = 0; i < 4 && p.stroking(); i++) {
        live?.({ x: 204, y: 128, buttons: 0 })
        frame()
    }
    if (p.stroking()) p.end()
    flushAll()
}
