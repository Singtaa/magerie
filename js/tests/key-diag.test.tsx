// The dev-build key log (#767): what reaches the file, and what must not.
//
// Bracket keys died "after a while" and nobody could reproduce it, so a
// development build keeps a log of every key-down: who took it, or why nobody
// did, and how late it arrived. It is on by default there, so it must never
// record what someone types into a field or a Terminal (license keys, API
// keys, passwords): those lines carry only the fact that a field had focus.

import React, { useCallback, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { View } from "magerie-react"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useShortcut } from "../src/keybindings"
import { startKeyDiagLog } from "../src/keybindings"
import { _stopKeyDiagLogForTests } from "../src/keybindings/testing"
import { TextInput } from "../src/components"

const registry = new CommandRegistry<{ timestamp: number }>()
let brackets = 0

function Inner() {
    const [value, setValue] = useState("")
    useShortcut("[", useCallback(() => { brackets++ }, []), { scope: "app" })
    return (
        <View style={{ flex: 1, padding: 20 }}>
            <TextInput testID="kd-input" value={value} onChangeText={setValue} style={{ width: 160, height: 24 }} />
            <View testID="kd-outside" focusable={true} style={{ width: 200, height: 100 }} />
        </View>
    )
}

function Harness() {
    const getContext = useCallback(() => ({ timestamp: 0 }), [])
    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <Inner />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function settle() {
    flushAll()
    advanceFrames(2)
    flushAll()
}

describeIf(magerie.isDevBuild === true, "dev-build key log (#767)", () => {
    test("records shortcut keys, withholds keys typed into a field, keeps the previous launch's log", () => {
        const fs = magerie.fs
        const dir = fs.join(fs.tempDir, `magerie-key-diag-test-${Date.now()}`)
        expect(fs.mkdir(dir, true).ok).toBe(true)
        const path = fs.join(dir, "key-diag.log")
        expect(fs.writeFile(path, "earlier launch\n").ok).toBe(true)
        brackets = 0
        mountTestHarness(<Harness />)
        settle()
        startKeyDiagLog(dir)
        try {
            // A shortcut key outside any field: recorded with what took it.
            magerie.injectKey("[", "BracketLeft")
            settle()
            expect(brackets).toBe(1)     // liveness: the key reached the handler
            // Typing into a field: none of it may be recorded.
            expect(magerie.setFocusByTestId("kd-input")).toBe(true)
            settle()
            for (const [k, c] of [["q", "KeyQ"], ["7", "Digit7"], ["[", "BracketLeft"]]) {
                magerie.injectKey(k, c)
                settle()
            }
            expect(brackets).toBe(1)     // [ went into the field, not the shortcut
            magerie.setFocusByTestId("kd-outside")
            settle()
            magerie.injectKey("[", "BracketLeft")
            settle()
            expect(brackets).toBe(2)
        } finally {
            _stopKeyDiagLogForTests()
        }
        const read = fs.readFile(path)
        expect(read.ok).toBe(true)
        const lines = (read.ok ? read.value : "").split("\n").filter(l => l.includes("[KEY-DIAG]"))
        expect(lines.length).toBe(5)
        expect(lines.filter(l => l.includes("\"[\" BracketLeft -> callback ")).length).toBe(2)
        const typed = lines.filter(l => l.includes("(key withheld) -> text input focused"))
        expect(typed.length).toBe(3)
        for (const l of typed) {
            expect(l.includes("\"q\"") || l.includes("\"7\"") || l.includes("KeyQ") || l.includes("Digit7") || l.includes("Bracket")).toBe(false)
        }
        const prev = fs.readFile(fs.join(dir, "key-diag.prev.log"))
        expect(prev.ok && prev.value).toBe("earlier launch\n")
        fs.deleteRecursive(dir)
    })
})
