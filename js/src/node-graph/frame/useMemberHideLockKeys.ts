// Cmd+Shift+H hides and Cmd+Shift+L locks (Figma's keys): the selected groups
// and members, as their Contents eyes and locks would (#1009). Like Figma, a
// key hides (locks) when anything selected shows (is unlocked), and shows
// (unlocks) when nothing does. One press is one hideLockVectorItems: one undo
// entry, where frameMemberFlags.applyHideLock decides what each item stores.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import { useMemberKey } from "../nodeKeys"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import type { VectorMemberAction } from "../types"
import { memberEyeOpen, type HideLockItem } from "./frameMemberFlags"

export interface UseMemberHideLockKeysOptions {
    /** The pointer tool with a member or group selected. */
    enabled: boolean
    vectorPaths: VectorPath[]
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    selectedGroupIds: () => ReadonlySet<string>
    selectedMemberIds: () => string[]
    latestNodesRef: MutableRefObject<GraphNode[]>
    handleVectorMemberAction: (action: VectorMemberAction) => void
}

export function useMemberHideLockKeys(options: UseMemberHideLockKeysOptions): void {
    const o = useRef(options); o.current = options

    /** The selection as press items, each with what its eye and lock read. */
    const selection = useCallback(() => {
        const s = o.current
        const out: { item: HideLockItem; shown: boolean; locked: boolean }[] = []
        for (const g of s.vectorGroups) if (s.selectedGroupIds().has(g.id)) out.push({ item: { kind: "group", id: g.id }, shown: g.visible !== false, locked: g.locked === true })
        const paramsOf = (frameId: string) => (s.latestNodesRef.current.find(n => n.id === frameId)?.params ?? {}) as unknown as VectorFrameParams
        for (const id of s.selectedMemberIds()) {
            const p = s.vectorPaths.find(x => x.id === id)
            const e = p ? undefined : s.frameImages.find(x => x.id === id)
            const t = p || e ? undefined : s.texts.find(x => x.id === id)
            const m = p ?? e ?? t
            // A Frame's members: nothing draws a loose path's flags.
            if (!m?.frameId) continue
            out.push({ item: { kind: p ? "path" : e ? "image" : "text", id }, shown: memberEyeOpen(m, paramsOf(m.frameId)), locked: m.locked === true })
        }
        return out
    }, [])

    const hide = useCallback(() => {
        const sel = selection()
        if (sel.length === 0) return
        o.current.handleVectorMemberAction({ type: "hideLockVectorItems", items: sel.map(x => x.item), visible: !sel.some(x => x.shown) })
    }, [selection])

    const lock = useCallback(() => {
        const sel = selection()
        if (sel.length === 0) return
        o.current.handleVectorMemberAction({ type: "hideLockVectorItems", items: sel.map(x => x.item), locked: sel.some(x => !x.locked) })
    }, [selection])

    const opts = { enabled: options.enabled }
    useMemberKey("members.hide", hide, opts)
    useMemberKey("members.lock", lock, opts)
}
