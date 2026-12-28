// Per-frame pipeline settle for the recorder (#669).
//
// The take's frame loop and the pipeline's scheduler run on different clocks.
// The recorder advances a VIRTUAL clock by 1/fps per frame while spending far
// more wall time, and `Pipeline::Tick`, the only thing that starts an execute
// epoch, runs once per `App::Update` (once per `magerie.forceRender()`). So a
// take gets ONE scheduling decision per captured frame, and whether it
// settles a node depends on how wall time lined up with `debounceMs`.
//
// DISTINCT mean-luma values in the preview over 30 frames of a tone-curve
// drag on noise -> curves:
//
//   debounceMs |  0 |  1 |  8 | 16 | 33 | 50 | 100
//   distinct   |  1 |  3 | 23 |  1 |  1 |  5 |   4
//
// A resonance, not a policy (the #667 species: what a take records depends
// on how slowly it rendered). The app never sees it: `App::Update` runs at
// display rate there, decoupled from param changes.
//
// So a frame stops capturing mid-decision: after its inputs, pump
// `App::Update` until nothing is dirty or in flight, THEN capture. The same
// sweep then reads 29 distinct at every debounce value.
//
// Pinned by `video-recorder-settle.test.tsx`, in the NORMAL suite (the
// recorder itself registers only under MAGERIE_RECORD).

/** The slice of `usePipeline().engine` the pump needs. */
export interface SettleTarget {
    getState(): {
        status: "idle" | "executing" | "error"
        nodeStates: Map<string, "clean" | "dirty" | "executing" | "error">
    }
}

export interface SettleResult {
    /** Extra `App::Update` passes this frame needed. 0 = already settled. */
    iterations: number
    /** False when the cap was reached with work still outstanding. */
    settled: boolean
}

/** Default cap. A frame that needs more than this is reported, not waited on:
 *  an unbounded pump would turn one wedged node into a hung take. */
export const SETTLE_MAX_ITERATIONS = 16

/** Nothing dirty, nothing executing, scheduler idle. An `error` node counts as
 *  settled - it will not become clean by pumping, and a take that stalls on a
 *  broken node is worse than one that records the error. */
export function pipelineSettled(target: SettleTarget): boolean {
    const state = target.getState()
    if (state.status === "executing") return false
    for (const nodeState of state.nodeStates.values()) {
        if (nodeState === "dirty" || nodeState === "executing") return false
    }
    return true
}

/**
 * Pump until the pipeline is settled or the cap is hit.
 *
 * `pump` is injected rather than called directly so this stays testable and
 * so the caller owns the React flush that goes with each pass; the recorder
 * and its regression test pass the same `flushAll() + forceRender()` pair.
 */
export function settlePipeline(
    target: SettleTarget,
    pump: () => void,
    maxIterations: number = SETTLE_MAX_ITERATIONS,
): SettleResult {
    for (let i = 0; i < maxIterations; i++) {
        if (pipelineSettled(target)) return { iterations: i, settled: true }
        pump()
    }
    return { iterations: maxIterations, settled: pipelineSettled(target) }
}

// Playback clock (the video domain)
//
// A playing video session free-ran on REAL time, so in a take it ran ahead of
// the shot by however slowly the frames rendered. The take now drives it from
// the virtual clock (`magerie.video.setPlaybackClockMs`), which fixes WHICH
// frame a session shows - but that frame still decodes on the engine's own
// thread and lands in the session texture on a later `App::Update`. Captured
// before it lands, the take records the previous frame, and how often that
// happens depends on the machine: the same wall-clock coupling as #669.
//
// So a frame also waits for `magerie.video.anyClockPending()` to clear. A pass
// also yields to the host, because the decode delivers asynchronously and a
// tight synchronous pump would spend its budget before the decoder had run.

// The wait ends on what each pending session's decode DOES, not how long it
// takes (#975). A session opening a reader has produced nothing and shows no
// progress, so the open has a wall-time budget of its own. After that the
// settle waits while that session's decode keeps producing frames, and calls
// it stalled once it has produced none for a span: on the Mac a clock jump is
// a frame-by-frame catch-up from where the reader stands (0 to 1.22 s outran
// a 500 ms budget under shader validation), which no fixed budget covers
// under every load. Each session is held to its own decode, so one still
// decoding never holds up another's stall, and a ceiling backs both. Passes
// count nothing: the work runs on other threads and slows with load, while a
// pass is the main thread's pump plus a yield (60 passes: 0.3 s idle, 0.53 s
// on a loaded Mac, 1 s on the loaded Windows box).

