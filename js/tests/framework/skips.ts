// Why a test skipped itself, as a kind and a stable key (#922 M12). The runner
// tallies the key and the skip baseline holds it, so rewording a note never
// reads as one reason gone and another new. A failure the test should catch is
// a throw, never a skip.

/** A binding, seam or device a box or build can lack. Add a name here; never
 *  a free-text reason. */
export type Capability =
    | "activity-counters" | "alert-probe" | "animated-decoder" | "app-seam" | "archive" | "audio-envelope" | "audio-out"
    | "canvas" | "canvas-encode" | "clip-decode-seeks" | "cursor-probe" | "descriptor-lowering"
    | "dialog" | "dialog-probe" | "display-sleep-hook" | "document-store" | "engine-mix" | "footprint"
    | "frame-latency-waitable" | "frame-reader" | "fs" | "gpu" | "gpu-png-export" | "gradient-generator"
    | "graph" | "hevc-encoder" | "http" | "lasso" | "live-allocations" | "main-queue-post" | "native-stroke-sessions" | "native-vector-raster"
    | "open-stall" | "pipeline" | "png-encoder" | "read-failure" | "readback" | "screen-change-sim" | "stderr-tee" | "store-rounding-probe" | "symlinks"
    | "terminal" | "video" | "video-export" | "video-filmstrip" | "video-playback" | "video-proxy"
    | "vsync-hook" | "writer-end-under-export" | "writer-fail" | "writer-slow" | "writer-stall" | "ws"

/** How the run was started, not what the tree holds. Not held by the skip
 *  baseline: these move with the launch. */
export type RunState = "display asleep" | "shader validation" | "headless" | "no TMPDIR" | "pointer over window" | "golden re-record" | "outside Terminal" | "offline" | "app active" | "shared machine"

export interface SkipReason {
    /** Tallied and baselined: "missing: canvas+gpu", "opt-in: X", "run: headless". */
    readonly key: string
    /** How to make it run, or why it is by design. Printed beside the skip, never keyed. */
    readonly note?: string
}

/** This box or build lacks these. Order and repeats do not change the key. */
export function missing(...caps: [Capability, ...Capability[]]): SkipReason {
    return { key: `missing: ${[...new Set(caps)].sort().join("+")}` }
}

/** Runs only when the person sets `env`. */
export function optIn(env: string, note?: string): SkipReason {
    return { key: `opt-in: ${env}`, note }
}

/** A measurement that runs only when asked for with `env`. */
export function diagnostic(env: string, note?: string): SkipReason {
    return { key: `diagnostic: ${env}`, note }
}

/** A local board the contributor can generate. */
export function notBuilt(fixture: string): SkipReason {
    const command = magerie.platform === "windows" ? ".\\make-fixture.ps1" : "./make-fixture.sh"
    return { key: `not built: ${fixture}`, note: `${command} ${fixture}` }
}

/** A known gap with an open issue. Name only an issue that exists. */
export function pending(issue: number, note?: string): SkipReason {
    return { key: `pending: #${issue}`, note }
}

/** A case that is by design one platform's, inside a suite for both. */
export function platform(only: "macos" | "windows", note: string): SkipReason {
    return { key: `platform: ${only} only`, note }
}

/** Needs another suite in the same process or bundle (a shard split, a filter). */
export function notInRun(what: string): SkipReason {
    return { key: `not in this run: ${what}` }
}

/** A by-design progress report, such as an engine not yet held to every case. */
export function progress(what: string): SkipReason {
    return { key: `progress: ${what}` }
}

/** The run was started in a way this test cannot use. */
export function runState(what: RunState, note?: string): SkipReason {
    return { key: `run: ${what}`, note }
}
