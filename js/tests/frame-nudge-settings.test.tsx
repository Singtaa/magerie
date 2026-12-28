// The nudge amounts are settings (Figma's Nudge amount): an arrow moves the
// selected members Small Nudge, Shift+arrow Big Nudge, both in Frame units,
// 1 and 10 unless changed. A change applies to the next press, no restart.
// The nudge gesture itself is frame-align-e2e.test.tsx.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, pointerSequence, elementExists } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import { SettingsProvider, getDefaultSettings, saveSettings, useSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

const P1 = rect("p1", 130, 140, 60, 60)
const P2 = rect("p2", 230, 280, 40, 40)

interface Host { graph: Graph; undo: () => void; cursor: () => number; update: (s: Partial<AppSettings>) => void }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const { updateSettings } = useSettings()
    host.current = { graph, undo, cursor: () => actionLog.getCursor(), update: updateSettings }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}

/** Mounts with `saved` as the settings on disk, the two paths selected. */
function mount(saved: Partial<AppSettings> = {}): { current: Host | null } {
    saveSettings({ ...getDefaultSettings(), ...saved })
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<SettingsProvider><RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [P1, P2] } }} host={host} /></SettingsProvider>)
    flushAll()
    tap(160, 170)
    tap(250, 300, magerie.Modifier.Shift)
    expect(elementExists("vector-path-selection-p2")).toBe(true)
    return host
}

const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
function press(code: string, modifiers = 0) {
    magerie.injectKey(code, code, modifiers ? { modifiers } : undefined)
    flushAll()
}
const minX = (host: { current: Host | null }, id: string) => Math.min(...host.current!.graph.annotations!.paths!.find(p => p.id === id)!.anchors.map(a => a.x))
const minY = (host: { current: Host | null }, id: string) => Math.min(...host.current!.graph.annotations!.paths!.find(p => p.id === id)!.anchors.map(a => a.y))

describe("frame nudge settings - the amounts", () => {
    afterEach(() => saveSettings(getDefaultSettings()))

    test("Small Nudge 2 and Big Nudge 25: an arrow moves 2, Shift+arrow 25", () => {
        const host = mount({ nudgeSmall: 2, nudgeBig: 25 })
        press("ArrowRight")
        expect([minX(host, "p1"), minX(host, "p2")]).toEqual([132, 232])
        press("ArrowDown", magerie.Modifier.Shift)
        expect([minY(host, "p1"), minY(host, "p2")]).toEqual([165, 305])
    })

    test("a held arrow at Small Nudge 0.5 adds up to one move, one undo entry", () => {
        const host = mount({ nudgeSmall: 0.5 })
        const before = host.current!.cursor()
        for (let i = 0; i < 4; i++) magerie.injectKeyboardEvent("down", "ArrowLeft", "ArrowLeft")
        magerie.injectKeyboardEvent("up", "ArrowLeft", "ArrowLeft")
        flushAll()
        expect(minX(host, "p1")).toBe(128)
        expect(host.current!.cursor()).toBe(before + 1)
    })

    test("a change applies to the next press", () => {
        const host = mount()
        press("ArrowUp")
        host.current!.update({ nudgeSmall: 3 })
        flushAll()
        press("ArrowUp")
        expect(minY(host, "p1")).toBe(136)
    })

    test("out of range on disk: Small Nudge 0 falls back to 1, Big Nudge 500 to 10", () => {
        const host = mount({ nudgeSmall: 0, nudgeBig: 500 })
        press("ArrowRight")
        press("ArrowRight", magerie.Modifier.Shift)
        expect(minX(host, "p1")).toBe(141)
    })

    test("held out: never set, the arrows still move 1 and 10", () => {
        const host = mount()
        press("ArrowRight")
        press("ArrowRight", magerie.Modifier.Shift)
        expect(minX(host, "p1")).toBe(141)
    })
})