/** One session whose clock frame has not landed (`clockPendingSessions`). */
export interface PendingClockSession {
    id: string
    /** Its decode has produced no frame since it last opened a reader. */
    opening: boolean
    /** Frames its own decode has produced; grows while it decodes toward the clock. */
    decoded: number
}

/** The engine read the clock settle waits on. */
export interface VideoClockReads {
    pendingSessions(): PendingClockSession[]
}

/** The engine's own read, for a take and for the tests of the settle. */
export const engineVideoClock: VideoClockReads = {
    pendingSessions: () => magerie.video.clockPendingSessions(),
}

/** Budget for a session opening a reader: its open plus its first decode.
 *  Measured under two clean native rebuilds on the Windows box (#975, CPU avg
 *  ~78%, run queue avg ~33): 16-1568 ms, median 367, and the slowest 9%
 *  outran the old 60-pass budget, every one of them landing late. The 10 s an
 *  open already had in the clock test (#772) leaves over 6x the worst, and an
 *  open that never finishes still ends as a named stall. */
export const VIDEO_CLOCK_OPEN_MS = 10_000

/** How long a session past its open may go with no frame from its own
 *  decode before the settle reports it as stalled. Measured under a build's
 *  load (#975): the longest such span on the Mac, catching up to the clock
 *  under shader validation at load 88-128, was 375 ms; on the loaded Windows
 *  box, 0 ms (it composes straight at the clock's frame). 2 s is over 5x the
 *  Mac's; a frame that will never land costs this much on each take frame. */
export const VIDEO_CLOCK_STILL_MS = 2_000

/** The backstop: however a pending session's decode moves, the settle
 *  reports a stall after this long, so no session can hold a take or a test
 *  for good (a decode that keeps producing frames and never reaches the
 *  clock's). The slowest settle measured, an open under load plus its
 *  catch-up, was under 2 s. */
export const VIDEO_CLOCK_CEILING_MS = 30_000

/** Why a settle gave up, and on which session. */
export interface ClockStall {
    why: "open" | "still" | "ceiling"
    id: string
}

export interface ClockSettleResult extends SettleResult {
    /** Wall ms the settle spent while a pending session was opening. */
    openingMs: number
    /** Wall ms it spent after that, on sessions past their open. */
    frameMs: number
    /** The longest a session past its open went without a frame of its own. */
    longestStillMs: number
    /** null when every frame landed. */
    stall: ClockStall | null
}

/**
 * Pump until no playback session is waiting on its frame for the current
 * clock, or one is stalled: its open outlasts the open budget, or past its
 * open its own decode produces no frame for the still span, or the ceiling
 * is reached.
 *
 * `clock` is `engineVideoClock` in the recorder; `pump` is the same
 * `flushAll() + forceRender()` pair the pipeline settle uses; `yieldHost`
 * lets the decode deliver between passes; `now` is the wall clock. A board
 * with no sessions settles in zero passes and pumps nothing.
 */
export async function settleVideoClock(
    clock: VideoClockReads,
    pump: () => void,
    yieldHost: () => Promise<void>,
    budget: { openMs: number; stillMs: number; ceilingMs: number } = { openMs: VIDEO_CLOCK_OPEN_MS, stillMs: VIDEO_CLOCK_STILL_MS, ceilingMs: VIDEO_CLOCK_CEILING_MS },
    now: () => number = Date.now,
): Promise<ClockSettleResult> {
    // Each tier's time counts only once a pass has read it, and the first pass
    // reads the start itself: a millisecond ticking between two reads is no
    // open (seen under load: 1 ms of opening on a session showing a frame).
    const t0 = now()
    const seen = new Map<string, { openFrom: number; showingFrom: number; decoded: number; movedAt: number }>()
    let sawOpening = false
    let frameFrom = -1
    let longestStill = 0
    let stall: ClockStall | null = null
    let i = 0
    const done = (settled: boolean): ClockSettleResult => {
        const end = now()
        const openedTo = frameFrom >= 0 ? frameFrom : sawOpening ? end : t0
        return {
            iterations: i, settled, openingMs: openedTo - t0, frameMs: frameFrom < 0 ? 0 : end - frameFrom,
            longestStillMs: longestStill, stall: settled ? null : stall,
        }
    }
    for (; ; i++) {
        const pending = clock.pendingSessions()
        if (pending.length === 0) return done(true)
        const t = i === 0 ? t0 : now()
        let anyOpening = false
        for (const s of pending) {
            let st = seen.get(s.id)
            if (!st) {
                st = { openFrom: -1, showingFrom: -1, decoded: s.decoded, movedAt: t }
                seen.set(s.id, st)
            }
            if (s.decoded !== st.decoded) {
                st.decoded = s.decoded
                st.movedAt = t
            }
            if (s.opening) {
                anyOpening = true
                st.showingFrom = -1
                if (st.openFrom < 0) st.openFrom = t
                if (t - st.openFrom >= budget.openMs) stall ??= { why: "open", id: s.id }
            } else {
                st.openFrom = -1
                if (st.showingFrom < 0) st.showingFrom = t
                const still = t - Math.max(st.movedAt, st.showingFrom)
                longestStill = Math.max(longestStill, still)
                if (still >= budget.stillMs) stall ??= { why: "still", id: s.id }
            }
        }
        if (anyOpening) sawOpening = true
        else if (frameFrom < 0) frameFrom = t
        if (t - t0 >= budget.ceilingMs) stall ??= { why: "ceiling", id: pending[0].id }
        if (stall) break
        pump()
        await yieldHost()
    }
    return done(clock.pendingSessions().length === 0)
}

