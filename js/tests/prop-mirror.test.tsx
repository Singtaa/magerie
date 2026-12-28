// usePropMirror: NodeGraph's local copy of its graph (#922; #950 removes it).
// A new prop replaces the local value with no second render; a write wins
// until a newer prop arrives (a prop handed back counts as newer); an interim
// gesture (hold) keeps its value. Each case runs twice: on the hook, and on a
// mirror held outside the component as the Frame member store holds its lists
// (hooks/propMirror.ts).

import React, { useRef, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { batchedUpdates } from "../src/reconciler"
import { usePropMirror, createPropMirror, useMirroredProp } from "../src/node-graph/hooks"

interface Rig {
    value: () => string
    renders: () => number
    /** The host hands down a new prop (a new key). */
    hand: (prop: string) => void
    /** The host hands down the i-th prop object again (undo: the exact earlier graph). */
    handBack: (i: number) => void
    write: (update: string | ((prev: string) => string)) => void
    /** No flush: for writes inside one batch. */
    raw: { hand: (prop: string) => void; write: (update: string | ((prev: string) => string)) => void }
    setHold: (on: boolean) => void
    /** The hold let go (NodeGraph's releaseGraphHold), with no write after. */
    release: () => void
}

type Source = "hook" | "store"

function mount(source: Source): Rig {
    let renders = 0
    let hold = false
    const api: { hand?: (p: string) => void; handBack?: (i: number) => void; write?: (u: string | ((p: string) => string)) => void; value?: string; released?: () => void } = {}
    const store = createPropMirror<string>()
    // One per mount, so each Mirror calls the same hooks every render.
    const useValue = source === "hook"
        ? (prop: { text: string }) => usePropMirror<string>(prop, prop.text, () => hold)
        : (prop: { text: string }) => [useMirroredProp(store, prop, prop.text, () => hold), store.set, store] as const
    function Mirror({ prop }: { prop: { text: string } }) {
        renders++
        const [value, setValue, mirror] = useValue(prop)
        api.write = setValue
        api.released = mirror.released
        api.value = value
        return <View testID="prop-mirror" />
    }
    function Host() {
        const [prop, setProp] = useState({ text: "p0" })
        const handed = useRef([prop]).current
        api.hand = (text) => { const p = { text }; handed.push(p); setProp(p) }
        api.handBack = (i) => setProp(handed[i])
        return <Mirror prop={prop} />
    }
    mountTestHarness(<Host />)
    flushAll()
    return {
        value: () => api.value!,
        renders: () => renders,
        hand: (p) => { api.hand!(p); flushAll() },
        handBack: (i) => { api.handBack!(i); flushAll() },
        write: (u) => { api.write!(u); flushAll() },
        raw: { hand: (p) => api.hand!(p), write: (u) => api.write!(u) },
        setHold: (on) => { hold = on },
        release: () => { hold = false; api.released!(); flushAll() },
    }
}

for (const source of ["hook", "store"] as const) describe(`usePropMirror (${source})`, () => {
    test("a new prop replaces the value in one render", () => {
        const r = mount(source)
        const before = r.renders()
        r.hand("p1")
        expect({ value: r.value(), renders: r.renders() - before }).toEqual({ value: "p1", renders: 1 })
    })

    test("a write wins until the next prop", () => {
        const r = mount(source)
        r.write("local")
        expect(r.value()).toBe("local")
        r.hand("p1")
        expect(r.value()).toBe("p1")
    })

    // Undo hands back the exact graph a drag wrote under: the drag must not
    // come back with it.
    test("a prop handed back replaces a write made under it", () => {
        const r = mount(source)
        r.write("drag")
        r.hand("p1")
        // Liveness: the history's commit replaced the drag.
        expect(r.value()).toBe("p1")
        r.handBack(0)
        expect(r.value()).toBe("p0")
    })

    test("functional writes in one batch chain", () => {
        const r = mount(source)
        batchedUpdates(() => {
            r.raw.write(v => v + "a")
            r.raw.write(v => v + "b")
        })
        flushAll()
        expect(r.value()).toBe("p0ab")
    })

    test("a write made before a prop arrives in the same batch loses to it", () => {
        const r = mount(source)
        batchedUpdates(() => {
            r.raw.write("local")
            r.raw.hand("p1")
        })
        flushAll()
        expect(r.value()).toBe("p1")
    })

    test("a gesture's value survives a prop that arrives during it", () => {
        const r = mount(source)
        r.setHold(true)
        r.write("drag")
        r.hand("p1")
        expect(r.value()).toBe("drag")
        // Written after p1 arrived: it stays past the gesture, until a newer prop.
        r.write("drag2")
        r.setHold(false)
        r.write(v => v)
        expect(r.value()).toBe("drag2")
        r.hand("p1")   // the same text, a new key: the gesture's final graph
        expect(r.value()).toBe("p1")
    })

    test("a cancelled gesture shows the latest prop once it ends", () => {
        const r = mount(source)
        r.setHold(true)
        r.write("drag")
        r.hand("p1")
        // Liveness: the gesture held its value through p1.
        expect(r.value()).toBe("drag")
        // No final write or prop: the gesture was cancelled. The next render
        // shows p1; the old sync effect kept "drag" until a later graph.
        r.setHold(false)
        r.write(v => v)
        expect(r.value()).toBe("p1")
    })

    test("a hold let go shows the prop that arrived while it held, with no write or prop after", () => {
        const r = mount(source)
        r.setHold(true)
        r.hand("p1")
        // Liveness: held, the board kept what it showed.
        expect(r.value()).toBe("p0")
        // A gesture's final write repeats its last interim one: no new prop
        // follows. Letting go renders p1 (it waited for the next render).
        r.release()
        expect(r.value()).toBe("p1")
    })

    test("a hold let go keeps a write made under the latest prop", () => {
        const r = mount(source)
        r.setHold(true)
        r.hand("p1")
        r.write("drag")
        r.release()
        expect(r.value()).toBe("drag")
    })

    test("a gesture that starts after a newer prop builds on it, not on an older write", () => {
        const r = mount(source)
        r.write("local")
        r.hand("p1")
        // Liveness: the newer prop replaced the write, with no write since
        // (an agent's edit lands this way).
        expect(r.value()).toBe("p1")
        // A gesture starts: its first write builds on what the board showed.
        r.setHold(true)
        r.write(v => v + "+drag")
        expect(r.value()).toBe("p1+drag")
    })
})

// shown(): the value the last render showed, as a ref copied at render holds
// it, so gesture code that read a ref twin reads the same value (the Frame
// drag carry's snapshot, #926 A10 4a).
describe("createPropMirror: shown", () => {
    test("the last render's value: a write shows from the render after it", () => {
        const mirror = createPropMirror<string>()
        const none = mirror.shown()
        const key = {}
        mirror.sync(key, "p0", () => false)
        mirror.set("local")
        const beforeRender = mirror.shown()
        mirror.sync(key, "p0", () => false)
        expect({ none, beforeRender, after: mirror.shown() }).toEqual({ none: undefined, beforeRender: "p0", after: "local" })
    })
})
