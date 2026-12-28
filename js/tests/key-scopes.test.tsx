// The ten moments of the hotkeys review (section 5) as a matrix: in each,
// a key goes to the binding the scope walk picks, read from the key walk's
// own record (recordKeyOutcomesForTests). A row names the command that ran,
// a bound command's type for a declared key, "callback in <scope>" for a
// callback, or nothing when no binding takes the key. Each moment first
// checks its scopes are pushed, so a row cannot pass on a moment that never
// happened. The static side, which chords may overlap at all, is
// scripts/check-key-overlaps.mjs.
//
// Board at scale 1, origin 0: world = window px.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, getRect, getText, pointerSequence, settle, skip, missing, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { recordKeyOutcomesForTests, scopesForTests } from "../src/keybindings/testing"
import type { ScopeId } from "../src/keybindings"
import { ConfirmDialog, TextInput } from "../src/components"
import { View } from "magerie-react"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode, ToolMode } from "../src/node-graph"
import type { VectorPath, VectorGroup } from "../src/graph-model"

const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

// Who took a key

/** The bindings that ran on one press, in order. */
function takers(lines: string[]): string[] {
    const out: string[] = []
    for (const line of lines) {
        // A command that ran, ok or failed (this harness has no tool setters,
        // which the app supplies); one that declined passed the key on.
        const command = line.match(/^command (\S+) (ok|failed)$/)
        const bound = line.match(/^callback command-(.+)-[a-z0-9]+-\d+ in /)
        const callback = line.match(/^callback \S+ in (\S+)$/)
        if (command) out.push(command[1])
        else if (bound) out.push(bound[1])
        else if (callback) out.push(`callback in ${callback[1]}`)
    }
    return out
}

/** The press's takers, and the walk's lines for a failure message. */
function press(k: string, code: string, modifiers = 0): { takers: string[]; lines: string[] } {
    const rec = recordKeyOutcomesForTests()
    try {
        magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
        flushAll()
        advanceFrames(2)
    } finally {
        rec.stop()
    }
    return { takers: takers(rec.lines), lines: rec.lines }
}

interface Row {
    key: string
    code: string
    modifiers?: number
    /** What takes it: in order, one per binding that runs. */
    takers: string[]
}

const row = (key: string, code: string, takersOf: string[], modifiers?: number): Row => ({ key, code, takers: takersOf, modifiers })

// Boards

function vectorFrame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

/** vf1 with p1 loose and p3 alone in g1. */
function frameBoard(): Graph {
    const g1: VectorGroup = { id: "g1", frameId: "vf1", order: 1 }
    return {
        nodes: [vectorFrame()], connections: [],
        annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60, 0), rect("p3", 330, 140, 40, 40, 0, "g1")], groups: [g1] },
    }
}

