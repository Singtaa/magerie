// A dialog or right-click menu over the board owns the keys (the hotkeys
// review's K5 and K6): the board's keys, node keys among them, go quiet under
// it, so its own Escape and Enter reach it, and come back when it closes.

import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, elementExists, advanceFrames } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"
import { ConfirmDialog, ContextMenuProvider, useContextMenu } from "../src/components"
import { View } from "magerie-react"
import { getFlipbookSessions, releaseAllFlipbookSessions } from "../src/canvas"
import { getLivePathBounds } from "./node-graph-utils"
import type { VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

const MOVING: FrameKeyframes = {
    tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
}

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, animationMode: "keyframes", keyframes: MOVING },
    }
}

function memberRect(): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id: "m1", anchors: [a(150, 150), a(250, 150), a(250, 250), a(150, 250)], closed: true,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

const frameGraph = (): Graph => ({ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [memberRect()] } })

interface Host {
    graph: Graph
    bridge: GraphCommandBridge | null
    log: string[]
    setDialog: ((open: boolean) => void) | null
    openMenu: ((p: { x: number; y: number }) => void) | null
}

/** A dialog the test opens and closes, over the board. */
function Around({ host, children }: { host: Host; children: React.ReactNode }) {
    const [open, setOpen] = useState(false)
    host.setDialog = setOpen
    const close = (what: string) => () => { host.log.push(what); setOpen(false) }
    return (
        <View style={{ flex: 1 }}>
            {children}
            {open && <ConfirmDialog title="Probe" message="Probe" onConfirm={close("confirm")} onCancel={close("cancel")} />}
        </View>
    )
}

function MenuGrab({ host }: { host: Host }) {
    const { openContextMenu } = useContextMenu()
    host.openMenu = p => openContextMenu([{ id: "probe", label: "Probe", onSelect: () => {} }], p)
    return null
}

function RoundTrip({ initial, host }: { initial: Graph; host: Host }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            renderAround={g => <ContextMenuProvider><MenuGrab host={host} /><Around host={host}>{g}</Around></ContextMenuProvider>}
        />
    )
}

function mount(initial: Graph): Host {
    const host: Host = { graph: initial, bridge: null, log: [], setDialog: null, openMenu: null }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<RoundTrip initial={initial} host={host} />)
    flushAll()
    advanceFrames(2)
    return host
}

function select(host: Host, ids: string[]) {
    host.bridge!.setSelection(ids)
    flushAll()
    advanceFrames(1)
}

function setDialog(host: Host, open: boolean) {
    host.setDialog!(open)
    flushAll()
    advanceFrames(2)
    expect(elementExists("confirm-dialog")).toBe(open)
}

function key(k: string, code: string) {
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(1)
}

const nodeIds = (host: Host) => host.graph.nodes.map(n => n.id)
const frames = (id: string) => getFlipbookSessions(id)?.frames.size ?? -1

/** Whether the Frame's member moves within ~500 ms of wall time (the
 *  playback ticker reads the wall clock). */
async function memberMoves(): Promise<boolean> {
    const before = getLivePathBounds("m1")!
    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25))
        flushAll()
        const now = getLivePathBounds("m1")
        if (now && Math.abs(now.x - before.x) > 1) return true
    }
    return false
}

describe("a dialog over the board owns the keys", () => {
    beforeEach(() => { releaseAllFlipbookSessions() })

    test("Escape cancels the dialog", () => {
        const host = mount(frameGraph())
        setDialog(host, true)
        key("Escape", "Escape")
        expect(host.log).toEqual(["cancel"])
        expect(elementExists("confirm-dialog")).toBe(false)
    })

    test("Enter confirms the dialog with an animated Frame selected, and the Frame does not play", async () => {
        const host = mount(frameGraph())
        select(host, ["vf1"])
        setDialog(host, true)
        key("Enter", "Enter")
        expect(host.log).toEqual(["confirm"])
        expect(await memberMoves()).toBe(false)
    })

    test("Delete under the dialog leaves the selected node; after it closes, Delete deletes it", () => {
        const host = mount(frameGraph())
        select(host, ["vf1"])
        setDialog(host, true)
        key("Backspace", "Backspace")
        expect(nodeIds(host)).toEqual(["vf1"])
        setDialog(host, false)
        select(host, ["vf1"])
        key("Backspace", "Backspace")
        expect(nodeIds(host)).toEqual([])
    })

    test("a Flipbook's N under the dialog adds no frame; after it closes, N adds one", () => {
        const host = mount({ nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 100, y: 100 })], connections: [] })
        select(host, ["fb1"])
        const before = frames("fb1")
        setDialog(host, true)
        key("n", "KeyN")
        expect(frames("fb1")).toBe(before)
        setDialog(host, false)
        select(host, ["fb1"])
        key("n", "KeyN")
        expect(frames("fb1")).toBe(before + 1)
    })
})

describe("a right-click menu over the board owns the keys", () => {
    test("Escape closes the menu; Delete under it leaves the node, and deletes it after", () => {
        const host = mount(frameGraph())
        select(host, ["vf1"])
        host.openMenu!({ x: 600, y: 600 })
        flushAll()
        advanceFrames(3)
        expect(elementExists("context-menu")).toBe(true)
        key("Backspace", "Backspace")
        expect(nodeIds(host)).toEqual(["vf1"])
        key("Escape", "Escape")
        advanceFrames(2)
        expect(elementExists("context-menu")).toBe(false)
        select(host, ["vf1"])
        key("Backspace", "Backspace")
        expect(nodeIds(host)).toEqual([])
    })
})
