// The board's whole Frame element selection (paths, images, texts and, once a
// group is a board selection, groups) as one string (#988), so the Frame body
// reads it from the member store with a selector and a change of anything
// else renders nothing (useSyncExternalStore compares with `===`). Frame Contents
// mirrors it: the single selected member id reads null for 0 members and for
// 2+ alike, so it could not tell a cleared board from a multi-select.

import type { FrameMemberSelection } from "./types"

const SEP = "\n"

/** Sorted, so the same selection always makes the same key. "" is none.
 *  memberSelectionKey builds it: add a new selectable kind as one more set. */
export function frameElementSelectionKey(...idSets: ReadonlySet<string>[]): string {
    const ids: string[] = []
    for (const s of idSets) for (const id of s) ids.push(id)
    return ids.sort().join(SEP)
}

/** The one selected member (path, image or text), or null for none and
 *  for several alike. */
export function singleSelectedMember(sel: FrameMemberSelection): string | null {
    if (sel.paths.size + sel.images.size + sel.texts.size !== 1) return null
    return [...sel.paths, ...sel.images, ...sel.texts][0]
}

/** The selection's key, groups included (frameElementSelectionKey). */
export function memberSelectionKey(sel: FrameMemberSelection): string {
    return frameElementSelectionKey(sel.paths, sel.images, sel.texts, sel.groups)
}

export function frameElementSelectionIds(key: string): string[] {
    return key ? key.split(SEP) : []
}
