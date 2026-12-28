// The Skeleton editor's timeline adapter (docs/design/3d-animation.md
// section 2; the shared timeline's Scene adapter, scene-editor/sceneTimeline.ts,
// is its model): the open keyed clip's keys (magerie.mesh.keyedClips) as the
// shared Timeline's rows, a row a limb ("Left Arm", "Body") folding over a
// row a joint or control, and the timeline's words turned into key ops on
// the skeleton. The keys live natively (src/core/mesh/anim/Keys.h); this
// holds none.

import type { MeshControlGroup, MeshControlInfo, MeshKeyEase, MeshKeyedClip, MeshOp } from "../magerie"
import type { TimelineKeyRef, TimelineRow, TimelineRowKeys } from "../timeline"
import { compareLimbs, limbId, limbLabel, limbOf } from "../mesh"
import type { Limb, LimbSide, LimbTarget } from "../mesh"
import { plainControlName } from "./controlNames"

const SELECTED = 1
type Side = LimbSide

/** A key op's target: a joint by id or a control by name. */
export type KeyTarget = LimbTarget

export interface SkeletonTimelineModel {
    clip: MeshKeyedClip
    fps: number
    /** The last frame: the ruler runs 0 to this. */
    length: number
    rows: TimelineRow[]
    keys: Record<string, TimelineRowKeys>
    /** Each row's joints and controls (a limb row: every one under it). */
    targets: Record<string, KeyTarget[]>
}

/** The timeline's model of `clip`. A limb row is folded unless its id is
 *  in `open`; limbs whose controls Animate hides are left out. `selected`
 *  holds "row@frame" of the selected keys. */
export function skeletonTimelineModel(clip: MeshKeyedClip, controls: readonly MeshControlInfo[], jointSides: ReadonlyMap<number, Side>, hidden: readonly MeshControlGroup[],
                                      open: ReadonlySet<string>, selected: ReadonlySet<string>, frame: number): SkeletonTimelineModel {
    type Channel = { id: string; label: string; target: KeyTarget; frames: number[]; eases: number[] }
    const limbs = new Map<string, Limb & { channels: Channel[] }>()
    const add = (channel: Channel, side: Side) => {
        const limb = limbOf(controls, channel.target, side)
        if (hidden.includes(limb.group)) return
        const id = limbId(limb)
        if (!limbs.has(id)) limbs.set(id, { ...limb, channels: [] })
        limbs.get(id)!.channels.push(channel)
    }
    for (const c of clip.controls) add({ id: `c:${c.control}`, label: plainControlName(c.control), target: { control: c.control }, frames: c.frames, eases: c.eases }, "centre")
    for (const j of clip.joints) add({ id: `j:${j.joint}`, label: plainControlName(j.name), target: { joint: j.joint }, frames: j.frames, eases: j.eases }, jointSides.get(j.joint) ?? "centre")

    const rows: TimelineRow[] = []
    const keys: Record<string, TimelineRowKeys> = {}
    const targets: Record<string, KeyTarget[]> = {}
    const ordered = [...limbs.entries()].sort(([, a], [, b]) => compareLimbs(a, b))
    for (const [id, limb] of ordered) {
        const here = limb.channels.some(ch => ch.frames.some(f => Math.abs(f - frame) < 1e-3))
        rows.push({ id, label: limbLabel(limb), depth: 0, kind: "group", folded: !open.has(id), keyMark: here ? "on" : "off" })
        targets[id] = limb.channels.map(ch => ch.target)
        for (const ch of limb.channels) {
            const frames = Float32Array.from(ch.frames)
            keys[ch.id] = { frames, eases: Uint8Array.from(ch.eases), flags: Uint8Array.from(ch.frames, f => (selected.has(`${ch.id}@${f}`) ? SELECTED : 0)) }
            targets[ch.id] = [ch.target]
            rows.push({ id: ch.id, label: ch.label, depth: 1, kind: "track", keyMark: ch.frames.some(f => Math.abs(f - frame) < 1e-3) ? "on" : "off" })
        }
    }
    return { clip, fps: clip.fps, length: Math.max(1, clip.frames - 1), rows, keys, targets }
}

