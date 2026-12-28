// Keys and app switches the OS's way (docs/testing-api.md, "The OS Key
// Path"): built as the OS builds them and routed by the platform itself, so
// the Mac's menu shortcuts, performKeyEquivalent:, keyDown: and the input
// method run, and so do the window procedure's messages on Windows. Each case
// pins one native key fix that injectKey cannot reach.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, wallSleep, getText, primaryModifier } from "./framework"
import { View, TextInput, Text } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState, NodeGraphWithProviders } from "./node-graph-utils"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { KeybindingsProvider, useShortcut } from "../src/keybindings"
import { CommandProvider, CommandRegistry, registerAppCommands, type AppCommandContext } from "../src/commands"
import type { UserKeybinding } from "../src/keybindings"
import { isWindowsPlatform } from "../src/utils"

const MUST = { mustRun: "the OS key path: a broken sender must fail, not skip" }
const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

/** One key the OS's way; fails the test if the platform could not send it. */
function osKey(code: string, modifiers = 0, type: "press" | "down" | "up" = "press") {
    expect(magerie._sendOSKeyForTests(code, modifiers, type)).toBe(true)
    flushAll()
}

/** Until everything posted to the OS main queue before now has run (a menu
 *  item's action is posted there), or 2 s. */
async function drainOSMainQueue() {
    let ran = false
    expect(magerie._postToOSMainQueueForTests(() => { ran = true })).toBe(true)
    const t0 = Date.now()
    while (!ran && Date.now() - t0 < 2000) await wallSleep(1)
    expect(ran).toBe(true)
    flushAll()
}

const twoNodes = (): Graph => ({
    nodes: [createGraphNode({ type: "blur", id: "a", x: 100, y: 100 }), createGraphNode({ type: "blur", id: "b", x: 320, y: 100 })],
    connections: [],
})

interface Host { graph: Graph; bridge: GraphCommandBridge | null }
function Board({ host, userKeybindings }: { host: { current: Host }; userKeybindings?: UserKeybinding[] }) {
    const { graph, handleAction, actionLog } = useGraphActions(twoNodes())
    host.current.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.current.bridge = b }}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            userKeybindings={userKeybindings}
        />
    )
}

function mountBoard(userKeybindings?: UserKeybinding[]): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, bridge: null } }
    magerie.setWindowSize(1100, 800)
    mountTestHarness(<Board host={host} userKeybindings={userKeybindings} />)
    advanceFrames(2)
    magerie.setFocusByTestId("node-graph")
    flushAll()
    if (!host.current.bridge) throw new Error("bridge")
    return host
}

const selected = (host: { current: Host }) => host.current.bridge!.getSelectedNodeIds().slice().sort()

describe("OS key path: the board's Edit chords", () => {
    test("Cmd+A on the board selects every node", MUST, async () => {
        const host = mountBoard()
        expect(selected(host)).toEqual([])
        osKey("KeyA", CMD)
        await drainOSMainQueue()
        expect(selected(host)).toEqual(["a", "b"])
    })

    // What this cannot show: the Edit menu's Select All taking Cmd+A past the
    // remap. A test app is never active, so the menu item's selectAll: finds
    // no target here and would select nothing either way (docs/testing-api.md,
    // "The OS Key Path"). It does catch an OS-path Cmd+A that skips the user's
    // keybindings.
    test("Select All moved to Cmd+Shift+A: the OS path's Cmd+A follows the user's keybindings", MUST, async () => {
        const host = mountBoard([{ commandType: "graph.selectAll", shortcut: "Cmd+Shift+A", originalShortcut: "Cmd+A" }])
        osKey("KeyA", CMD)
        await drainOSMainQueue()
        expect(selected(host)).toEqual([])
        // Liveness: the moved chord selects.
        osKey("KeyA", CMD | SHIFT)
        await drainOSMainQueue()
        expect(selected(host)).toEqual(["a", "b"])
    })

    test("Cmd+C then Cmd+V on a node pastes one copy, within the key's own dispatch", MUST, async () => {
        const host = mountBoard()
        host.current.bridge!.setSelection(["a"])
        flushAll()
        expect(selected(host)).toEqual(["a"])
        osKey("KeyC", CMD)
        osKey("KeyV", CMD)
        // The keybindings ran it in the press itself; the menu would post it
        // for later.
        expect(host.current.graph.nodes).toHaveLength(3)
        await drainOSMainQueue()
        expect(host.current.graph.nodes).toHaveLength(3)
    })
})

