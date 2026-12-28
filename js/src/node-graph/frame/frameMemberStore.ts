// The frame domain's member state, outside React (#926 A10,
// docs/frame-member-store-design.md): one store per NodeGraph, as
// interactionStore holds the node selection. It holds the member lists
// (paths, groups, images, texts, each a PropMirror of the graph's), the
// member selection with the text in inline edit, the joint box's live
// channel, a Frame drag's member offsets and carry, a member gesture's live
// transform, a Frame's params mid-gesture, the membership version with each
// Frame's member stamp, the text members' laid-out rects, and the values
// made late in the board's render that its earlier code reads (the commands, the state
// data, the transform box flag, the image textures, and the host's handlers
// and the image members' add and snapshot, which core reaches through the
// Frame port, createFrameBoardPort).
// The selection's rules live here, in select, replace and clear: a plain pick
// replaces the whole member selection, an additive one mixes kinds. The
// selection holds only members the board shows: pruneSelection drops the
// rest whenever the lists change. The removals write one kind through a
// setter shaped like useState's.

import type { SetStateAction } from "react"
import { createPropMirror } from "../hooks/propMirror"
import { createJointLiveChannel } from "./jointLive"
import { createFrameDragCarry } from "./frameDragCarry"
import { createValueChannel } from "./valueChannel"
import { createFrameMemberStamps } from "./frameSlotStamp"
import type { FrameImageElement, TextObject, VectorGroup, VectorPath } from "../../graph-model"
import type { FrameDragOffsets, FrameMemberIds, FrameMemberKind, FrameMemberSelection, FrameMemberStore, LiveFrameParams, LiveMemberTransform } from "./types"

const KINDS = ["paths", "images", "groups", "texts"] as const

export function createFrameMemberStore(): FrameMemberStore {
    let selection: FrameMemberSelection = { paths: new Set(), images: new Set(), groups: new Set(), texts: new Set(), editingText: null }
    const listeners = new Set<() => void>()
    const notify = () => { for (const listener of [...listeners]) listener() }
    const setter = (kind: FrameMemberKind) => (update: SetStateAction<Set<string>>) => {
        const prev = selection[kind]
        const next = typeof update === "function" ? update(prev) : update
        if (next === prev) return
        selection = { ...selection, [kind]: next }
        notify()
    }
    // One notify for the whole write. A kind that stays empty keeps its set.
    const write = (next: (kind: FrameMemberKind, prev: Set<string>) => Set<string>) => {
        const changed: Partial<Record<FrameMemberKind, Set<string>>> = {}
        for (const kind of KINDS) {
            const set = next(kind, selection[kind])
            if (set !== selection[kind]) changed[kind] = set
        }
        if (Object.keys(changed).length === 0) return
        selection = { ...selection, ...changed }
        notify()
    }
    const replace = (ids: FrameMemberIds, additive = false) => write((kind, prev) => {
        const add = [...(ids[kind] ?? [])]
        if (additive) return add.length === 0 ? prev : new Set([...prev, ...add])
        return add.length === 0 && prev.size === 0 ? prev : new Set(add)
    })
    const lists = {
        paths: createPropMirror<VectorPath[]>(),
        groups: createPropMirror<VectorGroup[]>(),
        images: createPropMirror<FrameImageElement[]>(),
        texts: createPropMirror<TextObject[]>(),
    }
    const dragOffsets = createValueChannel<FrameDragOffsets>(null)
    const textRectsVersion = createValueChannel(0)
    const membership = createValueChannel(0)
    return {
        lists,
        getSelection: () => selection,
        select: (kind, id, additive = false) => {
            if (!additive || !id) { replace(id ? { [kind]: [id] } : {}); return }
            write((k, prev) => {
                if (k !== kind) return prev
                const next = new Set(prev)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                return next
            })
        },
        replace,
        clear: () => write((_, prev) => (prev.size === 0 ? prev : new Set())),
        hasSelection: () => KINDS.some(kind => selection[kind].size > 0),
        setSelectedPaths: setter("paths"),
        setSelectedImages: setter("images"),
        setSelectedGroups: setter("groups"),
        setSelectedTexts: setter("texts"),
        setEditingText: update => {
            const next = typeof update === "function" ? update(selection.editingText) : update
            if (next === selection.editingText) return
            selection = { ...selection, editingText: next }
            notify()
        },
        pruneSelection: lists => {
            let next = selection
            for (const kind of KINDS) {
                const set = selection[kind]
                if (set.size === 0) continue
                const held = new Set(lists[kind].map(x => x.id))
                if ([...set].every(id => held.has(id))) continue
                next = { ...next, [kind]: new Set([...set].filter(id => held.has(id))) }
            }
            if (next === selection) return
            selection = next
            notify()
        },
        subscribe: listener => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
        jointLive: createJointLiveChannel(),
        dragOffsets,
        dragCarry: createFrameDragCarry(lists, dragOffsets),
        selectionRefs: {
            paths: { get current() { return selection.paths } },
            images: { get current() { return selection.images } },
            groups: { get current() { return selection.groups } },
            texts: { get current() { return selection.texts } },
            editingText: { get current() { return selection.editingText } },
        },
        liveTransform: createValueChannel<LiveMemberTransform | null>(null),
        liveParams: createValueChannel<LiveFrameParams | null>(null),
        membership,
        bumpMembership: () => membership.set(v => v + 1),
        memberStamps: createFrameMemberStamps(lists),
        textRects: { ref: { current: new Map() }, version: textRectsVersion, bump: () => textRectsVersion.set(v => v + 1) },
        commands: { current: null },
        stateData: { current: undefined },
        transformUp: { current: false },
        imageTextures: { current: new Map() },
        host: { current: null },
        imageDrop: { current: null },
    }
}
