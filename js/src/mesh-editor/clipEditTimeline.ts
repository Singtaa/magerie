// The Skeleton editor's timeline over a clip it does not key (an imported
// one): the clip's edit (src/core/mesh/anim/ClipEdit.h) as the shared
// Timeline's rows, and the timeline's words turned into retime, clipLayer
// and layerKey ops. The clip's own keys are never touched (the original
// clips stay in use): a Time row of retime pins, then a row a layer (its
// name picks it, so a drag in the view keys it) folding over a row a joint
// it keys. Frames are the played clip's throughout. Like skeletonTimeline,
// it holds no keys: they live natively.

import type { MeshClipEditInfo, MeshOp } from "../magerie"
import type { TimelineKeyRef, TimelineRow, TimelineRowKeys } from "../timeline"
import { KEY_EASES } from "./skeletonTimeline"
import { plainControlName } from "./controlNames"

const SELECTED = 1
/** The Time row's id. */
export const TIME_ROW = "time"
const LAYER = "layer:"

/** What the model reads of a clip (magerie.mesh.info's clips). */
export interface EditableClip {
    name: string
    frames: number
    fps: number
    edit?: MeshClipEditInfo
}

export interface ClipEditTimelineModel {
    clip: EditableClip
    fps: number
    /** The last frame of the played clip: the ruler runs 0 to this. */
    length: number
    rows: TimelineRow[]
    keys: Record<string, TimelineRowKeys>
    /** A layer key row's layer and joint. */
    layerKeys: Record<string, { layer: string; joint: number }>
}