// The board and drag of key-window-deactivate.test.tsx, so the control here is
// the one that file already holds on both platforms.
// Windows: a modifier held on the real keyboard in another app reaches this
// thread's key state through Windows' sync, with the test window in the
// background (17 Nov 2026: Ctrl+A read as Ctrl+Alt+A and selected nothing).
// The OS key sender owns the modifiers, so the chord is the test's alone.
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_KEY_STATE_FROM_OS = 29
const TEST_KEY_SYNC_AFTER_PIN = 30
const VK_CONTROL = 0x11
const VK_MENU = 0x12
describeIf(isWindowsPlatform(), "OS key path: a modifier held in another app (Windows)", () => {
    test("Ctrl+A selects every node while Alt is down on the real keyboard", MUST, async () => {
        const host = mountBoard()
        expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE_FROM_OS, VK_MENU | (1 << 8))).toBe(true)
        try {
            osKey("KeyA", CMD)
            await drainOSMainQueue()
            expect(selected(host)).toEqual(["a", "b"])
        } finally {
            magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
        }
    })

    // Ctrl released there while A is delivered: Windows syncs it in at this
    // thread's next GetKeyState, after the delivery pinned the test's Ctrl.
    test("Ctrl+A selects every node while Ctrl is released on the real keyboard", MUST, async () => {
        const host = mountBoard()
        try {
            osKey("ControlLeft", 0, "down")
            expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_KEY_SYNC_AFTER_PIN, VK_CONTROL)).toBe(true)
            osKey("KeyA", CMD)
            await drainOSMainQueue()
            expect(selected(host)).toEqual(["a", "b"])
        } finally {
            magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
        }
    })
}, { platformGated: !isWindowsPlatform() })

describe("OS key path: switching apps away and back", () => {
    function mountOneNode() {
        const graph: Graph = {
            nodes: [{ id: "node-a", type: "noise", x: 100, y: 100, width: 160, height: 80, label: "Node A", inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }] }],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        magerie.setFocusByTestId("node-graph")
        flushAll()
    }
    /** A left drag in empty board, right of node-a; how far the view moved. */
    function dragMoves() {
        const before = getNodeGraphDebugState().viewport
        pointerSequence([{ type: "down", x: 350, y: 200 }, { type: "move", x: 420, y: 250 }, { type: "move", x: 500, y: 300 }, { type: "up", x: 500, y: 300 }])
        const after = getNodeGraphDebugState().viewport
        return { x: after.x - before.x, y: after.y - before.y }
    }

    test("with Space held, a drag pans (control)", MUST, () => {
        mountOneNode()
        osKey("Space", 0, "down")
        expect(dragMoves()).toEqual({ x: 150, y: 100 })
        osKey("Space", 0, "up")
    })

    test("a Space held through Cmd+Tab away and back is let go: the next drag does not pan", MUST, () => {
        mountOneNode()
        osKey("Space", 0, "down")
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        expect(magerie._sendOSFocusForTests(true)).toBe(true)
        flushAll()
        expect(dragMoves()).toEqual({ x: 0, y: 0 })
    })

    test("after away and back, a fresh Space down is a new press, not a repeat: the drag pans", MUST, () => {
        mountOneNode()
        osKey("Space", 0, "down")
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        expect(magerie._sendOSFocusForTests(true)).toBe(true)
        flushAll()
        osKey("Space", 0, "down")
        expect(dragMoves()).toEqual({ x: 150, y: 100 })
        osKey("Space", 0, "up")
    })
})

describe("OS key path: a declined shortcut is asked once", () => {
    function Declines({ asked }: { asked: { n: number } }) {
        useShortcut("Cmd+K", () => {}, { scope: "app", when: () => { asked.n++; return false } })
        return <View testID="declines" style={{ width: 100, height: 100 }} />
    }

    test("Cmd+K that nothing takes reaches the shortcuts once, not again from keyDown:", MUST, () => {
        const asked = { n: 0 }
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><Declines asked={asked} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        osKey("KeyK", CMD)
        expect(asked.n).toBe(1)
    })
})

