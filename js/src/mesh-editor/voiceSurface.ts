// Voice Notes inside the editors (docs/design/voice-notes.md 10.2i): while one
// is open, what the person points at is the editor's to name. A laser loop
// names the faces it holds as the view shows them, their parts and materials;
// in the UV Editor the same faces by their places in the layout; in the
// Skeleton editor the joints.

import type { MeshInfo, MeshViewElement } from "../magerie"
import type { MeshStrokeFaces } from "../magerie-mesh"
import { boxOf, useVoiceSurface } from "../editor3d"
import type { VoiceSurfacePick } from "../voice"
import type { MeshEditorController, MeshEditorSession } from "./types"

type Point = { x: number; y: number }

const PANES = [{ testID: "mesh-editor-viewport", place: "the 3D view" }, { testID: "mesh-editor-uv-view", place: "the UV Editor" }]
/** An open stroke no larger than this, points, marks one spot. */
const SHORT = 48
/** A joint this near a spot is the one meant, points. */
const JOINT_REACH = 24
/** Ids, parts and joints a line names; the rest are in `data`. */
const IDS = 12
const GROUPS = 3
const JOINTS = 6
const NAME = 32

const quoted = (name: string) => `"${name.length > NAME ? `${name.slice(0, NAME - 3)}...` : name}"`
const range = (a: number, b: number) => b - a < 0.005 ? a.toFixed(2) : `${a.toFixed(2)}-${b.toFixed(2)}`

/** The faces a stroke is on, by part, the part with the most of it first. */
function byPart(hit: MeshStrokeFaces, info: MeshInfo | null) {
    const groups = new Map<number, { part: number; name: string; slot: number; material: string; faces: number[]; cells: number }>()
    hit.faces.forEach((id, i) => {
        const part = hit.parts[i]
        let g = groups.get(part)
        if (!g) {
            const known = info?.parts?.find(p => p.part === part)
            const slot = known?.slot ?? 0
            groups.set(part, g = { part, name: known?.name ?? "", slot, material: info?.slots[slot]?.name ?? "", faces: [], cells: 0 })
        }
        g.faces.push(id)
        g.cells += hit.cells[i]
    })
    return [...groups.values()].sort((a, b) => b.cells - a.cells || b.faces.length - a.faces.length)
}

/** What a stroke is on, in a line, and whole for a script. `place`: where on
 *  the picture, 0 to 1 from its top left. */
function facesPick(hit: MeshStrokeFaces, info: MeshInfo | null, place: { x0: number; y0: number; x1: number; y1: number } | null): VoiceSurfacePick {
    const on = place ? `x ${range(place.x0, place.x1)}, y ${range(place.y0, place.y1)} of its picture` : ""
    const n = hit.faces.length
    if (n === 0) return { text: `No face under it.${on ? ` At ${on}.` : ""}`, data: { faces: [], ...(place ? { picture: place } : {}) } }
    const groups = byPart(hit, info)
    const materials = (info?.slots.length ?? 1) > 1 || (info?.slots[0]?.name ?? "Material") !== "Material"
    const named = (info?.parts?.length ?? 0) > 0
    const where = (g: typeof groups[number]) => [
        ...(named ? [`in part ${g.name ? quoted(g.name) : g.part}`] : []),
        ...(materials ? [`material ${quoted(g.material)}`] : []),
    ].join(", ")
    const ids = hit.faces.length <= IDS ? ` (${hit.faces.join(", ")})` : ""
    const count = n === 1 ? `Face ${hit.faces[0]}` : `${n} of ${info?.faces ?? n} faces${ids}`
    const more = groups.length - GROUPS
    const parts = groups.length === 1 ? (where(groups[0]) ? ` ${where(groups[0])}` : "")
        : `: ${groups.slice(0, GROUPS).map(g => `${g.faces.length} ${where(g)}`).join("; ")}${more > 0 ? `; ${more} more parts` : ""}`
    return {
        text: `${count}${parts}${on ? `, at ${on}` : ""}.`,
        data: {
            faces: hit.faces,
            parts: groups.map(g => ({ part: g.part, name: g.name, slot: g.slot, material: g.material, faces: g.faces.length })),
            ...(place ? { picture: place } : {}),
        },
    }
}

