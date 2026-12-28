/** What a take's stream mints for: each purpose counts on its own, so an id
 *  one kind of edit mints never shifts another kind's. */
export type TakePurpose =
    | "guid"
    | "node"
    | "wire"
    | "stroke"
    | "penStroke"
    | "layer"
    | "flipbookFrame"
    | "clip"
    | "asset"
    | "dropScatter"
    | "drop"
    | "packageAsset"
    | "relink"
    | "proxyJob"
    | "bake"

/** Runs `fn` on a forked stream (forkTake). */
export interface TakeFork {
    <R>(fn: () => R): R
    /** The fork's name in its take, the same at Record and in its replay
     *  (jobTurn reports it); null outside a take. */
    readonly job: string | null
}

/** Record Mode: a job's turn `k` was reached (jobTurn). */
export type JobTurnSink = (job: string, k: number) => void

/** Record Mode replay: when a job may take turn `k`; null: at once. */
export type JobTurnSource = (job: string, k: number) => Promise<void> | null

/** Milliseconds, as `Date.now()`. */
export type BoardClock = () => number

/** A live-pointer catch-up sample (node-graph/hooks/paintLivePointer.ts):
 *  where the pointer was polled, in the board container's coordinates. */
export interface LivePointerSample {
    containerX: number
    containerY: number
    pressure: number
    tiltX: number
    tiltY: number
    /** When it was polled, on the event-timestamp clock (seconds); absent
     *  when that clock is unavailable. */
    ts?: number
}

/** What catch-up decided for one stroke, for a Record Mode take: the take
 *  records the raw events only, and replays them as injected input, which
 *  catch-up never judges. `k` is the stroke's real-sample index from 0 (each
 *  `realSample`, in arrival order), which a replay sends in the same order.
 *  - drop: real sample k was stale replay, dropped;
 *  - synth: a sample synthesized at the first stroke frame after sample k;
 *  - lift: the stroke force-ended at the first stroke frame after sample k.
 *  `at`: the stroke clock (ms) at that frame. A replay plays the decision at
 *  its first frame at or after it, and a synthesized sample with no event
 *  time is born at it, so the replay's frame pacing cannot move either.
 *  Takes from before it have none: the first frame after sample k. */
export type LivePointerDecision =
    | { stroke: string; drop: number }
    | { stroke: string; after: number; synth: LivePointerSample; at?: number }
    | { stroke: string; lift: number; at?: number }

/** A graph level as liveReach reads it: the runtime graph and the stored
 *  one both fit. */
export interface LiveGraph {
    nodes: readonly { id: string; type: string; instanceOf?: string; subgraph?: LiveGraph }[]
    connections: readonly { fromNodeId: string; toNodeId: string }[]
}
