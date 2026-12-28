// The 3D editor's ops as Action Bar commands (docs/design/action-bar-2.md
// section 2): the viewport reports each op it runs (mesh::CommandRecord), this
// names it for a slot, and a replay runs it again through runOp, on the
// selection then, as one step.

import type { ReplayableCommand, CommandNeeds } from "../action-bar"
import type { MeshCommandRecord, MeshModelingOpName } from "../magerie-mesh"

interface OpWords {
    title: string
    needs: CommandNeeds
    /** The amount is metres ("m") or a share along an edge ("%"). */
    unit?: "m" | "%"
}

const OPS: Partial<Record<MeshModelingOpName, OpWords>> = {
    extrude: { title: "Extrude", needs: "faces", unit: "m" },
    inset: { title: "Inset", needs: "faces", unit: "m" },
    bevel: { title: "Bevel", needs: "edges", unit: "m" },
    shrinkFatten: { title: "Shrink/Fatten", needs: "elements", unit: "m" },
    loopCut: { title: "Loop Cut", needs: "edges", unit: "%" },
    merge: { title: "Merge", needs: "verts" },
    bridge: { title: "Bridge", needs: "elements" },
    dissolve: { title: "Dissolve", needs: "elements" },
    delete: { title: "Delete", needs: "elements" },
    mirror: { title: "Mirror", needs: "none" },
    fill: { title: "Fill", needs: "none" },
    flip: { title: "Flip", needs: "faces" },
    duplicate: { title: "Duplicate", needs: "faces" },
    subdivide: { title: "Subdivide", needs: "faces" },
    connect: { title: "Connect", needs: "elements" },
    shadeSmooth: { title: "Shade Smooth", needs: "none" },
    shadeFlat: { title: "Shade Flat", needs: "none" },
    markHard: { title: "Mark Hard", needs: "edges" },
    markSoft: { title: "Mark Soft", needs: "edges" },
    markSeam: { title: "Mark Seam", needs: "edges" },
    clearSeam: { title: "Clear Seam", needs: "edges" },
    splitAtLoops: { title: "Split at Selected Loops", needs: "edges" },
    unwrap: { title: "Unwrap", needs: "none" },
    pack: { title: "Pack", needs: "none" },
    uvFlip: { title: "Flip UVs", needs: "faces" },
    unstack: { title: "Unstack", needs: "faces" },
    trisToQuads: { title: "Tris to Quads", needs: "none" },
    triangulate: { title: "Triangulate", needs: "none" },
    symmetrize: { title: "Symmetrize", needs: "none" },
    snapSymmetry: { title: "Snap Symmetry", needs: "none" },
    smooth: { title: "Smooth", needs: "elements" },
    relax: { title: "Relax", needs: "elements" },
}

const NEEDS_WORDS: Partial<Record<CommandNeeds, string>> = {
    faces: "faces", edges: "edges", verts: "vertices", elements: "something",
}

function formatAmount(amount: number, unit: "m" | "%"): string {
    if (unit === "%") return `${Math.round(amount * 100)}%`
    const rounded = Math.round(amount * 1000) / 1000
    return `${rounded} m`
}

/** The record as a slot's command; null for an op with no words (none yet). */
export function meshCommand(record: MeshCommandRecord): ReplayableCommand | null {
    const words = OPS[record.name]
    if (!words) return null
    let detail: string | undefined
    const amount = record.params.amount
    if (words.unit && typeof amount === "number") detail = formatAmount(amount, words.unit)
    else if (record.name === "merge") detail = record.at === "distance" ? "by distance" : "at centre"
    else if (record.name === "duplicate" && record.at === "part") detail = "as a part"
    else if (record.name === "symmetrize" && (record.at === "+" || record.at === "-")) detail = `${record.at} side`
    return {
        view: "mesh",
        name: `mesh.${record.name}`,
        label: detail ? `${words.title} ${detail}` : words.title,
        title: words.title,
        detail,
        params: { op: record.name, at: record.at, params: record.params },
        needs: words.needs,
    }
}

/** Runs a mesh command on `view`'s selection: true when it ran. On false,
 *  `refusal` says why in a line when the viewport gave no notice of its own. */
export function replayMeshCommand(
    view: { runOp(name: MeshModelingOpName, at?: "centre" | "distance" | "+" | "-" | "part", params?: Record<string, unknown>): boolean },
    command: ReplayableCommand,
): { ok: boolean; refusal: string } {
    const p = command.params as { op?: MeshModelingOpName; at?: string; params?: Record<string, unknown> }
    if (!p.op) return { ok: false, refusal: `${command.title} can't run here.` }
    const at = p.at === "centre" || p.at === "distance" || p.at === "+" || p.at === "-" || p.at === "part" ? p.at : undefined
    const params = p.params && Object.keys(p.params).length > 0 ? p.params : undefined
    const ok = view.runOp(p.op, at, params)
    const what = NEEDS_WORDS[command.needs]
    return { ok, refusal: what ? `${command.title} needs selected ${what}.` : `${command.title} can't run on this mesh.` }
}
