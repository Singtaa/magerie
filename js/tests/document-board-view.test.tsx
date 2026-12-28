// A document reopens at the view it was saved with.
//
// Opening a .mage always fitted the board, wherever the user had left it:
// the file stored no view (RuntimeDocument.viewport was runtime-only). Save
// now writes the Main Board's view as workspace.view (the world point at the
// centre of the visible board, plus the zoom), and open restores it. A centre
// rather than a pan offset, so a window of another size keeps the same thing
// in the middle. A file without one (a new board, an older file, a damaged
// value) still opens fitted. Panning alone does not dirty the document.

import React, { useCallback, useRef } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, getRect } from "./framework"
import { View } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { parseBoardView, parseSubgraphPath, openDocumentForEdit, hasArchive } from "../src/document"
import type { BoardView, DocumentHandle, MagerieDocument, SavedSubgraphLevel } from "../src/document"
import { viewportToBoardView, boardViewToViewport, isUndoableAction, createGraphNode, runtimeGraphToSubgraph } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { applyOpenedDocument, useDocumentSave, useSubgraphNavigation, restoreSubgraphFrames, rootBoardView, savedSubgraphPath, writeBackupBoardPosition, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { ApplyOpenedDocumentActions, UseDocumentSaveResult, SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import { hasNativeFS, getFS } from "../src/fs"

/** Three nodes spread wider than the window, so a fit zooms out well below 1. */
function wideGraph(): Graph {
    const node = (id: string, x: number, y: number) => ({
        id, type: "noise", x, y, width: 200, height: 100, label: id,
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
    })
    return { nodes: [node("left", 0, 0), node("middle", 1500, 600), node("right", 3000, 0)], connections: [] }
}

/** The world point at the centre of a container, for a viewport. */
function worldAtCenter(vp: { x: number; y: number; scale: number }, w: number, h: number) {
    return { x: (w / 2 - vp.x) / vp.scale, y: (h / 2 - vp.y) / vp.scale }
}

describe("parseBoardView: only a whole, finite view is a saved view", () => {
    test("a valid view comes back as is; anything else is no view", () => {
        expect(parseBoardView({ centerX: 1500, centerY: 650, scale: 1.5 })).toEqual({ centerX: 1500, centerY: 650, scale: 1.5 })
        expect(parseBoardView(undefined)).toBe(undefined)
        expect(parseBoardView(null)).toBe(undefined)
        expect(parseBoardView("1,2,3")).toBe(undefined)
        expect(parseBoardView({ centerX: 1, centerY: 2 })).toBe(undefined)
        expect(parseBoardView({ centerX: NaN, centerY: 2, scale: 1 })).toBe(undefined)
        expect(parseBoardView({ centerX: 1, centerY: 2, scale: 0 })).toBe(undefined)
        expect(parseBoardView({ centerX: 1, centerY: 2, scale: -1 })).toBe(undefined)
        expect(parseBoardView({ centerX: "1", centerY: 2, scale: 1 })).toBe(undefined)
    })
})

describe("board view <-> viewport", () => {
    test("round trip, and another window size keeps the same centre and zoom", () => {
        const vp = { x: -2000, y: -700, scale: 1.5 }
        const view = viewportToBoardView(vp, { width: 1280, height: 800 }, 40)
        expect(boardViewToViewport(view, { width: 1280, height: 800 }, 40)).toEqual(vp)
        // A smaller window: the same world point sits at ITS visible centre.
        const small = boardViewToViewport(view, { width: 700, height: 500 }, 40)
        expect(small.scale).toBe(1.5)
        expect((700 / 2 - small.x) / small.scale).toBeCloseTo(view.centerX, 6)
        expect(((500 + 40) / 2 - small.y) / small.scale).toBeCloseTo(view.centerY, 6)
    })

    test("a zoom outside the board's range is clamped", () => {
        expect(boardViewToViewport({ centerX: 0, centerY: 0, scale: 500 }, { width: 100, height: 100 }, 0).scale).toBe(20)
        expect(boardViewToViewport({ centerX: 0, centerY: 0, scale: 0.0001 }, { width: 100, height: 100 }, 0).scale).toBe(0.05)
    })
})

describe("the board opens on the saved view", () => {
    // The middle node's centre, zoomed in: nothing a fit would produce.
    const SAVED: BoardView = { centerX: 1600, centerY: 650, scale: 1.5 }

    test("with a saved view: that point in the middle, at that zoom (not a fit)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} initialView={SAVED} />)
        flushAll()
        const vp = getNodeGraphDebugState().viewport
        expect(vp.scale).toBe(1.5)
        const c = worldAtCenter(vp, 1280, 800)
        expect(c.x).toBeCloseTo(1600, 3)
        expect(c.y).toBeCloseTo(650, 3)
    })

    test("in a smaller window: still that point in the middle, at that zoom", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} initialView={SAVED}
            renderAround={(g) => <View style={{ width: 700, height: 500 }}>{g}</View>} />)
        flushAll()
        const vp = getNodeGraphDebugState().viewport
        expect(vp.scale).toBe(1.5)
        const c = worldAtCenter(vp, 700, 500)
        expect(c.x).toBeCloseTo(1600, 3)
        expect(c.y).toBeCloseTo(650, 3)
    })

    test("without one: the board fits", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} />)
        flushAll()
        expect(getNodeGraphDebugState().viewport.scale < 1).toBe(true)
    })

    test("before its first layout lands the saved view, the board reports that view, not where it starts (#1029)", () => {
        // What a save or a backup reads off a board just mounted: the bridge
        // registers as it mounts, before the layout that frames it.
        const atRegister: BoardView[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} initialView={SAVED}
            onBridgeReady={(b) => { if (b) atRegister.push(b.getBoardView()) }} />)
        flushAll()
        expect(atRegister.length > 0).toBe(true)   // liveness: read at registration
        expect(atRegister[0]).toEqual(SAVED)
        // After the layout: the live view, the same place.
        const vp = getNodeGraphDebugState().viewport
        expect(vp.scale).toBe(1.5)
    })

    test("panning and zooming add no undoable action, so they don't dirty the document", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} initialView={SAVED} onAction={(a) => actions.push(a)} />)
        flushAll()
        // The debug viewport text does not re-render on a pinch (it is a
        // SharedValue): the node's on-screen width is the liveness signal.
        const before = getRect("node-middle").width
        magerie.injectMagnifyOnElement("node-graph", 0.3)
        advanceFrames(3)
        expect(getRect("node-middle").width > before * 1.2).toBe(true)   // liveness: the zoom happened
        expect(actions.filter(isUndoableAction).length).toBe(0)
    })
})

