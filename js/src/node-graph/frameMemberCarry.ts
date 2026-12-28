// How a moved Frame's members move with it (#1080): paths and masked
// groups' mask anchors are world space, images and texts carry a world x / y.
// One definition for every place that moves a Frame by id: the reducer's
// moveNodes (MCP, scripts, the board CLI) and arrangeNodes (#852), and the
// board's own lists on an arrange (frameDragCarry's shift). A drag names its
// members in moveSelection instead; frame-followups pins that all three land
// a Frame's members in the same place. Core, not the frame domain: the
// reducer uses it, and the domain's carry imports it from here.

import { translateAnchors } from "../vector"
import type { FrameImageElement, TextObject, VectorGroup, VectorPath } from "../graph-model"

export interface FrameDelta { dx: number; dy: number }

export interface FrameMemberLists {
    paths?: VectorPath[]
    images?: FrameImageElement[]
    texts?: TextObject[]
    groups?: VectorGroup[]
}

/** Each member of a moved Frame by that Frame's delta (`deltaOf`: undefined
 *  for a Frame that did not move, or no Frame). A list with nothing to move
 *  comes back as it was, the same array. */
export function carryFrameMembers<T extends FrameMemberLists>(lists: T, deltaOf: (frameId: string | undefined) => FrameDelta | undefined): T {
    const each = <E>(list: E[] | undefined, move: (e: E) => E): E[] | undefined => {
        if (!list) return list
        let changed = false
        const next = list.map(e => {
            const m = move(e)
            if (m !== e) changed = true
            return m
        })
        return changed ? next : list
    }
    const paths = each(lists.paths, p => { const d = deltaOf(p.frameId); return d ? { ...p, anchors: translateAnchors(p.anchors, d.dx, d.dy) } : p })
    const images = each(lists.images, el => { const d = deltaOf(el.frameId); return d ? { ...el, x: el.x + d.dx, y: el.y + d.dy } : el })
    const texts = each(lists.texts, t => { const d = deltaOf(t.frameId); return d ? { ...t, x: t.x + d.dx, y: t.y + d.dy } : t })
    const groups = each(lists.groups, g => {
        const d = g.masks ? deltaOf(g.frameId) : undefined
        return d ? { ...g, masks: g.masks!.map(mk => ({ ...mk, anchors: translateAnchors(mk.anchors, d.dx, d.dy) })) } : g
    })
    if (paths === lists.paths && images === lists.images && texts === lists.texts && groups === lists.groups) return lists
    // Only the kinds that moved: an absent list stays absent.
    const out: T = { ...lists }
    if (paths !== lists.paths) out.paths = paths
    if (images !== lists.images) out.images = images
    if (texts !== lists.texts) out.texts = texts
    if (groups !== lists.groups) out.groups = groups
    return out
}
