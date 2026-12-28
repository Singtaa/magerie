// W and H for Frame members and groups (from the Figma gap audit, Keys and
// fields): the size as drawn in the element's own axes, and the design
// geometry that gives it a new one. Pure: useMemberFields and frameGroupFields
// read and write through it.
//   - a path scales its anchors and handles about its box centre, in the
//     Frame's axes (a path has no rotation);
//   - an image resizes its rect about its centre, in its own axes;
//   - a text block sets its wrap box (maxWidth and boxHeight, as a resize
//     handle does), about its centre, in its own axes;
//   - a group scales its rest transform about its pivot.
// A member inside a transformed group reads through the chain's axis scales
// and writes back through them.
// Past the design (#1010) the design stays: W and H read and write the
// animation's per-axis scale over the design's size (scaledSize,
// scaleForSize), and only where that scale runs along the element's own
// axes (alongOwnAxes).

import type { VectorPath, FrameImageElement, TextObject, VectorGroupTransform } from "../../graph-model"
import type { Affine } from "../../pipeline-core"
import { vectorPathBounds } from "../../vector"
import { elementFrameBounds, type FrameScene } from "../../frame-hierarchy"
import type { MemberSizeWrite } from "../types"

export interface Size { width: number; height: number }

/** A text block's measured box, in its stored space (the text engine's). */
export interface TextBox { x: number; y: number; width: number; height: number }

export type SizedMember =
    | { kind: "path"; path: VectorPath }
    | { kind: "image"; image: FrameImageElement }
    | { kind: "text"; text: TextObject; box: TextBox }

/** The smallest text box, as the resize handles keep it. */
const MIN_TEXT_BOX = 16

/** The chain's scale along the element's own x and y. */
function chainScale(chain: Affine | null): { x: number; y: number } {
    if (!chain) return { x: 1, y: 1 }
    return { x: Math.hypot(chain[0], chain[1]) || 1, y: Math.hypot(chain[2], chain[3]) || 1 }
}

/** The stored size, before the chain. */
function storedSize(m: SizedMember): Size | null {
    if (m.kind === "path") {
        const b = vectorPathBounds(m.path)
        return b ? { width: b.maxX - b.minX, height: b.maxY - b.minY } : null
    }
    if (m.kind === "image") return { width: m.image.width, height: m.image.height }
    return { width: m.box.width, height: m.box.height }
}

/** What W and H show: the size as drawn, in the member's own axes. */
export function memberSize(m: SizedMember, chain: Affine | null): Size | null {
    const s = storedSize(m)
    if (!s) return null
    const k = chainScale(chain)
    return { width: s.width * k.x, height: s.height * k.y }
}

/** The design geometry for a new drawn size, about the member's centre. An
 *  axis left undefined keeps its size; null when nothing would change (a
 *  path flat along the axis asked for). */
export function resizeMember(m: SizedMember, chain: Affine | null, to: Partial<Size>): MemberSizeWrite | null {
    const s = storedSize(m)
    if (!s) return null
    const k = chainScale(chain)
    const w = to.width !== undefined ? Math.max(0, to.width / k.x) : s.width
    const h = to.height !== undefined ? Math.max(0, to.height / k.y) : s.height
    if (m.kind === "path") {
        const b = vectorPathBounds(m.path)!
        const kx = to.width !== undefined && s.width > 0 ? w / s.width : 1
        const ky = to.height !== undefined && s.height > 0 ? h / s.height : 1
        if (kx === 1 && ky === 1) return null
        const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2
        const anchors = m.path.anchors.map(a => ({
            ...a,
            x: cx + (a.x - cx) * kx, y: cy + (a.y - cy) * ky,
            inDx: a.inDx * kx, inDy: a.inDy * ky, outDx: a.outDx * kx, outDy: a.outDy * ky,
        }))
        return { kind: "path", id: m.path.id, anchors }
    }
    if (m.kind === "image") {
        const el = m.image
        if (w === el.width && h === el.height) return null
        // The image turns about its centre, so the centre is what stays.
        const cx = el.x + el.width / 2, cy = el.y + el.height / 2
        return { kind: "image", id: el.id, x: cx - w / 2, y: cy - h / 2, width: w, height: h }
    }
    const t = m.text, box = m.box
    const tw = Math.max(MIN_TEXT_BOX, w), th = Math.max(MIN_TEXT_BOX, h)
    if (tw === box.width && th === box.height && t.maxWidth !== undefined && t.boxHeight !== undefined) return null
    // The block turns about its top-left origin: keep the centre that puts.
    const r = ((t.rotation ?? 0) * Math.PI) / 180
    const cos = Math.cos(r), sin = Math.sin(r)
    const turn = (x: number, y: number) => ({ x: x * cos - y * sin, y: x * sin + y * cos })
    const half0 = turn(box.width / 2, box.height / 2)
    const c = { x: t.x + half0.x, y: t.y + half0.y }
    const half1 = turn(tw / 2, th / 2)
    return { kind: "text", id: t.id, x: c.x - half1.x, y: c.y - half1.y, maxWidth: tw, boxHeight: th }
}

