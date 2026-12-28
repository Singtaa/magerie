// Nodes whose content lives outside their params: a Flipbook's frames, a
// Spreadsheet's cells. Nothing re-keys their output when it changes, so each
// has a watcher that invalidates it; this mounts them for App.

import { useFlipbookFramesLanded } from "./flipbookFramesLanded"
import { useSheetOutputs } from "./sheetOutputs"

export function useNodeContentOutputs(deps: Parameters<typeof useFlipbookFramesLanded>[0] & Parameters<typeof useSheetOutputs>[0]): void {
    useFlipbookFramesLanded(deps)
    useSheetOutputs(deps)
}
