// Snap targets of a Frame: its members' Frame-space boxes as drawn
// (frame-hierarchy, #993), minus locked ones.

import type { GraphNode, VectorGroup } from "../../graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../../graph-model"
import type { FrameStateOverride } from "../../node-types"
import { frameElementsFrameBounds, elementToFrameMatrix, frameToWorldMatrix, type FrameScene } from "../../frame-hierarchy"
import type { Box, IdBox, IdPoint } from "../../frame-snap"
import { posedAnchors } from "../../vector"
import { affineApply, affineInvert, affineMultiply, pathRestAffine } from "../../pipeline-core"
import { groupOwnBox, groupOwnToFrame, groupPivotPoints } from "./frameGroupFields"

export type FrameSnapScene = Omit<FrameScene, "overrides"> & {
    /** What the Frame shows now: frameStateData's overrides. */
    overrides?: Readonly<Record<string, FrameStateOverride>>
}

/** The Frame's own rect in Frame space. */
export function frameRectBox(frame: GraphNode): Box {
    return { minX: 0, minY: 0, maxX: frame.width ?? NODE_WIDTH, maxY: frame.height ?? NODE_HEIGHT }
}

function lockedIn(groups: readonly VectorGroup[], parentId: string | undefined): boolean {
    for (let id = parentId, n = 0; id && n < 64; n++) {
        const g = groups.find(x => x.id === id)
        if (!g) return false
        if (g.locked) return true
        id = g.parentId
    }
    return false
}

function hierarchyScene(scene: FrameSnapScene): FrameScene {
    const { overrides, ...rest } = scene
    return { ...rest, overrides: overrides ? new Map(Object.entries(overrides)) : undefined }
}

/** World (as drawn) to Frame space and back: the edit chrome drags a point
 *  where it is drawn, through its group chain (#993), and maps the result
 *  back to the stored path itself. */
export function frameWorldSpace(frame: FrameSnapScene["frame"]): { toFrame(x: number, y: number): { x: number; y: number }; fromFrame(x: number, y: number): { x: number; y: number } } {
    const toWorld = frameToWorldMatrix(frame)
    const fromWorld = affineInvert(toWorld)
    return { toFrame: (x, y) => affineApply(fromWorld, x, y), fromFrame: (x, y) => affineApply(toWorld, x, y) }
}

/** A group's nine pivot points (its own box's corners, edge middles and
 *  centre) as drawn now, Frame space: what its pivot dot snaps to besides
 *  the members. Turned with the group. */
export function groupPivotTargets(scene: FrameSnapScene, groupId: string): IdPoint[] {
    const hier = hierarchyScene(scene)
    const box = groupOwnBox(hier, groupId)
    const toFrame = box ? groupOwnToFrame(hier, groupId) : null
    if (!box || !toFrame) return []
    return groupPivotPoints(box).map(p => ({ id: `pivot:${groupId}:${p.key}`, ...affineApply(toFrame, p.x, p.y) }))
}

/** Every drawn, unlocked path's anchors in Frame space, as points an anchor
 *  drag snaps to; `skip` is the anchors that move with the drag (none for a
 *  handle drag, which snaps to its own anchor too). */
export function frameAnchorPoints(scene: FrameSnapScene, skip: { pathId: string; indices: readonly number[] }): IdPoint[] {
    const moving = new Set(skip.indices)
    const drawn = new Set(frameMemberBoxes(scene).map(b => b.id))
    drawn.add(skip.pathId)
    const hier = hierarchyScene(scene)
    const out: IdPoint[] = []
    for (const p of scene.paths) {
        if (p.frameId !== scene.frame.id || !drawn.has(p.id)) continue
        const m = affineMultiply(elementToFrameMatrix(hier, p.id), pathRestAffine(p))
        posedAnchors(p, scene.overrides?.[p.id]).anchors.forEach((a, i) => {
            if (p.id === skip.pathId && moving.has(i)) return
            const q = affineApply(m, a.x, a.y)
            out.push({ id: `anchor:${p.id}:${i}`, x: q.x, y: q.y })
        })
    }
    return out
}

/** Members' boxes (or just `ids`), Frame space, as drawn. Hidden, locked and
 *  unmeasured members are left out; a group only when `ids` names it. */
export function frameMemberBoxes(scene: FrameSnapScene, ids?: Iterable<string>): IdBox[] {
    const bounds = frameElementsFrameBounds(hierarchyScene(scene))
    const fid = scene.frame.id
    const want = ids ? new Set(ids) : null
    const out: IdBox[] = []
    const take = (id: string, parentId: string | undefined, locked?: boolean) => {
        if (want && !want.has(id)) return
        const box = bounds.get(id)
        if (box && !locked && !lockedIn(scene.groups, parentId)) out.push({ id, box })
    }
    for (const p of scene.paths) if (p.frameId === fid) take(p.id, p.parentId, p.locked)
    for (const e of scene.images) if (e.frameId === fid) take(e.id, e.parentId, e.locked)
    for (const t of scene.texts) if (t.frameId === fid) take(t.id, t.parentId, t.locked)
    if (want) for (const g of scene.groups) if (g.frameId === fid) take(g.id, g.id)
    return out
}

/** Joint box of several. */
export function unionBox(boxes: readonly Box[]): Box | null {
    if (boxes.length === 0) return null
    return boxes.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }))
}