/** The new selection after a select action ("row@frame" strings). */
export function selectKeys(model: { keys: Record<string, TimelineRowKeys> }, selected: ReadonlySet<string>, refs: readonly TimelineKeyRef[], mode: "set" | "add" | "toggle"): Set<string> {
    const next = new Set(mode === "set" ? [] : selected)
    for (const ref of refs) {
        const f = model.keys[ref.row]?.frames[ref.index]
        if (f === undefined) continue
        const k = `${ref.row}@${f}`
        if (mode === "toggle" && next.has(k)) next.delete(k)
        else next.add(k)
    }
    return next
}

/** The key op that retimes `refs` (each key to `to(frame)`, whole frames
 *  inside the clip), and the moved keys' new "row@frame" names; null when
 *  nothing moves. */
export function moveKeysOp(model: SkeletonTimelineModel, refs: readonly TimelineKeyRef[], to: (frame: number) => number): { op: MeshOp; selected: Set<string> } | null {
    const move: Array<KeyTarget & { from: number; to: number }> = []
    const selected = new Set<string>()
    for (const ref of refs) {
        const from = model.keys[ref.row]?.frames[ref.index]
        const target = model.targets[ref.row]?.[0]
        if (from === undefined || !target) continue
        const at = Math.min(model.length, Math.max(0, Math.round(to(from))))
        selected.add(`${ref.row}@${at}`)
        if (at !== from) move.push({ ...target, from, to: at })
    }
    if (move.length === 0) return null
    return { op: { op: "key", clip: model.clip.name, move }, selected }
}

/** The key mark's op: a key at `frame` on each of the row's joints and
 *  controls (a limb row: all of them) with its value there. */
export function keyRowOp(model: SkeletonTimelineModel, row: string, frame: number): MeshOp | null {
    const set = model.targets[row] ?? []
    return set.length > 0 ? { op: "key", clip: model.clip.name, at: frame, set } : null
}

/** The key op that deletes the selected keys ("row@frame" names), each at
 *  its own frame; null when none is selected. */
export function deleteKeysOp(model: SkeletonTimelineModel, selected: ReadonlySet<string>): MeshOp | null {
    const remove: Array<KeyTarget & { at: number }> = []
    for (const k of selected) {
        const at = k.lastIndexOf("@")
        const target = model.targets[k.slice(0, at)]?.[0]
        if (target) remove.push({ ...target, at: Number(k.slice(at + 1)) })
    }
    return remove.length > 0 ? { op: "key", clip: model.clip.name, remove } : null
}

/** The eases in the band's order (0 linear, 1 smooth, 2 hold). */
export const KEY_EASES: readonly MeshKeyEase[] = ["linear", "smooth", "hold"]

/** The ease all of `refs` have, or null when they differ (or none resolve). */
export function keysEase(model: SkeletonTimelineModel, refs: readonly TimelineKeyRef[]): MeshKeyEase | null {
    let ease: MeshKeyEase | null = null
    for (const ref of refs) {
        const e = KEY_EASES[model.keys[ref.row]?.eases[ref.index] ?? -1]
        if (!e) continue
        if (ease && e !== ease) return null
        ease = e
    }
    return ease
}

/** The key op that gives `refs` the ease, each key at its own frame; null
 *  when none resolve. */
export function easeKeysOp(model: SkeletonTimelineModel, refs: readonly TimelineKeyRef[], ease: MeshKeyEase): MeshOp | null {
    const keys: Array<KeyTarget & { at: number }> = []
    for (const ref of refs) {
        const at = model.keys[ref.row]?.frames[ref.index]
        const target = model.targets[ref.row]?.[0]
        if (at !== undefined && target) keys.push({ ...target, at })
    }
    return keys.length > 0 ? { op: "key", clip: model.clip.name, ease, keys } : null
}