/** What one session's clock settle waited on (#975): `reads` wraps the
 *  settle's `clock`, timing each pass and keeping each change in the
 *  session's own state (`magerie.video._clockDiagForTests`). `report()` is
 *  read only for a frame that missed, so one that lands prints nothing. */
export function clockSettleTrace(sessionId: string, clock: VideoClockReads): { reads: VideoClockReads; report: () => string } {
    const stamps: number[] = []
    const changes: string[] = []
    let prev: Record<string, number> = {}
    const pendingSessions = () => {
        stamps.push(Date.now())
        const diag = magerie.video._clockDiagForTests(sessionId) ?? {}
        const changed = Object.keys(diag).filter(k => prev[k] !== diag[k]).map(k => `${k} ${+diag[k].toFixed(4)}`)
        if (changed.length > 0) changes.push(`pass ${stamps.length - 1} at ${stamps[stamps.length - 1] - stamps[0]} ms: ${changed.join(", ")}`)
        prev = diag
        return clock.pendingSessions()
    }
    const report = () => {
        const sorted = stamps.slice(1).map((s, i) => s - stamps[i]).sort((a, b) => a - b)
        const wall = sorted.length === 0 ? "no passes" : `pass wall ms min ${sorted[0]}, median ${sorted[sorted.length >> 1]}, max ${sorted[sorted.length - 1]}`
        return `${wall}; ${changes.length === 0 ? "no engine state (no _clockDiagForTests)" : changes.join("; ")}`
    }
    return { reads: { pendingSessions }, report }
}

// Async view reads (#708)
//
// A Timeline clip pill fetches its filmstrip, a Video node its poster, an
// audio clip its peaks; each decodes off the main thread and lands on the
// `App::Update` after it finishes. So the same frame of the same shot showed
// the strip in one take and the bare pill in another (frame 157 of takes B
// and C).
//
// `magerie.video.pendingReads()` counts each such read from the binding's
// issue until its callback has run (or the engine dropped it), and a frame
// waits on it as on `anyClockPending`. A callback only sets state, on screen
// after the next pump, so the frame pumps once more after the wait whenever
// `magerie.video.readsDone()` says a read finished since the previous frame:
// one that landed during the frame's sleep would otherwise show or not by how
// fast it decoded.

/** Default pass budget for the read settle. A filmstrip of the 2 s fixture
 *  lands in a few passes; a read still out after this many is reported
 *  (`VIDEO-READ-STALL`), not waited on, like the clock settle above. */
export const VIDEO_READS_MAX_PASSES = 200

/** The two counters `magerie.video` keeps at the read boundary. */
export interface VideoReadCounters {
    pendingReads(): number
    readsDone(): number
}

export interface ReadSettleResult extends SettleResult {
    /** `readsDone()` as of this settle's last look, before its final pump.
     *  Pass it back as `sinceDone` next frame. */
    done: number
}

/**
 * Pump until no async video read is outstanding, then pump once more if any
 * read finished since `sinceDone` (the previous frame's `done`), so what its
 * callback set is on screen. A read the final pump issues is waited on next
 * frame. `pump` and `yieldHost` are the clock settle's. A frame where no read
 * finished settles in zero passes and pumps nothing.
 */
export async function settleVideoReads(
    reads: VideoReadCounters,
    sinceDone: number,
    pump: () => void,
    yieldHost: () => Promise<void>,
    maxPasses: number = VIDEO_READS_MAX_PASSES,
): Promise<ReadSettleResult> {
    let iterations = 0
    while (iterations < maxPasses && reads.pendingReads() > 0) {
        pump()
        await yieldHost()
        iterations++
    }
    const settled = reads.pendingReads() === 0
    const done = reads.readsDone()
    if (done !== sinceDone) pump()
    return { iterations, settled, done }
}
