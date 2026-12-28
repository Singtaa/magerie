// #493 E2E: paint -> save -> paint -> save -> reopen, through the REAL stack.
//
// `save-after-save-repaint.test.tsx` pins the bake gates, but it hand-builds
// the instance-state map. The layer it cannot cover is the one above
// `bakePaintedTextures`: NodeGraph's paint session calling
// `onRegisterPaintCanvas`, which is what actually populates
// `paintCanvasTextureId:<layer>` in production (index.tsx
// `handleRegisterPaintCanvas`). If that wiring ever handed the bake a
// different texture than the canvas layer, the content-revision gate would
// read -1 ("not a live canvas layer") and silently fall back to treating
// identity as content - the exact shape of the bug.
//
// The Windows verification of #493 could not close this half: a
// synthetic mouse drag never produced a stroke in the real app, so the GUI
// pass was correctly declined rather than guessed. This closes it with the
// test infra instead, which is the project's stated preference over a manual
// repro.
//
// So: mount NodeGraph with a real usePipeline, paint with real pointer input,
// and drive the production save sequence (useDocumentSave.ts:176) against a
// real .mage on disk. Both strokes must survive the reopen.

import React, { useCallback, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll } from "./framework"
import { View } from "magerie-react"
import { paintStrokeOnNode } from "./node-graph-utils"
import { NodeGraph } from "../src/node-graph"
import { useGraphActions } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDocument, openDocumentForEdit } from "../src/document"
import { bakePaintedTextures } from "../src/app"
import { getNodeRegistry, initializeLayers } from "../src/nodes"
import type { Graph, GraphNode } from "../src/graph-model"
import type { ExecutableNode } from "../src/pipeline/types"
import type { ToolMode } from "../src/node-graph"

const emptyRegistry = new CommandRegistry<Record<string, never>>()
const NODE_ID = "img-e2e"

interface Api {
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined
    getInstanceStateKeys: (nodeId: string) => string[]
    setInstanceState: (nodeId: string, key: string, value: unknown) => void
    getGraph: () => Graph
    setTool: (t: ToolMode) => void
}

function makeGraph(): Graph {
    const { layers, activeLayerId } = initializeLayers()
    return {
        nodes: [{
            id: NODE_ID, type: "image", x: 100, y: 100, width: 320, height: 320,
            label: "Paint Target",
            params: { layers, activeLayerId },
            inputs: [], outputs: [],
        } as unknown as GraphNode],
        connections: [],
        annotations: [],
    } as unknown as Graph
}