// #858: a punctuation key's name comes from the keyboard layout, not a table
// (a Cmd chord on the Mac goes through performKeyEquivalent: and the menu
// first; on Windows a Ctrl chord's key had no name for punctuation, #848). So
// every shortcut the app registers on a punctuation key is pressed the OS's
// way, and its registration must hear it once. A new punctuation shortcut
// lands in this list by itself; a key with no code here fails the test.
const PUNCTUATION_CODE: Record<string, string> = {
    "/": "Slash", "'": "Quote", "[": "BracketLeft", "]": "BracketRight", ",": "Comma", ".": "Period",
    ";": "Semicolon", "\\": "Backslash", "`": "Backquote", "-": "Minus", "=": "Equal",
}
function punctuationShortcuts(): string[] {
    const r = new CommandRegistry<AppCommandContext>()
    registerAppCommands(r)
    const all = r.getAll().map(c => c.shortcut).filter((sc): sc is string => !!sc)
    return [...new Set(all.filter(sc => /^[^A-Za-z0-9\s]$/.test(sc.split("+").pop()!)))]
}
function osChord(shortcut: string): [string, number] {
    const parts = shortcut.split("+")
    const key = parts.pop()!
    let mods = 0
    for (const m of parts) mods |= m === "Cmd" ? CMD : m === "Shift" ? SHIFT : m === "Alt" ? magerie.Modifier.Alt : m === "Ctrl" ? magerie.Modifier.Ctrl : -1
    const code = PUNCTUATION_CODE[key]
    if (!code || mods < 0) throw new Error(`no OS key for "${shortcut}": add it to PUNCTUATION_CODE`)
    return [code, mods]
}

describe("OS key path: every punctuation shortcut arrives named (#858)", () => {
    function Hears({ shortcut, heard }: { shortcut: string; heard: Record<string, number> }) {
        useShortcut(shortcut, () => { heard[shortcut] = (heard[shortcut] ?? 0) + 1 }, { scope: "app" })
        return null
    }

    /** What each of the app's punctuation shortcuts heard, pressed once each. */
    function pressEach(shortcuts: string[]): Record<string, number> {
        const heard: Record<string, number> = {}
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider>
                    <View testID="hears" style={{ width: 100, height: 100 }}>
                        {shortcuts.map(sc => <Hears key={sc} shortcut={sc} heard={heard} />)}
                    </View>
                </KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        for (const sc of shortcuts) {
            const [code, mods] = osChord(sc)
            expect(magerie._sendOSKeyForTests(code, mods, "press"), `the OS sends ${code}`).toBe(true)
            flushAll()
        }
        return Object.fromEntries(shortcuts.map(sc => [sc, heard[sc] ?? 0]))
    }

    test("each one the app registers is heard once", MUST, () => {
        const shortcuts = punctuationShortcuts()
        // Liveness: the list is the app's, not empty (Hide UI, the pixel grid, brush size, Settings).
        for (const sc of ["Cmd+/", "Cmd+'", "[", "]", "Cmd+,"]) expect(shortcuts).toContain(sc)
        expect(pressEach(shortcuts)).toEqual(Object.fromEntries(shortcuts.map(sc => [sc, 1])))
    })

    // #1112: Pinyin's layout types 【 】 on the bracket keys, and ASCII under
    // Cmd. Selected at the Mac, it took the bare brackets from two full runs
    // at once ({"Cmd+'": 1, "]": 0, "[": 0, "Cmd+/": 1}): the Mac's key path
    // read the input source the person had selected. A test host now types on
    // U.S. unless a test names a layout; here one does.
    describeIf(!isWindowsPlatform(), "on Pinyin's layout (#1112)", () => {
        test("a bracket is still its key: the bare brackets are heard", MUST, () => {
            const shortcuts = punctuationShortcuts()
            expect(magerie._setOSKeyLayoutForTests("com.apple.keylayout.PinyinKeyboard"), "the Mac has Pinyin's layout").toBe(true)
            try {
                expect(pressEach(shortcuts)).toEqual(Object.fromEntries(shortcuts.map(sc => [sc, 1])))
            } finally {
                expect(magerie._setOSKeyLayoutForTests(null)).toBe(true)
            }
        })
    }, { platformGated: isWindowsPlatform() })
})