describe("applyOpenedDocument hands the saved view to the remount", () => {
    function mageDoc(workspace?: MagerieDocument["workspace"]): MagerieDocument {
        return {
            schemaVersion: "2.5.0",
            meta: { name: "D", author: null, createdAt: "2026-10-06T00:00:00.000Z", modifiedAt: "2026-10-06T00:00:00.000Z" },
            graph: { nodes: [], connections: [] },
            assets: [],
            workspace,
        } as MagerieDocument
    }
    function run(doc: MagerieDocument) {
        const calls: Array<{ name: string; arg?: unknown }> = []
        const rec = (name: string) => (...a: unknown[]) => { calls.push({ name, arg: a[0] }) }
        const actions = {
            updateGraphRef: rec("updateGraphRef"), setDocumentName: rec("setDocumentName"), setFilePath: rec("setFilePath"),
            setIsDirty: rec("setIsDirty"), setInitialView: rec("setInitialView"), openSubgraphPath: rec("openSubgraphPath"), bumpDocumentKey: rec("bumpDocumentKey"),
            purgeRemovedInstanceStates: rec("purgeRemovedInstanceStates"), setPipelineGraph: rec("setPipelineGraph"),
            restoreCanvasData: rec("restoreCanvasData"), addRecentDocument: rec("addRecentDocument"),
            setInitialBrushSlotIds: rec("setInitialBrushSlotIds"), seedActionBar: rec("seedActionBar"),
        } as unknown as ApplyOpenedDocumentActions
        applyOpenedDocument(doc, "/tmp/d.mage", actions)
        return calls
    }

    test("the saved view, set before the remount", () => {
        const calls = run(mageDoc({ view: { centerX: 10, centerY: 20, scale: 2 } }))
        const set = calls.findIndex(c => c.name === "setInitialView")
        expect(set >= 0).toBe(true)
        expect(calls[set].arg).toEqual({ centerX: 10, centerY: 20, scale: 2 })
        expect(set < calls.findIndex(c => c.name === "bumpDocumentKey")).toBe(true)
    })

    test("no view, or a damaged one: undefined (the board fits)", () => {
        expect(run(mageDoc()).find(c => c.name === "setInitialView")!.arg).toBe(undefined)
        const damaged = run(mageDoc({ view: { centerX: 1, centerY: 2, scale: 0 } } as MagerieDocument["workspace"]))
        expect(damaged.find(c => c.name === "setInitialView")!.arg).toBe(undefined)
    })
})

