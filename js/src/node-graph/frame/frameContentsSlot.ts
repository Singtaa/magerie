// Contents, left of a Frame: one per board, open or closed. Only its tab
// opens or closes it; open, it moves to whichever Frame gets picked. A pick,
// a glide, a slot recall or Esc never opens it.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import type { MemberFieldsChannel } from "./types"

interface FrameContentsSlot {
    /** The Frame whose Contents shows; null when closed. */
    get: () => string | null
    set: (frameId: string | null) => void
    subscribe: (listener: () => void) => () => void
}

function makeSlot(): FrameContentsSlot {
    let open: string | null = null
    const listeners = new Set<() => void>()
    return {
        get: () => open,
        set: (next) => {
            if (next === open) return
            open = next
            for (const l of [...listeners]) l()
        },
        subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
}

const slots = new WeakMap<MemberFieldsChannel, FrameContentsSlot>()

/** The board's slot, keyed by its member fields channel as
 *  `frameInspectorSlot` is. */
function boardSlot(channel: MemberFieldsChannel): FrameContentsSlot {
    let slot = slots.get(channel)
    if (!slot) {
        slot = makeSlot()
        slots.set(channel, slot)
    }
    return slot
}

/** Whether this Frame's Contents shows, and its tab's toggle. `picked`: the
 *  Frame or anything in it is selected. Without a channel the Frame keeps a
 *  slot of its own. */
export function useFrameContents(frameId: string, channel: MemberFieldsChannel | undefined, picked: boolean): { shown: boolean; toggle: () => void } {
    const [own] = useState(makeSlot)
    const slot = channel ? boardSlot(channel) : own
    const openOn = useSyncExternalStore(slot.subscribe, slot.get)
    useEffect(() => {
        if (picked && slot.get() !== null) slot.set(frameId)
    }, [picked, slot, frameId])
    const toggle = useCallback(() => slot.set(slot.get() === frameId ? null : frameId), [slot, frameId])
    return { shown: openOn === frameId, toggle }
}
