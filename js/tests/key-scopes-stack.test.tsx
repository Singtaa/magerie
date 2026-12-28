// The keybinding scope stack (hotkeys Phase 2 slice A, the review's 6.1): a
// key walks the pushed scopes top-down and the first live binding takes it.
// - Scopes rank by kind, text > overlay:* > edit:* > members > node:* >
//   board > app, whatever order they were pushed in; within a kind the
//   newest push is on top.
// - A modal scope stops the walk below it, except for app.
// - A binding in a scope that is not pushed is not there.
// - `app` needs no push: every walk reaches it, last. Inside one scope the
//   newest registration runs first.
// - A binding's `when` is asked once per press.

import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useKeybindingsCommands, useModalKeys, useScope, useShortcut } from "../src/keybindings"
import type { KeybindingsCommandsValue, ScopeId } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

let ran: string[] = []

interface BindProps {
    label: string
    chord?: string
    scope: ScopeId
    when?: () => boolean
    fanOut?: string
}

function Bind({ label, chord = "K", scope, when, fanOut }: BindProps) {
    useShortcut(chord, () => { ran.push(label) }, { scope, when, fanOut })
    return null
}

function Scope({ id, active = true, modal }: { id: ScopeId; active?: boolean; modal?: boolean }) {
    useScope(id, active, { modal })
    return null
}

function Modal() {
    useModalKeys()
    return null
}

let kb: KeybindingsCommandsValue | null = null

function Probe() {
    kb = useKeybindingsCommands()
    return null
}

/** Children that a test can swap after mount. */
let setChildren: ((c: React.ReactNode) => void) | null = null

