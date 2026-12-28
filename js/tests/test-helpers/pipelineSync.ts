// useGraphPipelineSync options for a harness: pipeline wired, app handlers
// no-ops (audit M13). A new handler fails to compile here, once.
//
//   const sync = useGraphPipelineSync(pipelineSyncTestOptions({
//       graphRef, pipe, dispatchGraphActionRef, docHandleRef,
//       handleExportFromNode: id => exported.push(id),   // any override
//   }))

import type { UseGraphPipelineSyncOptions } from "../../src/app"
import type { UsePipelineResult } from "../../src/pipeline"

export interface PipelineSyncTestWiring extends Partial<UseGraphPipelineSyncOptions> {
    graphRef: UseGraphPipelineSyncOptions["graphRef"]
    pipe: UsePipelineResult
    dispatchGraphActionRef: UseGraphPipelineSyncOptions["dispatchGraphActionRef"]
    docHandleRef: UseGraphPipelineSyncOptions["docHandleRef"]
}

const noop = () => {}

export function pipelineSyncTestOptions(wiring: PipelineSyncTestWiring): UseGraphPipelineSyncOptions {
    const { pipe, ...overrides } = wiring
    return {
        documentKey: 1,
        rawSetPipelineGraph: pipe.setGraph,
        updateNodeParams: pipe.updateNodeParams,
        pipelineAddNode: pipe.addNode,
        pipelineRemoveNode: pipe.removeNode,
        pipelineAddConnection: pipe.addConnection,
        pipelineRemoveConnection: pipe.removeConnection,
        pipelineReplaceConnection: pipe.replaceConnection,
        execute: pipe.execute,
        getNodeInstanceState: pipe.getNodeInstanceState,
        setNodeInstanceState: pipe.setNodeInstanceState,
        pipelineEngine: pipe.engine,
        setIsDirty: noop,
        handleExportFromNode: noop,
        handlePublishFromNode: noop,
        handlePublishParamChange: noop,
        handlePublishSignIn: noop,
        handlePublishManage: noop,
        handleVideoExportFromNode: noop,
        handleVideoRenderFromNode: noop,
        handleTimelapseBakeFromNode: noop,
        handleFlipbookBakeFromNode: noop,
        handleFrameBakeFromNode: noop,
        handleFlipbookImportFromNode: noop,
        handleFramesToVideoFromNode: noop,
        instanceSyncOptions: undefined,
        ...overrides,
    }
}
