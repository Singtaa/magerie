// The board marquee's Frame member half (frameMarquee.marqueeHits) into the
// four member selections: replaced, or added to with `additive`.

import { useCallback, useRef } from "react"
import type { Bounds } from "../../frame-hierarchy"
import { marqueeHits } from "./frameMarquee"
import type { UseMemberDuplicateOptions } from "./useMemberDuplicate"
import type { SelectMembersInBox } from "./types"

export type UseMemberMarqueeOptions = Pick<UseMemberDuplicateOptions,
    | "vectorPathsRef" | "frameImagesRef" | "textsRef" | "vectorGroupsRef" | "latestNodesRef" | "textRectsRef" | "memberStore">

export function useMemberMarquee(options: UseMemberMarqueeOptions): SelectMembersInBox {
    const optionsRef = useRef(options)
    optionsRef.current = options
    return useCallback((rect: Bounds, additive: boolean, deep: boolean): boolean => {
        const o = optionsRef.current
        const hits = marqueeHits({
            nodes: o.latestNodesRef.current, paths: o.vectorPathsRef.current, groups: o.vectorGroupsRef.current,
            images: o.frameImagesRef.current, texts: o.textsRef.current, textRect: id => o.textRectsRef.current.get(id),
        }, rect, deep)
        o.memberStore.replace(hits, additive)
        return hits.paths.length + hits.images.length + hits.texts.length + hits.groups.length > 0
    }, [])
}