/** A group's content size in its own axes: its design drawing with its own
 *  turn and scale taken off (the size is the same wherever the pivot sits).
 *  No overrides: an animation's scale is not part of it. */
function groupOwnSize(scene: FrameScene, groupId: string, rest: VectorGroupTransform): Size | null {
    const flat: VectorGroupTransform = { ...rest, rotation: 0, scale: { x: 1, y: 1 } }
    const b = elementFrameBounds({ ...scene, overrides: new Map(), groups: scene.groups.map(g => g.id === groupId ? { ...g, transform: flat } : g) }, groupId)
    return b ? { width: b.maxX - b.minX, height: b.maxY - b.minY } : null
}

/** What a group's W and H show: its content drawn through its rest scale. */
export function groupSize(scene: FrameScene, groupId: string, rest: VectorGroupTransform): Size | null {
    const s = groupOwnSize(scene, groupId, rest)
    return s ? { width: s.width * Math.abs(rest.scale.x), height: s.height * Math.abs(rest.scale.y) } : null
}

/** The rest transform for a new size: its scale along each axis asked for,
 *  sign kept (a flipped group stays flipped). */
export function resizeGroup(scene: FrameScene, groupId: string, rest: VectorGroupTransform, to: Partial<Size>): VectorGroupTransform | null {
    const s = groupOwnSize(scene, groupId, rest)
    const scale = s ? scaleForSize(s, rest.scale, to) : null
    return scale ? { ...rest, scale } : null
}

type AxisScale = { x: number; y: number }

/** A size drawn through a per-axis scale. */
export function scaledSize(s: Size, k: AxisScale): Size {
    return { width: s.width * Math.abs(k.x), height: s.height * Math.abs(k.y) }
}

/** The per-axis scale that draws `s` (its size at scale 1) at the size asked
 *  for, from `cur`: an axis left undefined keeps its scale, a sign is kept (a
 *  mirror stays one). null when nothing would change. */
export function scaleForSize(s: Size, cur: AxisScale, to: Partial<Size>): AxisScale | null {
    const axis = (target: number | undefined, own: number, c: number) =>
        target === undefined || own <= 0 ? c : (c < 0 ? -1 : 1) * Math.max(0, target) / own
    const scale = { x: axis(to.width, s.width, cur.x), y: axis(to.height, s.height, cur.y) }
    return scale.x === cur.x && scale.y === cur.y ? null : scale
}

/** Whether an animation's per-axis scale runs along an element's own axes: it
 *  scales in the axes the element sits in, before the element's own turn, so
 *  only while that turn is a half-turn multiple (radians). Off them, a W would
 *  shear it, and Scale sizes it instead. */
export function alongOwnAxes(turn: number): boolean {
    return Math.abs(Math.sin(turn)) < 1e-9
}

/** The writes applied to the member lists: the reducer's and the board's. */
export function applyMemberSizes(
    lists: { paths: readonly VectorPath[]; images: readonly FrameImageElement[]; texts: readonly TextObject[] },
    writes: readonly MemberSizeWrite[],
): { paths: VectorPath[]; images: FrameImageElement[]; texts: TextObject[] } {
    const byId = new Map(writes.map(w => [w.id, w]))
    return {
        paths: lists.paths.map(p => { const w = byId.get(p.id); return w?.kind === "path" ? { ...p, anchors: w.anchors } : p }),
        images: lists.images.map(e => { const w = byId.get(e.id); return w?.kind === "image" ? { ...e, x: w.x, y: w.y, width: w.width, height: w.height } : e }),
        texts: lists.texts.map(t => { const w = byId.get(t.id); return w?.kind === "text" ? { ...t, x: w.x, y: w.y, maxWidth: w.maxWidth, boxHeight: w.boxHeight } : t }),
    }
}