function timelineBoard(): Graph {
    return {
        nodes: [
            {
                id: "vp1", type: "videoProxy", x: 60, y: 60, width: 220, height: 160, label: "Proxy",
                inputs: [{ id: "vp1-in-video", name: "Video", type: "video" as const }],
                outputs: [{ id: "vp1-out-video", name: "Video", type: "video" as const }],
                params: { sourcePath: "/tmp/clip.mp4", sourceGuid: "g1", duration: 2, width: 640, height: 360 },
            },
            {
                id: "vt1", type: "videoTimeline", x: 400, y: 300, width: 520, height: 148, label: "Timeline",
                inputs: [1, 2, 3, 4, 5, 6].map(i => ({ id: `vt1-in-video-${i}`, name: `Video ${i}`, type: "video" as const })),
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
                params: {
                    tracks: [{ clips: [{ id: "c1", sourceGuid: "g1", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }, { clips: [] }],
                    width: 1280, height: 720, fps: 30,
                },
            },
        ],
        connections: [
            { id: "mc1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1", managed: true },
        ],
    }
}

const flipbook = (id: string, x: number) => createGraphNode({ type: "flipbook", id, x, y: 150 })

let dialogCancels = 0
let board: Graph = { nodes: [], connections: [] }
const openDialog = { current: () => {} }

function Board({ initial, toolMode, around }: { initial: Graph; toolMode?: ToolMode; around?: "field" | "dialog" }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    board = graph
    const [dialog, setDialog] = useState(false)
    openDialog.current = () => setDialog(true)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool={toolMode ? null : "pointer"}
            toolMode={toolMode}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            brushSizeUp={() => {}}
            brushSizeDown={() => {}}
            renderAround={ng => <>
                {ng}
                {around === "field" && <View style={{ position: "absolute", left: 900, top: 700, width: 200 }}>
                    <TextInput testID="moment-field" value="" onChangeText={() => {}} />
                </View>}
                {around === "dialog" && dialog && <ConfirmDialog title="Discard?" message="Moment 9" onConfirm={() => setDialog(false)} onCancel={() => { dialogCancels++; setDialog(false) }} />}
            </>}
        />
    )
}

function mount(initial: Graph, opts: { toolMode?: ToolMode; around?: "field" | "dialog" } = {}) {
    dialogCancels = 0
    magerie.setWindowSize(1400, 900)
    mountTestHarness(<Board initial={initial} toolMode={opts.toolMode} around={opts.around} />)
    flushAll()
    advanceFrames(3)
    hideFrameContents()
}

function pressAt(x: number, y: number, modifiers?: number) {
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
    flushAll()
    advanceFrames(2)
}

/** Press a node's title strip, the way a person selects it. */
function selectNodeAt(id: string, modifiers?: number) {
    const r = magerie.findElementByTestId(`node-${id}`)!.getScreenRect()
    pressAt(r.x + 20, r.y + 20, modifiers)
}

function tap(x: number, y: number) {
    clickAt(x, y)
    advanceFrames(1)
}

// The moments

interface Moment {
    name: string
    /** Mounts the board and brings the moment about; false skips it here. */
    setup: () => Promise<boolean | void> | boolean | void
    /** Pushed in the moment: its liveness gate. */
    scopes: ScopeId[]
    rows: Row[]
}

const MOMENTS: Moment[] = [
    {
        name: "1. Empty board, pointer",
        setup: () => mount({ nodes: [], connections: [] }),
        scopes: ["board"],
        rows: [
            row("v", "KeyV", ["tool.select"]),
            row("n", "KeyN", ["tool.path"]),
            row("f", "KeyF", ["graph.zoomToFit"]),
            row("1", "Digit1", ["actionBar.recall.0"]),
            row("Tab", "Tab", ["callback in board"]),
        ],
    },
    {
        name: "2. Painting",
        setup: () => mount({ nodes: [], connections: [] }, { toolMode: "brush" }),
        scopes: ["board"],
        rows: [
            row("[", "BracketLeft", ["brush.sizeDown"]),
            row("]", "BracketRight", ["brush.sizeUp"]),
            row("2", "Digit2", ["actionBar.recall.1"]),
        ],
    },
    {
        name: "3. One Flipbook selected",
        setup: () => {
            if (!magerie.canvas) return false
            mount({ nodes: [flipbook("fb1", 300)], connections: [] })
            selectNodeAt("fb1")
        },
        scopes: ["node:flipbook", "board"],
        rows: [
            row("n", "KeyN", ["flipbook.addFrame"]),
            row("o", "KeyO", ["flipbook.toggleOnion"]),
            row("[", "BracketLeft", ["flipbook.holdShorter"]),
            row("Enter", "Enter", ["flipbook.play"]),
        ],
    },
    {
        name: "4. Two Flipbooks selected: each runs the key",
        setup: () => {
            if (!magerie.canvas) return false
            mount({ nodes: [flipbook("fb1", 200), flipbook("fb2", 700)], connections: [] })
            selectNodeAt("fb1")
            selectNodeAt("fb2", CMD)
        },
        scopes: ["node:flipbook", "board"],
        rows: [
            row("n", "KeyN", ["flipbook.addFrame", "flipbook.addFrame"]),
            row("Enter", "Enter", ["flipbook.play", "flipbook.play"]),
        ],
    },
    {
        name: "5. Frame selected, then a shape: the shape's level wins",
        setup: () => {
            mount(frameBoard())
            selectNodeAt("vf1")
            tap(160, 170)
        },
        scopes: ["edit:path", "members", "node:vectorFrame", "board"],
        rows: [
            // A lone shape in its box: the members' Delete, never the
            // board's, which would take the selected Frame with it.
            row("Delete", "Delete", ["members.delete"]),
            row("Enter", "Enter", ["members.selectInside"]),
        ],
    },
    {
        name: "6. A group selected",
        setup: () => {
            mount(frameBoard())
            tap(350, 160)
        },
        scopes: ["members", "board"],
        rows: [
            row("Enter", "Enter", ["members.selectInside"]),
            row("Delete", "Delete", ["members.delete"]),
            row("h", "KeyH", ["members.hide"], CMD | SHIFT),
        ],
    },
    {
        name: "7. Editing a path's points",
        setup: () => {
            mount(frameBoard())
            tap(160, 170)
            press("Enter", "Enter")
        },
        scopes: ["edit:path", "members", "board"],
        rows: [
            row("Delete", "Delete", ["points.delete"]),
            row("Escape", "Escape", ["points.unwind"]),
            row("a", "KeyA", ["points.selectAll"], CMD),
        ],
    },
    {
        name: "8. Typing in a field: the board keeps out",
        setup: () => {
            mount({ nodes: [], connections: [] }, { around: "field" })
            magerie.setFocusByTestId("moment-field")
            flushAll()
        },
        scopes: ["text", "board"],
        rows: [
            row("Tab", "Tab", []),
            row("n", "KeyN", []),
            row("z", "KeyZ", [], CMD),
        ],
    },
    {
        name: "9. A dialog open over a selected Flipbook: the board is inert",
        setup: () => {
            if (!magerie.canvas) return false
            mount({ nodes: [flipbook("fb1", 300)], connections: [] }, { around: "dialog" })
            selectNodeAt("fb1")
            openDialog.current()
            flushAll()
            advanceFrames(2)
        },
        scopes: ["overlay:modal", "node:flipbook", "board"],
        rows: [
            row("n", "KeyN", []),
            row("Delete", "Delete", []),
            row("Enter", "Enter", []),
        ],
    },
    {
        name: "10. A Timeline clip selected",
        setup: async () => {
            mount(timelineBoard())
            const exists = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }
            await settle("exists('timeline-clip-c1')", () => exists("timeline-clip-c1"))
            const r = getRect("timeline-clip-c1")
            pressAt(r.x + r.width / 2, r.y + r.height / 2)
            expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        },
        scopes: ["node:videoTimeline", "board"],
        rows: [
            row("Left", "ArrowLeft", ["videoTimeline.nudgeLeft"]),
            row("f", "KeyF", ["videoTimeline.frameClip"]),
            row("Delete", "Delete", ["videoTimeline.deleteClip"]),
            row("Escape", "Escape", ["videoTimeline.deselectClip"]),
        ],
    },
]

