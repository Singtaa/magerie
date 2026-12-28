// Conform as agent work (preparing the map is an agent's
// job, with little UI): one call puts a body on a skeleton template and
// answers in plain keys an agent can act on. No map given: one is proposed
// from the body's joint names, chains and places (magerie.mesh.proposeMap)
// and written as a map file the agent reads, corrects and passes back. A dry
// run conforms a copy and says what would happen; the mesh is untouched.
// The answer carries the card, the faults by joint, and the checks: clip and
// skin drift, mirror, joints fed from the body that took no weight, and
// Pose Check on the template's stock poses before and after.

import type { MeshConformReport, MeshMapProposal, MeshOp, MeshPoseCheck } from "../magerie"
import { CLIP_DRIFT, SKIN_DRIFT, POSE_FLOOR, conformOp, conformSummary, listSkeletonMaps } from "./conform"
import type { ConformAnswer, ConformFault, ConformRequest, SkeletonMap, SkeletonTemplate } from "./types"

const mm = (metres: number) => Math.round(metres * 100000) / 100

/** The map file a proposal is written as (parseSkeletonMap reads it back). */
function proposalFile(proposal: MeshMapProposal, template: SkeletonTemplate): string {
    return JSON.stringify({
        name: "Proposed",
        description: "Proposed by Magerie from the body's joint names, chains and places: check each entry, then conform with it.",
        template: template.id,
        joints: proposal.joints,
        ...(proposal.keep ? { keep: proposal.keep } : {}),
    }, null, 4)
}

function faultsOf(report: MeshConformReport): ConformFault[] {
    const out: ConformFault[] = []
    const w = report.weights, c = report.clips
    if (w.emptyFed.length > 0) out.push({ kind: "emptyFed", joints: w.emptyFed, detail: "fed from a body joint but took no weight: name the bone that carries it in the entry's weights" })
    if (c.lost > 0) out.push({ kind: "clipMotionLost", joints: c.lostFrom, detail: `${c.lost} body joints move in the clips and reach no new joint${c.lostTranslations > 0 ? ` (${c.lostTranslations} moved, not only turned)` : ""}` })
    if (c.drift.worst > CLIP_DRIFT) out.push({ kind: "clipDrift", joints: c.drift.joint ? [c.drift.joint] : [], detail: `a joint ${mm(c.drift.worst)} mm from where the body's clip had it (${c.drift.clip}, frame ${c.drift.frame})` })
    if (c.skinDrift.worst > SKIN_DRIFT) out.push({ kind: "skinDrift", joints: c.skinDrift.joint ? [c.skinDrift.joint] : [], detail: `a vertex ${mm(c.skinDrift.worst)} mm from where the body's clip had it (${c.skinDrift.part}, ${c.skinDrift.clip}, frame ${c.skinDrift.frame})` })
    for (const p of report.fit.centreFromPair ?? []) out.push({ kind: "centreFromPair", joints: [p.joint, p.bone, p.twin], detail: `a centre joint fed from one of a pair: map it { "between": ["${p.bone}", "${p.twin}"] }` })
    if (w.lost > 0) out.push({ kind: "lostWeight", joints: w.orphaned, detail: `${w.lost} vertices lost over 1% of their weight to body joints with no heir` })
    if (report.missing.length > 0) out.push({ kind: "missingBodyJoint", joints: report.missing, detail: "the map names body joints this body lacks: their template joints were placed by proportion" })
    return out
}

/** The map the editors' Use Template Skeleton takes for a body: a shipped
 *  map onto `template` that names nearly all the body's centre and left
 *  joints (a map lists the left; the right side follows by the side rule;
 *  tip joints aside; `shipped`: its name), else one proposed from the
 *  body's own joints. */
export function mapForBody(meshId: string, template: SkeletonTemplate): { map: SkeletonMap; shipped: string | null } | { error: string } {
    const names = (magerie.mesh?.info(meshId)?.skeleton ?? []).filter(j => j.side !== "right" && !/(_?end|nub)$/i.test(j.name)).map(j => j.name)
    for (const m of listSkeletonMaps()) {
        if (m.template !== template.id) continue
        const named: string[] = []
        for (const e of Object.values(m.joints)) {
            if (typeof e === "string") named.push(e)
            else if (e && "at" in e && typeof e.at === "string") named.push(e.at)
            else if (e && "between" in e && Array.isArray(e.between)) named.push(...e.between)
        }
        const mapped = new Set(named.flatMap(n => [(m.prefix ?? "") + n, n]))
        const covered = names.filter(n => mapped.has(n)).length
        if (names.length > 0 && covered >= 0.85 * names.length) return { map: m, shipped: m.name }
    }
    const proposal = magerie.mesh?.proposeMap(meshId, { joints: template.joints }) ?? null
    if (!proposal) return { error: magerie.mesh?.lastError() || "no mesh engine" }
    return {
        map: { id: "proposed", name: "Proposed", description: "", template: template.id, joints: proposal.joints, ...(proposal.keep ? { keep: proposal.keep } : {}) },
        shipped: null,
    }
}

const FAULT_WORDS: Record<Exclude<ConformFault["kind"], "missingBodyJoint">, string> = {
    emptyFed: "joints that took no weight",
    clipMotionLost: "clip motion lost",
    clipDrift: "clip drift",
    skinDrift: "skin drift",
    centreFromPair: "a centre joint fed from one side",
    lostWeight: "weight lost",
}

