// Frame Debugger - Entry Point
// Captures structured snapshots of UI state + render stats for debugging

export type {
    RenderStats,
    ElementSnapshot,
    FrameSnapshot,
    FrameDiff,
    ElementDiffEntry,
    PropertyChange,
    LayoutShift,
    Recording,
    FormatLevel,
    CaptureOptions,
} from "./types"

export { captureFrame } from "./capture"
export { diffFrames } from "./diff"
export { startRecording, stopRecording, captureRecordingFrame } from "./recorder"
export { formatSnapshot, formatDiff, formatRecording } from "./format"
