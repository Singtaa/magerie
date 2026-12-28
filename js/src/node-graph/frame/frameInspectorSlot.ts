// The Frame's inspector beside it: the selected paths' style controls (Fill,
// Stroke, Stamp, Align, Points, Bake) move off the floating bar into the
// inspector right of their Frame (VectorFrameInspectorPanel, in a
// SidePanel, east; Contents is the west one). VectorEditOverlay builds the
// sections; the Frame shows them.
// The two sit in different trees, so they meet in a slot hung off the member
// fields channel both already receive. Paths loose on the board, or picked
// across Frames, keep the floating bar.

import React, { type ReactElement } from "react"
import type { MemberFieldsChannel } from "./types"

export interface FrameInspectorContent {
    /** The Frame whose members the sections style. */
    frameId: string
    sections: ReactElement
}

export interface FrameInspectorSlot {
    get: () => FrameInspectorContent | null
    set: (content: FrameInspectorContent | null) => void
    subscribe: (listener: () => void) => () => void
}

const slots = new WeakMap<MemberFieldsChannel, FrameInspectorSlot>()

/** The one slot of a board (keyed by its member fields channel). */
export function frameInspectorSlot(channel: MemberFieldsChannel): FrameInspectorSlot {
    let slot = slots.get(channel)
    if (!slot) {
        let content: FrameInspectorContent | null = null
        const listeners = new Set<() => void>()
        slot = {
            get: () => content,
            set: (next) => {
                if (next === content) return
                content = next
                for (const l of [...listeners]) l()
            },
            subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
        }
        slots.set(channel, slot)
    }
    return slot
}

/** True inside the inspector: a style panel draws flat, no card of its own. */
export const InlineStylePanelContext = React.createContext(false)
