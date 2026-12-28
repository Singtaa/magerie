// #709: raw Win32 key messages -> key events, through the REAL WindowProc.
//
// injectKey hands App a ready-made KeyboardEvent, so it can't see the OS-message
// mapping in WinMain. _sendNativeMessageForTests delivers WM_KEYDOWN / WM_CHAR /
// WM_KEYUP exactly as the message loop would (after TranslateMessage), so these
// pin what a text field receives for input that is not an ordinary virtual key:
//
//  - Unicode SendInput (KEYEVENTF_UNICODE: the on-screen keyboard, voice typing,
//    some IMEs, remote and automation input) arrives as a VK_PACKET keydown plus
//    a WM_CHAR. The keydown had no name, was emitted as key "Unknown", and the
//    text field typed that name: "rmi" became "UnknownrUnknownmUnknowni".
//  - A character outside the BMP (emoji from the Win+. panel) is ONE VK_PACKET
//    with TWO WM_CHARs, a UTF-16 surrogate pair; each half was converted alone.
//  - Any other key WinMain has no name for (media / volume keys, the ISO <> key
//    VK_OEM_102) took the same "Unknown" path.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe (message 0), so the suite skips.

import { useState } from "react"
import { View, TextInput } from "magerie-react"
import type { TextInputElement } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hasPrompt } from "./terminal-shell"
import { createGraphNode } from "../src/node-graph"
import { registerUiIcons } from "../src/components"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, click, getText, getTextInputElement } from "./framework"

const WM_KEYDOWN = 0x0100
const WM_KEYUP = 0x0101
const WM_CHAR = 0x0102
const VK_PACKET = 0xE7
// The unnamed key is VK_NONAME, not a media key: a volume, mute or media key
// passed on to DefWindowProc would act on the box's real audio. VK_NONAME has
// no system action.
const VK_NONAME = 0xFC
const VK_OEM_102 = 0xE2
// lParam: repeat count 1; KEYUP adds the previous-state and transition bits.
const DOWN_LPARAM = 1
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_KEY_STATE_FROM_OS = 29
const TEST_KEY_SYNC_AFTER_PIN = 30
const VK_MENU = 0x12
const UP_LPARAM = 0xC0000001

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

// What SendInput(KEYEVENTF_UNICODE) produces for one UTF-16 code unit sequence.
function typeUnicode(units: number[]): void {
    send(WM_KEYDOWN, VK_PACKET, DOWN_LPARAM)
    for (const u of units) send(WM_CHAR, u, DOWN_LPARAM)
    send(WM_KEYUP, VK_PACKET, UP_LPARAM)
}

function input(): TextInputElement {
    return getTextInputElement("win32-key-input")
}

function Harness() {
    const [value, setValue] = useState("")
    return (
        <View style={{ flex: 1, padding: 20 }}>
            <TextInput testID="win32-key-input" value={value} onChangeText={setValue}
                style={{ width: 300, height: 32, fontSize: 14 }} />
        </View>
    )
}

describeIf(canSend, "Win32 key messages reach a text field as typed (#709)", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
        magerie.setFocusByTestId("win32-key-input")
        advanceFrames(1)
    })

    test("liveness: an ordinary WM_CHAR types through the real window procedure", () => {
        send(WM_KEYDOWN, 0x41 /* 'A' */, DOWN_LPARAM)
        send(WM_CHAR, 0x61 /* 'a' */, DOWN_LPARAM)
        send(WM_KEYUP, 0x41, UP_LPARAM)
        expect(input().getText()).toBe("a")
    })

    test("Unicode SendInput (VK_PACKET) types each character once, with no key name", () => {
        for (const ch of "rmi") typeUnicode([ch.charCodeAt(0)])
        expect(input().getText()).toBe("rmi")
    })

    test("a character outside the BMP arrives as one surrogate pair and types once", () => {
        typeUnicode([0xD83D, 0xDE00])   // U+1F600
        expect(input().getText()).toBe("\u{1F600}")
    })

    test("a key WinMain has no name for types nothing", () => {
        send(WM_KEYDOWN, VK_NONAME, DOWN_LPARAM)
        send(WM_KEYUP, VK_NONAME, UP_LPARAM)
        expect(input().getText()).toBe("")
    })

    test("the ISO <> key (VK_OEM_102) types its character and nothing else", () => {
        send(WM_KEYDOWN, VK_OEM_102, DOWN_LPARAM)
        send(WM_CHAR, 0x3C /* '<' */, DOWN_LPARAM)
        send(WM_KEYUP, VK_OEM_102, UP_LPARAM)
        expect(input().getText()).toBe("<")
    })
}, { platformGated: magerie.platform !== "windows" })