/** A conform's two lines for a person: what was mapped and how, then the
 *  faults by kind or that there were none. Joints a shipped map names and
 *  the body lacks are no fault here (one map serves bodies with and without
 *  fingers); Details and the agent's answer still list them. */
export function conformHeadline(report: MeshConformReport, shipped: string | null): [string, string] {
    const f = report.fit, c = report.clips
    const how = shipped ? `by the ${shipped} map` : "from the body's joint names"
    const first = `${f.mapped} joints mapped ${how}; ${c.carried} ${c.carried === 1 ? "clip" : "clips"} carried.`
    const faults = faultsOf(report).filter(x => x.kind !== "missingBodyJoint")
    if (faults.length === 0) return [first, "No faults: the weights and clips came across."]
    return [first, `${faults.length} ${faults.length === 1 ? "fault" : "faults"}: ${faults.map(x => FAULT_WORDS[x.kind as keyof typeof FAULT_WORDS]).join(", ")}. Details lists them.`]
}

function poseSummary(after: MeshPoseCheck | null): NonNullable<ConformAnswer["checks"]>["poseCheck"] {
    if (!after) return null
    return {
        floor: after.floor,
        poses: after.poses.map(p => ({ name: p.name, faultsBefore: p.before?.faults ?? 0, faultsAfter: p.flipped + p.stretched + p.crushed + p.spikes, verticesAdded: p.added?.vertices ?? 0 })),
        skipped: after.skipped.map(s => s.name),
    }
}

/** Conform `meshId` onto the request's template. `apply` runs the op for
 *  real and says the undo steps it made; a dry run never calls it. */
export function conformForAgent(meshId: string, request: ConformRequest, apply: (op: MeshOp) => { conform?: MeshConformReport; undoSteps?: number } | { error: string }): ConformAnswer {
    const engine = magerie.mesh
    const dryRun = request.dryRun === true
    const answer: ConformAnswer = { success: false, dryRun, template: request.template.id, undoSteps: 0 }
    if (!engine) return { ...answer, error: "no mesh engine" }
    let map = request.map
    if (!map) {
        const proposal = engine.proposeMap(meshId, { joints: request.template.joints })
        if (!proposal) return { ...answer, error: engine.lastError() }
        const { joints, keep, ...facts } = proposal
        let mapFile: string | undefined
        if (request.writeMap) {
            const wrote = magerie.fs.writeFile(request.writeMap, proposalFile(proposal, request.template))
            if (!wrote.ok) return { ...answer, error: `could not write ${request.writeMap}: ${wrote.error.message}` }
            mapFile = request.writeMap
        }
        answer.proposal = { ...facts, entries: Object.keys(joints).length, ...(mapFile ? { mapFile } : {}) }
        map = { joints, ...(keep ? { keep } : {}) }
    }
    // The body as it is, for Pose Check's before (and the dry run's copy).
    const bytes = engine.toBytes(meshId)
    const before = bytes ? engine.create() : null
    if (!before || !engine.load(before, bytes!)) return { ...answer, error: "could not copy the mesh" }
    const scratch = dryRun ? engine.create() : null
    try {
        const op = conformOp(map, request.template, request)
        let outcome: { conform?: MeshConformReport; undoSteps?: number } | { error: string }
        if (scratch) {
            engine.load(scratch, bytes!)
            outcome = engine.apply(scratch, op) ?? { error: engine.lastError() }
        } else {
            outcome = apply(op)
        }
        if ("error" in outcome) return { ...answer, error: outcome.error }
        const report = outcome.conform
        if (!report) return { ...answer, error: "the conform gave no report" }
        const target = scratch ?? meshId
        const w = report.weights, c = report.clips, f = report.fit
        const after = request.template.poses.length > 0
            ? engine.poseCheck(target, request.template.poses, { floor: POSE_FLOOR, before: { mesh: before, map: report.from } })
            : null
        return {
            ...answer,
            success: true,
            undoSteps: scratch ? 0 : outcome.undoSteps ?? 0,
            card: {
                jointsMapped: f.mapped,
                placedByProportion: f.proportional + f.extrapolated,
                weightsMoved: w.vertices,
                lostWeight: w.lost,
                leftUnweighted: w.unweighted,
                underWeightedBefore: w.underWeightedBefore,
                folded: w.folded,
                keptExtraJoints: report.kept.joints,
                clipsCarried: c.carried,
                clipsDropped: report.dropped.clips,
                lines: conformSummary(report),
            },
            faults: faultsOf(report),
            checks: {
                mirror: { plane: f.plane, mirrored: f.mirrored, shown: f.shown, ok: f.shown === 0 || f.mirrored >= 0.99 * f.shown },
                clipDrift: { worstMm: mm(c.drift.worst), joint: c.drift.joint, clip: c.drift.clip, frame: c.drift.frame, ok: c.drift.worst <= CLIP_DRIFT },
                skinDrift: { worstMm: mm(c.skinDrift.worst), joint: c.skinDrift.joint, part: c.skinDrift.part, clip: c.skinDrift.clip, frame: c.skinDrift.frame, frames: c.skinDrift.frames, ok: c.skinDrift.worst <= SKIN_DRIFT },
                emptyFed: w.emptyFed,
                poseCheck: poseSummary(after),
            },
            from: report.from,
        }
    } finally {
        engine.release(before)
        if (scratch) engine.release(scratch)
    }
}
