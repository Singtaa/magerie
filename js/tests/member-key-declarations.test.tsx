// Frame member keys are declared, fixed commands in the one registry (hotkeys
// Q1): listed read-only on the Shortcuts page, with a component binding each
// handler. A bound command can live in several scopes (one row, one remap):
// the key runs it while any of them is pushed, ranked by the highest.

import React, { useCallback, useMemo, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pressKey, click, elementExists, getText, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { View } from "magerie-react"
import { SettingsPage } from "../src/settings"
import { CommandProvider, CommandRegistry, createNoOpCommand, registerAppCommands } from "../src/commands"
import type { AppCommandContext, CommandRegistration } from "../src/commands"
import { KeybindingsProvider, useCommandHandler, useScope, useShortcut } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { registerNodeKeys } from "../src/node-graph"
import { getDefaultSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"

const FRAME_PEN: CommandRegistration<any> = {
    type: "test.framePen", label: "Pen", shortcut: "P", category: "Test", bound: true, fanOut: false,
    scope: "node:vectorFrame", scopes: ["node:vectorFrame", "members"],
    factory: () => createNoOpCommand("Pen"),
}

function ScopeProbe({ node, members, log }: { node: boolean; members: boolean; log: string[] }) {
    useScope("node:vectorFrame", node)
    useScope("members", members)
    useCommandHandler(FRAME_PEN.type, () => { log.push("pen") }, { declare: FRAME_PEN })
    // A lower P, as the Marker tool's command is.
    useShortcut("P", () => { log.push("board") }, { scope: "app" })
    return null
}

function ProbeHarness({ node, members, log, overrides }: { node: boolean; members: boolean; log: string[]; overrides?: UserKeybinding[] }) {
    const registry = useMemo(() => new CommandRegistry<{}>(), [])
    return (
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider userOverrides={overrides}>
                <View style={{ width: 400, height: 300 }}>
                    <ScopeProbe node={node} members={members} log={log} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("A bound command over several scopes", () => {
    test("runs while any listed scope is pushed, before a lower key", () => {
        for (const [node, members] of [[true, false], [false, true], [true, true]] as const) {
            const log: string[] = []
            mountTestHarness(<ProbeHarness node={node} members={members} log={log} />)
            flushAll()
            pressKey("p", "KeyP")
            expect(log).toEqual(["pen"])
        }
    })

    test("with none pushed the lower key runs", () => {
        const log: string[] = []
        mountTestHarness(<ProbeHarness node={false} members={false} log={log} />)
        flushAll()
        pressKey("p", "KeyP")
        expect(log).toEqual(["board"])
    })

    test("a remap moves it in every scope", () => {
        const log: string[] = []
        mountTestHarness(<ProbeHarness node={false} members={true} log={log} overrides={[{ commandType: FRAME_PEN.type, shortcut: "K" }]} />)
        flushAll()
        pressKey("k", "KeyK")
        pressKey("p", "KeyP")
        expect(log).toEqual(["pen", "board"])
    })

    test("its chord is taken in each listed scope", () => {
        const r = new CommandRegistry<{}>()
        r.register(FRAME_PEN)
        const errors: string[] = []
        const orig = console.error
        console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")) }
        try { r.register({ ...FRAME_PEN, type: "test.other", scope: "members", scopes: undefined }) } finally { console.error = orig }
        expect(errors.length).toBe(1)
        expect(r.getBoundCommand("members", "P")).toBe(FRAME_PEN.type)
        expect(r.getBoundCommand("node:vectorFrame", "P")).toBe(FRAME_PEN.type)
    })
})

const MEMBER_KEYS: [string, string][] = [
    ["members.forward", "Cmd+]"],
    ["members.backward", "Cmd+["],
    ["members.hide", "Cmd+Shift+H"],
    ["members.lock", "Cmd+Shift+L"],
    ["members.group", "Cmd+G"],
    ["members.ungroup", "Cmd+Shift+G"],
    ["members.duplicate", "Cmd+D"],
    ["members.selectInside", "Enter"],
    ["members.selectParent", "Shift+Enter"],
    ["members.delete", "Delete"],
]

describe("Frame member keys: declared, fixed", () => {
    test("each is a bound, fixed command in the members scope", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerNodeKeys(r)
        for (const [type, chord] of MEMBER_KEYS) {
            const reg = r.get(type)
            expect(`${type} ${reg?.bound} ${reg?.fixed} ${reg?.scope} ${reg?.shortcut}`).toBe(`${type} true true members ${chord}`)
            expect(!!reg?.label && reg?.category === "Frame members").toBe(true)
        }
        // Delete runs on Backspace too.
        expect(r.get("members.delete")?.alsoShortcuts).toEqual(["Backspace"])
    })

    test("the Shortcuts page lists them read-only", () => {
        function Page() {
            useState(() => { magerie.setWindowSize(1000, 1400); return null })
            const [settings, setSettings] = useState<AppSettings>(getDefaultSettings())
            const registry = useMemo(() => {
                const r = new CommandRegistry<AppCommandContext>()
                registerAppCommands(r)
                registerNodeKeys(r)
                return r
            }, [])
            const onChange = useCallback((p: Partial<AppSettings>) => setSettings(s => ({ ...s, ...p })), [])
            return (
                <ThemeProvider theme={getTheme(settings.theme)}>
                    <CommandProvider getContext={() => ({ timestamp: 0 })} registry={registry}>
                        <KeybindingsProvider>
                            <View style={{ width: 1000, height: 1400 }}>
                                <SettingsPage settings={settings} onSettingsChange={onChange} />
                            </View>
                        </KeybindingsProvider>
                    </CommandProvider>
                </ThemeProvider>
            )
        }
        mountTestHarness(<Page />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-label-members.group")).toBe(true)
        expect(getText("settings-shortcut-fixed-members.group")).toBe("Fixed")
        // The arrow nudge, listed read-only.
        expect(getText("settings-shortcut-fixed-members.nudge")).toBe("Fixed")
        expect(getText("settings-shortcut-fixed-members.nudgeBig")).toBe("Fixed")
    })
})

// The arrow nudge stays useMemberNudge's raw key (its key-up commits a held
// arrow as one step). Declared for the Shortcuts page, the Handbook and the
// key overlaps gate; nothing binds it, so the raw handler keeps the key.
describe("The arrow nudge: declared, never bound", () => {
    test("two fixed rows at the board's rank (a raw key runs after every binding): the arrows, and Shift with them", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerNodeKeys(r)
        const row = (type: string) => {
            const reg = r.get(type)
            return `${reg?.bound} ${reg?.fixed} ${(reg?.scopes ?? [reg?.scope]).join("/")} ${reg?.shortcut} ${(reg?.alsoShortcuts ?? []).join(",")}`
        }
        expect(row("members.nudge")).toBe("true true board Left Right,Up,Down")
        expect(row("members.nudgeBig")).toBe("true true board Shift+Left Shift+Right,Shift+Up,Shift+Down")
    })

    function NudgeBoard({ host }: { host: { current: Graph } }) {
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

    test("with the rows declared, an arrow still nudges a selected member: 1, then Shift 10", () => {
        const host: { current: Graph } = { current: { nodes: [], connections: [] } }
        magerie.setWindowSize(1200, 900)
        mountTestHarness(<NudgeBoard host={host} />)
        flushAll()
        advanceFrames(3)
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        flushAll()
        const left = () => Math.min(...(host.current.annotations?.paths?.find(p => p.id === "p1")?.anchors.map(p => p.x) ?? [NaN]))
        expect(left()).toBe(130)
        pressKey("ArrowRight", "ArrowRight")
        flushAll()
        advanceFrames(2)
        expect(left()).toBe(131)
        pressKey("ArrowRight", "ArrowRight", magerie.Modifier.Shift)
        flushAll()
        advanceFrames(2)
        expect(left()).toBe(141)
    })
})

const EDIT_KEYS: [string, string, string, string[]?][] = [
    ["points.delete", "edit:path", "Delete", ["Backspace"]],
    ["points.unwind", "edit:path", "Escape"],
    ["points.close", "edit:path", "Enter", ["Shift+Enter"]],
    ["points.selectAll", "edit:path", "Cmd+A"],
    ["points.lasso", "edit:path", "Q"],
    ["points.bake", "edit:path", "Cmd+Enter"],
    ["pen.finish", "edit:pen", "Enter", ["Escape"]],
    ["pen.stepBack", "edit:pen", "Cmd+Z", ["Backspace", "Delete"]],
    ["lassoTransform.commit", "edit:lasso", "Enter"],
    ["lassoTransform.cancel", "edit:lasso", "Escape"],
    ["lassoTransform.undo", "edit:lasso", "Cmd+Z"],
    ["lassoTransform.redo", "edit:lasso", "Cmd+Shift+Z"],
]

describe("Edit-mode keys: declared, fixed", () => {
    test("points, pen and lasso transform keys are bound, fixed commands in their edit scope", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerNodeKeys(r)
        for (const [type, scope, chord, also] of EDIT_KEYS) {
            const reg = r.get(type)
            expect(`${type} ${reg?.bound} ${reg?.fixed} ${reg?.scope} ${reg?.shortcut} ${(reg?.alsoShortcuts ?? []).join(",")}`)
                .toBe(`${type} true true ${scope} ${chord} ${(also ?? []).join(",")}`)
            expect(!!reg?.label && !!reg?.category).toBe(true)
        }
    })
})