// #1067 (m95, Windows): a chord with the Windows key on a letter fired twice.
// Its keydown emits the chord, and the Windows key, unlike Ctrl, leaves the
// letter's WM_CHAR printable, so the character emitted it again. On the Mac
// Meta is Cmd and this is the plain Cmd+K. Since #1030 the Windows key is no
// Cmd at all: on Windows the chord is heard never, on purpose, and its
// character still does not type.
describe("OS key path: a Meta chord on a letter is heard once", () => {
    function HearsK({ heard }: { heard: { n: number } }) {
        useShortcut("Cmd+K", () => { heard.n++ }, { scope: "app" })
        return <View testID="hears-k" style={{ width: 100, height: 100 }} />
    }

    test("Meta+K reaches its shortcut once on the Mac (never on Windows), not again from the character", MUST, () => {
        const heard = { n: 0 }
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><HearsK heard={heard} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        // The Windows key is the OS's, not the app's Cmd (#1030).
        const per = isWindowsPlatform() ? 0 : 1
        osKey("KeyK", magerie.Modifier.Meta)   // bare Meta: the Windows key on Windows, the chord under test
        expect(heard.n).toBe(per)
        // A second press is heard too: only the first one's character went.
        osKey("KeyK", magerie.Modifier.Meta)   // bare Meta: the Windows key on Windows, the chord under test
        expect(heard.n).toBe(2 * per)
        // Liveness: the platform's own Cmd+K is heard.
        osKey("KeyK", CMD)
        expect(heard.n).toBe(2 * per + 1)
    })
})

// The Mac's Control is not its Cmd: Control+letter is no shortcut and must not
// type its letter. On Windows Ctrl is the app's Cmd (copy, paste, undo), so
// these cases are the Mac's.
// #1030: on Windows the Windows key belongs to the OS, as in Figma and
// Photoshop there. A chord on it is no Cmd: Win+A selects nothing in a text
// field, Win+Z undoes nothing, and its letter does not type either.
describeIf(isWindowsPlatform(), "OS key path: the Windows key is not Cmd (#1030)", () => {
    function Field() {
        const [value, setValue] = React.useState("")
        return (
            <View style={{ padding: 20, gap: 8 }}>
                <TextInput testID="win-field" value={value} onChangeText={setValue} style={{ width: 300, height: 40 }} />
                <Text testID="win-field-value">{JSON.stringify(value)}</Text>
            </View>
        )
    }
    function HearsZ({ heard }: { heard: { n: number } }) {
        useShortcut("Cmd+Z", () => { heard.n++ }, { scope: "app" })
        return <View testID="hears-z" style={{ width: 100, height: 100 }} />
    }
    function HearsB({ heard }: { heard: { n: number } }) {
        useShortcut("B", () => { heard.n++ }, { scope: "app" })
        return <View testID="hears-b" style={{ width: 100, height: 100 }} />
    }
    function mountField() {
        mountTestHarness(<Field />)
        magerie.setFocusByTestId("win-field")
        flushAll()
        for (const code of ["KeyA", "KeyB", "KeyC"]) osKey(code)
        expect(getText("win-field-value"), "liveness: plain letters type").toBe(JSON.stringify("abc"))
    }

    test("Win+A selects nothing: the next letter adds to the text", MUST, () => {
        mountField()
        osKey("KeyA", magerie.Modifier.Meta)   // bare Meta: the Windows key, the chord under test
        osKey("KeyX")
        expect(getText("win-field-value")).toBe(JSON.stringify("abcx"))
        // Liveness: Ctrl+A does select all, so the next letter replaces it.
        osKey("KeyA", CMD)
        osKey("KeyY")
        expect(getText("win-field-value")).toBe(JSON.stringify("y"))
    })

    test("Win+Z fires no Cmd+Z shortcut; Ctrl+Z does", MUST, () => {
        const heard = { n: 0 }
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><HearsZ heard={heard} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        osKey("KeyZ", magerie.Modifier.Meta)   // bare Meta: the Windows key, the chord under test
        expect(heard.n).toBe(0)
        osKey("KeyZ", CMD)
        expect(heard.n, "liveness: Ctrl+Z is heard").toBe(1)
    })

    // The Windows key took no part in the parse, so Win+B read as a bare B
    // and fired B's shortcut (m101's Windows full, keybindings' Meta+A).
    test("Win+B fires no bare-B shortcut; B does", MUST, () => {
        const heard = { n: 0 }
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><HearsB heard={heard} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        osKey("KeyB", magerie.Modifier.Meta)   // bare Meta: the Windows key, the chord under test
        expect(heard.n).toBe(0)
        osKey("KeyB")
        expect(heard.n, "liveness: B is heard").toBe(1)
    })
}, { platformGated: !isWindowsPlatform() })

