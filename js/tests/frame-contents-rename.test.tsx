// A Frame's Contents rows rename inline, as an Image node's layers do:
// a double-click on the name opens the field with the whole
// name selected; Enter or a click outside commits, Escape cancels. The shared
// editor is NodeListRowLabel. The name is the member's own (a path's, an
// image's or a text's `name`, a group's), so Contents, the Inspector, the
// keyframe lanes and the Lottie export all show it, and a rename is one undo
// step. After Enter or Escape the keys are the board's again: an arrow
// nudges the member at once.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, clickAt, pressKey, getRect, getText, elementExists, getTextInputElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents, doubleClickRowName } from "./node-graph-utils"
import { AppOverlayProvider } from "../src/components"
import { useGraphActions, frameMemberLabels } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

function rect(id: string, x: number, y: number, extra: Partial<VectorPath> = {}): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 60, y), a(x + 60, y + 40), a(x, y + 40)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...extra,
    }
}

const GROUP: VectorGroup = { id: "g", frameId: "vf1", order: 5 }
const IMAGE: FrameImageElement = { id: "i", frameId: "vf1", x: 300, y: 300, width: 40, height: 30, source: { kind: "asset", assetRef: "a" } }
const TEXT = { id: "t", frameId: "vf1", x: 300, y: 150, text: "Hello", fontFamily: "", fontSize: 14, color: "#000000" } as TextObject

interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
    return (
        <AppOverlayProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </AppOverlayProvider>
    )
}

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

/** The Frame with two paths (and `extra`), its Contents open. */
function mount(extra: Partial<NonNullable<Graph["annotations"]>> = {}): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: [rect("a", 130, 140), rect("b", 230, 240)], ...extra }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} host={host} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    showFrameContents()
    settle()
    return host
}

/** A double-click on the row's name; the field is open, its name selected. */
function openRename(id: string, name: string): string {
    doubleClickRowName(`vfrow-label-${id}`)
    settle()
    const input = `vfrow-name-input-${id}`
    expect(elementExists(input)).toBe(true)
    expect(getTextInputElement(input).getSelection()).toEqual({ start: 0, end: name.length })
    return input
}

function typeName(input: string, text: string): void {
    getTextInputElement(input).setText(text)
    flushAll()
}

const pathOf = (host: { current: Host | null }, id: string) => host.current!.graph.annotations!.paths!.find(p => p.id === id)!
const minX = (host: { current: Host | null }, id: string) => Math.min(...pathOf(host, id).anchors.map(a => a.x))

describe("a Frame's Contents rows rename inline", () => {
    test("Enter renames a path: Contents and the graph show it, one undo step, and undo puts it back", () => {
        const host = mount()
        const before = host.current!.cursor()
        const input = openRename("a", "Path 1")
        typeName(input, "Sky")
        pressKey("Enter", "Enter")
        settle()
        expect(elementExists(input)).toBe(false)
        expect(getText("vfrow-label-a")).toBe("Sky")
        expect(pathOf(host, "a").name).toBe("Sky")
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        settle()
        expect(pathOf(host, "a").name).toBeUndefined()
        expect(getText("vfrow-label-a")).toBe("Path 1")
    })

    test("Escape cancels: the field closes and nothing is renamed", () => {
        const host = mount()
        const before = host.current!.cursor()
        const input = openRename("a", "Path 1")
        typeName(input, "Sky")
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists(input)).toBe(false)
        expect(getText("vfrow-label-a")).toBe("Path 1")
        expect(pathOf(host, "a").name).toBeUndefined()
        expect(host.current!.cursor()).toBe(before)
    })

    test("a click outside commits the typed name", () => {
        const host = mount()
        const input = openRename("b", "Path 2")
        typeName(input, "Sea")
        const r = getRect(input)
        clickAt(r.x + r.width + 400, r.y + 300)
        settle()
        expect(elementExists(input)).toBe(false)
        expect(pathOf(host, "b").name).toBe("Sea")
    })

    test("a group, an image and a text rename too, each its own name", () => {
        const host = mount({ groups: [GROUP], images: [IMAGE], texts: [TEXT] })
        for (const [id, was, to] of [["g", "Group", "Hills"], ["i", "Image 1", "Photo"], ["t", "Hello", "Title"]]) {
            const input = openRename(id, was)
            typeName(input, to)
            pressKey("Enter", "Enter")
            settle()
            expect(getText(`vfrow-label-${id}`)).toBe(to)
        }
        const a = host.current!.graph.annotations!
        expect(a.groups!.find(g => g.id === "g")!.name).toBe("Hills")
        expect(a.images!.find(e => e.id === "i")!.name).toBe("Photo")
        expect(a.texts!.find(t => t.id === "t")!.name).toBe("Title")
        // A text's name is a label; its words stay.
        expect(a.texts!.find(t => t.id === "t")!.text).toBe("Hello")
    })

    // #733: the list judges a double-click by the events' own times, so a
    // busy main thread between the presses (a loaded full run, a slow board
    // render) cannot split it; a Windows full on 3df645967 did.
    test("a stall between the two presses still opens the field", () => {
        mount()
        doubleClickRowName("vfrow-label-a", { between: () => { const end = Date.now() + 450; while (Date.now() < end) { /* stall */ } } })
        settle()
        expect(elementExists("vfrow-name-input-a")).toBe(true)
    })

    test("held out: two presses 0.5 s apart pick the row and open no field", () => {
        mount()
        doubleClickRowName("vfrow-label-a", { gapSec: 0.5 })
        settle()
        expect(elementExists("vfrow-name-input-a")).toBe(false)
        // Liveness: the presses landed.
        expect(elementExists("vector-path-selection-a")).toBe(true)
    })

    test("held out: one click on a name picks the row and opens no field", () => {
        mount()
        click("vfrow-label-a")
        settle()
        expect(elementExists("vfrow-name-input-a")).toBe(false)
        expect(elementExists("vector-path-selection-a")).toBe(true)
    })
})

describe("after a Contents rename the keys are the board's", () => {
    for (const key of ["Enter", "Escape"]) test(`${key}, then an arrow nudges the member`, () => {
        const host = mount()
        const input = openRename("a", "Path 1")
        typeName(input, "Sky")
        pressKey(key, key)
        settle()
        expect(elementExists("vector-path-selection-a")).toBe(true)
        const x = minX(host, "a")
        magerie.injectKey("ArrowRight", "ArrowRight")
        settle()
        expect(minX(host, "a")).toBe(x + 1)
    })
})

describe("frameMemberLabels: one label for a member everywhere", () => {
    test("a name wins; without one, Path N, Image N, a text's first line", () => {
        const labels = frameMemberLabels([rect("a", 0, 0), rect("b", 0, 0, { name: "Sky" })], [IMAGE], [TEXT, { ...TEXT, id: "t2", text: "" }])
        expect([...labels.entries()]).toEqual([["a", "Path 1"], ["b", "Sky"], ["i", "Image 1"], ["t", "Hello"], ["t2", "Text 2"]])
    })

    test("held out: a long first line is cut at `max`, a name is not", () => {
        const long = { ...TEXT, text: "A very long heading for a frame" }
        expect(frameMemberLabels([], [], [long], 10).get("t")).toBe("A very lon...")
        expect(frameMemberLabels([], [], [{ ...long, name: "A long chosen name for it" }], 10).get("t")).toBe("A long chosen name for it")
    })
})
