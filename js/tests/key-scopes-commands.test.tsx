// Commands walk with the callbacks (hotkeys Phase 2 slice F1): a command's
// shortcut lives in its scope (`board`, or `app` by default), and one walk
// takes the callbacks and the command on a chord by scope place. Inside one
// scope the callbacks go first. A scope the walk does not reach (no board
// mounted, or a modal over it) takes the command out; `app` is always
// reached. A remapped chord keeps its command's scope.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, pressKey } from "./framework"
import { View } from "../src/components"
import { CommandProvider, CommandRegistry, createCommand } from "../src/commands"
import type { CommandContext, CommandScope } from "../src/commands"
import { KeybindingsProvider, useModalKeys, useScope, useShortcut } from "../src/keybindings"
import type { ScopeId, UserKeybinding } from "../src/keybindings"

const calls: string[] = []

function command(type: string, shortcut: string, scope?: CommandScope, enabled?: () => boolean, scopes?: CommandScope[]) {
    return {
        type, label: type, shortcut, scope, scopes,
        enabled: enabled ? () => enabled() : undefined,
        factory: (json: { type: string; label: string }) => createCommand<CommandContext, {}>({
            type: json.type, label: json.label, payload: {},
            execute: () => { calls.push(type) },
            undo: () => {},
        }),
    }
}

const registry = new CommandRegistry<CommandContext>()
registry.register(command("board.q", "Q", "board"))
registry.register(command("board.w", "W", "board"))
registry.register(command("board.e", "E", "board"))
registry.register(command("app.r", "R"))
registry.register(command("board.y", "Y", "board", () => false))
// The board's and a modal editor's, as the brush size keys are.
registry.register(command("board.u", "U", "board", undefined, ["board", "edit:test"]))

function Keys({ board, modal, edit, callbacks }: { board: boolean; modal: boolean; edit: boolean; callbacks: Array<[string, ScopeId]> }) {
    useScope("board", board)
    useScope("edit:test", edit, { modal: true })
    useModalKeys(modal)
    return <>{callbacks.map(([k, scope]) => <Callback key={`${k}-${scope}`} chord={k} scope={scope} />)}</>
}

function Callback({ chord, scope }: { chord: string; scope: ScopeId }) {
    useShortcut(chord, () => { calls.push(`callback ${chord} ${scope}`) }, { scope })
    return null
}

function mount(o: { board?: boolean; modal?: boolean; edit?: boolean; callbacks?: Array<[string, ScopeId]>; overrides?: UserKeybinding[] } = {}) {
    calls.length = 0
    mountTestHarness(
        <CommandProvider getContext={() => ({ timestamp: Date.now() })} registry={registry}>
            <KeybindingsProvider userOverrides={o.overrides ?? []}>
                <View style={{ flex: 1 }}>
                    <Keys board={o.board ?? true} modal={o.modal ?? false} edit={o.edit ?? false} callbacks={o.callbacks ?? []} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
}

describe("commands walk with the callbacks by scope", () => {
    beforeEach(() => { calls.length = 0 })

    test("a board command beats an app callback on its chord", () => {
        mount({ callbacks: [["Q", "app"]] })
        pressKey("q", "KeyQ")
        expect(calls).toEqual(["board.q"])
    })

    test("inside one scope the callback goes before the command", () => {
        mount({ callbacks: [["W", "board"]] })
        pressKey("w", "KeyW")
        expect(calls).toEqual(["callback W board"])
    })

    test("a command that is not enabled passes the key to a lower callback", () => {
        mount({ callbacks: [["Y", "app"]] })
        pressKey("y", "KeyY")
        expect(calls).toEqual(["callback Y app"])
    })

    test("with no board in the walk, a board command's key passes; an app command still runs", () => {
        mount({ board: false })
        pressKey("e", "KeyE")
        pressKey("r", "KeyR")
        expect(calls).toEqual(["app.r"])
    })

    test("under a modal a board command does not run; an app command does", () => {
        mount({ modal: true })
        pressKey("e", "KeyE")
        pressKey("r", "KeyR")
        expect(calls).toEqual(["app.r"])
    })

    test("a command in two scopes runs from either: under a modal editor that names it, it runs; a board-only one does not", () => {
        mount({ edit: true })
        pressKey("e", "KeyE")
        pressKey("u", "KeyU")
        expect(calls).toEqual(["board.u"])
        mount({ modal: true })
        pressKey("u", "KeyU")
        expect(calls).toEqual([])
        mount()
        pressKey("u", "KeyU")
        expect(calls).toEqual(["board.u"])
    })

    test("a remapped board command keeps its scope", () => {
        const overrides = [{ commandType: "board.e", shortcut: "T", originalShortcut: "E" }]
        mount({ overrides })
        pressKey("t", "KeyT")
        expect(calls).toEqual(["board.e"])
        mount({ overrides, modal: true })
        pressKey("t", "KeyT")
        expect(calls).toEqual([])
    })
})
