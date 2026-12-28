// A held key's repeats, and keys an IME is composing. A registration with
// `repeat: false` runs once per press: its repeats pass on, as if it were
// not there. A command keeps its own policy under a remap. While an IME
// composes, no shortcut takes the key.

import React, { useCallback } from "react"
import { View } from "magerie-react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { CommandProvider, CommandRegistry, createCommand } from "../src/commands"
import { KeybindingsProvider, useShortcut } from "../src/keybindings"

interface Ctx { timestamp: number; runs: number }

/** One key-down: a first press, a repeat of a held key, or a key an IME is composing. */
function press(key: string, code: string, { repeat = false, composing = false } = {}) {
    magerie.injectKeyboardEvent("down", key, code, 0, composing, repeat)
    flushAll()
    advanceFrames(1)
}
/** A command that counts its runs on the context. */
const counting = (type: string) => createCommand<Ctx, null>({ type, label: type, payload: null, execute: c => { c.runs++ }, undo: () => {} })
function release(key: string, code: string) {
    magerie.injectKeyboardEvent("up", key, code, 0)
    flushAll()
}

describe("key repeat and IME", () => {
    let registry: CommandRegistry<Ctx>
    const ctx: { current: Ctx } = { current: { timestamp: 0, runs: 0 } }
    const calls: Record<string, number> = {}
    const count = (id: string) => () => { calls[id] = (calls[id] ?? 0) + 1 }

    beforeEach(() => {
        registry = new CommandRegistry<Ctx>()
        ctx.current = { timestamp: Date.now(), runs: 0 }
        for (const k of Object.keys(calls)) delete calls[k]
    })

    function Keys({ children }: { children: React.ReactNode }) {
        const getContext = useCallback(() => ctx.current, [])
        return (
            <CommandProvider getContext={getContext} registry={registry}>
                <KeybindingsProvider>{children}</KeybindingsProvider>
            </CommandProvider>
        )
    }
    function mount(el: React.ReactNode) {
        mountTestHarness(<Keys><View testID="keys" />{el}</Keys>)
        advanceFrames(2)
    }

    test("a callback with repeat: false runs once per press; a default one repeats", () => {
        function Uses() {
            useShortcut("N", count("once"), { scope: "app", repeat: false })
            useShortcut("M", count("held"), { scope: "app" })
            return null
        }
        mount(<Uses />)
        press("n", "KeyN")
        press("n", "KeyN", { repeat: true })
        press("n", "KeyN", { repeat: true })
        release("n", "KeyN")
        press("m", "KeyM")
        press("m", "KeyM", { repeat: true })
        press("m", "KeyM", { repeat: true })
        expect(calls.once).toBe(1)
        expect(calls.held).toBe(3)
        // The next press runs again.
        press("n", "KeyN")
        expect(calls.once).toBe(2)
    })

    test("a skipped repeat passes on to the next registration of the key", () => {
        function Uses() {
            // The newest registration in a scope runs first: "upper" is last.
            useShortcut("N", count("lower"), { scope: "app" })
            useShortcut("N", count("upper"), { scope: "app", repeat: false })
            return null
        }
        mount(<Uses />)
        press("n", "KeyN")
        press("n", "KeyN", { repeat: true })
        expect(calls.upper).toBe(1)
        expect(calls.lower).toBe(1)
    })

    test("a command with repeat: false runs once per press", () => {
        registry.register({ type: "test.toggle", label: "Toggle", shortcut: "X", repeat: false, factory: () => counting("test.toggle") })
        mount(null)
        press("x", "KeyX")
        press("x", "KeyX", { repeat: true })
        press("x", "KeyX", { repeat: true })
        expect(ctx.current.runs).toBe(1)
    })

    test("while an IME composes, no shortcut takes the key", () => {
        registry.register({ type: "test.step", label: "Step", shortcut: "S", factory: () => counting("test.step") })
        function Uses() {
            useShortcut("N", count("n"), { scope: "app" })
            return null
        }
        mount(<Uses />)
        press("n", "KeyN", { composing: true })
        press("s", "KeyS", { composing: true })
        expect(calls.n ?? 0).toBe(0)
        expect(ctx.current.runs).toBe(0)
        press("n", "KeyN")
        press("s", "KeyS")
        expect(calls.n).toBe(1)
        expect(ctx.current.runs).toBe(1)
    })
})
