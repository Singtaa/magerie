// The board with the pipeline behind it, as App mounts the two: usePipeline
// (auto-executing) and useGraphPipelineSync fed by GraphContentArea's
// onAction / onActionApplied / onGraphReset, and the board reading the
// pipeline's instance state, tick and errors. GraphContentAreaBoard alone has
// no pipeline (App mounts it), so nothing downstream of a node ever runs
// there; tests that need a person's view of a chain (a blur's halo, a tiled
// pattern, an exporter's input) mount this instead.
//
// An Image Exporter's Export runs App's own useImageExport, and a Video
// Exporter's App's own useVideoExport: the save dialog and the file it
// writes are real (a test stubs the dialog's answer, or the native encoder).
// Stubbed, as pipelineSyncTestOptions stubs them: every other export,
// publish, bake and render handler. `exports` records the exporter presses.

import React, { useEffect, useMemo, useRef } from "react"
import { GraphContentAreaBoard } from "./graph-content-area-harness"
import { pipelineSyncTestOptions } from "./test-helpers"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useGraphPipelineSync, readPipelineAsset, useImageExport, useVideoExport } from "../src/app"
import type { UseImageExportResult } from "../src/app"
import { saveSettingsKeys } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { DocumentProvider } from "../src/context"
import type { DocumentHandle } from "../src/document"
import type { Graph, GraphCommandBridge, NodeGraphAction, ButtonPressOutcome } from "../src/node-graph/types"

export interface PipelineBoardApi {
    pipe: UsePipelineResult
    /** The board's graph after each applied action (App's graphRef). */
    graph: () => Graph
    /** Node ids whose Export button was pressed, in order. */
    exports: string[]
    /** The board's own dispatch, as the app's menus call it. */
    dispatch: (action: NodeGraphAction) => void
    /** What an agent paints through (App's graphBridgeRef). */
    bridge: () => GraphCommandBridge | null
    /** App's useImageExport on this board: the node menu's Export Image...
     *  (performTextureExport, after its modal) and Copy Image. */
    imageExport: () => UseImageExportResult
}

const mounted = new Set<UsePipelineResult>()

/** Disposes every pipeline a PipelineBoard made, and forgets the export
 *  paths its saves confirmed (a setting); call from afterEach. */
export function disposePipelineBoards(): void {
    for (const pipe of mounted) pipe.dispose()
    mounted.clear()
    saveSettingsKeys({ confirmedExportPaths: undefined } as Partial<AppSettings>)
}

export function PipelineBoard({ graph, activeTool = "pointer", doc, onReady, colorRef, secondBOpensPicker, showOutputs }: {
    graph: Graph
    activeTool?: React.ComponentProps<typeof GraphContentAreaBoard>["activeTool"]
    /** The open document, as App provides it: a drop embeds into it and the
     *  pipeline reads its assets. Without one, nothing can be dropped. */
    doc?: DocumentHandle
    onReady: (api: PipelineBoardApi) => void
    /** As GraphContentAreaBoard's: App's colour well, and a second B that
     *  opens the Brushes picker. */
    colorRef?: React.ComponentProps<typeof GraphContentAreaBoard>["colorRef"]
    secondBOpensPicker?: boolean
    /** The board draws the pipeline's outputs, as App's does; off, its nodes
     *  show none. */
    showOutputs?: boolean
}) {
    const docHandleRef = useRef<DocumentHandle | null>(doc ?? null)
    const pipe = usePipeline({
        autoExecute: true,
        debounceMs: 0,
        readAsset: (ref: string) => readPipelineAsset(docHandleRef.current, ref),
    })
    mounted.add(pipe)
    // The latest render's result: its fields (errors, last result) move.
    const pipeRef = useRef(pipe)
    pipeRef.current = pipe
    const graphRef = useRef<Graph>(graph)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const dispatchRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const exportsRef = useRef<string[]>([])
    const documentPathRef = useRef<string | null>(null)
    const imageExport = useImageExport({
        documentName: "board", graphRef,
        dispatchGraphActionRef: dispatchRef, getNodeOutput: pipe.getNodeOutput, documentPathRef, pipeline: pipe.engine,
    })
    const exportRef = useRef(imageExport.handleExportFromNode)
    exportRef.current = imageExport.handleExportFromNode
    const imageExportRef = useRef(imageExport)
    imageExportRef.current = imageExport
    const { handleVideoExportFromNode } = useVideoExport({
        getNodeOutput: pipe.getNodeOutput, pipeline: pipe.engine, documentName: "board", graphRef,
        dispatchGraphActionRef: dispatchRef, documentPathRef,
    })
    const videoExportRef = useRef(handleVideoExportFromNode)
    videoExportRef.current = handleVideoExportFromNode
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({
        graphRef, pipe, dispatchGraphActionRef: dispatchRef, docHandleRef,
        handleExportFromNode: (nodeId: string, report?: (outcome: ButtonPressOutcome) => void) => {
            exportsRef.current.push(nodeId)
            exportRef.current(nodeId, report)
        },
        handleVideoExportFromNode: (nodeId: string, args?: Record<string, unknown>) => videoExportRef.current(nodeId, args),
    }))
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
        onReady({
            get pipe() { return pipeRef.current },
            graph: () => graphRef.current,
            exports: exportsRef.current,
            dispatch: (a) => dispatchRef.current?.(a),
            bridge: () => bridgeRef.current,
            imageExport: () => imageExportRef.current,
        })
    })
    const wiring = useMemo(() => ({
        getNodeInstanceState: pipe.getNodeInstanceState,
        setNodeInstanceState: pipe.setNodeInstanceState,
        suspendTick: pipe.suspendTick,
        resumeTick: pipe.resumeTick,
        nodeErrors: pipe.nodeErrors,
    }), [pipe.getNodeInstanceState, pipe.setNodeInstanceState, pipe.suspendTick, pipe.resumeTick, pipe.nodeErrors])
    const board = (
        <GraphContentAreaBoard
            graph={graph}
            activeTool={activeTool}
            colorRef={colorRef}
            secondBOpensPicker={secondBOpensPicker}
            dispatchRef={dispatchRef}
            boardBridgeRef={bridgeRef}
            pipeline={wiring}
            playbackStore={showOutputs ? pipe.playbackStore : undefined}
            onAction={sync.handleAction}
            onApplied={(_a, g) => { graphRef.current = g }}
            onGraphReset={(g) => {
                graphRef.current = g
                sync.setPipelineGraph(toExecutableNodes(g.nodes), g.connections)
            }}
        />
    )
    return doc ? <DocumentProvider handle={doc}>{board}</DocumentProvider> : board
}
