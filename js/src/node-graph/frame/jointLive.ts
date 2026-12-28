// jointLive: the joint box's gesture in flight, as a channel, not NodeGraph
// state (the #267 pattern, as strokeActive). The box chrome and the Frame
// content subscribe and re-render per move on their own; the board does not.
// Commit clears it and writes one transformFrameMembers action.

import { useSyncExternalStore } from "react"
import type { Graph } from "../../graph-model"
import type { FrameStateTransform } from "../../node-types"
import type { Affine } from "../../pipeline-core"
import type { JointItem } from "./frameJointTransform"
import type { JointLiveChannel } from "./types"

export interface JointLive {
    /** The box as it is now (world TRS over the box's rect). */
    transformation: FrameStateTransform
    /** The selection's roots and the world affine from the gesture's start. */
    items: readonly JointItem[]
    m: Affine
    /** The graph the gesture started from: the preview applies `m` to it. */
    base: Graph
}

export function createJointLiveChannel(): JointLiveChannel {
    let live: JointLive | null = null
    const listeners = new Set<() => void>()
    return {
        get: () => live,
        set: (next: JointLive | null) => {
            if (next === live) return
            live = next
            for (const listener of [...listeners]) listener()
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

const NEVER_LIVE: JointLiveChannel = {
    get: () => null,
    set: () => {},
    subscribe: () => () => {},
}

/** The gesture in flight; re-renders only the calling component. */
export function useJointLive(channel: JointLiveChannel | undefined): JointLive | null {
    const ch = channel ?? NEVER_LIVE
    return useSyncExternalStore(ch.subscribe, ch.get)
}
