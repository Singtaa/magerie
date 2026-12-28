// Did the take actually paint what the shot asked for? (#667)
//
// A truncated take is the worst failure this system has, because it does not
// look like a failure. Every other number the recorder prints stays green:
// `frames`/`captured` match, `unresolvedTargets` is empty, `strokes[...]` is
// computed from the INJECTED positions so it is identical to a good take's,
// and `colors[canvas]` passes because one surviving dab is not a uniform
// canvas. The clip is simply wrong, and only a human opening the filmstrip
// finds out.
//
// So a shot declares what its ink should look like and the recorder checks it.
// The numbers come from a take somebody LOOKED at - there is no way to derive
// them from the paths, because stroke width, pressure dynamics, end taper and
// overlap between strokes all move the coverage.

import type { Shot, NodeRef } from "./types"
import { nodeRefName } from "./created"

/** Measured ink on one canvas, normalized to the texture. */
export interface InkExtent {
    minU: number
    minV: number
    maxU: number
    maxV: number
    /** Fraction of sampled pixels carrying ink. */
    frac: number
}

/** What a shot expects, per painted canvas node. */
export interface InkExpectation {
    /** Lower bound on covered fraction. THE load-bearing one: a stroke that
     *  lost its middle can still span the whole canvas, so a box check alone
     *  misses it. Measured stall repros: on a 4s take box unchanged and
     *  frac 0.075 -> 0.046; on a full take 0.141 -> 0.126 with the box
     *  identical to a healthy one's. */
    minFrac: number
    /** Lower bounds on the ink's spread. Catches the severe case - every
     *  stroke reduced to a stub at its press point - where frac alone could
     *  be argued about. */
    minSpanU: number
    minSpanV: number
}

export type InkVerdict =
    | { kind: "ok"; node: string }
    /** The shot declared nothing, so nothing was checked. Reported, not
     *  failed: a clip being authored should not be blocked, but its take line
     *  should say out loud that the one check that catches a silent truncation
     *  is not running. */
    | { kind: "unverified"; node: string }
    /** Take deliberately cut short, so the shot's thresholds do not apply. */
    | { kind: "partial"; node: string }
    | { kind: "short"; node: string; why: string }

/** Check one canvas against what its shot declared.
 *
 *  `partial` = the take was cut short (MAGERIE_RECORD_SECONDS), so it is
 *  MEANT to be missing strokes and the thresholds - which describe a finished
 *  take - do not apply. Reported rather than silently passed: iterating on a
 *  7s prefix should not look like a verified take. */
export function checkInk(shot: Shot, node: string, got: InkExtent | null, partial = false): InkVerdict {
    const want = shot.verifyInk?.[node]
    if (!want) return { kind: "unverified", node }
    if (partial) return { kind: "partial", node }
    if (got === null) return { kind: "short", node, why: "no output to measure" }
    const spanU = got.maxU - got.minU
    const spanV = got.maxV - got.minV
    const fail: string[] = []
    if (got.frac < want.minFrac) fail.push(`frac=${got.frac.toFixed(3)}<${want.minFrac}`)
    if (spanU < want.minSpanU) fail.push(`spanU=${spanU.toFixed(2)}<${want.minSpanU}`)
    if (spanV < want.minSpanV) fail.push(`spanV=${spanV.toFixed(2)}<${want.minSpanV}`)
    return fail.length === 0
        ? { kind: "ok", node }
        : { kind: "short", node, why: fail.join(" ") }
}

/** Every canvas a shot paints on, in the order its steps first touch them.
 *  A canvas the app made during the take (`{ created: "image" }`) is a ref,
 *  not an id: the recorder resolves it when it measures. */
export function paintedRefs(shot: Shot): NodeRef[] {
    const seen: NodeRef[] = []
    const names = new Set<string>()
    for (const st of shot.pointer) {
        if (st.kind !== "paint") continue
        const name = nodeRefName(st.node)
        if (names.has(name)) continue
        names.add(name)
        seen.push(st.node)
    }
    return seen
}

/** The same canvases by NAME, which is what `verifyInk` is keyed by: the id
 *  for a node the shot wrote, `created:<type>#<nth>` for one the app made. */
export function paintedNodes(shot: Shot): string[] {
    return paintedRefs(shot).map(nodeRefName)
}

/** One line for the take report. Leads with INK-SHORTFALL when a canvas came
 *  up short, so a truncated take cannot be mistaken for a good one at a
 *  glance - the same shape as the CAPTURE-SHORTFALL marker beside it. */
export function inkReport(verdicts: InkVerdict[], measured: Map<string, InkExtent | null>): string {
    const detail = [...measured.entries()].map(([node, e]) =>
        e === null ? `${node}=none`
            : `${node}=${e.minU.toFixed(2)},${e.minV.toFixed(2)}-${e.maxU.toFixed(2)},${e.maxV.toFixed(2)} frac=${e.frac.toFixed(3)}`
    ).join(" ")
    const short = verdicts.filter(v => v.kind === "short") as Array<Extract<InkVerdict, { kind: "short" }>>
    const unverified = verdicts.filter(v => v.kind === "unverified")
    const lead = short.length > 0
        ? `INK-SHORTFALL(${short.map(v => `${v.node}: ${v.why}`).join("; ")}) `
        : ""
    const nag = unverified.length > 0
        ? ` INK-UNVERIFIED(${unverified.map(v => v.node).join(",")}; add verifyInk to the shot)`
        : ""
    const partial = verdicts.some(v => v.kind === "partial")
        ? " INK-PARTIAL(take cut short; thresholds not applied)"
        : ""
    return `${lead}ink[${detail}]${nag}${partial}`
}

// Params the take must end on (`Shot.verifyParams`)
//
// Same shape as the ink check and for the same reason: a beat whose subject is
// a value changing can fail while every number in the take report stays green.
// A `click` target that is rendered but OUTSIDE the camera frame resolves fine
// and then injects a pointer past the edge of the composition, so the menu row
// is never hit. `unresolvedTargets` is 0, the frame count is right, and the
// clip is simply wrong.

/** One param the take was supposed to land on. */
export interface ParamVerdict {
    node: string
    key: string
    want: string
    got: string
    ok: boolean
}

export function checkParams(
    shot: Shot,
    read: (nodeId: string, key: string) => unknown,
): ParamVerdict[] {
    const out: ParamVerdict[] = []
    for (const [node, keys] of Object.entries(shot.verifyParams ?? {})) {
        for (const [key, want] of Object.entries(keys)) {
            const got = String(read(node, key))
            out.push({ node, key, want: String(want), got, ok: got === String(want) })
        }
    }
    return out
}

/** One line for the take report. Leads with PARAM-MISMATCH, the same shape as
 *  INK-SHORTFALL beside it, so a beat that changed nothing cannot be skimmed
 *  past. A shot that declares nothing contributes nothing to the line. */
export function paramReport(verdicts: ParamVerdict[]): string {
    if (verdicts.length === 0) return ""
    const bad = verdicts.filter(v => !v.ok)
    const detail = verdicts.map(v => `${v.node}.${v.key}=${v.got}`).join(" ")
    const lead = bad.length > 0
        ? `PARAM-MISMATCH(${bad.map(v => `${v.node}.${v.key}: want ${v.want}, got ${v.got}`).join("; ")}) `
        : ""
    return `${lead}params[${detail}] `
}
