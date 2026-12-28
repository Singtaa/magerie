// Test-only entry points for record/.

export { _setTakesFolderForTests, _setSavedTakesFolderForTests, _boardBakePendingForTests, _setTalksMostForTests, _setTalkFileMostForTests } from "./session"
export { setRecordState } from "./store"
export { _resetReplayForTests } from "./replay"
export { _stepReplayCheckForTests } from "./replayCheck"
export { recordAndReplayForTests } from "./roundTrip"
export { keyChipsAt, keyLabel, KEY_SHOW_MS, dialogChipsAt, dialogLabel, DIALOG_SHOW_MS } from "./exportKeys"
export type { TakeKey, TakeDialog } from "./exportKeys"
export { _resetExportSettingsForTests } from "./exportVideo"
export { _setCustomersTalksRecordedForTests, _setRecordModeHiddenForTests } from "./hidden"
