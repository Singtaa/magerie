// What a Bind says on its card (docs/design/3d-rigging-plan.md step 3): a
// title, two lines, and the rest under Details. The first line is what was
// bound, the second its faults by name (vertices no joint took, joints no
// vertex took) or that there are none. Joints read as words
// (plainJointName). Also the line a wear writes when a joint went from the
// skeleton with weights on it, and the line a cut wire leaves.

import type { MeshBindReport, MeshOpOutcome } from "../magerie"
import { plainJointList, plainJointName } from "./jointNames"
import type { BindCard } from "./types"

// Thousands grouped by hand: QuickJS's toLocaleString does not.
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
const count = (n: number, one: string, many = `${one}s`) => `${grouped(n)} ${n === 1 ? one : many}`

/** The card for Bind Submeshes over `bodies` (each body's label and the
 *  op's bindParts answer): which joint each submesh follows (a few named in
 *  the first line, every one under Details), and how to change one. */
export function bindPartsCard(bodies: ReadonlyArray<{ label: string; parts: NonNullable<MeshOpOutcome["bindParts"]>["parts"] }>): BindCard {
    const all = bodies.flatMap(b => b.parts.map(p => ({ ...p, body: b.label })))
    const title = `Bound ${count(all.length, "submesh", "submeshes")}`
    const line = (p: { name: string; joint: string | null }) => p.joint === null ? `${p.name} stays still: no joint sits in it.` : `${p.name} follows ${plainJointName(p.joint)}.`
    const first = all.length <= BIND_PARTS_NAMED ? all.map(line).join(" ") : `Each follows one joint whole; Details names them.`
    const details = bodies.length > 1 ? all.map(p => `${p.body}: ${line(p)}`) : all.map(line)
    return { title, lines: [first, "To change one, select a joint and right-click the submesh."], details }
}

// Bind Submeshes names this many in its card's first line; more go under Details.
const BIND_PARTS_NAMED = 2

/** The card for one Bind over `bodies` (each body's label and its report). */
export function bindCard(bodies: ReadonlyArray<{ label: string; report: MeshBindReport }>): BindCard {
    const vertices = bodies.reduce((n, b) => n + b.report.vertices, 0)
    const joints = bodies.length ? bodies[0].report.joints : 0
    const title = bodies.length === 1 ? `Bound ${bodies[0].label}` : `Bound ${count(bodies.length, "body", "bodies")}`
    const first = `${count(vertices, "vertex", "vertices")} on ${count(joints, "joint")}.`
    const unweighted = bodies.reduce((n, b) => n + b.report.unweighted, 0)
    // A joint took no skin when no body gave it any.
    const noSkin = bodies.length ? bodies[0].report.noSkin.filter(j => bodies.every(b => b.report.noSkin.includes(j))) : []
    const faults: string[] = []
    if (unweighted > 0) faults.push(`${count(unweighted, "vertex", "vertices")} with no joint`)
    if (noSkin.length > 0) faults.push(`${plainJointList(noSkin)} took no skin`)
    const second = faults.length ? `${capital(faults.join("; "))}.` : "Every vertex has a joint and every joint has skin."
    const details: string[] = []
    for (const b of bodies) {
        const r = b.report
        const how = r.method === "heat" ? "heat" : `geodesic, ${r.resolution} voxels across`
        details.push(`${b.label}: ${count(r.vertices, "vertex", "vertices")}, ${how}, ${Math.max(1, r.milliseconds)} ms.`)
        if (r.outside.length) details.push(`${plainJointList(r.outside, 4)} ${r.outside.length === 1 ? "sits" : "sit"} outside ${b.label}.`)
        if (r.fellBack) details.push(`${count(r.fellBack, "loose piece")} bound by distance.`)
        for (const n of r.notices) details.push(capital(n))
    }
    if (noSkin.length > 2) details.push(`No skin: ${noSkin.map(plainJointName).join(", ")}.`)
    return { title, lines: [first, second], details }
}

/** A wear's line when joints went from the skeleton with weights on them,
 *  or null: "Chest is gone from the skeleton: its 40 vertices went to Spine." */
export function wearLine(outcome: MeshOpOutcome): string | null {
    const lost = outcome.lost ?? []
    if (lost.length === 0) return null
    return lost.map(l => l.to
        ? `${plainJointName(l.joint)} is gone from the skeleton: its ${count(l.vertices, "vertex", "vertices")} went to ${plainJointName(l.to)}.`
        : `${plainJointName(l.joint)} is gone from the skeleton: its ${count(l.vertices, "vertex", "vertices")} have no joint now.`).join(" ")
}

/** The card's line for a cut wire. */
const UNWIRED_LINE = "Unwired: keeps its joints and weights; clips stay with the Skeleton."

/** A wear's line when the body's own clips are not on the skeleton it now
 *  wears, or null: "3 clips are not on this Skeleton and were left behind:
 *  Wave, Sit, Dance. Undo brings them back." */
function droppedClipsLine(outcome: MeshOpOutcome): string | null {
    const dropped = outcome.droppedClips ?? []
    if (dropped.length === 0) return null
    const one = dropped.length === 1
    return `${count(dropped.length, "clip")} ${one ? "is" : "are"} not on this Skeleton and ${one ? "was" : "were"} left behind: ${dropped.join(", ")}. Undo brings ${one ? "it" : "them"} back.`
}

/** The card for a wear a wire made, or null when there is nothing to say:
 *  a cut wire, clips left behind, joints gone with their weights. `body` and
 *  `skeleton` are the nodes' names. */
export function wearNotice(outcome: MeshOpOutcome, unwired: boolean, body: string, skeleton: string): { title: string; body: string; warn: boolean } | null {
    if (unwired) return { title: `Unwired ${body}`, body: UNWIRED_LINE, warn: false }
    const lines = [droppedClipsLine(outcome), wearLine(outcome)].filter((l): l is string => l !== null)
    if (lines.length === 0) return null
    return { title: `${body} wears ${skeleton}`, body: lines.join(" "), warn: true }
}

function capital(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1)
}
