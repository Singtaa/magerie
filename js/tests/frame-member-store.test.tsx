// The Frame member store's selection rules, in one place (#926 A10 3b-ii,
// docs/frame-member-store-design.md): a plain pick replaces the whole member
// selection, groups included; Shift toggles one member in its kind and mixes
// kinds; a write of several kinds notifies once; a kind that stays empty
// keeps its set; the board's clear lets go of every kind.

import { describe, test, expect } from "./framework"
import { createFrameMemberStore } from "../src/node-graph/frame"

function rig() {
    const store = createFrameMemberStore()
    let notes = 0
    store.subscribe(() => { notes++ })
    const ids = () => {
        const s = store.getSelection()
        return { paths: [...s.paths], images: [...s.images], groups: [...s.groups], texts: [...s.texts] }
    }
    return { store, ids, notes: () => notes }
}

const NONE = { paths: [], images: [], groups: [], texts: [] }
const ALL = { paths: ["p1"], images: ["i1"], groups: ["g1"], texts: ["t1"] }

describe("frame member store: the selection's rules", () => {
    test("a plain pick replaces every kind, groups included, in one notify", () => {
        const r = rig()
        r.store.replace(ALL)
        const before = r.notes()
        r.store.select("images", "i2")
        expect({ ids: r.ids(), notes: r.notes() - before }).toEqual({ ids: { ...NONE, images: ["i2"] }, notes: 1 })
    })

    test("a pick of no member clears every kind", () => {
        const r = rig()
        r.store.replace(ALL)
        r.store.select("paths", "")
        expect({ ids: r.ids(), any: r.store.hasSelection() }).toEqual({ ids: NONE, any: false })
    })

    test("Shift toggles in its kind and keeps the rest", () => {
        const r = rig()
        r.store.select("paths", "p1")
        r.store.select("texts", "t1", true)
        r.store.select("groups", "g1", true)
        const mixed = r.ids()
        r.store.select("paths", "p1", true)
        expect({ mixed, after: r.ids() }).toEqual({
            mixed: { ...NONE, paths: ["p1"], texts: ["t1"], groups: ["g1"] },
            after: { ...NONE, texts: ["t1"], groups: ["g1"] },
        })
    })

    test("a group pick is a pick like the others", () => {
        const r = rig()
        r.store.replace({ paths: ["p1", "p2"], texts: ["t1"] })
        r.store.select("groups", "g1")
        const plain = r.ids()
        r.store.select("groups", "g2", true)
        expect({ plain, added: r.ids() }).toEqual({ plain: { ...NONE, groups: ["g1"] }, added: { ...NONE, groups: ["g1", "g2"] } })
    })

    test("replace: plain sets exactly what it names, additive adds to each kind", () => {
        const r = rig()
        r.store.replace(ALL)
        r.store.replace({ paths: ["p2"], groups: ["g2"] })
        const plain = r.ids()
        const before = r.notes()
        r.store.replace({ paths: ["p3"], images: ["i3"] }, true)
        expect({ plain, added: r.ids(), notes: r.notes() - before }).toEqual({
            plain: { ...NONE, paths: ["p2"], groups: ["g2"] },
            added: { ...NONE, paths: ["p2", "p3"], images: ["i3"], groups: ["g2"] },
            notes: 1,
        })
    })

    test("a write that changes nothing notifies no one; an empty kind keeps its set", () => {
        const r = rig()
        const images = r.store.getSelection().images
        r.store.select("paths", "")
        r.store.replace({})
        r.store.replace({ paths: [] }, true)
        r.store.clear()
        const quiet = r.notes()
        r.store.select("paths", "p1")
        expect({ quiet, notes: r.notes(), sameImages: r.store.getSelection().images === images })
            .toEqual({ quiet: 0, notes: 1, sameImages: true })
    })

    test("the board's clear takes every kind, in one notify", () => {
        const r = rig()
        r.store.replace(ALL)
        const before = r.notes()
        r.store.clear()
        expect({ ids: r.ids(), any: r.store.hasSelection(), notes: r.notes() - before })
            .toEqual({ ids: NONE, any: false, notes: 1 })
    })

    test("hasSelection: a member of any kind", () => {
        const kinds = ["paths", "images", "groups", "texts"] as const
        const seen = kinds.map(kind => {
            const r = rig()
            const none = r.store.hasSelection()
            r.store.select(kind, "x")
            return { kind, none, one: r.store.hasSelection() }
        })
        expect(seen).toEqual(kinds.map(kind => ({ kind, none: false, one: true })))
    })
})
