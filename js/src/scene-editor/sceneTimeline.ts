// The Scene editor's timeline adapter (docs/design/shared-timeline.md,
// phase 3): the scene's objects as groups, each one's clip blocks and its
// keyed fields as rows, the keys as the band's arrays, the events as flags;
// and the timeline's words applied to the scene, a key edit one step in the
// document's journal (kind "scene-edit", the node's scope).
//
// Key and block times are seconds natively; the timeline counts frames at
// the scene's fps.

import type { ActionLog } from "../actions"
import type { SceneKey, SceneKeyEase, SceneObjectRow, SceneOp } from "../magerie"
import { liveSceneForNode, noteSceneChanged } from "../scene"
import type { TimelineFlag, TimelineKeyRef, TimelineRow, TimelineRowKeys } from "../timeline"

type SceneField = SceneKey["field"]
const FIELDS: SceneField[] = ["position", "turn", "size", "shown"]
const FIELD_LABEL: Record<SceneField, string> = { position: "Position", turn: "Turn", size: "Size", shown: "Shown" }
const EASE: SceneKeyEase[] = ["linear", "smooth", "hold"]
const SELECTED = 1

export interface SceneTimelineModel {
    fps: number
    /** Frames: the last key, block end or event, rounded up. */
    length: number
    /** Seconds: the exact end the transport samples, at least a second. */
    endTime: number
    rows: TimelineRow[]
    keys: Record<string, TimelineRowKeys>
    /** Each track row's keys as the scene holds them, in the arrays' order. */
    sceneKeys: Record<string, SceneKey[]>
    events: TimelineFlag[]
    /** True when the scene has anything in time: keys, blocks or events. */
    timed: boolean
}

/** The scene's fps (30 unless an op set it). */
export function sceneFps(sceneId: string): number {
    return magerie.scene!.apply(sceneId, { op: "time" })?.fps ?? 30
}

const trackId = (object: number, field: SceneField) => `${object}:${field}`

/** The timeline's model of the scene. A group is folded unless its id
 *  is in `open`. `selected` holds
 *  "row@frame" of the selected keys. An object has rows when it has keys or
 *  clip blocks, or is in `picked` (the editor's selection): a scene of a
 *  hundred props lists the few in time and the one in hand. */
export function sceneTimelineModel(sceneId: string, objects: readonly SceneObjectRow[], open: ReadonlySet<string>, selected: ReadonlySet<string>, frame: number, picked: ReadonlySet<number> = new Set()): SceneTimelineModel {
    const fps = sceneFps(sceneId)
    const allKeys = magerie.scene!.keys(sceneId) ?? []
    const blocks = magerie.scene!.clipBlocks(sceneId) ?? []
    const sceneEvents = magerie.scene!.events(sceneId) ?? []
    const events = sceneEvents.map(e => ({ name: e.name, frame: Math.round(e.time * fps * 1000) / 1000 }))
    let lastSeconds = 1
    for (const k of allKeys) lastSeconds = Math.max(lastSeconds, k.time)
    for (const b of blocks) lastSeconds = Math.max(lastSeconds, b.start + b.length)
    for (const e of sceneEvents) lastSeconds = Math.max(lastSeconds, e.time)
    // A fired effect's Fire block: from its fire time, once through (a held
    // effect's has no length of its own: a second shows where it starts).
    const fireEnd = (o: SceneObjectRow) => o.fire! + (o.plays ?? 1)
    const fired = objects.filter(o => o.kind === "effect" && o.fire !== undefined)
    for (const o of fired) lastSeconds = Math.max(lastSeconds, fireEnd(o))

    const byTrack = new Map<string, SceneKey[]>()
    for (const k of allKeys) {
        const id = trackId(k.object, k.field)
        if (!byTrack.has(id)) byTrack.set(id, [])
        byTrack.get(id)!.push(k)
    }
    const rows: TimelineRow[] = []
    const keys: Record<string, TimelineRowKeys> = {}
    const sceneKeys: Record<string, SceneKey[]> = {}
    const toFrame = (seconds: number) => Math.round(seconds * fps * 1000) / 1000
    for (const o of objects) {
        // Mesh and effect objects move in time; folders and instance sets do not.
        if (o.kind !== "mesh" && o.kind !== "effect") continue
        const own = blocks.filter(b => b.object === o.id)
        if (!picked.has(o.id) && own.length === 0 && o.fire === undefined && !FIELDS.some(f => byTrack.has(trackId(o.id, f)))) continue
        const group = String(o.id)
        rows.push({ id: group, label: o.name || `Object ${o.id}`, depth: 0, kind: "group", folded: !open.has(group) })
        if (own.length > 0) {
            rows.push({ id: `${o.id}:clips`, label: "Clips", depth: 1, kind: "blocks",
                blocks: own.map(b => ({ from: toFrame(b.start), to: toFrame(b.start + b.length), label: b.clip, kind: "clip" as const })) })
        }
        if (o.kind === "effect" && o.fire !== undefined) {
            rows.push({ id: `${o.id}:fire`, label: "Fire", depth: 1, kind: "blocks",
                blocks: [{ from: toFrame(o.fire), to: toFrame(fireEnd(o)), label: "Fire", kind: "effect" as const }] })
        }
        for (const field of FIELDS) {
            const id = trackId(o.id, field)
            const list = (byTrack.get(id) ?? []).slice().sort((a, b) => a.time - b.time)
            sceneKeys[id] = list
            const frames = Float32Array.from(list, k => toFrame(k.time))
            keys[id] = {
                frames,
                eases: Uint8Array.from(list, k => Math.max(0, EASE.indexOf(k.ease ?? "linear"))),
                flags: Uint8Array.from(frames, f => (selected.has(`${id}@${f}`) ? SELECTED : 0)),
            }
            const here = list.some(k => Math.abs(toFrame(k.time) - frame) < 1e-3)
            rows.push({ id, label: FIELD_LABEL[field], depth: 1, kind: "track", keyMark: here ? "on" : "off" })
        }
    }
    // Floating-point arithmetic can put a whole frame just over its integer.
    const lastFrame = lastSeconds * fps
    const length = Math.max(1, Math.ceil(lastFrame - Number.EPSILON * lastFrame))
    return { fps, length, endTime: lastSeconds, rows, keys, sceneKeys, events, timed: allKeys.length + blocks.length + events.length + fired.length > 0 }
}