const label = (r: Row) => `${r.modifiers ? `${r.modifiers & CMD ? "Cmd+" : ""}${r.modifiers & SHIFT ? "Shift+" : ""}` : ""}${r.key}`

describe("the ten moments: who takes each key", () => {
    for (const m of MOMENTS) {
        for (const r of m.rows) {
            test(`${m.name}: ${label(r)} -> ${r.takers.join(", ") || "nothing"}`, async () => {
                if (await m.setup() === false) return skip(missing("canvas"))
                for (const s of m.scopes) expect(`${s} pushed: ${scopesForTests().includes(s)}`).toBe(`${s} pushed: true`)
                const want = `${label(r)}: ${r.takers.join(", ")}`
                const got = press(r.key, r.code, r.modifiers)
                const seen = `${label(r)}: ${got.takers.join(", ")}`
                expect(seen === want ? seen : `${seen} (the walk: ${got.lines.join("; ") || "no line"})`).toBe(want)
            })
        }
    }

    test("5. Frame selected, then a shape: Delete removes the shape and keeps the Frame", () => {
        mount(frameBoard())
        selectNodeAt("vf1")
        tap(160, 170)
        expect(scopesForTests()).toContain("edit:path")
        press("Delete", "Delete")
        expect(`nodes ${board.nodes.map(n => n.id).join(",")}, paths ${board.annotations?.paths?.map(p => p.id).join(",")}`).toBe("nodes vf1, paths p3")
    })

    // The two sides of the members' Delete: it must not move the bug.
    test("7. With a shape's points open, Delete removes the selected point, not the shape", () => {
        mount(frameBoard())
        tap(160, 170)
        press("Enter", "Enter")
        tap(130, 140)
        const taken = press("Delete", "Delete").takers
        const p1 = board.annotations?.paths?.find(p => p.id === "p1")
        expect(`${taken.join(",")}: p1 ${p1 ? `${p1.anchors.length} anchors` : "gone"}`).toBe("points.delete: p1 3 anchors")
    })

    test("A Frame selected alone: Delete removes the Frame", () => {
        mount(frameBoard())
        selectNodeAt("vf1")
        expect(scopesForTests()).not.toContain("members")
        const taken = press("Delete", "Delete").takers
        expect(`${taken.join(",")}: nodes ${board.nodes.map(n => n.id).join(",")}`).toBe("graph.delete: nodes ")
    })

    test("9. A dialog open: Escape closes it", () => {
        if (!magerie.canvas) return skip(missing("canvas"))
        mount({ nodes: [flipbook("fb1", 300)], connections: [] }, { around: "dialog" })
        openDialog.current()
        flushAll()
        expect(scopesForTests()).toContain("overlay:modal")
        magerie.setFocusByTestId("confirm-dialog")
        flushAll()
        press("Escape", "Escape")
        expect(dialogCancels).toBe(1)
        expect(magerie.findElementByTestId("confirm-dialog")).toBeFalsy()
    })
})