describeIf(!isWindowsPlatform(), "OS key path: Control+letter in a Mac text field", () => {
    function Field() {
        const [value, setValue] = React.useState("")
        return (
            <View style={{ padding: 20, gap: 8 }}>
                <TextInput testID="field" multiline value={value} onChangeText={setValue} style={{ width: 300, height: 100 }} />
                <Text testID="field-value">{JSON.stringify(value)}</Text>
            </View>
        )
    }
    function mountField() {
        mountTestHarness(<Field />)
        magerie.setFocusByTestId("field")
        flushAll()
        // Liveness: a plain letter types.
        osKey("KeyQ")
        expect(getText("field-value")).toBe(JSON.stringify("q"))
    }

    test("Control+M types nothing: no M, and no new line", () => {
        mountField()
        osKey("KeyM", magerie.Modifier.Ctrl)
        expect(getText("field-value")).toBe(JSON.stringify("q"))
    })

    test("no Control+letter types its letter", () => {
        mountField()
        for (let i = 0; i < 26; i++) osKey(`Key${String.fromCharCode(65 + i)}`, magerie.Modifier.Ctrl)
        expect(getText("field-value")).toBe(JSON.stringify("q"))
    })
}, { platformGated: isWindowsPlatform() })

describe("OS key path: the function keys name themselves", () => {
    // A Mac key event carries an arrow, Home, End, forward Delete and the
    // F-keys as their function-key characters, and Backspace as DEL; the
    // window procedure names them from the virtual key. Before, the Mac
    // sender filled in what the layout types for them (0x1C-0x1F for the
    // arrows, a backspace for Backspace), so no OS-path test ever pressed one.
    const KEYS: [code: string, key: string][] = [
        ["ArrowLeft", "ArrowLeft"], ["ArrowRight", "ArrowRight"], ["ArrowUp", "ArrowUp"], ["ArrowDown", "ArrowDown"],
        ["Home", "Home"], ["End", "End"], ["PageUp", "PageUp"], ["PageDown", "PageDown"],
        ["Delete", "Delete"], ["Backspace", "Backspace"],
        ["F1", "F1"], ["F5", "F5"], ["F10", "F10"], ["F12", "F12"],
    ]

    test("each reaches the focused element as its own key", MUST, () => {
        const seen: string[] = []
        mountTestHarness(
            <View testID="key-probe" focusable style={{ width: 200, height: 200 }}
                onKeyDown={(e: { key: string; code: string }) => { seen.push(`${e.code}:${e.key}`) }} />,
        )
        expect(magerie.setFocusByTestId("key-probe")).toBe(true)
        flushAll()
        // Liveness: a letter arrives the same way.
        osKey("KeyQ")
        expect(seen).toEqual(["KeyQ:q"])
        seen.length = 0
        for (const [code] of KEYS) osKey(code)
        expect(seen).toEqual(KEYS.map(([code, key]) => `${code}:${key}`))
    })

    function FrameBoard({ host }: { host: { current: Graph } }) {
        const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
        const { graph, handleAction, actionLog } = useGraphActions({
            nodes: [{
                id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
                inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
                params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
            }],
            connections: [],
            annotations: {
                strokes: [],
                paths: [{
                    id: "p1", anchors: [a(130, 140), a(190, 140), a(190, 200), a(130, 200)], closed: true, order: 0, frameId: "vf1",
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
                    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
                }],
            },
        })
        host.current = graph
        return (
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(x: NodeGraphAction) => handleAction(x)}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        )
    }

    test("an arrow nudges a selected Frame member by 1, Shift+arrow by 10", MUST, () => {
        const host: { current: Graph } = { current: { nodes: [], connections: [] } }
        magerie.setWindowSize(1200, 900)
        mountTestHarness(<FrameBoard host={host} />)
        flushAll()
        advanceFrames(3)
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        flushAll()
        expect(magerie.getFocusedTestId?.()).toBe("node-graph")
        const left = () => Math.min(...(host.current.annotations?.paths?.find(p => p.id === "p1")?.anchors.map(p => p.x) ?? [NaN]))
        osKey("ArrowRight")
        advanceFrames(2)
        expect(left()).toBe(131)
        osKey("ArrowLeft", SHIFT)
        advanceFrames(2)
        expect(left()).toBe(121)
    })
})