describeIf(hasArchive() && hasNativeFS(), "save writes the view; reopening reads it back", () => {
    function SaveHarness({ api, view }: { api: { current: UseDocumentSaveResult | null }; view: { current: BoardView | undefined } }) {
        const graphRef = useRef<Graph>(wideGraph())
        const docHandleRef = useRef<DocumentHandle | null>(null)
        const result = useDocumentSave({
            graphRef,
            reconstructRootGraph: () => graphRef.current,
            subgraphPathRef: useRef<unknown[]>([]),
            docHandleRef,
            setDocHandle: (h) => { docHandleRef.current = h },
            documentNameRef: useRef("View test"),
            filePathRef: useRef<string | null>(null),
            setFilePath: () => {},
            setIsDirty: () => {},
            addRecentDocument: () => {},
            markGraphSavedRef: useRef<(() => void) | null>(null),
            getNodeInstanceState: () => undefined,
            getNodeInstanceStateKeys: () => [],
            setNodeInstanceState: () => {},
            getBoardView: () => view.current,
        })
        api.current = result
        return null
    }

    function savedView(path: string): unknown {
        const opened = openDocumentForEdit(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) return undefined
        const v = opened.value.document.workspace?.view
        opened.value.close()
        return v
    }

    test("Save writes the current view; a later save without a board keeps it", async () => {
        const fs = getFS()
        const dir = fs.join(fs.tempDir, `magerie-board-view-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        const path = fs.join(dir, "view.mage")
        const api: { current: UseDocumentSaveResult | null } = { current: null }
        const view: { current: BoardView | undefined } = { current: { centerX: 1600, centerY: 650, scale: 1.5 } }
        mountTestHarness(<SaveHarness api={api} view={view} />)
        flushAll()
        expect(api.current!.saveToPath(path, wideGraph(), { quiet: true })).toEqual({ ok: true })
        expect(savedView(path)).toEqual({ centerX: 1600, centerY: 650, scale: 1.5 })
        expect(parseBoardView(savedView(path))).toEqual({ centerX: 1600, centerY: 650, scale: 1.5 })

        // Pan, save again: the new view replaces the old.
        view.current = { centerX: -40, centerY: 12, scale: 0.5 }
        expect(api.current!.saveToPath(path, wideGraph(), { quiet: true })).toEqual({ ok: true })
        expect(savedView(path)).toEqual({ centerX: -40, centerY: 12, scale: 0.5 })

        // No board to read (undefined): the file keeps the view it has.
        view.current = undefined
        expect(api.current!.saveToPath(path, wideGraph(), { quiet: true })).toEqual({ ok: true })
        expect(savedView(path)).toEqual({ centerX: -40, centerY: 12, scale: 0.5 })
        await fs.deleteRecursive(dir)
    })
})

// The subgraph the user was in
//
// Save also writes the subgraph path (workspace.subgraphPath: node ids,
// outermost first, each level with its interior's view); open goes back in,
// each level at its view. A level whose subgraph is gone ends the path there.

function noise(id: string): GraphNode {
    return createGraphNode({ type: "noise", x: 0, y: 0, id })
}
function subgraphNode(id: string, interior: Graph, label?: string, actionBar?: ActionBarData): GraphNode {
    const node = createGraphNode({ type: "subgraph", x: 500, y: 0, id })
    node.subgraph = runtimeGraphToSubgraph(interior, actionBar)
    if (label) node.label = label
    return node
}
const BAR_A = { ...createEmptyActionBar(), slots: createEmptyActionBar().slots.map((s, i) => (i === 0 ? { kind: "nodes", nodeIds: ["inner-a"] } : s)) } as ActionBarData
/** root -> "sg-a" (label "Outer") -> "sg-b" (label "Inner"). */
function nestedGraph(opts: { dropB?: boolean; renameA?: string } = {}): Graph {
    const b: Graph = { nodes: [noise("inner-b")], connections: [] }
    const a: Graph = { nodes: [noise("inner-a"), ...(opts.dropB ? [] : [subgraphNode("sg-b", b, "Inner")])], connections: [] }
    return { nodes: [noise("top"), subgraphNode("sg-a", a, opts.renameA ?? "Outer", BAR_A)], connections: [] }
}
const ROOT_VIEW: BoardView = { centerX: 10, centerY: 20, scale: 0.5 }
const A_VIEW: BoardView = { centerX: 30, centerY: 40, scale: 1.25 }
const B_VIEW: BoardView = { centerX: 50, centerY: 60, scale: 2 }
const SAVED_PATH: SavedSubgraphLevel[] = [{ nodeId: "sg-a", view: A_VIEW }, { nodeId: "sg-b", view: B_VIEW }]

describe("parseSubgraphPath: the saved path, read defensively", () => {
    test("a valid path comes back; no path, or not a list, is the Main Board", () => {
        expect(parseSubgraphPath(SAVED_PATH)).toEqual(SAVED_PATH)
        expect(parseSubgraphPath(undefined)).toEqual([])
        expect(parseSubgraphPath({ nodeId: "sg-a" })).toEqual([])
    })
    test("reading stops at a damaged level; a damaged view only drops the view", () => {
        expect(parseSubgraphPath([{ nodeId: "sg-a" }, { nodeId: 7 }, { nodeId: "sg-c" }])).toEqual([{ nodeId: "sg-a" }])
        expect(parseSubgraphPath([{ nodeId: "" }])).toEqual([])
        expect(parseSubgraphPath([{ nodeId: "sg-a", view: { centerX: 1, centerY: 2, scale: 0 } }])).toEqual([{ nodeId: "sg-a" }])
    })
})

describe("restoreSubgraphFrames: a saved path rebuilds the frames a descent would", () => {
    const rootBar = createEmptyActionBar()

    test("the whole path: each frame parks its level's view and bar; the deepest opens at its own", () => {
        const r = restoreSubgraphFrames(nestedGraph(), rootBar, SAVED_PATH, ROOT_VIEW)!
        expect(r.frames.map(f => f.nodeId)).toEqual(["sg-a", "sg-b"])
        expect(r.frames.map(f => f.label)).toEqual(["Outer", "Inner"])
        expect(r.frames[0].view).toEqual(ROOT_VIEW)     // the Main Board, parked
        expect(r.frames[1].view).toEqual(A_VIEW)        // Outer's interior, parked
        expect(r.frames[0].actionBar).toBe(rootBar)
        expect(r.frames[1].actionBar).toEqual(BAR_A)
        expect(r.graph.nodes.map(n => n.id)).toEqual(["inner-b"])
        expect(r.view).toEqual(B_VIEW)
    })

    test("a level since deleted: the deepest level that still exists", () => {
        const r = restoreSubgraphFrames(nestedGraph({ dropB: true }), rootBar, SAVED_PATH, ROOT_VIEW)!
        expect(r.frames.map(f => f.nodeId)).toEqual(["sg-a"])
        expect(r.graph.nodes.map(n => n.id)).toEqual(["inner-a"])
        expect(r.view).toEqual(A_VIEW)
    })

    test("a subgraph since renamed is still found (by id), under its new name", () => {
        const r = restoreSubgraphFrames(nestedGraph({ renameA: "Renamed" }), rootBar, SAVED_PATH, ROOT_VIEW)!
        expect(r.frames.map(f => f.label)).toEqual(["Renamed", "Inner"])
    })

    test("nothing left to enter, or no path: undefined (the Main Board)", () => {
        expect(restoreSubgraphFrames(nestedGraph(), rootBar, [{ nodeId: "gone" }], ROOT_VIEW)).toBe(undefined)
        expect(restoreSubgraphFrames(nestedGraph(), rootBar, [{ nodeId: "top" }], ROOT_VIEW)).toBe(undefined)  // not a subgraph
        expect(restoreSubgraphFrames(nestedGraph(), rootBar, [], ROOT_VIEW)).toBe(undefined)
    })
})

describe("what save reads off the board", () => {
    // A board whose conversion is visible: the view of viewport v is { v.x, v.y, v.scale }.
    const LIVE: BoardView = { centerX: 99, centerY: 98, scale: 3 }
    const board = {
        getBoardView: (vp?: { x: number; y: number; scale: number }) => (vp ? { centerX: vp.x, centerY: vp.y, scale: vp.scale } : LIVE),
    }
    const frame = (nodeId: string, parked: { viewport?: { x: number; y: number; scale: number }; view?: BoardView }): SubgraphFrame =>
        ({ nodeId, label: nodeId, graph: { nodes: [], connections: [] }, ...parked })

    test("on the Main Board: its live view, and an empty path", () => {
        expect(rootBoardView([], board)).toEqual(LIVE)
        expect(savedSubgraphPath([], board)).toEqual([])
    })

    test("two deep: the root and outer views parked on the frames, the deepest live", () => {
        // Entered live (viewports) and restored from a file (views) mix.
        const path = [frame("sg-a", { viewport: { x: 1, y: 2, scale: 0.5 } }), frame("sg-b", { view: A_VIEW })]
        expect(rootBoardView(path, board)).toEqual({ centerX: 1, centerY: 2, scale: 0.5 })
        expect(savedSubgraphPath(path, board)).toEqual([{ nodeId: "sg-a", view: A_VIEW }, { nodeId: "sg-b", view: LIVE }])
    })

    test("no board mounted: undefined, so the file keeps what it has", () => {
        expect(rootBoardView([], null)).toBe(undefined)
        expect(savedSubgraphPath([], null)).toBe(undefined)
    })
})

describe("the crash backup's position (#1029)", () => {
    const OPENED: BoardView = { centerX: 300, centerY: 200, scale: 0.75 }
    const LIVE: BoardView = { centerX: 99, centerY: 98, scale: 3 }
    /** The backup's archive: a fresh document, no position yet. */
    function freshArchive() {
        let workspace: MagerieDocument["workspace"] | undefined
        const handle = { get document() { return { workspace } }, updateWorkspace: (w: MagerieDocument["workspace"]) => { workspace = w } }
        return { handle: handle as unknown as DocumentHandle, workspace: () => workspace }
    }

    test("no board up (a document just swapped in): the open document's view and path, not 0,0,1", () => {
        const a = freshArchive()
        writeBackupBoardPosition(a.handle, { view: OPENED, subgraphPath: [{ nodeId: "sg-a", view: A_VIEW }] }, undefined, undefined)
        expect(a.workspace()?.view).toEqual(OPENED)
        expect(a.workspace()?.subgraphPath).toEqual([{ nodeId: "sg-a", view: A_VIEW }])
    })

    test("a board up: its own view and path", () => {
        const a = freshArchive()
        writeBackupBoardPosition(a.handle, { view: OPENED, subgraphPath: [{ nodeId: "sg-a" }] }, LIVE, [])
        expect(a.workspace()?.view).toEqual(LIVE)
        expect(a.workspace()?.subgraphPath).toBe(undefined)
    })

    test("neither (a new board): no view, so the backup opens fitted", () => {
        const a = freshArchive()
        writeBackupBoardPosition(a.handle, undefined, undefined, undefined)
        expect(a.workspace()?.view).toBe(undefined)
        // A damaged view in the open document is no view either.
        writeBackupBoardPosition(a.handle, { view: { centerX: 1, centerY: 2, scale: 0 } } as MagerieDocument["workspace"], undefined, undefined)
        expect(a.workspace()?.view).toBe(undefined)
    })
})

describe("applyOpenedDocument goes back into the saved subgraph", () => {
    function run(workspace?: MagerieDocument["workspace"]) {
        const calls: Array<{ name: string; args: unknown[] }> = []
        const rec = (name: string) => (...args: unknown[]) => { calls.push({ name, args }) }
        const actions = {
            updateGraphRef: rec("updateGraphRef"), setDocumentName: rec("setDocumentName"), setFilePath: rec("setFilePath"),
            setIsDirty: rec("setIsDirty"), setInitialView: rec("setInitialView"), openSubgraphPath: rec("openSubgraphPath"),
            bumpDocumentKey: rec("bumpDocumentKey"), purgeRemovedInstanceStates: rec("purgeRemovedInstanceStates"),
            setPipelineGraph: rec("setPipelineGraph"), restoreCanvasData: rec("restoreCanvasData"), addRecentDocument: rec("addRecentDocument"),
            setInitialBrushSlotIds: rec("setInitialBrushSlotIds"), seedActionBar: rec("seedActionBar"),
        } as unknown as ApplyOpenedDocumentActions
        applyOpenedDocument({
            schemaVersion: "2.5.0",
            meta: { name: "D", author: null, createdAt: "2026-10-06T00:00:00.000Z", modifiedAt: "2026-10-06T00:00:00.000Z" },
            graph: { nodes: [], connections: [] }, assets: [], workspace,
        } as MagerieDocument, "/tmp/d.mage", actions)
        return calls
    }

    test("the saved path and the Main Board's view, once the root graph and its bar are in place", () => {
        const calls = run({ view: ROOT_VIEW, subgraphPath: SAVED_PATH })
        const open = calls.findIndex(c => c.name === "openSubgraphPath")
        expect(open >= 0).toBe(true)
        expect(calls[open].args).toEqual([SAVED_PATH, ROOT_VIEW])
        expect(open > calls.findIndex(c => c.name === "seedActionBar")).toBe(true)
        expect(open > calls.findIndex(c => c.name === "updateGraphRef")).toBe(true)
    })

    test("an older file with no path: the Main Board (an empty path, dropping any old one)", () => {
        const calls = run({ view: ROOT_VIEW })
        expect(calls.find(c => c.name === "openSubgraphPath")!.args).toEqual([[], ROOT_VIEW])
    })
})

describe("useSubgraphNavigation: open into a path, and going in and out is not an edit", () => {
    interface Api {
        nav: UseSubgraphNavigationResult
        graphRef: { current: Graph }
        documentKey: number
    }
    function NavHarness({ api, root, dirty }: { api: { current: Api | null }; root: Graph; dirty: boolean[] }) {
        const graphRef = useRef<Graph>(root)
        const subgraphPathRef = useRef<SubgraphFrame[]>([])
        const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
        const vpRef = useRef({ x: 5, y: 6, scale: 0.75 })
        const bridgeRef = useRef({
            getViewport: () => ({ ...vpRef.current, width: 1280, height: 800 }),
        } as unknown as GraphCommandBridge)
        const [{ documentKey }, dispatchBoardKeys] = React.useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
        const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
        const [, setActionBarSeed] = React.useState<ActionBarData | undefined>(undefined)
        const nav = useSubgraphNavigation({
            graphRef, subgraphPathRef, graphBridgeRef: bridgeRef, currentActionBarRef, setActionBarSeed,
            isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard,
            setPipelineGraph: () => {}, setIsDirty: (d) => { dirty.push(d) },
        })
        api.current = { nav, graphRef, documentKey }
        return null
    }

    test("open: back in at the deepest level, at its view; no dirty", () => {
        const api: { current: Api | null } = { current: null }
        const dirty: boolean[] = []
        mountTestHarness(<NavHarness api={api} root={nestedGraph()} dirty={dirty} />)
        flushAll()
        const key0 = api.current!.documentKey
        api.current!.nav.openSubgraphPath(SAVED_PATH, ROOT_VIEW)
        flushAll()
        expect(api.current!.nav.subgraphPath.map(f => f.nodeId)).toEqual(["sg-a", "sg-b"])
        expect(api.current!.graphRef.current.nodes.map(n => n.id)).toEqual(["inner-b"])
        expect(api.current!.nav.restoredView).toEqual(B_VIEW)
        expect(api.current!.documentKey > key0).toBe(true)   // the board remounts on the interior
        expect(dirty.length).toBe(0)

        // Out one level: Outer's interior at ITS saved view.
        api.current!.nav.exitSubgraph(1)
        flushAll()
        expect(api.current!.graphRef.current.nodes.map(n => n.id).includes("inner-a")).toBe(true)
        expect(api.current!.nav.restoredView).toEqual(A_VIEW)
        expect(api.current!.nav.restoredViewport).toBe(undefined)
        // Out to the Main Board: at its saved view.
        api.current!.nav.exitSubgraph(0)
        flushAll()
        expect(api.current!.nav.subgraphPath.length).toBe(0)
        expect(api.current!.nav.restoredView).toEqual(ROOT_VIEW)
        expect(dirty.length).toBe(0)
    })

    test("open with no path leaves an old path behind (another document was inside a subgraph)", () => {
        const api: { current: Api | null } = { current: null }
        mountTestHarness(<NavHarness api={api} root={nestedGraph()} dirty={[]} />)
        flushAll()
        api.current!.nav.enterSubgraph("sg-a")
        flushAll()
        expect(api.current!.nav.subgraphPath.length).toBe(1)   // liveness: we were inside
        api.current!.nav.openSubgraphPath([], undefined)
        flushAll()
        expect(api.current!.nav.subgraphPath.length).toBe(0)
        expect(api.current!.nav.restoredView).toBe(undefined)
    })

    test("entering and leaving by hand: no dirty, and leaving to a middle level restores THAT level's view", () => {
        const api: { current: Api | null } = { current: null }
        const dirty: boolean[] = []
        mountTestHarness(<NavHarness api={api} root={nestedGraph()} dirty={dirty} />)
        flushAll()
        // The board's viewport at the Main Board, then inside Outer.
        api.current!.nav.enterSubgraph("sg-a")
        flushAll()
        const outerFrame = api.current!.nav.subgraphPath[0]
        expect(outerFrame.viewport).toEqual({ x: 5, y: 6, scale: 0.75 })
        api.current!.nav.enterSubgraph("sg-b")
        flushAll()
        expect(api.current!.nav.subgraphPath.length).toBe(2)   // liveness: two levels in
        const innerFrame = api.current!.nav.subgraphPath[1]
        api.current!.nav.exitSubgraph(1)
        flushAll()
        // Outer's interior parked its viewport on the frame pushed when we went
        // into Inner: path[1], not path[0] (the Main Board's).
        expect(api.current!.nav.restoredViewport).toBe(innerFrame.viewport)
        api.current!.nav.exitSubgraph(0)
        flushAll()
        expect(api.current!.nav.restoredViewport).toBe(outerFrame.viewport)
        expect(dirty.length).toBe(0)
    })
})

describeIf(hasArchive() && hasNativeFS(), "save writes the subgraph path; back on the Main Board clears it", () => {
    test("inside a subgraph the path lands; at the Main Board it goes", async () => {
        const fs = getFS()
        const dir = fs.join(fs.tempDir, `magerie-subgraph-path-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        const path = fs.join(dir, "path.mage")
        const api: { current: UseDocumentSaveResult | null } = { current: null }
        const sub: { current: SavedSubgraphLevel[] | undefined } = { current: SAVED_PATH }
        function Harness() {
            const graphRef = useRef<Graph>(nestedGraph())
            const docHandleRef = useRef<DocumentHandle | null>(null)
            api.current = useDocumentSave({
                graphRef, reconstructRootGraph: () => graphRef.current, subgraphPathRef: useRef<unknown[]>([]),
                docHandleRef, setDocHandle: (h) => { docHandleRef.current = h }, documentNameRef: useRef("Path test"),
                filePathRef: useRef<string | null>(null), setFilePath: () => {}, setIsDirty: () => {}, addRecentDocument: () => {},
                markGraphSavedRef: useRef<(() => void) | null>(null), getNodeInstanceState: () => undefined,
                getNodeInstanceStateKeys: () => [], setNodeInstanceState: () => {},
                getBoardView: () => ROOT_VIEW, getSubgraphPath: () => sub.current,
            })
            return null
        }
        const readBack = () => {
            const opened = openDocumentForEdit(path, getNodeRegistry())
            if (!opened.ok) throw new Error(opened.error.message)
            const ws = opened.value.document.workspace
            opened.value.close()
            return ws
        }
        mountTestHarness(<Harness />)
        flushAll()
        expect(api.current!.saveToPath(path, nestedGraph(), { quiet: true })).toEqual({ ok: true })
        expect(parseSubgraphPath(readBack()?.subgraphPath)).toEqual(SAVED_PATH)

        sub.current = undefined   // no board: the file keeps its path
        expect(api.current!.saveToPath(path, nestedGraph(), { quiet: true })).toEqual({ ok: true })
        expect(parseSubgraphPath(readBack()?.subgraphPath)).toEqual(SAVED_PATH)

        sub.current = []          // back on the Main Board
        expect(api.current!.saveToPath(path, nestedGraph(), { quiet: true })).toEqual({ ok: true })
        expect(readBack()?.subgraphPath).toBe(undefined)
        expect(readBack()?.view).toEqual(ROOT_VIEW)
        await fs.deleteRecursive(dir)
    })
})
