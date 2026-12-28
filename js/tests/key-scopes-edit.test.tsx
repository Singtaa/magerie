// The edit modes' own keys live in edit scopes (hotkeys Phase 2 slice D):
// - a lasso transform is edit:lasso (Escape cancels, Enter commits, Cmd+Z /
//   Cmd+Shift+Z step the handles), above every node key on the same chord;
// - a selected path is edit:path (Escape unwinds, Enter / Shift+Enter close
//   the points, Cmd+Enter bakes);
// - an open pen draft is edit:pen (Enter / Escape finish it, Backspace /
//   Delete / Cmd+Z step it back), and the newest push on a chord wins.
// The Monitor gizmo's drag is edit:gizmo, pinned in video-gizmo.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useShortcut } from "../src/keybindings"
import { scopesForTests } from "../src/keybindings/testing"
import { useGraphActions } from "../src/node-graph"
import { useLassoTransformLifecycle } from "../src/node-graph/hooks"
import type { UseLassoTransformLifecycleOptions } from "../src/node-graph/hooks"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath } from "../src/graph-model"

const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift
const emptyRegistry = new CommandRegistry<{}>()

function key(k: string, code: string, modifiers = 0) {
    magerie.injectKey(k, code, modifiers ? { modifiers } : undefined)
    flushAll()
    advanceFrames(1)
}

// edit:lasso

const lassoCalls: string[] = []

/** The transform lifecycle with its collaborators stubbed: only its keys
 *  are under test. */
function LassoTransform({ active }: { active: boolean }) {
    const transformRef = useRef({
        enter: () => {},
        cancel: () => {},
        commit: () => null,
        undoTransform: () => { lassoCalls.push("undo") },
        redoTransform: () => { lassoCalls.push("redo") },
    })
    const options = {
        lassoTransformActive: active,
        onLassoTransformCancel: () => { lassoCalls.push("cancel") },
        onLassoTransformCommit: () => { lassoCalls.push("commit") },
        lassoTransformRef: transformRef,
        lassoSelectionRef: { current: null },
        setLassoSelection: () => {},
        recordVDragUndo: () => {},
        recordLassoChangeRef: { current: () => {} },
        consumePendingPaste: () => ({ pending: false, selectionBefore: null }),
    } as unknown as UseLassoTransformLifecycleOptions
    useLassoTransformLifecycle(options)
    // A lower key on Enter, standing for Flipbook's play: the transform's
    // commit ranks above it.
    useShortcut("Enter", () => { lassoCalls.push("node-enter") }, { scope: "app" })
    return null
}

function mountLasso(active: boolean) {
    lassoCalls.length = 0
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider><LassoTransform active={active} /></KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
}

describe("a lasso transform is edit:lasso", () => {
    test("while it lasts its four keys are the scope's; Enter commits over a node's Enter", () => {
        mountLasso(true)
        expect(scopesForTests()).toEqual(["edit:lasso"])
        key("Enter", "Enter")
        key("Escape", "Escape")
        key("z", "KeyZ", CMD)
        key("z", "KeyZ", CMD | SHIFT)
        expect(lassoCalls).toEqual(["commit", "cancel", "undo", "redo"])
    })

    test("with no transform the scope is not there and Enter is the node's", () => {
        mountLasso(false)
        expect(scopesForTests()).toEqual([])
        key("Enter", "Enter")
        expect(lassoCalls).toEqual(["node-enter"])
    })
})

// edit:path and edit:pen, on the board

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order: 0,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

function Board({ tool, initial, host }: { tool: "pointer" | "pen-path"; initial: Graph; host: { current: Graph } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool={tool}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mountBoard(tool: "pointer" | "pen-path"): { current: Graph } {
    const host: { current: Graph } = { current: { nodes: [], connections: [] } }
    magerie.setWindowSize(1200, 900)
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60)] } }
    mountTestHarness(<Board tool={tool} initial={initial} host={host} />)
    flushAll()
    advanceFrames(2)
    return host
}

function tap(x: number, y: number, modifiers = 0) {
    clickAt(x, y, modifiers ? { modifiers } : undefined)
    advanceFrames(1)
}

describe("a selected path is edit:path", () => {
    test("selecting it pushes the scope; its Escape deselects and pops it", () => {
        mountBoard("pointer")
        expect(scopesForTests()).not.toContain("edit:path")
        tap(160, 170)
        expect(scopesForTests()).toContain("edit:path")
        key("Escape", "Escape")
        expect(scopesForTests()).not.toContain("edit:path")
    })
})

describe("an open pen draft is edit:pen", () => {
    test("two clicks open the draft and push the scope; Escape finishes it and pops it", () => {
        const host = mountBoard("pen-path")
        const before = host.current.annotations?.paths?.length ?? 0
        tap(300, 300)
        tap(380, 320)
        expect(scopesForTests()).toContain("edit:pen")
        key("Escape", "Escape")
        expect(scopesForTests()).not.toContain("edit:pen")
        expect(host.current.annotations?.paths?.length ?? 0).toBe(before + 1)
    })

    test("Backspace steps the draft back instead of deleting anything", () => {
        const host = mountBoard("pen-path")
        tap(300, 300)
        tap(380, 320)
        tap(380, 380)
        key("Backspace", "Backspace")
        expect(scopesForTests()).toContain("edit:pen")
        key("Enter", "Enter")
        const made = host.current.annotations!.paths!.find(p => p.id !== "p1")
        expect(made?.anchors.length).toBe(2)
    })
})
