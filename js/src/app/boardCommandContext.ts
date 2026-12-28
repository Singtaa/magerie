import type { AppCommandContext } from "../commands"
import type { GraphCommandBridge } from "../node-graph"
import type { ViewBarKeys } from "../action-bar"

/** The board's half of the app command context: what each board command
 *  calls on the graph bridge and what gates it. Read per command run, as the
 *  bridge and its selection change. */
export function boardCommandContext(bridge: GraphCommandBridge | null): Partial<AppCommandContext> {
    return {
        graphDelete: bridge?.deleteSelected,
        graphSelectAll: bridge?.selectAll,
        graphCopy: bridge?.copy,
        graphCut: bridge?.cut,
        graphPaste: bridge?.paste,
        graphPasteAsText: bridge?.pasteAsText,
        graphZoomToFit: bridge?.zoomToFit,
        graphCancel: bridge?.cancel,
        graphToggleMinimal: bridge?.toggleMinimalSelected,
        graphToggleShowHidden: bridge?.toggleShowHidden,
        graphRenameSelected: bridge?.renameSelected,
        graphConvertToSubgraph: bridge?.convertSelectionToSubgraph,
        graphExportOpenPorts: bridge?.exportOpenPorts,
        imageFitRatio: bridge?.imageFitRatio,
        imageRealSize: bridge?.imageRealSize,
        alignMembers: bridge?.alignMembers,
        distributeMembers: bridge?.distributeMembers,
        tidyMembers: bridge?.tidyMembers,
        graphOpenOmniNodes: bridge?.openOmniNodes,
        graphOpenLibrary: bridge?.openLibrary,
        hasNodeSelection: bridge?.hasSelection() ?? false,
        hasMemberSelection: bridge?.hasMemberSelection() ?? false,
        hasDeletableSelection: bridge?.hasDeletableSelection() ?? false,
        recallActionBarSlot: bridge?.recallActionBarSlot,
        assignActionBarSlot: bridge?.assignActionBarSlot,
        addToActionBarSlot: bridge?.addToActionBarSlot,
        bindCommandSlot: bridge?.bindCommandSlot,
        invertLassoSelection: bridge?.invertLassoSelection,
        toggleNodeHistory: bridge?.toggleNodeHistory,
    }
}

/** While a 3D editor is up, its Action Bar takes the bar keys (the same
 *  commands, in its scope too): spread after the board's half. Nothing with
 *  no editor up; while the editor takes the digits (a number typed into a
 *  live op) none, so the key passes to it. */
export function viewBarCommandContext(keys: ViewBarKeys | null): Partial<AppCommandContext> {
    if (!keys) return {}
    if (!keys.live()) return { recallActionBarSlot: undefined, assignActionBarSlot: undefined, addToActionBarSlot: undefined, bindCommandSlot: undefined }
    return {
        recallActionBarSlot: keys.recall,
        assignActionBarSlot: keys.assign,
        addToActionBarSlot: keys.add,
        bindCommandSlot: keys.bind,
    }
}
