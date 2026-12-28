// Cmd+G groups the selected Frame members and Cmd+Shift+G ungroups the
// selected groups (Figma's keys). They are callback shortcuts, so they run
// ahead of the board's commands on the same keys (Convert to Subgraph, Export
// Open Ports), and they stand down only when a board node other than the
// members' own Frames is selected: then those commands run as before. Node
// selection lives in the interaction store, which never renders NodeGraph,
// so a small child that subscribes to it registers the keys (#793).

import React, { memo, useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import { generateGuid } from "../../graph-model"
import type { VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { useMemberKey } from "../nodeKeys"
import type { VectorMemberAction } from "../types"
import type { FrameMemberStore } from "./types"
import { groupSelection } from "./vectorFrameOps"
import { useSelectionSet, type NodeInteractionStore } from "../interactionStore"

export interface UseMemberGroupKeysOptions {
    interactionStore: NodeInteractionStore
    selectedVectorPathIdsRef: MutableRefObject<Set<string>>
    selectedFrameImageIdsRef: MutableRefObject<Set<string>>
    selectedTextObjectIdsRef: MutableRefObject<Set<string>>
    selectedFrameGroupIds: ReadonlySet<string>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    textsRef: MutableRefObject<TextObject[]>
    vectorGroupsRef: MutableRefObject<VectorGroup[]>
    memberStore: FrameMemberStore
    handleVectorMemberAction: (action: VectorMemberAction) => void
}

/** The element that holds the keys: render it once, anywhere on the board. */
export function useMemberGroupKeys(options: UseMemberGroupKeysOptions): React.ReactElement {
    const o = useRef(options); o.current = options

    const selectedIds = useCallback(() => {
        const s = o.current
        return new Set([...s.selectedVectorPathIdsRef.current, ...s.selectedFrameImageIdsRef.current, ...s.selectedTextObjectIdsRef.current, ...s.selectedFrameGroupIds])
    }, [])

    const group = useCallback(() => {
        const s = o.current
        const lists = { paths: s.vectorPathsRef.current, groups: s.vectorGroupsRef.current, images: s.frameImagesRef.current, texts: s.textsRef.current }
        const made = groupSelection(lists, selectedIds(), { id: generateGuid(), name: "Group" })
        if (made === "frames") {
            if (magerie.progress) magerie.progress.done(magerie.progress.start("Group members of one Frame", 1))
            return
        }
        if (!made) return
        s.handleVectorMemberAction({ type: "createVectorGroup", ...made })
        s.memberStore.replace({ groups: [made.group.id] })
    }, [selectedIds])

    const ungroup = useCallback(() => {
        const s = o.current
        const ids = [...s.selectedFrameGroupIds].filter(id => s.vectorGroupsRef.current.some(g => g.id === id))
        if (ids.length === 0) return
        // What was inside is selected after: read before the groups go.
        const parents = new Set(ids)
        const under = <T extends { id: string; parentId?: string }>(items: readonly T[]) => new Set(items.filter(x => x.parentId !== undefined && parents.has(x.parentId)).map(x => x.id))
        const paths = under(s.vectorPathsRef.current), images = under(s.frameImagesRef.current), texts = under(s.textsRef.current)
        const groups = under(s.vectorGroupsRef.current.filter(g => !parents.has(g.id)))
        for (const groupId of ids) s.handleVectorMemberAction({ type: "ungroupVectorGroup", groupId })
        s.memberStore.replace({ paths, images, texts, groups })
    }, [])

    // The Frames of what is selected: a string, so the child's memo holds.
    const s = options
    const frameOf = new Map<string, string | undefined>()
    for (const list of [s.vectorPathsRef.current, s.frameImagesRef.current, s.textsRef.current, s.vectorGroupsRef.current]) {
        for (const x of list) frameOf.set(x.id, x.frameId ?? undefined)
    }
    const frames = new Set<string>()
    for (const id of selectedIds()) { const f = frameOf.get(id); if (f) frames.add(f) }
    const memberFrames = [...frames].sort().join("\n")

    return <GroupKeys store={s.interactionStore} memberFrames={memberFrames} group={group} ungroup={ungroup} />
}

const GroupKeys = memo(function GroupKeys(props: {
    store: NodeInteractionStore
    /** The selected members' Frame ids, newline-joined; "" when none. */
    memberFrames: string
    group: () => void
    ungroup: () => void
}): null {
    const nodes = useSelectionSet(props.store)
    const frames = props.memberFrames === "" ? [] : props.memberFrames.split("\n")
    const enabled = frames.length > 0 && [...nodes].every(id => frames.includes(id))
    useMemberKey("members.group", props.group, { enabled })
    useMemberKey("members.ungroup", props.ungroup, { enabled })
    return null
})
