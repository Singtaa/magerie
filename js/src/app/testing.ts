// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export { _setEmbedCeilingForTests } from "./embedCeiling"
// The board under the App, for harnesses that mount it without the App.
export { GraphContentArea, NodeGraphWithContextMenu } from "./GraphContentArea"
export type { GraphContentAreaProps } from "./GraphContentArea"
export { boardCommandContext, viewBarCommandContext } from "./boardCommandContext"
export { _getBakeEncodeCountForTests } from "./paintPersistence"
export { _setClipboardPaintGpuBudgetForTests } from "./clipboardPaint"
export { _flushEvictedPaintForTests } from "./evictedPaint"
export { _checkRemovedModelsForTests } from "./useRemovedModels"
export { folderUrl } from "./folderUrl"
export { VoiceNotesBridge } from "./VoiceNotesBridge"
export { VoiceNotesSettingsRow } from "./VoiceNotesSettingsRow"
