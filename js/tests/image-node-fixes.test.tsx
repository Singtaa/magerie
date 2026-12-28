// Image node fix tests
//
// Covers behaviour changes introduced alongside the title-pill + resize work:
//   Fix 1: the image title pill stays visible on pointer-down and only hides
//          once the drag has moved past threshold. Verified indirectly via the
//          `draggingNodeIds` state that drives the pill's visibility condition.
//   Fix 2: the resize ImageAction now syncs `canvasWidth` / `canvasHeight`
//          params — without this, executeWithLayers keeps compositing onto
//          the stale dimensions, squishing / flickering non-square images.

import React, { useRef, useCallback, useState, useMemo } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, beforeEach, mountTestHarness, getElement, flushAll, advanceFrames, drag, pointerSequence } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import type { GraphNode, Connection, NodeGraphAction } from "../src/node-graph/types"
import { createGraphNode } from "../src/node-graph"
import { PlaybackStore } from "../src/pipeline"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { ActionLog } from "../src/actions"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

// Fix 2: handleImageAction "resize" syncs canvasWidth / canvasHeight params

describe("handleImageAction resize — param sync", () => {
    let hookResult: UsePaintingResult | null = null
    let paramChanges: Array<{ nodeId: string; key: string; value: unknown }> = []

    function Harness({ nodes }: { nodes: GraphNode[] }) {
        const nodesRef = useRef(nodes)
        nodesRef.current = nodes
        const connectionsRef = useRef<Connection[]>([])

        const screenToWorld = useCallback((sx: number, sy: number) => ({ x: sx, y: sy }), [])
        const handleParamChange = useCallback(
            (nodeId: string, key: string, value: unknown) => {
                paramChanges.push({ nodeId, key, value })
                const node = nodesRef.current.find(n => n.id === nodeId)
                if (node) {
                    node.params = { ...(node.params ?? {}), [key]: value }
                }
            },
            [],
        )

        const actionLog = useMemo(() => new ActionLog(), [])
        const result = usePainting({
            latestNodesRef: nodesRef,
            latestConnectionsRef: connectionsRef,
            playbackStore: new PlaybackStore(),
            docContext: null,
            screenToWorld,
            handleParamChange,
            actionLog,
        })
        hookResult = result

        return <View testID="root"><Text>ready</Text></View>
    }

    beforeEach(() => {
        hookResult = null
        paramChanges = []
    })

    test("resize updates canvasWidth and canvasHeight params", () => {
        const node: GraphNode = {
            id: "img1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        } as GraphNode

        mountTestHarness(<Harness nodes={[node]} />)

        const initialTex = magerie.gpu.createBlankTexture(1024, 1024, 1, 1, 1, 1)
        hookResult!.getOrCreateBrushEngine("img1", initialTex, 1024, 1024)

        paramChanges = []
        hookResult!.handleImageAction("img1", { type: "resize", width: 2048, height: 768 })
        flushAll()

        const widthChange = paramChanges.find(c => c.key === "canvasWidth")
        const heightChange = paramChanges.find(c => c.key === "canvasHeight")
        expect(widthChange?.value).toBe(2048)
        expect(heightChange?.value).toBe(768)

        hookResult!.disposeBrushEngines(["img1"])
        magerie.gpu.releaseTexture(initialTex)
    })

    test("rotate90 swaps canvasWidth and canvasHeight params", () => {
        const node: GraphNode = {
            id: "img1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            params: { assetRef: "", canvasWidth: 2048, canvasHeight: 1024 },
        } as GraphNode

        mountTestHarness(<Harness nodes={[node]} />)

        const initialTex = magerie.gpu.createBlankTexture(2048, 1024, 1, 1, 1, 1)
        hookResult!.getOrCreateBrushEngine("img1", initialTex, 2048, 1024)

        paramChanges = []
        hookResult!.handleImageAction("img1", { type: "rotate90" })
        flushAll()

        // After rotate90 a 2048×1024 canvas becomes 1024×2048
        const widthChange = paramChanges.find(c => c.key === "canvasWidth")
        const heightChange = paramChanges.find(c => c.key === "canvasHeight")
        expect(widthChange?.value).toBe(1024)
        expect(heightChange?.value).toBe(2048)

        hookResult!.disposeBrushEngines(["img1"])
        magerie.gpu.releaseTexture(initialTex)
    })

    test("flipH does not emit a canvas size change", () => {
        const node: GraphNode = {
            id: "img1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        } as GraphNode

        mountTestHarness(<Harness nodes={[node]} />)

        const initialTex = magerie.gpu.createBlankTexture(1024, 1024, 1, 1, 1, 1)
        hookResult!.getOrCreateBrushEngine("img1", initialTex, 1024, 1024)

        paramChanges = []
        hookResult!.handleImageAction("img1", { type: "flipH" })
        flushAll()

        const sizeChange = paramChanges.find(c => c.key === "canvasWidth" || c.key === "canvasHeight")
        expect(sizeChange).toBe(undefined)

        hookResult!.disposeBrushEngines(["img1"])
        magerie.gpu.releaseTexture(initialTex)
    })
})

// Fix 1: click-without-move keeps the drag state uncommitted

describe("image node drag — title pill visibility", () => {
    function createImageNodeGraph() {
        const imageNode = createGraphNode({
            type: "image",
            x: 200,
            y: 200,
            id: "img1",
            label: "Image",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        return { nodes: [imageNode], connections: [] }
    }

    test("pointer-down alone does not hide the title pill", () => {
        const capturedActions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={createImageNodeGraph()}
                onAction={a => capturedActions.push(a)}
            />,
        )
        advanceFrames(2)

        // Select the image node so its control bar renders
        const nodeEl = magerie.findElementByTestId("node-img1")
        expect(nodeEl).not.toBe(undefined)
        magerie.injectClickOnElement("node-img1")
        flushAll()

        // Title pill visible after selection
        let bar = magerie.findElementByTestId("node-title-pill-img1")
        expect(bar).not.toBe(undefined)

        // Press-and-hold on the node without crossing the 5px drag threshold
        const rect = nodeEl!.getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + 12
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 1, y: cy + 1 },
        ])

        // Pill must still be visible — this is the fix: hide on move, not on press
        bar = magerie.findElementByTestId("node-title-pill-img1")
        expect(bar).not.toBe(undefined)

        pointerSequence([{ type: "up", x: cx + 1, y: cy + 1 }])
    })

    test("title pill stays visible during drag (so the pill itself can drive a drag)", () => {
        const capturedActions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={createImageNodeGraph()}
                onAction={a => capturedActions.push(a)}
            />,
        )
        advanceFrames(2)

        magerie.injectClickOnElement("node-img1")
        flushAll()
        expect(magerie.findElementByTestId("node-title-pill-img1")).not.toBe(undefined)

        const nodeEl = magerie.findElementByTestId("node-img1")!
        const rect = nodeEl.getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + 12
        pointerSequence([{ type: "down", x: cx, y: cy }], { flush: "none" })
        // Push the pointer well past the 5px dead-zone so the drag commits.
        pointerSequence([{ type: "move", x: cx + 30, y: cy + 30 }])

        // Pill stays mounted mid-drag — it follows the body via sharedTransform
        // and keeps pointer capture alive when the pill itself initiates the
        // drag. Hiding it would orphan the capture target.
        expect(magerie.findElementByTestId("node-title-pill-img1")).not.toBe(undefined)

        pointerSequence([{ type: "up", x: cx + 30, y: cy + 30 }])

        expect(magerie.findElementByTestId("node-title-pill-img1")).not.toBe(undefined)
    })

    test("dragging the title pill moves the image node", () => {
        const capturedActions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={createImageNodeGraph()}
                onAction={a => capturedActions.push(a)}
            />,
        )
        advanceFrames(2)

        // Select so the pill is shown.
        magerie.injectClickOnElement("node-img1")
        flushAll()
        const pill = magerie.findElementByTestId("node-title-pill-img1")
        expect(pill).not.toBe(undefined)

        // Drag the title text itself (not the pill wrapper — the pill center
        // sits on one of the trailing badges for short labels). The title
        // label has dragPassthrough so events bubble to the pill's drag
        // handlers via the surrounding pointer-capture.
        magerie.injectDragOnElement("node-title-img1", 50, 40, { steps: 6 })
        flushAll()

        const moveAction = capturedActions.find(a => a.type === "moveNodes")
        expect(moveAction).not.toBe(undefined)
    })
})
