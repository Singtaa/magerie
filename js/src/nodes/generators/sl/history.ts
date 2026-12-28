// A stepped program's clock (onejs-sl 0.7.0, SL_NEXT 4): which frame an
// execute is, and whether the history it reads carries on or starts clear.
//
// A program that reads `previous`, `frame` or `deltaTime` is drawn frame by
// frame:
//
// - A new time step ADVANCES: `previous` is the last step's picture, `frame`
//   counts up, `deltaTime` is the step (the bake's `fixedStepDt` when one is
//   driving the engine, else the time since the last step).
// - The SAME time REDRAWS: the same `previous` and `frame` as that time's
//   first draw, and `deltaTime` 0 (a slider moved on a paused board).
// - Anything else CLEARS: `previous` transparent black, `frame` 0,
//   `deltaTime` 0. That is the first draw, a seek (time moving while nothing
//   plays), a loop wrap or any step back, a new size, a new program, and a
//   bake starting or ending (the engine's fixed step appearing or going).
//
// A filter interior (a layer filter, a Frame Baker chain, a live clip
// filter) has no single ordered stream of frames, so it clears on every
// evaluation; the executor keeps nothing for it.

export type SLStepKind = "clear" | "redraw" | "step"

/** What the last draw was, kept in the node's instance state. */
export interface SLStepState {
    time: number
    frame: number
    width: number
    height: number
    /** The program's hash: an edit that changes the program clears. */
    hash: string
    /** The engine's fixed step when it was drawn, or null (live). */
    fixedStep: number | null
}

/** This execute, as the executor sees it. */
export interface SLStepNow {
    time: number
    width: number
    height: number
    hash: string
    isPlaying: boolean
    fixedStepDt: number | undefined
}

export interface SLStep {
    kind: SLStepKind
    frame: number
    deltaTime: number
}

/** The step this execute is, after `last` (undefined when nothing was kept). */
export function nextSLStep(last: SLStepState | undefined, now: SLStepNow): SLStep {
    const clear: SLStep = { kind: "clear", frame: 0, deltaTime: 0 }
    if (!last) return clear
    if (last.width !== now.width || last.height !== now.height || last.hash !== now.hash) return clear
    if (last.fixedStep !== (now.fixedStepDt ?? null)) return clear
    if (now.time === last.time) return { kind: "redraw", frame: last.frame, deltaTime: 0 }
    const stepping = now.isPlaying || now.fixedStepDt !== undefined
    if (now.time > last.time && stepping) {
        return { kind: "step", frame: last.frame + 1, deltaTime: now.fixedStepDt ?? now.time - last.time }
    }
    return clear
}

/** The state to keep after drawing `step` at `now`. */
export function slStepState(now: SLStepNow, step: SLStep): SLStepState {
    return {
        time: now.time, frame: step.frame, width: now.width, height: now.height,
        hash: now.hash, fixedStep: now.fixedStepDt ?? null,
    }
}
