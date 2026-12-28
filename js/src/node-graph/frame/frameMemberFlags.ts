// A Frame member's base eye and lock (#1009): hidden or locked by its own
// flag or by any ancestor group's, the way a group's cascade to its subtree.
// Board picks, snapping and the marquee ask here; the eye and lock press
// (hideLockVectorItems) is applied here for the reducer and the board alike.

import type { GraphNode, VectorGroup } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import { frameAnimationMode, isMemberVisible, setMemberVisible, animationParamWrite } from "./frameAnimation"
import type { VectorAnnoState } from "./types"

type Member = { visible?: boolean; locked?: boolean; parentId?: string }

export interface MemberFlags {
    hidden(m: Member): boolean
    locked(m: Member): boolean
    /** Neither: a press, the marquee and snapping may take it. */
    pickable(m: Member): boolean
}

/** The flags against one groups list, looked up once. */
export function memberFlagsOf(groups: readonly VectorGroup[]): MemberFlags {
    const byId = new Map(groups.map(g => [g.id, g]))
    const up = (parentId: string | undefined, has: (g: VectorGroup) => boolean): boolean => {
        for (let id = parentId, n = 0; id !== undefined && n < 64; n++) {
            const g = byId.get(id)
            if (!g) return false
            if (has(g)) return true
            id = g.parentId
        }
        return false
    }
    const hidden = (m: Member) => m.visible === false || up(m.parentId, g => g.visible === false)
    const locked = (m: Member) => m.locked === true || up(m.parentId, g => g.locked === true)
    return { hidden, locked, pickable: m => !hidden(m) && !locked(m) }
}

// The eye and lock press

/** Where a member's eye writes: its own flag in a still Frame; its state's or
 *  key's visibility in an animated one (THE RULE), where a stored flag would
 *  hide it in every state. Lock is always the member's own flag. */
export function visibilityEditTarget(params: VectorFrameParams): "base" | "override" {
    return frameAnimationMode(params) ? "override" : "base"
}

/** The eye as Contents shows it: neither the member's own flag nor its state
 *  or key (in an animated Frame) hides it. */
export function memberEyeOpen(m: { id: string; visible?: boolean }, params: VectorFrameParams): boolean {
    return m.visible !== false && isMemberVisible(params, m.id)
}

export type HideLockItem = { kind: "path" | "image" | "text" | "group"; id: string }

/** false stored for a hide, true for a lock; the other value is absent. */
function withFlags<T extends { visible?: boolean; locked?: boolean }>(m: T, visible: boolean | undefined, locked: boolean | undefined): T {
    const next = { ...m }
    if (visible === true) delete next.visible
    else if (visible === false) next.visible = false
    if (locked === false) delete next.locked
    else if (locked === true) next.locked = true
    return next
}

/**
 * One eye or lock press (the Contents eye and lock, Cmd+Shift+H / L): every
 * item takes `visible` and / or `locked`. A group stores both; a member
 * stores its lock, and its eye goes where visibilityEditTarget says, showing
 * clearing a stored hide too. The Frames' eye writes come back as param
 * writes, so the reducer folds them as paramChanges.
 */
export function applyHideLock(
    lists: Required<VectorAnnoState>, nodes: readonly GraphNode[],
    a: { items: readonly HideLockItem[]; visible?: boolean; locked?: boolean },
): { lists: Required<VectorAnnoState>; frameWrites: { nodeId: string; paramKey: string; value: unknown }[] } {
    let { paths, groups, images, texts } = lists
    const before = new Map<string, VectorFrameParams>()
    const after = new Map<string, VectorFrameParams>()
    const paramsOf = (frameId: string | undefined): VectorFrameParams | undefined => {
        if (!frameId) return undefined
        if (after.has(frameId)) return after.get(frameId)
        const node = nodes.find(n => n.id === frameId && n.type === "vectorFrame")
        if (!node) return undefined
        const p = (node.params ?? {}) as unknown as VectorFrameParams
        before.set(frameId, p)
        after.set(frameId, p)
        return p
    }
    const member = <T extends { id: string; frameId?: string; visible?: boolean; locked?: boolean }>(m: T): T => {
        // A Frame's members only: nothing draws a loose path's flags.
        if (!m.frameId) return m
        let visible = a.visible
        const params = paramsOf(m.frameId)
        if (visible !== undefined && params && visibilityEditTarget(params) === "override") {
            // The state or key carries a hide; a show clears both.
            if (visible === false || !isMemberVisible(params, m.id)) after.set(m.frameId!, setMemberVisible(params, m.id, visible))
            if (visible === false) visible = undefined
        }
        return withFlags(m, visible, a.locked)
    }
    for (const it of a.items) {
        if (it.kind === "group") groups = groups.map(g => g.id === it.id ? withFlags(g, a.visible === undefined ? undefined : a.visible, a.locked) : g)
        else if (it.kind === "path") paths = paths.map(p => p.id === it.id ? member(p) : p)
        else if (it.kind === "image") images = images.map(e => e.id === it.id ? member(e) : e)
        else texts = texts.map(t => t.id === it.id ? member(t) : t)
    }
    const frameWrites: { nodeId: string; paramKey: string; value: unknown }[] = []
    for (const [id, next] of after) {
        const w = animationParamWrite(before.get(id)!, next)
        if (w) frameWrites.push({ nodeId: id, paramKey: w.paramKey, value: w.value })
    }
    return { lists: { paths, groups, images, texts }, frameWrites }
}
