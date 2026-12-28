// From a body's own skeleton to a template's (src/core/mesh/retarget): the
// skeleton maps, and the two calls a person or a script makes. A map names,
// for each template joint, the body joint it sits at; it is data, one JSON
// file in assets/skeleton-templates/maps or a private file read by path, so
// no code here or in the engine knows one game's joint names.

import type { MeshConformReport, MeshOp, MeshPoseCheck, MeshPoseOptions } from "../magerie"
import { embeddedTemplate, listSkeletonTemplates, settingsWithTemplate, templateFolders } from "./skeletonTemplates"
import type { ConformResult, SkeletonMap, SkeletonTemplate } from "./types"

let cached: SkeletonMap[] | null = null

/** A map from a file's text, or null with the reason. */
export function parseSkeletonMap(id: string, text: string): { map: SkeletonMap } | { error: string } {
    try {
        const m = JSON.parse(text) as { name?: unknown; description?: unknown; template?: unknown; prefix?: unknown; joints?: unknown; keep?: unknown }
        if (!m.joints || typeof m.joints !== "object" || Array.isArray(m.joints)) throw new Error("joints is not { template joint: body joint }")
        if (m.keep !== undefined && !Array.isArray(m.keep)) throw new Error("keep is not a list of body joints, patterns or { under }")
        return {
            map: {
                id, name: typeof m.name === "string" ? m.name : id, description: typeof m.description === "string" ? m.description : "",
                template: typeof m.template === "string" ? m.template : "humanoid",
                prefix: typeof m.prefix === "string" ? m.prefix : "",
                joints: m.joints as SkeletonMap["joints"],
                ...(m.keep ? { keep: m.keep as SkeletonMap["keep"] } : {}),
            },
        }
    } catch (e) {
        return { error: `skeleton map ${id}: ${(e as Error).message}` }
    }
}