/** Inside the outline, however it winds. */
function within(outline: readonly Point[], p: Point): boolean {
    let is = false
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const a = outline[i], b = outline[j]
        if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) is = !is
    }
    return is
}

/** A stroke as the join sorts it, a short open one as the spot at its middle. */
function meant(kind: string, win: readonly Point[]): { loop: boolean; points: readonly Point[] } {
    const box = boxOf(win)
    if (kind === "point") return { loop: false, points: [win[0]] }
    if (kind !== "circle" && Math.max(box.width, box.height) <= SHORT) return { loop: false, points: [win[win.length >> 1]] }
    return { loop: kind === "circle", points: win }
}

function meshPick(view: MeshViewElement, meshId: string, kind: string, win: readonly Point[]): VoiceSurfacePick | null {
    const stroke = meant(kind, win)
    const ask = (points: readonly Point[], loop: boolean) => view.strokeFaces(points.flatMap(p => [p.x, p.y]), loop)
    let hit = ask(stroke.points, stroke.loop)
    if (!hit) return null
    if (stroke.loop && hit.faces.length === 0) {
        const box = boxOf(win)
        hit = ask([{ x: box.x + box.width / 2, y: box.y + box.height / 2 }], false) ?? hit
    }
    const info = magerie.mesh?.info(meshId) ?? null
    let place = null
    if (hit.uv) place = { x0: hit.uv[0], y0: 1 - hit.uv[3], x1: hit.uv[2], y1: 1 - hit.uv[1] }
    else if (stroke.points.length === 1) {
        const local = view.localPoint(stroke.points[0].x, stroke.points[0].y)
        const at = local ? view.surfaceAt(local.x, local.y) : null
        if (at?.mapped) place = { x0: at.u, y0: 1 - at.v, x1: at.u, y1: 1 - at.v }
    }
    const pick = facesPick(hit, info, place)
    // The view it was drawn on, so a script can look from there again.
    return hit.uv ? pick : { text: pick.text, data: { ...pick.data as object, camera: view.getCamera() } }
}

function jointsPick(view: MeshViewElement, skeletonId: string, kind: string, win: readonly Point[]): VoiceSurfacePick | null {
    const at = view.viewState()?.joints?.at
    const joints = magerie.mesh?.info(skeletonId)?.skeleton
    if (!at || !joints) return null
    const stroke = meant(kind, win)
    const drawn = stroke.points.map(p => view.localPoint(p.x, p.y)).filter((p): p is Point => p !== null)
    const reach = (p: Point) => Math.min(...drawn.map(q => Math.hypot(q.x - p.x, q.y - p.y)))
    const near = joints.filter(j => at[j.id] && (stroke.loop ? within(drawn, at[j.id]) : reach(at[j.id]) <= JOINT_REACH))
    const held = drawn.length === 1 ? near.sort((a, b) => reach(at[a.id]) - reach(at[b.id])).slice(0, 1) : near
    if (held.length === 0) return { text: "No joint under it.", data: { joints: [] } }
    const more = held.length - JOINTS
    return {
        text: `Joint${held.length > 1 ? "s" : ""} ${held.slice(0, JOINTS).map(j => quoted(j.name)).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
        data: { joints: held.map(j => ({ id: j.id, name: j.name })) },
    }
}

/** Tells Voice Notes the Mesh or Skeleton editor is open (useVoiceSurface).
 *  `joints`: name the joints of `meshId`, not faces. */
export function useMeshVoiceSurface({ editor, session, name, meshId, joints }: {
    editor: MeshEditorController
    session: MeshEditorSession
    name: string
    meshId: string
    joints?: boolean
}) {
    return useVoiceSurface({
        node: { id: session.nodeId, type: session.kind ?? "mesh", label: session.label },
        name,
        tool: editor.laser ? "laser" : editor.tool,
        panes: PANES,
        pick: (pane, kind, win) => {
            const view = magerie.findElementByTestId(pane) as unknown as MeshViewElement | undefined
            if (!view) return null
            return joints ? jointsPick(view, meshId, kind, win) : meshPick(view, meshId, kind, win)
        },
    })
}
