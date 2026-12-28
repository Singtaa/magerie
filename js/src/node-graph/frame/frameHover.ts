// The Frame member the pointer is over, as a click there would pick it: Figma's
// hover outline. The members' pointer enter / leave set it, a press clears it
// until the next enter, and BoardVectorContent draws it (an image or text in
// its own view, a path or group in one layer). Cmd/Ctrl picks the member
// itself: a native enter carries no modifiers, so the members' hover moves and
// the shared modifier observer report them, and a change re-picks the member
// under the pointer at once.

import { useSyncExternalStore } from "react"
import type { GroupBox } from "./frameGroupTransform"

export interface FrameHoverTarget {
    id: string
    kind: "path" | "image" | "text" | "group"
}

export interface FrameHover {
    /** The pointer came over a member with no button down. */
    enter: (elementId: string) => void
    leave: (elementId: string) => void
    /** A press on a member: no outline until the pointer comes over one again. */
    press: () => void
    /** Cmd/Ctrl, held or not, from a hover move or the modifier observer. */
    modifiers: (deep: boolean) => void
    target: () => FrameHoverTarget | null
    /** A group target's box as the board draws the group now. */
    groupBox: () => GroupBox | null
    subscribe: (listener: () => void) => () => void
}

/** `resolve`: what a click on the member picks, null for nothing to outline
 *  (locked, already selected). */
export function createFrameHover(
    resolve: (elementId: string, deep: boolean) => FrameHoverTarget | null,
    boxOf: (groupId: string) => GroupBox | null,
): FrameHover {
    // The member the pointer is on, outlined or not (locked, selected): a
    // leave from another one (a late event) keeps the outline, and Cmd
    // re-picks it.
    let source: string | null = null
    let deep = false
    let target: FrameHoverTarget | null = null
    const listeners = new Set<() => void>()
    const set = (from: string | null, next: FrameHoverTarget | null) => {
        source = from
        if (next?.id === target?.id && next?.kind === target?.kind) return
        target = next
        for (const l of listeners) l()
    }
    return {
        enter: id => set(id, resolve(id, deep)),
        leave: id => { if (source === id) set(null, null) },
        press: () => set(null, null),
        modifiers: next => {
            if (next === deep) return
            deep = next
            if (source) set(source, resolve(source, deep))
        },
        target: () => target,
        groupBox: () => (target?.kind === "group" ? boxOf(target.id) : null),
        subscribe: l => {
            listeners.add(l)
            return () => { listeners.delete(l) }
        },
    }
}

const NO_SUBSCRIBE = () => () => {}

/** Re-renders only when this id starts or stops being the outlined one. */
export function useFrameHovered(hover: FrameHover | undefined, id: string): boolean {
    return useSyncExternalStore(hover?.subscribe ?? NO_SUBSCRIBE, () => hover?.target()?.id === id)
}

/** The outlined target (the same object until it changes). */
export function useFrameHoverTarget(hover: FrameHover | undefined): FrameHoverTarget | null {
    return useSyncExternalStore(hover?.subscribe ?? NO_SUBSCRIBE, () => hover?.target() ?? null)
}
