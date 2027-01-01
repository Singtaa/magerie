export {
    mockGetState,
    mockSetState,
    createMockContext,
    createMockGPU,
    createGPUImageInput,
    createCPUImageInput,
} from "./mock-context"
export type { GPUCall } from "./mock-context"

export { createMockTextureGPU } from "./mock-texture-gpu"
export type { MockTextureGPU, BlendCall, BlankCall, ExportCall } from "./mock-texture-gpu"


export { testGraph } from "./testGraph"
export { mountProductionApp, addNoiseNode, productionAppMounts } from "./productionApp"
export type { ProductionAppOptions } from "./productionApp"
export type { TestGraphBuilder, TestNodeOptions } from "./testGraph"
export { pipelineSyncTestOptions } from "./pipelineSync"
export { requestRunsInParams, requestRunsInGraph, runJavaScriptNode } from "./javascriptRun"
export { videoExportSource } from "./videoExportSource"
export type { PipelineSyncTestWiring } from "./pipelineSync"
export { actionLog } from "./actionLog"
export { asGPUHandle, asCPUHandle } from "./imageHandle"
export type { ActionLog } from "./actionLog"
export { writeTestVideo, writeTestVideoFrames, solidFrame, mp4AudioFormat, mp4FrameCount, delayPictureStart } from "./testVideo"
export type { TestVideoOptions } from "./testVideo"

export { pillInk, isBalanced, differsFrom } from "./pillInk"
export type { PillInk } from "./pillInk"
export { switchEdge, contrastRatio } from "./switchEdge"
export { nativeWheel, canSendNativeWheel } from "./nativeWheel"
export type { SwitchEdge } from "./switchEdge"
export { BAND_CLIP, BAND_BLACK, bandClip, bandDescriptor, bandFrameIn, bandScrubFrame } from "./bandClip"
export {
    DAB_ORACLE_FORMAT_VERSION, TapOp, tapOn, tapOff, tapMark, recordCount, countOp, withoutFrames,
    oracleJson, parseOracleJson, encodeGolden, decodeGolden, firstDivergence, streamSummary,
    oracleDir, recordCommit, recordFlag, withoutOps, checkGolden, checkSentinel,
} from "./dabOracle"
export type { OracleHeader, RecordFlag, GoldenTree, GoldenCheck } from "./dabOracle"
export { EPOCH_S, bez, hump, penTimes, stroke, withTicks, describeEvent, imageNode, playCase } from "./strokePlayer"
export type {
    NodeSpec, Setup, OracleEvent, OracleCase, Path, StrokeSpec, HarnessAPI, CaseRun, CanvasReadback, PlayOptions,
} from "./strokePlayer"
export { STROKE_ENGINES, coordinatorOn, forEachStrokeEngine } from "./strokeEngines"
export { GAP, TEXTURE_FLOOR, TOLERANCE, DARKNESS_STEP, readMark, readCross, readCrossBoundary, readTips, matchDarkness, markGap, markImageFromRGBA } from "./markInstrument"
export type { MarkImage, MarkRegion, MarkReading, MarkMetric, LabelledReading, DarknessMatch, MarkGap, GapFlag, CrossRegion, CrossReading, CrossBoundaryReading, TipReading } from "./markInstrument"
export { SCRIPT_FORMAT, CROSSING_TOLERANCE, FINGER_TAIL_PX, FINGER_PRESS_MS, ONE_PASS, probeScript, overlapScript, fingerScript, scriptJson, scriptEvents, readScript, guardRows } from "./strokeScript"
export type { StrokeScript, ScriptStroke, ScriptDrag, ScriptPoint, ScriptLane, ScriptLaneKind, ScriptBrush, ScriptSpec, ScriptReadings, GuardId, GuardRow } from "./strokeScript"
export {
    TLRC_MAGIC, PATCH_RAW, PATCH_PNG, PATCH_MASKED, KIND_BASE, KIND_STROKE,
    timelapseManifestLayout, writeTimelapseManifest, readInlineTimelapse, writeTimelapseBlob, maskedPayload,
    encodePatchPng, buildPatchTwins,
} from "./timelapseFormat"
export type { TimelapseEvent, TimelapseLog, PatchStep, PatchTwins } from "./timelapseFormat"
export type { StrokeEngineName } from "./strokeEngines"

export { parkRecordingsFromDocument, timelapseResumesLanded, timelapseInfosLanded } from "./parkedRecording"
export type { ParkedRecordings } from "./parkedRecording"
export { documentRoundTripAvailable, roundTripDocument } from "./documentRoundTrip"
export type { RoundTripNode } from "./documentRoundTrip"
export { nativeEnvelope, envelopeSamples, nativePeaks, writeTestWav } from "./audioReads"
export { decoderStalled, DECODER_STALL } from "./decoderStall"
export type { TestWavOptions } from "./audioReads"
export { freshGrainPath, failImageLoads, grainLoaded } from "./brushTextureLoads"
export { PNG_SIGNATURE, crc32, decodePngRGBA, pngChunk, rgbaScanlines, u32be, zlibStored } from "./pngBytes"
export { foreignGlb } from "./foreignGlb"
export { trackStillEncodes, fakeStillEncoder, STILLS_CACHE } from "./stillEncodes"
export type { StillEncodes } from "./stillEncodes"
export { FOUR_LANE_COMP, buildFourLaneBoard } from "./fourLaneBoard"
export { FED_W, FED_H, FED_FPS, execNode, wire, proxyNode, redVideo, redGreenVideo, newEngine, videoOut, sourcePaths, pixelOf } from "./fedVideo"
export { stagesLikeWrites } from "./stagingStub"
export { SHOWCASE_TEST_CLIP, withRepoClips } from "./showcaseClips"
export { previewPixel } from "./nodePreview"
export { SLOW_JOB_SIZE, queueSlowJob, calibrateSlowJob } from "./slowGpuJob"
export { ojplayRoundTrip } from "./ojplayRoundTrip"
export { ojplayBoards } from "./ojplayBoards"
export type { OJPlayBoard } from "./ojplayBoards"
export type { OJPlayRoundTrip } from "./ojplayRoundTrip"
export type { FourLaneBoard } from "./fourLaneBoard"
export { isWaiting } from "./waiting"
export { folderLink } from "./folderLink"