function Harness({ initialGraph, onReady }: { initialGraph: Graph; onReady: (api: Api) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setTool] = useState<ToolMode>("brush")

    const onActionApplied = useCallback((action: { type: string; nodeId?: string; paramKey?: string; value?: unknown }) => {
        if (action.type === "paramChange" && action.nodeId && action.paramKey) {
            pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
        }
    }, [pipe])

    const { graph, handleAction } = useGraphActions(initialGraph, { onActionApplied })
    const graphRef = useRef(graph)
    graphRef.current = graph

    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        const nodes = initialGraph.nodes as unknown as ExecutableNode[]
        pipe.setGraph(nodes, initialGraph.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        onReady({
            getInstanceState: pipe.getNodeInstanceState,
            getInstanceStateKeys: pipe.getNodeInstanceStateKeys,
            setInstanceState: pipe.setNodeInstanceState,
            getGraph: () => graphRef.current,
            setTool,
        })
    }

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={(nodeId: string, textureId: string, stateKey?: string) => {
                                // Mirrors index.tsx handleRegisterPaintCanvas.
                                pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                            }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("#493 E2E: save -> paint -> save through the real paint stack", () => {
    test("a stroke painted after the first save survives the reopen", () => {
        let api: Api | undefined
        let afterSave1 = -1, afterSave2 = -1
        mountTestHarness(<Harness initialGraph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        if (!api) throw new Error("harness never became ready")

        const path = `${magerie.fs!.tempDir}/e2e-resave-${Date.now()}.mage`
        const created = createDocument(path, "E2E Resave")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value

        /** Painted (alpha > 8) pixel count across every persisted layer asset
         *  of the node, read back out of the OPEN handle. Comparing this
         *  between the two saves is what makes the test non-vacuous: with the
         *  bug the second save skips the layer, so the count does not move. */
        const persistedPaintedPixels = (): number => {
            let total = 0
            for (const key of api!.getInstanceStateKeys(NODE_ID)) {
                if (!key.startsWith("paintCanvasTextureId:")) continue
                const assetId = `canvas-${NODE_ID}-${key.slice("paintCanvasTextureId:".length)}.png`
                if (!handle.hasAsset(assetId)) continue
                const bytes = handle.readAsset(assetId)
                if (!bytes) continue
                const loaded = magerie.gpu!.loadImageFromBytes(bytes)
                if (!loaded) continue
                const rb = magerie.gpu!.readbackTexture(loaded.textureId)!
                for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 8) total++
                magerie.gpu!.releaseTexture(loaded.textureId)
            }
            return total
        }

        // The production save body (useDocumentSave.ts:176) over REAL
        // pipeline instance state - no hand-built map.
        const runSave = () => {
            const g = api!.getGraph()
            handle.updateGraph({ nodes: g.nodes as never, connections: [], annotations: [] } as never)
            handle.updateMeta({ name: "E2E Resave" })
            bakePaintedTextures(g, handle, api!.getInstanceState, api!.getInstanceStateKeys,
                                undefined, api!.setInstanceState)
            expect(handle.save().ok).toBe(true)
        }

        try {
            // Stroke 1: horizontal through the node centre.
            paintStrokeOnNode(NODE_ID, 80, 0, { steps: 6 })
            flushAll(); advanceFrames(2)
            // The real paint session must have registered a canvas texture -
            // if this is empty the harness is not exercising the layer this
            // test exists for, and everything below would pass vacuously.
            const keys = api.getInstanceStateKeys(NODE_ID).filter(k => k.startsWith("paintCanvasTextureId"))
            expect(keys.length).toBeGreaterThan(0)
            runSave()
            afterSave1 = persistedPaintedPixels()

            // Stroke 2: vertical, after the save. This is the one the bug ate.
            paintStrokeOnNode(NODE_ID, 0, 80, { steps: 6 })
            flushAll(); advanceFrames(2)
            runSave()
            afterSave2 = persistedPaintedPixels()
        } finally {
            handle.close()
        }

        // Reopen and count painted pixels in the persisted layer.
        const opened = openDocumentForEdit(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) { magerie.fs!.delete(path); return }
        let painted = 0
        let assetFound = false
        try {
            for (const key of api.getInstanceStateKeys(NODE_ID)) {
                if (!key.startsWith("paintCanvasTextureId:")) continue
                const layerId = key.slice("paintCanvasTextureId:".length)
                const assetId = `canvas-${NODE_ID}-${layerId}.png`
                if (!opened.value.hasAsset(assetId)) continue
                assetFound = true
                const bytes = opened.value.readAsset(assetId)
                if (!bytes) continue
                const loaded = magerie.gpu!.loadImageFromBytes(bytes)
                if (!loaded) continue
                const rb = magerie.gpu!.readbackTexture(loaded.textureId)!
                for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 8) painted++
                magerie.gpu!.releaseTexture(loaded.textureId)
            }
        } finally {
            opened.value.close()
            magerie.fs!.delete(path)
        }

        expect(assetFound).toBe(true)
        expect(painted).toBeGreaterThan(0)
        // THE REGRESSION. Stroke 2 added pixels, so the second save must have
        // persisted strictly more than the first. Before the #493 fix the
        // second save skipped the layer and these were equal - which is also
        // why "painted > 0" alone is NOT enough: stroke 1 satisfies it.
        expect(afterSave1).toBeGreaterThan(0)
        expect(afterSave2).toBeGreaterThan(afterSave1)
    })
})
