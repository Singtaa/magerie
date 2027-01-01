// Video domain module — entry point (re-exports only)

export type { VideoSourceRef, VideoClip, VideoTrack, VideoCompositionDesc, VideoSourceInfo, TimelineStillSource, WalkNode, WalkConn, WalkLookup, WalkEntry, WalkOptions, VideoExportOverrides, GraphHashNode, GraphHashConn, PortSigner, FilterChainNode, FilmstripCell, FilmstripDensityMul, SnapCandidateOptions, GetSourceDuration, ChannelContribution, ResolvedSignalGraph, ResolvedSignalGraphs, TransitionGraphInterface, VideoSourceEntry, SignalGraphNodeShape, SignalChannelOption, ClipRasterRect, VideoRegionRef, FedVideoInput, FedFilterLowering, FedVideoOutput, FedLiveVideo, RegionRunner, ProbedRegionRun, ProbedRegionRunner, FedFrameSource, FedVideoRender, FedPosition, VideoStill } from "./types"

// The data-model shapes this engine works on: node-types owns them (#926 A3).
export type {
    TransitionOut,
    VolumeRampPoint,
    TransformKey,
    VideoProxyParams,
    VideoParams,
    AudioSourceParams,
    VideoMonitorParams,
    VideoTimelineParams,
    VideoExporterParams,
    VideoRenderParams,
    VideoTimelapseParams,
    TimelapsePacing,
    FlipbookFrame,
    FlipbookParams,
    FramesToVideoParams,
    ClipFitMode,
    ClipTransform,
    TimelineClip,
    TimelineTrack,
    TrackKind,
    SignalBinding,
    SignalBindableParam,
} from "../node-types"
export { SIGNAL_BINDABLE_PARAMS } from "../node-types"

export { computeUpstreamGraphHash, computeFilterChainHash, computeFilterBakeHash, nodeContentSignature } from "./graphHash"
export { walkUpstream } from "./upstreamWalk"
export { computeExportRaster, computeExportFps, applyExportOverrides } from "./exportOverrides"
export { bakeRaster } from "./bakeRaster"
export { unpremultiplyColor, alphaToMatte } from "./alphaSplit"
export { makeSingleClipDescriptor, clipSourceTimeAt, pendingVideo } from "./descriptor"
export {
    findCachedProxy, embeddedProxyIsCurrent, startProxyJob, proxyJobProgress, cancelProxyJob,
    subscribeProxyJobs, onProxyReady, proxyKeysOf, trimProxyCache,
} from "./proxyCache"
export { embeddedMediaKey, embeddedMediaPath } from "./embeddedMedia"
export { fedPositionOf, flipbookFrameTime, timelineSourceTimeAt } from "./fedPosition"
export {
    COMPOSITE_INTO_FILTER, encodeRegionRef, decodeRegionRef, lowerFedFilter,
    filteredSourceGuid, resolveClipGuid, runRegionStep, runRegionSteps, runRegionStepsProbed, videoRegionSteps, fedFrameSource, frameStartTime,
    RENDER_VIDEO_BUTTON, RENDERED_VIDEO_PARAM, renderedFedVideo, computeFedRenderHash, fedFeedHash,
} from "./videoFilters"
export {
    STILL_DEFAULT_DURATION_SEC, STILL_BAKE_FPS, STILL_BAKE_FRAMES, STILL_HOLD_SPAN_SEC,
    TIMELINE_STILLS_STATE_KEY,
    stillGuidForPort, isStillGuid, timelineImagePortId, stillSourceRef, descriptorClipTiming,
} from "./still"
export { planTimelapseFrames, planTimelapseFrameCount, planTimelapseFramesAsDrawn, planAsDrawnDurationSec, hasTimelapseTiming, timelapseSource, TIMELAPSE_FPS } from "./timelapsePlan"
export type { TimelapseSource, TimelapseSourceCounts } from "./types"

export { filmstripTileCount, filmstripTileCountAt, filmstripDensityMul, filmstripCells, FILMSTRIP_TILE_HEIGHT } from "./filmstrip"

export {
    EPS,
    generateClipId,
    findClip,
    computeCompositionDuration,
    placeClip,
    moveClip,
    deleteClip,
    trimClipStart,
    trimClipEnd,
    expandClipToFullSource,
    nudgeClip,
    rippleTrimClipEnd,
    rollEdit,
    splitClipAt,
    mergeClips,
    setClipSpeed,
    setClipVolume,
    setClipMuted,
    setClipAudioEnabled,
    setTrackMuted,
    setTrackSolo,
    addTrack,
    normalizeKind,
    collectSnapCandidates,
    snapTime,
    // Audio detach + track management (#419 V1e)
    detachAudio,
    rippleDeleteClip,
    insertTrackAt,
    removeTrackAt,
    setTrackEnabled,
    setClipFit,
    setClipTransform,
    setClipFades,
    // Volume envelope (#448 L1a)
    setVolumePointAt,
    moveVolumePoint,
    removeVolumePoint,
    clearVolumeRamps,
    volumeAtTime,
    normalizeTimelineClips,
    // Transform keys (#448 L1b)
    transformAtTime,
    setTransformKeyAt,
    removeTransformKey,
    clearTransformKeys,
    adjacentNextClip,
    maxTransitionDuration,
    setClipTransitionOut,
    normalizeTransitions,
    // Loop (#477)
    setClipLoop,
    extendClipToEnd,
    loopWrapTimes,
    expandLoopedTimelineClip,
} from "./timelineOps"

// Signal -> clip lowering (docs/signal-design.md)
export { lowerSignalBindings } from "./signalBinding"

// Named channels (docs/signal-design.md)
export {
    SIGNAL_GRAPHS_STATE_KEY, placeChannelAt, mergeChannels, wiredPortChannelName, channelNames,
    setClipSignalBinding, clearClipSignalBinding, renameClipSignalChannel,
    isValidSignalSubgraph, setClipSignalGraph, clearClipSignalGraph, setTrackSignalGraph, trackSignalGraphTargets,
    SIGNAL_CHANNELS_STATE_KEY, SIGNAL_READOUT_HZ,
} from "./signalChannels"

// Audio reads: envelopes and peaks (docs/signal-design.md)
export {
    getAudioEnvelope, subscribeAudioEnvelopes, hasPendingAudioEnvelopes,
    getAudioPeaks, subscribeAudioPeaks,
} from "./audioReads"

// Custom transition graphs (#456 / #419 V3b)
export { transitionGraphInterface, isValidTransitionSubgraph, listTransitionGraphsFromNodes } from "./transitionGraph"

// The board model the node-graph video UI draws on (#926 A10 step 1a)
export { isUnplacedTimelinePort, isTimelineMediaPort, timelineLeftEdgePortIds, collectDownstreamVideoMonitors, upstreamVideoSources, resolveUpstreamVideoSources, videoSourceDropDurationSec, timelineCompositionEndSec, timelineWireGuid, shouldSuffixAudioLabel, timelineSourceMap } from "./timelineWiring"
export { connectedSignalPortIds, signalGraphInterface, signalChannelRenames, renameSignalChannelInNodes } from "./signalRenames"
export { clipRectInRaster, pointInRasterRect } from "./clipRaster"
export { posterBucketFor, VIDEO_FILE_EXTENSIONS, AUDIO_FILE_EXTENSIONS, formatVideoTime, parseVideoTime, probeVideoParams } from "./media"
