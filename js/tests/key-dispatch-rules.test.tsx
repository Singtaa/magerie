// The keybinding provider's dispatch rules (hotkeys Phase 1):
// - a node key runs on every selected node of its type, and one press is one
//   undo step (K1);
// - inside one scope the newest registration runs first, so a layer opened
//   over another takes the key (K10);
// - a command its menu would grey out does not run on its key, which passes on;
// - one default command per chord.

import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider, useShortcut, normalizeShortcut } from "../src/keybindings"
import { releaseAllFlipbookSessions } from "../src/canvas"
import { View } from "magerie-react"

const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

interface Host { graph: Graph; bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host }: { initial: Graph; host: Host }) {
    const { graph, handleAction, actionLog, undo, redo } = useGraphActions(initial)
    host.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.bridge = b }}
            graphUndo={() => { undo() }}
            graphRedo={() => { redo() }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mountFlipbooks(ids: string[]): Host {
    const host: Host = { graph: { nodes: [], connections: [] }, bridge: null }
    const nodes = ids.map((id, i) => createGraphNode({ type: "flipbook", id, x: 100 + i * 360, y: 100 }))
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<RoundTrip initial={{ nodes, connections: [] }} host={host} />)
    flushAll()
    advanceFrames(2)
    return host
}

function key(k: string, code: string, modifiers = 0) {
    const r = magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(1)
    return r
}

/** Each Flipbook's frame count, from the graph. */
function frameCounts(host: Host, ids: string[]): number[] {
    return ids.map(id => ((host.graph.nodes.find(n => n.id === id)?.params as { frames?: unknown[] } | undefined)?.frames ?? []).length)
}

describe("a node key runs on every selected node of its type, as one undo step", () => {
    beforeEach(() => { releaseAllFlipbookSessions() })

    test("one Flipbook selected: N adds a frame, Cmd+Z takes it back (control)", () => {
        const ids = ["fb1"]
        const host = mountFlipbooks(ids)
        host.bridge!.setSelection(ids)
        flushAll()
        const before = frameCounts(host, ids)
        key("n", "KeyN")
        expect(frameCounts(host, ids)).toEqual(before.map(c => c + 1))
        key("z", "KeyZ", CMD)
        expect(frameCounts(host, ids)).toEqual(before)
    })

    test("three Flipbooks selected: one N adds a frame to each, one Cmd+Z puts all three back, one redo re-adds them", () => {
        const ids = ["fb1", "fb2", "fb3"]
        const host = mountFlipbooks(ids)
        host.bridge!.setSelection(ids)
        flushAll()
        const before = frameCounts(host, ids)
        key("n", "KeyN")
        expect(frameCounts(host, ids)).toEqual(before.map(c => c + 1))
        key("z", "KeyZ", CMD)
        expect(frameCounts(host, ids)).toEqual(before)
        key("z", "KeyZ", CMD | SHIFT)
        expect(frameCounts(host, ids)).toEqual(before.map(c => c + 1))
    })

    test("two of three Flipbooks selected: the third keeps its frames", () => {
        const ids = ["fb1", "fb2", "fb3"]
        const host = mountFlipbooks(ids)
        host.bridge!.setSelection(["fb1", "fb3"])
        flushAll()
        const before = frameCounts(host, ids)
        key("n", "KeyN")
        expect(frameCounts(host, ids)).toEqual([before[0] + 1, before[1], before[2] + 1])
    })
})

describe("the provider's tie and enabled rules", () => {
    function Layer({ name, log }: { name: string; log: string[] }) {
        useShortcut("Escape", () => log.push(name), { scope: "app", suppressInTextInput: false })
        return null
    }

    test("an inner layer opened after an outer one in the same scope takes Escape first (K10)", () => {
        const log: string[] = []
        const registry = new CommandRegistry<{ timestamp: number }>()
        let setInner: (v: boolean) => void = () => {}
        function Root() {
            const [inner, si] = useState(false)
            setInner = si
            return (
                <CommandProvider getContext={() => ({ timestamp: 0 })} registry={registry}>
                    <KeybindingsProvider>
                        <Layer name="outer" log={log} />
                        {inner && <Layer name="inner" log={log} />}
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }
        mountTestHarness(<Root />)
        flushAll()
        key("Escape", "Escape")
        setInner(true)
        flushAll()
        key("Escape", "Escape")
        expect(log).toEqual(["outer", "inner"])
    })

    test("a command its menu greys out does not run on its key, and the key passes on", () => {
        let ran = 0
        let enabled = false
        const registry = new CommandRegistry<{ timestamp: number }>()
        registry.register({
            type: "probe.q", label: "Probe", shortcut: "Q", category: "Probe",
            enabled: () => enabled,
            factory: () => ({ id: "probe", type: "probe.q", label: "Probe", execute: () => { ran++; return { success: true } }, undo: () => ({ success: false }) }),
        })
        let passed = 0
        mountTestHarness(
            <CommandProvider getContext={() => ({ timestamp: 0 })} registry={registry}>
                <KeybindingsProvider>
                    <View testID="probe-focus" style={{ width: 100, height: 100 }} onKeyDown={() => { passed++ }} />
                </KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        magerie.setFocusByTestId("probe-focus")
        flushAll()
        key("q", "KeyQ")
        expect({ ran, passed }).toEqual({ ran: 0, passed: 1 })
        enabled = true
        key("q", "KeyQ")
        expect({ ran, passed }).toEqual({ ran: 1, passed: 1 })
    })
})

describe("one default command per chord", () => {
    test("the app commands bind no chord twice", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const seen = new Map<string, string>()
        const dupes: string[] = []
        for (const reg of registry.getAll()) {
            if (!reg.shortcut) continue
            const chord = normalizeShortcut(reg.shortcut)
            const first = seen.get(chord)
            if (first) dupes.push(`${reg.shortcut}: ${first} and ${reg.type}`)
            else seen.set(chord, reg.type)
        }
        expect(dupes).toEqual([])
    })

    test("a second default on a taken chord gets no key: the first keeps it", () => {
        const log: string[] = []
        const registry = new CommandRegistry<{ timestamp: number }>()
        // Both the registry and the provider report the second one.
        const errors: string[] = []
        const realError = console.error
        console.error = (...a: unknown[]) => { errors.push(String(a[0])) }
        try {
            for (const t of ["probe.first", "probe.second"]) {
                registry.register({
                    type: t, label: t, shortcut: "Shift+Q", category: "Probe",
                    factory: () => ({ id: t, type: t, label: t, execute: () => { log.push(t); return { success: true } }, undo: () => ({ success: false }) }),
                })
            }
            mountTestHarness(
                <CommandProvider getContext={() => ({ timestamp: 0 })} registry={registry}>
                    <KeybindingsProvider><View /></KeybindingsProvider>
                </CommandProvider>,
            )
            flushAll()
        } finally {
            console.error = realError
        }
        key("Q", "KeyQ", SHIFT)
        expect(log).toEqual(["probe.first"])
        expect(errors.some(e => e.includes("Duplicate default shortcut"))).toBe(true)
        expect(registry.getByShortcut("Shift+Q")).toBe("probe.first")
    })
})