function Host({ initial }: { initial: React.ReactNode }) {
    const [children, set] = useState<React.ReactNode>(initial)
    setChildren = set
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <Probe />
                {children}
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mount(children: React.ReactNode) {
    mountTestHarness(<Host initial={children} />)
    flushAll()
}

function swap(children: React.ReactNode) {
    setChildren!(children)
    flushAll()
}

function press(k = "k", code = "KeyK"): string[] {
    ran = []
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(1)
    return ran
}

describe("the key walks the scope stack top-down", () => {
    beforeEach(() => { ran = [] })

    test("a higher scope's binding shadows a lower one's, and popping it hands the key down", () => {
        mount(<>
            <Scope id="board" />
            <Scope id="members" />
            <Bind label="board" scope="board" />
            <Bind label="members" scope="members" />
        </>)
        expect(press()).toEqual(["members"])
        swap(<>
            <Scope id="board" />
            <Bind label="board" scope="board" />
            <Bind label="members" scope="members" />
        </>)
        expect(press()).toEqual(["board"])
    })

    test("scopes rank by kind, not by push order", () => {
        mount(<>
            <Scope id="app" />
            <Scope id="members" />
            <Scope id="node:flipbook" />
            <Scope id="board" />
            <Bind label="app" scope="app" />
            <Bind label="board" scope="board" />
            <Bind label="node" scope="node:flipbook" />
            <Bind label="members" scope="members" />
        </>)
        expect(kb!.getScopes()).toEqual(["members", "node:flipbook", "board", "app"])
        expect(press()).toEqual(["members"])
    })

    test("within a kind the newest push is on top", () => {
        mount(<>
            <Scope id="overlay:first" />
            <Bind label="first" chord="Escape" scope="overlay:first" />
        </>)
        swap(<>
            <Scope id="overlay:first" />
            <Bind label="first" chord="Escape" scope="overlay:first" />
            <Scope id="overlay:second" />
            <Bind label="second" chord="Escape" scope="overlay:second" />
        </>)
        expect(kb!.getScopes()).toEqual(["overlay:second", "overlay:first"])
        expect(press("Escape", "Escape")).toEqual(["second"])
    })

    test("a binding whose scope is not pushed is not there: the key goes to the next one", () => {
        mount(<>
            <Scope id="board" />
            <Bind label="members" scope="members" />
            <Bind label="board" scope="board" />
        </>)
        expect(press()).toEqual(["board"])
    })

    test("useScope with active false pushes nothing", () => {
        mount(<>
            <Scope id="board" />
            <Scope id="members" active={false} />
            <Bind label="members" scope="members" />
            <Bind label="board" scope="board" />
        </>)
        expect(kb!.getScopes()).toEqual(["board"])
        expect(press()).toEqual(["board"])
    })

    test("a when that is false passes the key to the next scope, asked once per press", () => {
        let asked = 0
        mount(<>
            <Scope id="board" />
            <Scope id="members" />
            <Bind label="members" scope="members" when={() => { asked++; return false }} />
            <Bind label="board" scope="board" />
        </>)
        expect(press()).toEqual(["board"])
        expect(asked).toBe(1)
    })

    test("app needs no push and runs last: under every pushed scope", () => {
        mount(<Bind label="app" scope="app" />)
        expect(kb!.getScopes()).toEqual([])
        expect(press()).toEqual(["app"])
        swap(<>
            <Bind label="app" scope="app" />
            <Scope id="board" />
            <Bind label="board" scope="board" />
        </>)
        expect(press()).toEqual(["board"])
    })

    test("inside one scope the newest registration runs first", () => {
        mount(<>
            <Bind label="older" scope="app" />
            <Bind label="newer" scope="app" />
        </>)
        expect(press()).toEqual(["newer"])
        swap(<>
            <Bind label="older" scope="app" />
            <Bind label="newer" scope="app" />
            <Bind label="newest" scope="app" />
        </>)
        expect(press()).toEqual(["newest"])
    })

    test("a fan-out group in a node scope runs every live member once", () => {
        mount(<>
            <Scope id="node:flipbook" />
            <Bind label="fb1" scope="node:flipbook" fanOut="flipbook" />
            <Bind label="fb2" scope="node:flipbook" fanOut="flipbook" />
            <Bind label="board" scope="board" />
        </>)
        expect([...press()].sort()).toEqual(["fb1", "fb2"])
    })

    test("a fan-out member whose when is false is left out, and asked once", () => {
        let asked = 0
        mount(<>
            <Scope id="node:flipbook" />
            <Bind label="fb2" scope="node:flipbook" fanOut="flipbook" />
            <Bind label="fb1" scope="node:flipbook" fanOut="flipbook" when={() => { asked++; return false }} />
        </>)
        expect(press()).toEqual(["fb2"])
        expect(asked).toBe(1)
    })
})

describe("a modal scope stops the walk", () => {
    beforeEach(() => { ran = [] })

    test("under a modal overlay, board and members keys go quiet; the overlay's and app's run", () => {
        mount(<>
            <Scope id="app" />
            <Scope id="board" />
            <Scope id="members" />
            <Scope id="overlay:dialog" modal />
            <Bind label="members" scope="members" />
            <Bind label="board" scope="board" chord="B" />
            <Bind label="app" scope="app" chord="H" />
            <Bind label="dialog" scope="overlay:dialog" chord="Escape" />
        </>)
        expect(kb!.getScopes()).toEqual(["overlay:dialog", "members", "board", "app"])
        expect(press()).toEqual([])
        expect(press("b", "KeyB")).toEqual([])
        expect(press("h", "KeyH")).toEqual(["app"])
        expect(press("Escape", "Escape")).toEqual(["dialog"])
    })

    test("a scope pushed above a modal still runs (a menu over a dialog)", () => {
        mount(<>
            <Scope id="overlay:dialog" modal />
            <Scope id="overlay:menu" />
            <Bind label="dialog" scope="overlay:dialog" chord="Escape" />
            <Bind label="menu" scope="overlay:menu" chord="Escape" />
        </>)
        expect(press("Escape", "Escape")).toEqual(["menu"])
    })

    test("useModalKeys is a modal scope: the board's keys go quiet", () => {
        mount(<>
            <Scope id="board" />
            <Bind label="board" scope="board" />
            <Modal />
        </>)
        expect(press()).toEqual([])
        swap(<>
            <Scope id="board" />
            <Bind label="board" scope="board" />
        </>)
        expect(press()).toEqual(["board"])
    })
})
