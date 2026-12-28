// Shift+H and Shift+V flip the selected Frame members (Figma's keys): about
// the centre of the box around them, one undo step per press. A shape with
// its points open counts as selected. With only the Frame selected the key is
// the board's: Shift+H stays Show Hidden Nodes. The keys are the Frame's, so
// a remap moves them.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; p1 at (130, 140) 60 x 60, p2 at (330, 140) 40 x 40, image i1 at
// (360, 260) 60 x 30.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { recordKeyOutcomesForTests, scopesForTests } from "../src/keybindings/testing"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { UserKeybinding } from "../src/keybindings"
import type { VectorPath, FrameImageElement } from "../src/graph-model"
import { PlaybackStore, isGPUAvailable } from "../src/pipeline"

const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

const IMG: FrameImageElement = { id: "i1", frameId: "vf1", x: 360, y: 260, width: 60, height: 30, source: { kind: "node", nodeId: "src1" }, order: 2 }

let board: Graph = { nodes: [], connections: [] }
let undo: () => void = () => {}

function Board({ overrides, store }: { overrides?: UserKeybinding[]; store: PlaybackStore }) {
    const initial: Graph = {
        nodes: [frame()], connections: [],
        annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60, 0), rect("p2", 330, 140, 40, 40, 1)], images: [IMG] },
    }
    const actions = useGraphActions(initial)
    board = actions.graph
    undo = actions.undo
    return (
        <NodeGraphTestWrapper
            initialGraph={actions.graph}
            actionLog={actions.actionLog}
            onAction={(a: NodeGraphAction) => actions.handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            userKeybindings={overrides}
            playbackStore={store}
        />
    )
}

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const gpu = magerie.gpu
    if (gpu) store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", gpu.createBlankTexture(64, 64, 1, 0, 0, 1)]]) })
    return store
}

function mount(overrides?: UserKeybinding[]) {
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board overrides={overrides} store={texturedStore()} />)
    flushAll()
    advanceFrames(3)
}

function selectFrame() {
    const r = magerie.findElementByTestId("node-vf1")!.getScreenRect()
    pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }, { type: "up", x: r.x + 20, y: r.y + 20 }])
    flushAll()
    advanceFrames(2)
}

function tap(x: number, y: number, modifiers?: number) {
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
    flushAll()
    advanceFrames(1)
}

/** The bound commands and commands the press ran. */
function press(k: string, code: string, modifiers = 0): string[] {
    const rec = recordKeyOutcomesForTests()
    try {
        magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
        flushAll()
        advanceFrames(2)
    } finally {
        rec.stop()
    }
    const out: string[] = []
    for (const line of rec.lines) {
        const command = line.match(/^command (\S+) (ok|failed)$/)
        const bound = line.match(/^callback command-(.+)-[a-z0-9]+-\d+ in /)
        if (command) out.push(command[1])
        else if (bound) out.push(bound[1])
    }
    return out
}

const corners = (id: string) => board.annotations?.paths?.find(p => p.id === id)?.anchors.map(a => `${a.x},${a.y}`).join(" ")

describe("Shift+H / Shift+V flip the selected members", () => {
    test("Shift+H on two shapes mirrors them about the box's centre, one undo step", () => {
        mount()
        tap(160, 170)
        tap(350, 160, SHIFT)
        expect(scopesForTests()).toContain("members")
        expect(press("H", "KeyH", SHIFT)).toEqual(["members.flipH"])
        // The box is x 130..370, so x goes to 500 - x.
        expect(corners("p1")).toBe("370,140 310,140 310,200 370,200")
        expect(corners("p2")).toBe("170,140 130,140 130,180 170,180")
        undo()
        flushAll()
        expect(corners("p1")).toBe("130,140 190,140 190,200 130,200")
        expect(corners("p2")).toBe("330,140 370,140 370,180 330,180")
    })

    test("Shift+V on a lone shape mirrors it about its own centre", () => {
        mount()
        tap(160, 170)
        expect(press("V", "KeyV", SHIFT)).toEqual(["members.flipV"])
        // y 140..200: y goes to 340 - y.
        expect(corners("p1")).toBe("130,200 190,200 190,140 130,140")
        expect(corners("p2")).toBe("330,140 370,140 370,180 330,180")
    })

    test("a shape with its points open flips", () => {
        mount()
        tap(160, 170)
        magerie.injectKey("Enter", "Enter")
        flushAll()
        advanceFrames(2)
        expect(scopesForTests()).toContain("edit:path")
        expect(press("H", "KeyH", SHIFT)).toEqual(["members.flipH"])
        expect(corners("p1")).toBe("190,140 130,140 130,200 190,200")
    })

    test("with only the Frame selected, Shift+H stays Show Hidden Nodes", () => {
        mount()
        selectFrame()
        expect(scopesForTests()).toContain("node:vectorFrame")
        expect(scopesForTests()).not.toContain("members")
        expect(press("H", "KeyH", SHIFT)).toEqual(["graph.toggleShowHidden"])
        expect(corners("p1")).toBe("130,140 190,140 190,200 130,200")
    })

    test("a remap moves the flip; Shift+H is Show Hidden Nodes again", () => {
        mount([{ commandType: "members.flipH", shortcut: "Shift+K" }])
        tap(160, 170)
        expect(press("H", "KeyH", SHIFT)).toEqual(["graph.toggleShowHidden"])
        expect(press("K", "KeyK", SHIFT)).toEqual(["members.flipH"])
        expect(corners("p1")).toBe("190,140 130,140 130,200 190,200")
    })
})

describeIf(isGPUAvailable(), "the flip on an image", () => {
    test("Shift+H mirrors an image and Shift+V turns the mirror into a half turn", () => {
        mount()
        tap(390, 275)
        const img = () => board.annotations?.images?.find(i => i.id === "i1")
        expect(press("H", "KeyH", SHIFT)).toEqual(["members.flipH"])
        expect(`${img()?.x} ${img()?.y} ${img()?.flipX}`).toBe("360 260 true")
        expect(press("V", "KeyV", SHIFT)).toEqual(["members.flipV"])
        // Mirrored both ways is a half turn, not a mirror.
        const i = img()!
        expect(`${Math.round(i.x)} ${Math.round(i.y)} ${i.flipX ?? false} ${Math.abs(Math.round(((i.rotation ?? 0) * 180) / Math.PI))}`).toBe("360 260 false 180")
    })
})
