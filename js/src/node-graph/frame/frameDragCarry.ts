// The members a dragged Frame carries (#926 A10 4a): a Frame drag never moves
// its members during the gesture. Each carried Frame's member layer shifts by
// one offset (#619), held in a value channel (valueChannel.ts) the member
// layer, the Frame chrome and the rulers read themselves, so a move does not
// render NodeGraph (#267). The delta lands on the lists once at release; a
// cancel puts the members back. Core reaches it through the Frame port
// (nodeDrag): the node drag calls begin / move, NodeGraph's drag end and
// cancel call end / cancel. The only other offset writer is the
// scale preview (useVectorFrameSizing). An arrange of board nodes (#852)
// lands its Frames' deltas through shift, with no gesture and no offset.

import { translateAnchors } from "../../vector"
import { carryFrameMembers } from "../frameMemberCarry"
import type { FrameImageElement, TextObject, VectorGroup, VectorPath } from "../../graph-model"
import type { FrameCarriedIds, FrameDragCarry, FrameDragOffset, FrameDragOffsetsChannel, FrameMemberStore } from "./types"

interface Carried {
    paths: Map<string, VectorPath> | null
    images: Map<string, FrameImageElement> | null
    texts: Map<string, TextObject> | null
    /** Masked groups (#637 P6a): a mask's anchors are world space, as a path's are. */
    groups: Map<string, VectorGroup> | null
}

const NONE: Carried = { paths: null, images: null, texts: null, groups: null }

/** Each kind's members in the Frames, by id; null when there are none. */
function originals<T extends { id: string }>(list: readonly T[] | undefined, inFrames: (item: T) => boolean): Map<string, T> | null {
    const out = new Map<string, T>()
    for (const item of list ?? []) if (inFrames(item)) out.set(item.id, item)
    return out.size > 0 ? out : null
}

export function createFrameDragCarry(lists: FrameMemberStore["lists"], offsets: FrameDragOffsetsChannel): FrameDragCarry {
    let carried = NONE
    const ids = (map: Map<string, unknown> | null) => (map ? Array.from(map.keys()) : [])
    return {
        begin: frameIds => {
            // A drag's snapshot is taken once, from what the board shows.
            if (carried.paths || frameIds.size === 0) return
            carried = {
                paths: originals(lists.paths.shown(), p => !!p.frameId && frameIds.has(p.frameId)),
                images: originals(lists.images.shown(), el => frameIds.has(el.frameId)),
                texts: originals(lists.texts.shown(), t => !!t.frameId && frameIds.has(t.frameId)),
                groups: originals(lists.groups.shown(), g => !!g.masks && !!g.frameId && frameIds.has(g.frameId)),
            }
        },
        move: (dx, dy) => {
            const { paths, images, texts } = carried
            // From every member kind: a Frame holding only images or text needs its clip box moved too.
            if (!paths && !images && !texts) return
            const next = new Map<string, FrameDragOffset>()
            for (const orig of paths?.values() ?? []) if (orig.frameId) next.set(orig.frameId, { dx, dy })
            for (const orig of images?.values() ?? []) next.set(orig.frameId, { dx, dy })
            for (const orig of texts?.values() ?? []) if (orig.frameId) next.set(orig.frameId, { dx, dy })
            offsets.set(next)
        },
        end: (dx, dy): FrameCarriedIds => {
            const { paths, images, texts, groups } = carried
            carried = NONE
            offsets.set(null)
            // From the pre-drag originals, so the lists match the graph the
            // move action produces without a one-frame snap.
            if (dx !== 0 || dy !== 0) {
                if (paths) lists.paths.set(prev => prev.map(p => {
                    const orig = paths.get(p.id)
                    return orig ? { ...orig, anchors: translateAnchors(orig.anchors, dx, dy) } : p
                }))
                if (images) lists.images.set(prev => prev.map(el => {
                    const orig = images.get(el.id)
                    return orig ? { ...orig, x: orig.x + dx, y: orig.y + dy } : el
                }))
                if (texts) lists.texts.set(prev => prev.map(t => {
                    const orig = texts.get(t.id)
                    return orig ? { ...orig, x: orig.x + dx, y: orig.y + dy } : t
                }))
                if (groups) lists.groups.set(prev => prev.map(g => {
                    const orig = groups.get(g.id)
                    return orig?.masks
                        ? { ...orig, masks: orig.masks.map(mk => ({ ...mk, anchors: translateAnchors(mk.anchors, dx, dy) })) }
                        : g
                }))
            }
            return { paths: ids(paths), images: ids(images), texts: ids(texts), groups: ids(groups) }
        },
        shift: byFrame => {
            if (byFrame.size === 0) return
            const by = (frameId: string | undefined) => (frameId ? byFrame.get(frameId) : undefined)
            lists.paths.set(prev => carryFrameMembers({ paths: prev }, by).paths!)
            lists.images.set(prev => carryFrameMembers({ images: prev }, by).images!)
            lists.texts.set(prev => carryFrameMembers({ texts: prev }, by).texts!)
            lists.groups.set(prev => carryFrameMembers({ groups: prev }, by).groups!)
        },
        cancel: () => {
            const { paths, images, texts, groups } = carried
            carried = NONE
            offsets.set(null)
            if (paths) lists.paths.set(prev => prev.map(p => paths.get(p.id) ?? p))
            if (images) lists.images.set(prev => prev.map(el => images.get(el.id) ?? el))
            if (texts) lists.texts.set(prev => prev.map(t => texts.get(t.id) ?? t))
            if (groups) lists.groups.set(prev => prev.map(g => groups.get(g.id) ?? g))
        },
    }
}
