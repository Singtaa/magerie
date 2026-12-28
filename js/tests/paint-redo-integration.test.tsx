// Integration test for paint redo through the unified ActionLog.
//
// After #147 R2 (BrushEngine retirement), image-node paint history lives in
// the native canvas's per-canvas undo stack. The Action's apply/revert walks
// `session.undo()` / `session.redo()`, and the displayed composite texture
// id changes as the canvas restores its prior layer pixel state.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll } from "./framework"
import { View, Text } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import type { GraphNode, Connection } from "../src/node-graph/types"
import { PlaybackStore } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

let hookResult: UsePaintingResult | null = null
let testActionLog: ActionLog | null = null

function Harness({ nodes, store }: { nodes: GraphNode[]; store: PlaybackStore }) {
    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const connectionsRef = useRef<Connection[]>([])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const handleParamChange = useCallback(() => {}, [])
    const actionLog = useMemo(() => new ActionLog(), [])
    testActionLog = actionLog

    const result = usePainting({
        latestNodesRef: nodesRef,
        latestConnectionsRef: connectionsRef,
        playbackStore: store,
        docContext: null,
        screenToWorld,
        handleParamChange,
        actionLog,
    })
    hookResult = result

    return (
        <View testID="root" style={{ flex: 1 }}>
            <Text testID="undo-count">{result.activeStrokes.size.toString()}</Text>
        </View>
    )
}

function makeImageNode(id: string, w: number, h: number): GraphNode {
    return {
        id,
        type: "image",
        x: 0, y: 0,
        width: w, height: h,
        label: "Image",
        inputs: [{ id: "in-image", name: "Image", type: "image" as any }],
        outputs: [{ id: "out-image", name: "Image", type: "image" as any }],
        params: {
            canvasWidth: w,
            canvasHeight: h,
            layers: [{
                id: "L1",
                name: "Layer 1",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                locked: false,
                alphaLock: false,
                clippingMask: false,
            }],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode
}

describe("Paint redo via ActionLog", () => {
    beforeEach(() => {
        hookResult = null
        testActionLog = null
    })

    test("undo then redo restores the post-stroke canvas", () => {
        const store = new PlaybackStore()
        const node = makeImageNode("img1", 64, 64)
        const initialTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        store.update({
            currentTime: 0,
            drivenParamValues: new Map(),
            nodeOutputTextures: new Map([["img1", initialTex]]),
        })

        mountTestHarness(<Harness nodes={[node]} store={store} />)

        // Trigger an image action — this creates a native session, applies a
        // fill, and appends a paint Action to the ActionLog with proper
        // undo/redo semantics.
        hookResult!.handleImageAction("img1", { type: "fill", color: { r: 0, g: 0, b: 0 } })
        flushAll()

        expect(testActionLog!.getState().canUndo).toBe(true)

        const entry = hookResult!.nativeSessionsRef.current.get("img1")
        expect(entry).toBeTruthy()
        const cursorAfterFill = entry!.session.historyCursor()

        testActionLog!.undo()
        flushAll()
        expect(testActionLog!.getState().canUndo).toBe(false)
        expect(testActionLog!.getState().canRedo).toBe(true)
        expect(entry!.session.historyCursor()).toBeLessThan(cursorAfterFill)

        testActionLog!.redo()
        flushAll()
        expect(testActionLog!.getState().canUndo).toBe(true)
        expect(testActionLog!.getState().canRedo).toBe(false)
        expect(entry!.session.historyCursor()).toBe(cursorAfterFill)
    })

    test("undo→redo→undo cycles correctly", () => {
        const store = new PlaybackStore()
        const node = makeImageNode("img1", 64, 64)
        const initialTex = magerie.gpu.createBlankTexture(64, 64, 1, 1, 1, 1)
        store.update({
            currentTime: 0,
            drivenParamValues: new Map(),
            nodeOutputTextures: new Map([["img1", initialTex]]),
        })

        mountTestHarness(<Harness nodes={[node]} store={store} />)

        hookResult!.handleImageAction("img1", { type: "fill", color: { r: 255, g: 0, b: 0 } })
        flushAll()
        hookResult!.handleImageAction("img1", { type: "fill", color: { r: 0, g: 255, b: 0 } })
        flushAll()

        const entry = hookResult!.nativeSessionsRef.current.get("img1")
        expect(entry).toBeTruthy()
        expect(testActionLog!.getState().undoCount).toBe(2)

        const afterGreen = entry!.session.historyCursor()

        // Undo twice — back to pre-red state.
        testActionLog!.undo()
        testActionLog!.undo()
        flushAll()
        expect(testActionLog!.getState().canUndo).toBe(false)
        expect(testActionLog!.getState().redoCount).toBe(2)

        // Redo twice — back to post-green.
        testActionLog!.redo()
        flushAll()
        testActionLog!.redo()
        flushAll()
        expect(entry!.session.historyCursor()).toBe(afterGreen)
        expect(testActionLog!.getState().canRedo).toBe(false)
    })
})
