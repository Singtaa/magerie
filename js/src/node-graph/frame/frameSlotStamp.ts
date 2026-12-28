// What re-renders one Frame's body, and only that Frame's (#926 A10 step 7):
//   - its member stamp (createFrameMemberStamps): a per-Frame count that
//     moves when the Frame's OWN members change (a new path, group, image or
//     text object of that Frame, or one gone), so an edit in one Frame renders
//     no other Frame. The body subscribes to it (step 7 B), so a member edit
//     renders the host and that body, not NodeGraph;
//   - its slot stamp (SlotFacts.kindStamp, frameUpstreamStamp): the upstream
//     hash of its node-sourced images, for the stale cue (#869), from the
//     graph NodeGraph renders.
// The host publishes the member stamps after its render (useFrameMembers),
// when the membership version moves or a graph arrives: a drag's live
// preview makes new lists on each move and publishes nothing. Member edits
// make new objects, never mutate one in place, so object identity says what
// changed. The same lists give the same count, so a render React repeats is
// safe.

import { computeFrameUpstreamHash } from "./frameStates"
import { signingPortId } from "../../nodes"
import type { Connection, GraphNode } from "../../graph-model"
import type { FrameMemberStamps, FrameMemberStore } from "./types"

type Member = { readonly id: string; readonly frameId?: string }

const NO_MEMBERS: readonly Member[] = []

/** A list's members by Frame, built once per list object. */
const byFrameCache = new WeakMap<readonly Member[], Map<string, Member[]>>()
function byFrame(list: readonly Member[] | undefined): ReadonlyMap<string, readonly Member[]> {
    if (!list) return new Map()
    let out = byFrameCache.get(list)
    if (!out) {
        out = new Map()
        for (const m of list) {
            if (!m.frameId) continue
            const at = out.get(m.frameId)
            if (at) at.push(m)
            else out.set(m.frameId, [m])
        }
        byFrameCache.set(list, out)
    }
    return out
}

const sameMembers = (a: readonly Member[], b: readonly Member[]) =>
    a.length === b.length && a.every((m, i) => m === b[i])

export function createFrameMemberStamps(lists: FrameMemberStore["lists"]): FrameMemberStamps {
    const seen = new Map<string, { members: (readonly Member[])[]; n: number }>()
    const listeners = new Set<() => void>()
    return {
        get: frameId => {
            const members = [lists.paths.shown(), lists.groups.shown(), lists.images.shown(), lists.texts.shown()]
                .map(list => byFrame(list).get(frameId) ?? NO_MEMBERS)
            const last = seen.get(frameId)
            let n = last?.n ?? 0
            if (!last || !members.every((m, i) => sameMembers(m, last.members[i]))) {
                if (last) n++
                seen.set(frameId, { members, n })
            }
            return n
        },
        publish: () => { for (const listener of [...listeners]) listener() },
        subscribe: listener => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

/** The Frame's slot stamp: the upstream hash of its node-sourced images. */
export function frameUpstreamStamp(lists: FrameMemberStore["lists"]): (frameId: string, nodes: GraphNode[], connections: readonly Connection[]) => string {
    return (frameId, nodes, connections) => computeFrameUpstreamHash(frameId, nodes, connections, lists.images.shown(), signingPortId)
}