// A modifier held on the real keyboard in ANOTHER app reaches this thread's
// GetKeyState through Windows' key-state sync, with the test window in the
// background. The suite's own keys must not read it: with Alt held at the box
// (the laser), every typed letter became Alt+letter and typed nothing (17 Nov
// 2026, measured with a key held in a Terminal). TEST_KEY_STATE_FROM_OS writes
// the thread key state as that sync does; the test senders own the modifiers.
describeIf(canSend, "Win32 key messages: a modifier held in another app", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
        magerie.setFocusByTestId("win32-key-input")
        advanceFrames(1)
    })

    test("a WM_CHAR types while Alt is down on the real keyboard", () => {
        send(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE_FROM_OS, VK_MENU | (1 << 8))
        try {
            send(WM_KEYDOWN, 0x41 /* 'A' */, DOWN_LPARAM)
            send(WM_CHAR, 0x61 /* 'a' */, DOWN_LPARAM)
            send(WM_KEYUP, 0x41, UP_LPARAM)
            expect(input().getText()).toBe("a")
        } finally {
            send(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
        }
    })

    // Alt pressed there while the letter is sent: Windows syncs it in at this
    // thread's next GetKeyState, after the sender pinned the test's modifiers.
    test("a WM_CHAR types when Alt goes down on the real keyboard during the send", () => {
        try {
            send(WM_KEYDOWN, 0x41 /* 'A' */, DOWN_LPARAM)
            send(WM_MAGERIE_TEST_INPUT, TEST_KEY_SYNC_AFTER_PIN, VK_MENU | (1 << 8))
            send(WM_CHAR, 0x61 /* 'a' */, DOWN_LPARAM)
            send(WM_KEYUP, 0x41, UP_LPARAM)
            expect(input().getText()).toBe("a")
        } finally {
            send(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// The key held to talk (magerie.setHoldKey). Its character arrives by WM_CHAR,
// after the keydown, and once more for each repeat: a hold must type none of
// them. _sendOSKeyForTests runs TranslateMessage, so the characters are its own.
const TALK = "Backquote"
const keyDown = (code = TALK) => { expect(magerie._sendOSKeyForTests(code, 0, "down")).toBe(true) }
const keyUp = (code = TALK) => { expect(magerie._sendOSKeyForTests(code, 0, "up")).toBe(true) }

/** The talk key down, five repeats, up. */
function hold(): void {
    for (let i = 0; i < 6; i++) keyDown()
    keyUp()
}

describeIf(canSend, "Win32 key messages: the key held to talk", () => {
    let phases: string[] = []
    /** What the handler answers when the key comes up: true for a hold, false for a tap. */
    let isHold = true
    let takes = true

    beforeEach(() => {
        phases = []
        isHold = true
        takes = true
        magerie.setHoldKey(TALK, (phase) => {
            phases.push(phase)
            return phase === "up" ? isHold : phase === "down" ? takes : phase !== "other"
        })
    })
    afterEach(() => {
        magerie.injectWindowDeactivate()
        magerie.setHoldKey(null)
    })

    function field(): void {
        mountTestHarness(<Harness />)
        magerie.setFocusByTestId("win32-key-input")
        advanceFrames(1)
    }

    test("in a text field a hold types nothing, a tap types one character on the way up", () => {
        field()
        hold()
        expect(phases).toEqual(["down", "up"])
        expect(input().getText()).toBe("")
        isHold = false
        keyDown()
        expect(input().getText()).toBe("")
        keyUp()
        expect(input().getText()).toBe("`")
        // Typed fast, one key over the other: the order holds.
        keyDown()
        keyDown("KeyA")
        keyUp()
        keyUp("KeyA")
        expect(input().getText()).toBe("``a")
        // Declined at the keydown: the key is as it always was.
        takes = false
        keyDown()
        expect(input().getText()).toBe("``a`")
        keyUp()
    })

    test("a take notes no text for a hold, and a tap's character once", () => {
        const dir = magerie.fs.join(magerie.fs.processCacheDir("win32-hold-key"), `case-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        field()
        const record = magerie.record!
        expect(record.start({ path: magerie.fs.join(dir, "keys.mgr") }).ok).toBe(true)
        let path = ""
        try {
            hold()
            isHold = false
            keyDown()
            keyUp()
            keyDown("KeyA")
            keyUp("KeyA")
        } finally {
            record.stop("call")
            path = record._finishEndingForTests!()!.path
        }
        const read = record.rows(path, "input")
        if (!read.ok) throw new Error(read.error)
        const rows = read.rows as unknown as Record<string, unknown>[]
        expect(rows.filter((r) => r.k === "text").map((r) => r.text)).toEqual(["`", "a"])
        expect(rows.filter((r) => r.k === "key" && r.e === "down").map((r) => r.code)).toEqual([TALK, "KeyA"])
        expect(input().getText()).toBe("`a")
    })

    test("a Terminal's shell gets nothing of a hold, and a tap's character once", { timeout: 60000 }, async () => {
        registerUiIcons()
        const node = createGraphNode({ type: "terminal", id: "term-1", x: 20, y: 20 })
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
        advanceFrames(2)
        click("terminal-start-term-1")
        const real = async (label: string, ok: () => boolean) => {
            for (let i = 0; i < 500 && !ok(); i++) { await new Promise<void>((r) => setTimeout(r, 30)); advanceFrames(1) }
            if (!ok()) throw new Error(`waited for ${label}`)
        }
        await real("the session", () => getText("terminal-debug-session-term-1") !== "")
        const id = getText("terminal-debug-session-term-1") as string
        const screen = () => magerie.terminal.debugGetScreenText(id) ?? ""
        try {
            await real("the prompt", () => hasPrompt(screen()))
            click("terminal-view-term-1")
            await real("the keyboard", () => magerie.getFocusedTestId() === "terminal-view-term-1")
            keyDown("KeyQ")
            keyUp("KeyQ")
            hold()
            isHold = false
            keyDown()
            keyUp()
            keyDown("KeyZ")
            keyUp("KeyZ")
            // Everything sent before the z is on the line with it.
            await real("the z", () => /q[^\n]*z/.test(screen()))
            expect(screen()).toContain("q`z")
        } finally {
            magerie.terminal.killSession(id)
        }
    })
}, { platformGated: magerie.platform !== "windows" })
