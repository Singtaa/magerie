// Select All at the selection's level (Figma's Cmd+A): every member and group
// beside what is selected, in the same group or at the Frame's top. What the
// marquee leaves out stays out: anything not drawn (hidden, an empty group, a
// text with no box) and anything in or under a locked group.

import type { VectorGroup } from "../../graph-model"
import { frameElementsFrameBounds, type FrameScene } from "../../frame-hierarchy"
import type { MemberChainSources } from "./frameMemberChain"

export interface FrameSelectionIds {
    paths: ReadonlySet<string>
    images: ReadonlySet<string>
    texts: ReadonlySet<string>
    groups: ReadonlySet<string>
}

export interface FrameLevelPick {
    paths: string[]
    images: string[]
    texts: string[]
    groups: string[]
    /** The group the level is in (the first, for several), so the next click
     *  picks inside it; null at the Frame's top. */
    entered: string | null
}

interface Level { frameId: string; parentId: string | null }
type Placed = { id: string; frameId?: string; parentId?: string }

/** Null: nothing selected sits in a Frame (loose paths, or nothing). */
export function frameLevelPick(src: MemberChainSources & { textRect?: FrameScene["textRect"] }, selected: FrameSelectionIds): FrameLevelPick | null {
    const groups = new Map<string, VectorGroup>(src.groups.map(g => [g.id, g]))
    const levelOf = (el: Placed): Level | null => {
        if (!el.frameId) return null
        const parent = el.parentId !== undefined ? groups.get(el.parentId) : undefined
        return { frameId: el.frameId, parentId: parent && parent.frameId === el.frameId ? parent.id : null }
    }
    const key = (l: Level) => `${l.frameId}/${l.parentId ?? ""}`

    const levels = new Map<string, Level>()
    const add = (els: readonly Placed[], ids: ReadonlySet<string>) => {
        for (const el of els) {
            if (!ids.has(el.id)) continue
            const l = levelOf(el)
            if (l) levels.set(key(l), l)
        }
    }
    add(src.paths, selected.paths)
    add(src.images, selected.images)
    add(src.texts, selected.texts)
    add(src.groups, selected.groups)
    if (levels.size === 0) return null

    const lockedFrom = (groupId: string | undefined): boolean => {
        for (let id = groupId, n = 0; id !== undefined && n < 64; n++) {
            const g = groups.get(id)
            if (!g) return false
            if (g.locked) return true
            id = g.parentId
        }
        return false
    }
    const drawnByFrame = new Map<string, ReadonlyMap<string, unknown>>()
    const drawn = (frameId: string, id: string): boolean => {
        let b = drawnByFrame.get(frameId)
        if (!b) {
            const frame = src.nodes.find(n => n.id === frameId)
            b = frame ? frameElementsFrameBounds({ frame, paths: src.paths, groups: src.groups, images: src.images, texts: src.texts, textRect: src.textRect }) : new Map()
            drawnByFrame.set(frameId, b)
        }
        return b.has(id)
    }
    const take = (els: readonly Placed[], lockFrom: (el: Placed) => string | undefined): string[] => els.filter(el => {
        const l = levelOf(el)
        return l !== null && levels.has(key(l)) && !lockedFrom(lockFrom(el)) && drawn(l.frameId, el.id)
    }).map(el => el.id)

    const entered = [...levels.values()].find(l => l.parentId !== null)?.parentId ?? null
    return {
        paths: take(src.paths, el => el.parentId),
        images: take(src.images, el => el.parentId),
        texts: take(src.texts, el => el.parentId),
        groups: take(src.groups, el => el.id),
        entered,
    }
}
