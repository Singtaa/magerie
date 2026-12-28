// What a board marquee picks among Frame members (Figma): every kind it
// touches as drawn, a grouped member as its outermost group, or itself with
// `deep` (Cmd). Hidden members, locked members and locked groups' subtrees
// are left out (#1009: frameMemberFlags decides, as for a click). A
// loose path (no Frame) by its own bounds.

import type { VectorGroup } from "../../graph-model"
import { frameElementsWorldBounds, type Bounds, type FrameScene } from "../../frame-hierarchy"
import { vectorPathBounds } from "../../vector"
import { restDrawnAnchors } from "../../pipeline-core"
import type { MemberChainSources } from "./frameMemberChain"
import { memberFlagsOf } from "./frameMemberFlags"

export interface MarqueeHits {
    paths: string[]
    images: string[]
    texts: string[]
    groups: string[]
}

/** `rect` in world units. */
export function marqueeHits(src: MemberChainSources & { textRect?: FrameScene["textRect"] }, rect: Bounds, deep: boolean): MarqueeHits {
    const touches = (b: Bounds) => b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY
    const groups = new Map<string, VectorGroup>(src.groups.map(g => [g.id, g]))
    const flags = memberFlagsOf(src.groups)
    /** The outermost group above. */
    const top = (parentId: string | undefined): string | null => {
        let out: string | null = null
        for (let id = parentId, n = 0; id && n < 64; n++) {
            const g = groups.get(id)
            if (!g) break
            out = g.id
            id = g.parentId
        }
        return out
    }
    const hits = { paths: new Set<string>(), images: new Set<string>(), texts: new Set<string>(), groups: new Set<string>() }
    for (const frame of src.nodes) {
        if (frame.type !== "vectorFrame") continue
        const bounds = frameElementsWorldBounds({ frame, paths: src.paths, groups: src.groups, images: src.images, texts: src.texts, textRect: src.textRect })
        const pick = (kind: "paths" | "images" | "texts", el: { id: string; frameId?: string; parentId?: string; locked?: boolean; visible?: boolean }) => {
            if (!flags.pickable(el)) return
            const b = el.frameId === frame.id ? bounds.get(el.id) : undefined
            if (!b || !touches(b)) return
            const g = top(el.parentId)
            if (g && !deep) hits.groups.add(g)
            else hits[kind].add(el.id)
        }
        for (const p of src.paths) pick("paths", p)
        for (const e of src.images) pick("images", e)
        for (const t of src.texts) pick("texts", t)
    }
    for (const p of src.paths) {
        if (p.frameId) continue
        const b = vectorPathBounds({ ...p, anchors: restDrawnAnchors(p) })
        if (b && touches(b)) hits.paths.add(p.id)
    }
    return { paths: [...hits.paths], images: [...hits.images], texts: [...hits.texts], groups: [...hits.groups] }
}
