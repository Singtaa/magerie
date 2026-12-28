// New document: behind the dirty-confirmation gate, close the old handle, open
// a fresh draft, drop the outgoing document's per-node state, and reset to
// the built-in template.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import type { Connection } from "../graph-model"
import { openDraft } from "./DraftFailureNotifier"
import { clearPendingTimelapses, releaseAllFlipbookSessions } from "../canvas"
import { clearTimelapseSaveFailures } from "./paintPersistence"
import type { DocumentHandle } from "../document"
import type { Graph } from "../node-graph"
import { forgetAllBrushPreviewNodes } from "../node-graph"
import { releaseAllSheets } from "../spreadsheet"
import { releaseAllMeshes } from "../mesh"
import { releaseAllScenes } from "../scene"
import { releaseAllEffects } from "../effect"
import { replayTakePath } from "../record"
import { toExecutableNodes, type ExecutableNode } from "../pipeline"
import type { ActionBarData } from "../action-bar"
import type { UseDocumentNewOptions, UseDocumentNewResult } from "./types"

export function useDocumentNew(opts: UseDocumentNewOptions): UseDocumentNewResult {
    // No gate: the caller asked about unsaved changes (new_document's
    // discard, or the confirmation below).
    const newDocumentNow = useCallback(() => {
        opts.closeDocHandle()
        const draft = openDraft(opts.documentNameRef.current, opts.getDraftsDir())
        if (draft) {
            opts.setDocHandle(draft)
            opts.docHandleRef.current = draft
        }
        // A new doc's same-id node must not inherit the old one's state,
        // parked recordings, frame canvases or preview strokes.
        opts.purgeRemovedInstanceStates()
        clearPendingTimelapses()
        clearTimelapseSaveFailures()
        releaseAllFlipbookSessions()
        forgetAllBrushPreviewNodes()
        releaseAllSheets()
        releaseAllMeshes()
        releaseAllScenes()
        releaseAllEffects()

        const graph = opts.createInitialGraph()
        opts.graphRef.current = graph
        opts.setDocumentName(opts.nextName())
        opts.setFilePath(null)
        opts.setIsDirty(false)
        opts.bumpDocumentKey()
        opts.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
        opts.setInitialBrushSlotIds(undefined)
        opts.seedActionBar(undefined)
    }, [opts])

    const handleNewDocument = useCallback(() => {
        // A replay window keeps its take: New is another window.
        if (replayTakePath()) {
            magerie.window?.openNew?.()
            return
        }
        if (opts.isDirtyRef.current) {
            opts.setPendingAction(() => newDocumentNow)
        } else {
            newDocumentNow()
        }
    }, [opts, newDocumentNow])

    return { handleNewDocument, newDocumentNow }
}
