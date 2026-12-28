// frame-snap/ - smart alignment for Frame members. Entry point: re-exports only.

export { snapTargets, snapMove, snapPoint, snapPointAlong, snappedGaps, DEFAULT_FRAME_SNAP } from "./snap"
export { BreakAway } from "./breakAway"
export { alignDeltas, distributeDeltas } from "./align"
export { measureBoxes } from "./measure"
export { tidyDeltas, evenSpacing, respaceDeltas, swapDeltas } from "./spacing"
export { withGuideLines } from "./guides"
export type {
    Box, IdBox, IdPoint, Axis, SnapLine, SnapTargets, SnapOptions, Guide, GapMark, SnapFeedback,
    MoveSnap, PointSnap, SnapAxes, AxisLine, FrameSnapPrefs, AlignMode, DistributeAxis, MemberDelta, Measure, SpacingLayout, GuideLine,
} from "./types"
