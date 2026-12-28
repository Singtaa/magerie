// Signal domain — entry point. Re-exports only.
//
// A leaf module: it imports nothing from the rest of js/src, which is what
// lets the node executors, the video timeline's lowering, and the tests all
// share the same array math without a cycle.
//
// Design record: docs/signal-design.md.

export type { SignalChannel, AudioLevelMode, GateOptions } from "./types"
export {
    EMPTY_CHANNEL,
    isUsableChannel,
    makeChannel,
    sampleChannel,
    sampleChannelInSpan,
    mapChannel,
    resampleChannel,
    overlayChannel,
    constantChannel,
    smoothChannel,
    remapChannel,
    gateChannel,
    autoGateThreshold,
    pruneCollinear,
    pruneCollinearFlat,
} from "./ops"