/** Every map the app carries, by name. */
export function listSkeletonMaps(): SkeletonMap[] {
    if (cached) return cached
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    const sep = fs?.separator ?? "/"
    const found = new Map<string, SkeletonMap>()
    for (const folder of fs ? templateFolders() : []) {
        const maps = `${folder}${sep}maps`
        if (!fs!.exists(maps)) continue
        const listed = fs!.readDir(maps)
        if (!listed.ok) continue
        for (const entry of listed.value) {
            if (!entry.isFile || !entry.name.endsWith(".json")) continue
            const id = entry.name.slice(0, -5)
            if (found.has(id)) continue
            const text = fs!.readFile(entry.path)
            const parsed = text.ok ? parseSkeletonMap(id, text.value) : { error: "unreadable" }
            if ("map" in parsed) found.set(id, parsed.map)
            else console.warn(parsed.error)
        }
    }
    cached = [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
    return cached
}

/** A map file anywhere (conform_skeleton's mapFile, a private map beside
 *  its art): read and parsed, its id the file's name. */
export function readSkeletonMapFile(path: string): { map: SkeletonMap } | { error: string } {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    if (!fs) return { error: "no file system" }
    const text = fs.readFile(path)
    if (!text.ok) return { error: `could not read ${path}: ${text.error.message}` }
    const base = path.split(/[\\/]/).pop() ?? path
    return parseSkeletonMap(base.replace(/\.json$/i, ""), text.value)
}

/** How far a carried clip may put a joint from where the body's clip had
 *  it before the card calls it a fault: 0.1 mm, past a float's rounding. */
export const CLIP_DRIFT = 0.0001

/** How far a shown vertex may move from where the body's clip had it
 *  before the card calls it a fault: 1 mm. */
export const SKIN_DRIFT = 0.001

/** Pose Check's severity floor in the 3D editor: a fault counts when it is
 *  a quarter past its line (MeshPoseOptions.floor). */
export const POSE_FLOOR = 0.25

/** A conform's report in plain words, a line each: what was placed, what
 *  the weights lost, what the clips kept. */
export function conformSummary(report: MeshConformReport): string[] {
    const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
    const mm = (metres: number) => (metres * 1000).toFixed(metres * 1000 < 1 ? 2 : 1)
    // A few groups by size, the rest as a count: a 250-bone body reads in a line.
    const groups = (counts: Record<string, number>) => {
        const all = Object.entries(counts).sort((a, b) => b[1] - a[1])
        const shown = all.slice(0, 3).map(([name, k]) => `${k} into ${name}`)
        return all.length > 3 ? `${shown.join(", ")} and ${all.length - 3} more` : shown.join(", ")
    }
    const placed = report.fit.proportional + report.fit.extrapolated
    const w = report.weights
    const lines = [
        `${n(report.fit.mapped, "joint")} mapped, ${placed} placed by proportion.`,
        w.lost === 0 && w.unweighted === 0
            ? `Weights moved for ${n(w.vertices, "vertex", "vertices")}, none lost.`
            : `Weights: ${n(w.lost, "vertex", "vertices")} lost weight, ${w.unweighted} left with none.`,
        `${n(w.underWeightedBefore, "vertex", "vertices")} under-weighted before.`,
    ]
    const f = report.fit
    if (f.plane === "mesh") lines.push(`Made symmetric about the middle: ${f.mirrored} of ${n(f.shown, "shown vertex", "shown vertices")} mirror there.`)
    else if (f.shown > 0 && f.pairs > 0) lines.push(`Skin not mirrored (${f.mirrored} of ${n(f.shown, "shown vertex", "shown vertices")}, 99% needed): made symmetric about the joints' middle, x = ${mm(f.middle)} mm.`)
    else if (f.shown > 0) lines.push(`Not made symmetric: only ${f.mirrored} of ${n(f.shown, "shown vertex", "shown vertices")} mirror about the middle (99% needed).`)
    const r = f.restMove
    if (r && r.joint && r.worst * 1000 >= 0.05) {
        const why = r.why === "middle" ? "put on the middle" : r.why === "pair" ? "split with its twin" : "placed"
        lines.push(`Moved at rest to be symmetric: ${n(r.moved, "mapped joint", "mapped joints")}, up to ${mm(r.worst)} mm (${r.joint}, ${why}).`)
    }
    const dg = f.digits
    if (dg && dg.moved > 0) {
        lines.push(`Fingers fitted to their skin: ${n(dg.moved, "joint")} moved, up to ${mm(dg.worst)} mm (${dg.joint})${dg.tips > 0 ? `; ${n(dg.tips, "last joint")} to the tips` : ""}.`)
    }
    const rp = f.matchRest
    if (rp && rp.joints > 0) {
        lines.push(`Rest pose matched to the template's: ${n(rp.joints, "joint")} turned, up to ${rp.worstTurn.toFixed(1)} degrees (${rp.joint}); the skin moved with them${report.dropped.clips > 0 ? `, ${n(report.dropped.clips, "clip")} dropped` : ""}${rp.stayed > 0 ? `, ${n(rp.stayed, "unweighted vertex", "unweighted vertices")} left where ${rp.stayed === 1 ? "it was" : "they were"}` : ""}.`)
    }
    if (report.twist.joints > 0) {
        const t = report.twist
        lines.push(`Twist joints: ${t.fed} fed from the body's twist bones, ${t.placed} placed on their limbs.`)
    }
    if (report.face.joints > 0) {
        const f = report.face
        lines.push(`Face joints: ${f.fed} fed from the body, ${f.placed} placed with no weight.`)
    }
    if (report.kept.joints > 0) {
        const under = Object.entries(report.kept.under).sort((a, b) => b[1] - a[1]).map(([name, k]) => `${k} under ${name}`)
        lines.push(`Kept as extra joints: ${report.kept.joints} (${under.slice(0, 3).join(", ")}${under.length > 3 ? ` and ${under.length - 3} more` : ""})${report.kept.forMotion > 0 ? `; ${report.kept.forMotion} of them ${report.kept.forMotion === 1 ? "moves" : "move"} on their own in the clips` : ""}.`)
    }
    if (report.placedOnBody.length > 0) {
        const p = report.placedOnBody
        lines.push(`Placed on the body: ${p.slice(0, 4).join(", ")}${p.length > 4 ? ` and ${p.length - 4} more` : ""} (${p.length === 1 ? "an attachment point" : "attachment points"} far from ${p.length === 1 ? "its" : "their"} parent at rest).`)
    }
    if (w.folded > 0) lines.push(`Folded into their parent joint: ${n(w.folded, "bone")} (${groups(w.foldedInto)}).`)
    if (w.helpers > 0) lines.push(`Dropped: ${n(w.helpers, "helper bone")} with no weight or motion.`)
    if (report.missing.length > 0) lines.push(`Not in this body: ${report.missing.slice(0, 4).join(", ")}${report.missing.length > 4 ? ` and ${report.missing.length - 4} more` : ""}.`)
    const c = report.clips
    if (c.carried > 0) {
        lines.push(`${n(c.carried, "clip")} carried${c.composed > 0 ? `; motion of ${n(c.composed, "unmatched joint")} composed into the joints below` : ""}${c.twistTracks > 0 ? `; ${n(c.twistTracks, "twist track")} carried onto the twist joints` : ""}.`)
    }
    // Faults first, where they are seen.
    const faults: string[] = []
    if (c.lostTranslations > 0) faults.push(`Fault: ${n(c.lostTranslations, "joint")} moved in the clips and reached no new joint; that motion is lost (${c.lostFrom.slice(0, 3).join(", ")}).`)
    else if (c.lost > 0) faults.push(`Fault: turns on ${n(c.lost, "joint")} reached no new joint and are lost (${c.lostFrom.slice(0, 3).join(", ")}).`)
    if (w.emptyFed.length > 0) faults.push(`Fault: ${n(w.emptyFed.length, "joint")} fed from the body took no weight, so turning ${w.emptyFed.length === 1 ? "it" : "them"} moves nothing (${w.emptyFed.slice(0, 3).join(", ")}${w.emptyFed.length > 3 ? ` and ${w.emptyFed.length - 3} more` : ""}).`)
    if (c.drift.worst > CLIP_DRIFT) faults.push(`Fault: clips drift up to ${(c.drift.worst * 1000).toFixed(1)} mm (${c.drift.joint} in ${c.drift.clip}, frame ${c.drift.frame}).`)
    const s = c.skinDrift
    const pairFed = report.fit.centreFromPair ?? []
    if (pairFed.length > 0) {
        const first = pairFed[0]
        const more = report.fit.centreFromPairs - 1
        faults.push(`Fault: ${first.joint} is a centre joint fed from ${first.bone}, one of a pair with ${first.twin}, so it was put on the middle away from it${more > 0 ? ` (and ${more} more)` : ""}. Map it { "between": ["${first.bone}", "${first.twin}"] }.`)
    }
    if (s.worst > SKIN_DRIFT) faults.push(`Fault: the skin moves up to ${(s.worst * 1000).toFixed(1)} mm from where the clips had it (a vertex on ${s.joint}, ${s.part}, in ${s.clip}, frame ${s.frame}).`)
    else if (s.frames > 0) lines.push(`Animation kept: no shown vertex moves over ${SKIN_DRIFT * 1000} mm in ${n(s.frames, "frame")}.`)
    return [...faults, ...lines]
}

/** The template whose stock poses fit this body: the one its skeleton
 *  carries (made from a template file), else the first shipped one whose
 *  posed joints the skeleton has every one of. */
export function templateForBody(meshId: string): SkeletonTemplate | undefined {
    const carried = embeddedTemplate(meshId)
    if (carried && carried.poses.length > 0) return carried
    const names = new Set((magerie.mesh?.info(meshId)?.skeleton ?? []).map(j => j.name))
    if (names.size === 0) return undefined
    return listSkeletonTemplates().find(t => t.poses.length > 0 && t.poses.every(p => Object.keys(p.turns).every(j => names.has(j))))
}

function templateOf(id: string): SkeletonTemplate | undefined {
    return listSkeletonTemplates().find((t) => t.id === id)
}

/** The mesh's own skeleton swapped for the map's template (or `template`),
 *  fitted to the body through the map, its weights moved across: one undo
 *  step. A template from a file goes into the skeleton with it. */
export function conformToTemplate(meshId: string, map: SkeletonMap, options?: { template?: SkeletonTemplate; symmetric?: boolean; matchRest?: boolean; dropClips?: boolean; fitDigits?: boolean }): ConformResult {
    if (!magerie.mesh) return { ok: false, error: "no mesh engine" }
    const template = options?.template ?? templateOf(map.template)
    if (!template) return { ok: false, error: `no skeleton template ${map.template}` }
    const outcome = magerie.mesh.apply(meshId, conformOp(map, template, options))
    if (!outcome?.conform) return { ok: false, error: magerie.mesh.lastError() || "conformSkeleton failed" }
    return { ok: true, joints: outcome.joints ?? [], report: outcome.conform }
}

/** The conformSkeleton op that puts a body on `template` through `map`:
 *  the template goes into the skeleton's settings with it. */
export function conformOp(map: Pick<SkeletonMap, "joints" | "prefix" | "keep">, template: SkeletonTemplate, options?: { symmetric?: boolean; matchRest?: boolean; dropClips?: boolean; fitDigits?: boolean }): MeshOp {
    return {
        op: "conformSkeleton",
        template: { name: template.name, joints: template.joints, orient: template.orient, rotateOrder: template.rotateOrder },
        map: { prefix: map.prefix, joints: map.joints, ...(map.keep ? { keep: map.keep } : {}) },
        symmetric: options?.symmetric ?? true,
        ...(options?.matchRest ? { matchRest: true, ...(options.dropClips ? { dropClips: true } : {}) } : {}),
        ...(options?.fitDigits === false ? { fitDigits: false } : {}),
        settings: settingsWithTemplate(undefined, template),
    }
}

/** The rigged body through the template's stock poses, its weight faults by
 *  number; null when it has no rig or weights (lastError says). */
export function checkPoses(meshId: string, template: SkeletonTemplate, options?: MeshPoseOptions): MeshPoseCheck | null {
    return magerie.mesh?.poseCheck(meshId, template.poses, options) ?? null
}
