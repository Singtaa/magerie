// pipeline-core — pure pipeline helpers with no upward value-imports (#316).
//
// Node executors (nodes/) and the pipeline engine both need these; keeping
// them in pipeline/ made nodes↔pipeline a mutual value-import pair. Type
// imports back into pipeline/ are fine — esbuild erases them.

export { coerceOutput } from "./coercion"
export { TransientError, isTransientError } from "./transientError"
export { fnv1aHash } from "./hash"
export { meshPictures, gpuTextureId, slotTextureIds } from "./meshPictures"
export { sampleEnvelope, setEnvelopePointAt } from "./envelope"
export {
    perlin2D, perlin2DFbm,
    simplex2D, simplex2DFbm,
    voronoi2D, voronoi2DFbm, voronoi2DEdges, voronoi2DCell,
    white2D, noiseToGray,
    shapedNoise2D, shapeOctave, warpPosition, tilePeriod, wrapInt,
} from "./noise"
export type { NoiseType, FractalMode, VoronoiMode, NoiseShapingOpts } from "./noise"

export {
    clamp01, animEase, springStep, springDB, springSettleDuration, staggerProgress,
    cyclePhase, envelope01, SPRING_PRESETS,
} from "./anim"

export {
    buildStateSchedule, evaluateStates, evaluateHold, transitionAt, rebasePivot, DEFAULT_STATE_TRANSITION,
} from "./frameStateSchedule"

// Frame groups as real parents (#993): the composition chain.
export {
    IDENTITY_AFFINE, affineMultiply, affineInvert, affineApply, affineApplyVector, isIdentityAffine, trsAffine,
    groupTransformIsIdentity, groupAnimationPivot, groupIndex, ancestorIds, groupAffine, parentChainAffine, elementAffine, parentChainOpacity, parentChainVisible,
    chainIsIdentity, frameHasGroupTransforms, affineToPivotTRS, groupAnimationPivots, elementDrawnOpacity, flipFromScale,
    anchorBoxCentre, pathRestAffine, anchorsUnderRotation, restDrawnAnchors, bakePathAffine,
} from "./frameHierarchy"

// Frame Keyframes (#631): the second Frame animation mode + the mode seam.
export { cubicBezierEase, easeProgress, EASE_IN_OUT } from "./bezierEase"
export {
    sampleKeys, resolveMemberTracks, evaluateTracks, keyframesDuration, keyframesHaveKeys, keyframesClock,
    lerpHexColor,
} from "./keyframeTracks"
export {
    frameAnimationMode, isKeyframesMode, frameIsAnimated, frameAnimationDuration, keyframePlayhead, resolveFrameAnimation,
} from "./frameAnimation"
export type {
    EnvelopePoint,
    EaseName,
    SpringPresetName,
    EaseFn,
    StateSchedule,
    StateScheduleSpan,
    ResolvedElementState,
    EvaluateStatesOptions,
    Affine,
    PivotTRS,
    HierarchyGroup,
    ChainResolved,
    GroupIndex,
    EvaluateTracksOptions,
    FrameAnimationMode,
    ResolveFrameAnimationOptions,
    MeshPictures,
} from "./types"
