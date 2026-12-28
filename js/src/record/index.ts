// record/: Record Mode (docs/design/record-mode.md). The take is the native
// recorder's (src/core/record/TakeRecorder.h); this is Record and Stop, the
// notes only JS can name, and a replay window's bar.

export type { PunchIn, PunchPoint, ExportRun, ExportSettings, BoardBake, RecordHost, RecordUiState, RecordPaintState, RecordPaintDoor, RecordState, RecordVia, RecorderPanelProps, ReplayWindow, ReplayNode, ReplayBoardState, ReplayNodePatch, ReplayReportLine, ReplayCost, ReplayPosition, TakeRoundTrip, TakeRoundTripResult } from "./types"
export { isTakePath, replayAvailable, replayWindow, replayTakePath, openReplayWindow, closeReplayWindow, playReplay, replayNotes, replayPosition, pauseReplay, resumeReplay, scrubReplay, freshReplayBoard, continueFromHere, replayLetsEdit, recordFromHere, punchPoints, chooseRecording, replayRecordings } from "./replay"
export { replayReport, replayHeld, replayCost } from "./replayCheck"
export {
    recordAvailable, setRecordHost, savedTakesFolder, startTake, stopTake, recoverTakes,
    noteTimeline, noteAgentCall, notePaste, notePasteImage, noteWebSnapshot, noteTerminalSession, noteVoice, takeNowMs, saveTalk, talkSaved, turnTalkFile, talksFolder, TALK_DAYS, TALKS_GB, stopTakeForBoardSwitch, carryOnTake,
    RECORDER_PANEL_TEST_ID,
} from "./session"
export { getRecordState, subscribeRecordState } from "./store"
export { RECORD_MODE_HIDDEN, recordModeRuns, recentListed } from "./hidden"
export { useRecordState, formatElapsed } from "./useRecordState"
export { RecorderPanel } from "./RecorderPanel"
export { exportReplay, exportSettings, exportAvailable } from "./exportVideo"
export { exportJob, runExportJob } from "./exportJob"
export { punchMenuRows } from "./ReplayFace"