/** The id of a layer's row. */
export const layerRowId = (layer: string) => `${LAYER}${layer}`
/** The layer a row id names, or null for the Time row and joint rows. */
export function layerOfRow(row: string): string | null {
    const rest = row.startsWith(LAYER) ? row.slice(LAYER.length) : null
    return rest !== null && !rest.includes(":") ? rest : null
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3

/** The timeline's model of `clip`'s edit. A layer row is folded unless its
 *  id is in `open`; `picked` is the picked layer's name; `selected` holds
 *  "row@frame" of the selected keys. `accessory` gives a layer row its own
 *  controls (the dock's weight and mute). */
export function clipEditTimelineModel(clip: EditableClip, open: ReadonlySet<string>, selected: ReadonlySet<string>, picked: string | null, frame: number,
                                      accessory?: (layer: NonNullable<EditableClip["edit"]>["layers"][number]) => TimelineRow["accessory"]): ClipEditTimelineModel {
    const rows: TimelineRow[] = []
    const keys: Record<string, TimelineRowKeys> = {}
    const layerKeys: Record<string, { layer: string; joint: number }> = {}
    // Flags from the stored frames, the values a select hands back.
    const flags = (row: string, frames: Float32Array) => Uint8Array.from(frames, f => (selected.has(`${row}@${f}`) ? SELECTED : 0))
    const pinFrames = Float32Array.from(clip.edit?.pins ?? [], p => Math.round(p.to * clip.fps * 1000) / 1000)
    keys[TIME_ROW] = { frames: pinFrames, eases: new Uint8Array(pinFrames.length).fill(1), flags: flags(TIME_ROW, pinFrames) }
    rows.push({ id: TIME_ROW, label: "Time", depth: 0, kind: "track", keyMark: pinFrames.some(f => near(f, frame)) ? "on" : "off" })
    for (const layer of clip.edit?.layers ?? []) {
        const id = layerRowId(layer.name)
        rows.push({ id, label: layer.name, depth: 0, kind: "group", folded: !open.has(id), pickable: true, picked: layer.name === picked, accessory: accessory?.(layer) })
        for (const j of layer.joints) {
            const row = `${id}:${j.joint}`
            const frames = Float32Array.from(j.frames, f => Math.round(f * 1000) / 1000)
            keys[row] = { frames, eases: Uint8Array.from(j.eases, e => Math.max(0, KEY_EASES.indexOf(e as never))), flags: flags(row, frames) }
            layerKeys[row] = { layer: layer.name, joint: j.joint }
            rows.push({ id: row, label: plainControlName(j.name), depth: 1, kind: "track" })
        }
    }
    return { clip, fps: clip.fps, length: Math.max(1, clip.frames - 1), rows, keys, layerKeys }
}

/** The key mark's op: on the Time row, a pin at `frame` (nothing moves until it does). */
export function keyRowOp(model: ClipEditTimelineModel, row: string, frame: number): MeshOp | null {
    if (row !== TIME_ROW || !(frame > 0) || model.keys[TIME_ROW]!.frames.some(f => near(f, frame))) return null
    return { op: "retime", clip: model.clip.name, add: frame / model.fps }
}

/** The ops that move `refs` (each key to `to(frame)`, whole frames): the
 *  pins as one retime op, each layer's keys as one layerKey move; and the
 *  moved keys' new "row@frame" names. Empty when nothing moves. */
export function moveKeysOps(model: ClipEditTimelineModel, refs: readonly TimelineKeyRef[], to: (frame: number) => number): { ops: MeshOp[]; selected: Set<string> } {
    const selected = new Set<string>()
    const pins = (model.clip.edit?.pins ?? []).map(p => ({ ...p }))
    let pinsMoved = false
    const moves = new Map<string, Array<{ joint: number; from: number; to: number }>>()
    for (const ref of refs) {
        const from = model.keys[ref.row]?.frames[ref.index]
        if (from === undefined) continue
        const at = Math.max(ref.row === TIME_ROW ? 1 : 0, Math.round(to(from)))
        selected.add(`${ref.row}@${at}`)
        if (near(at, from)) continue
        if (ref.row === TIME_ROW) {
            const pin = pins[ref.index]
            if (pin) {
                pin.to = at / model.fps
                pinsMoved = true
            }
            continue
        }
        const key = model.layerKeys[ref.row]
        if (!key) continue
        if (!moves.has(key.layer)) moves.set(key.layer, [])
        moves.get(key.layer)!.push({ joint: key.joint, from, to: at })
    }
    const ops: MeshOp[] = []
    if (pinsMoved) ops.push({ op: "retime", clip: model.clip.name, pins: [...pins].sort((a, b) => a.to - b.to) })
    for (const [layer, move] of moves) ops.push({ op: "layerKey", clip: model.clip.name, layer, move })
    return { ops, selected }
}

/** The ops that delete the selected keys ("row@frame" names): the pins
 *  left as one retime op, each layer's keys as one layerKey remove. */
export function deleteKeysOps(model: ClipEditTimelineModel, selected: ReadonlySet<string>): MeshOp[] {
    const gone = new Set<number>()
    const removes = new Map<string, Array<{ joint: number; at: number }>>()
    for (const k of selected) {
        const cut = k.lastIndexOf("@")
        const row = k.slice(0, cut), at = Number(k.slice(cut + 1))
        if (row === TIME_ROW) {
            const i = Array.from(model.keys[TIME_ROW]!.frames).findIndex(f => near(f, at))
            if (i >= 0) gone.add(i)
            continue
        }
        const key = model.layerKeys[row]
        if (!key) continue
        if (!removes.has(key.layer)) removes.set(key.layer, [])
        removes.get(key.layer)!.push({ joint: key.joint, at })
    }
    const ops: MeshOp[] = []
    if (gone.size > 0) ops.push({ op: "retime", clip: model.clip.name, pins: (model.clip.edit?.pins ?? []).filter((_, i) => !gone.has(i)) })
    for (const [layer, remove] of removes) ops.push({ op: "layerKey", clip: model.clip.name, layer, remove })
    return ops
}

/** A new layer's name: "Layer 1", "Layer 2", .. the first the clip has not. */
export function newLayerName(clip: EditableClip): string {
    const taken = new Set((clip.edit?.layers ?? []).map(l => l.name))
    for (let n = 1; ; n++) if (!taken.has(`Layer ${n}`)) return `Layer ${n}`
}