/** The new selection after a select action ("row@frame" strings). */
export function selectKeys(model: SceneTimelineModel, selected: ReadonlySet<string>, keys: readonly TimelineKeyRef[], mode: "set" | "add" | "toggle"): Set<string> {
    const next = new Set(mode === "set" ? [] : selected)
    for (const ref of keys) {
        const f = model.keys[ref.row]?.frames[ref.index]
        if (f === undefined) continue
        const k = `${ref.row}@${f}`
        if (mode === "toggle" && next.has(k)) next.delete(k)
        else next.add(k)
    }
    return next
}

let nextStepId = 1

/** Keys moved to new frames as one undo step; returns the moved keys' new
 *  "row@frame" names (the selection follows them), or null when nothing moved. */
export function moveKeys(log: ActionLog | null, nodeId: string, model: SceneTimelineModel, refs: readonly TimelineKeyRef[], to: (frame: number) => number, label: string): Set<string> | null {
    const sceneId = liveSceneForNode(nodeId)
    if (sceneId === undefined) return null
    const moves: Array<{ from: SceneKey; to: SceneKey; row: string }> = []
    for (const ref of refs) {
        const key = model.sceneKeys[ref.row]?.[ref.index]
        const frame = model.keys[ref.row]?.frames[ref.index]
        if (!key || frame === undefined) continue
        const target = Math.max(0, to(frame))
        if (Math.abs(target - frame) < 1e-6) continue
        moves.push({ from: key, to: { ...key, time: target / model.fps } as SceneKey, row: ref.row })
    }
    if (moves.length === 0) return null
    // Every key leaves first, then lands, so keys passing each other in one move cannot collide.
    const write = (from: (m: typeof moves[number]) => SceneKey, onto: (m: typeof moves[number]) => SceneKey) => {
        for (const m of moves) magerie.scene!.removeKey(sceneId, m.from.object, m.from.field, from(m).time)
        for (const m of moves) magerie.scene!.setKey(sceneId, onto(m))
        noteSceneChanged(nodeId)
    }
    write(m => m.from, m => m.to)
    log?.append({
        id: `scene-keys-${Date.now()}-${nextStepId++}`,
        scope: `node:${nodeId}`,
        kind: "scene-edit",
        label,
        timestamp: Date.now(),
        apply: () => write(m => m.from, m => m.to),
        revert: () => write(m => m.to, m => m.from),
    })
    return new Set(moves.map(m => `${m.row}@${Math.round(m.to.time * model.fps * 1000) / 1000}`))
}

/** The key mark's ops: a key of each field of `row` (a track, or a
 *  group's fields) at `frame` with its value there, for sceneOpStep. A
 *  field already keyed there is left out. */
export function keyMarkOps(model: SceneTimelineModel, row: string, frame: number): SceneOp[] {
    const tracks = row.includes(":") ? [row] : FIELDS.map(f => trackId(Number(row), f))
    const ops: SceneOp[] = []
    for (const id of tracks) {
        const [object, field] = id.split(":") as [string, SceneField]
        if (!FIELDS.includes(field)) continue
        if ((model.keys[id]?.frames ?? []).some(f => Math.abs(f - frame) < 1e-3)) continue
        ops.push({ op: "key", object: Number(object), field, at: frame })
    }
    return ops
}

/** Ops keying `fields` of each of `objects` at the scene's time now (the
 *  playhead) with its value there: the Action Bar's Key replayed on a
 *  selection. A field already keyed there, and a folder, are left out. */
export function keyNowOps(sceneId: string, objects: readonly number[], fields: readonly SceneField[]): SceneOp[] {
    const frame = playheadFrame(sceneId)
    if (frame === null) return []
    const fps = sceneFps(sceneId)
    const keys = magerie.scene!.keys(sceneId) ?? []
    const folders = new Set((magerie.scene!.objects(sceneId) ?? []).filter(r => r.kind === "folder").map(r => r.id))
    const ops: SceneOp[] = []
    for (const object of objects) {
        if (folders.has(object)) continue
        for (const field of fields) {
            if (keys.some(k => k.object === object && k.field === field && Math.abs(k.time * fps - frame) < 1e-3)) continue
            ops.push({ op: "key", object, field, at: frame })
        }
    }
    return ops
}

/** The scene's time now as a frame (the playhead), or null. */
export function playheadFrame(sceneId: string): number | null {
    const now = magerie.scene!.apply(sceneId, { op: "time" })
    return typeof now?.frame === "number" ? now.frame : null
}
