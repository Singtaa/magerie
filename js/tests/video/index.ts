// Demo-video system: public surface.
//
// Producing a clip: docs/video-demos/README.md
// Adding a clip:    ./README.md

export type {
    BBox, Ease, ShotCtx, ShotEvent, ShotTrack, CamKey, Caption,
    Target, PointerStep, StepMods, PaintTool, Shot, FromBrushNode, CreatedNode, NodeRef,
} from "./types"
export { CreatedNodes, nodeRefName } from "./created"

export { boundsOf, applyEase, lerpBox, cameraBoxAt } from "./camera"
export type { Motion, StrokeFeel, HumanSample, StrokeDriver } from "./human"
export { strokeDriver, legacyDriver } from "./human"
export { SHOTS, DEFAULT_SHOT } from "./shots"
export { CANVAS_WHITE, CANVAS_DARK, shotLayers } from "./defaults"
export { buildFrameFixture } from "./frameFixture"
export type { FrameFixture, FrameFixtureOptions } from "./frameFixture"
export { testIdPoint } from "./target"
export type { ScreenRect } from "./target"
export { brushWindows, brushArms, keyCode, stepSpan, toolBrush } from "./tool"
export { resolveNodeBoundBrush, armedLabel, armMismatch } from "./brushNode"
export type { ArmedBrush, BrushNodeGraph } from "./brushNode"
export { modifierMask, typedCount } from "./steps"
export { checkInk, paintedNodes, paintedRefs, inkReport, checkParams, paramReport } from "./ink"
export { createRecorderRegistry, recorderCommandContext, activeToolFor, toolModeFor, designToolFor } from "./commands"
export type { RecorderCommandApi } from "./commands"
export type { InkExtent, InkExpectation, InkVerdict, ParamVerdict } from "./ink"
export { applyActionToPipeline } from "./pipelineBridge"
export { settlePipeline, pipelineSettled, SETTLE_MAX_ITERATIONS, settleVideoClock, clockSettleTrace, engineVideoClock, VIDEO_CLOCK_OPEN_MS, VIDEO_CLOCK_STILL_MS, VIDEO_CLOCK_CEILING_MS, settleVideoReads, VIDEO_READS_MAX_PASSES } from "./settle"
export type { SettleTarget, SettleResult, VideoClockReads, PendingClockSession, ClockStall, ClockSettleResult, VideoReadCounters, ReadSettleResult } from "./settle"
export type { RecorderPipelineSink } from "./pipelineBridge"
