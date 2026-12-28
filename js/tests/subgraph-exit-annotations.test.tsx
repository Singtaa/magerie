// A board's Frame drawings survive a visit to a Subgraph (#894 sweep).
//
// The board's annotations (a Frame's vector paths, texts, images, groups,
// pen strokes) ride on the level's Graph beside its nodes. Leaving a Subgraph
// rebuilds the level returned to from the frame it parked, and the board then
// remounts on that graph; a save from inside writes the root the same fold
// rebuilds (reconstructRootGraph). Mounts the real useSubgraphNavigation.

import React, { useCallback, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { useSubgraphNavigation, boardKeysReducer, INITIAL_BOARD_KEYS } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"

interface Api { nav: UseSubgraphNavigationResult; graphRef: { current: Graph } }

function NavHarness({ api, root }: { api: { current: Api | null }; root: Graph }) {
    const graphRef = useRef<Graph>(root)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    const bridgeRef = useRef({
        getViewport: () => ({ x: 0, y: 0, scale: 1, width: 1280, height: 800 }),
    } as unknown as GraphCommandBridge)
    const [, dispatchBoardKeys] = React.useReducer(boardKeysReducer, INITIAL_BOARD_KEYS)
    const navigateBoard = useCallback(() => dispatchBoardKeys({ type: "navigate" }), [])
    const [, setActionBarSeed] = React.useState<ActionBarData | undefined>(undefined)
    const nav = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: bridgeRef, currentActionBarRef, setActionBarSeed,
        isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard,
        setPipelineGraph: () => {}, setIsDirty: () => {},
    })
    api.current = { nav, graphRef }
    return null
}

/** A Frame with one vector path, and a Subgraph beside it. */
function board(): { root: Graph; wrapperId: string } {
    const frame = createGraphNode({ type: "vectorFrame", id: "fr", x: 0, y: 0 })
    const blur = createGraphNode({ type: "blur", id: "bl", x: 600, y: 0 })
    const g = convertSelectionToSubgraph({ nodes: [frame, blur], connections: [] }, new Set(["bl"]))
    if (!g) throw new Error("group")
    const path = { id: "p1", frameId: "fr", anchors: [{ x: 10, y: 10 }, { x: 90, y: 40 }], closed: false }
    const root = { ...g.graph, annotations: { strokes: [], paths: [path], texts: [], images: [], groups: [] } } as unknown as Graph
    return { root, wrapperId: g.wrapperId }
}

describe("a board's Frame drawings survive a visit to a Subgraph", () => {
    test("enter, save from inside, leave: the board keeps its vector path", () => {
        const api: { current: Api | null } = { current: null }
        const { root, wrapperId } = board()
        mountTestHarness(<NavHarness api={api} root={root} />)
        flushAll()
        api.current!.nav.enterSubgraph(wrapperId)
        flushAll()
        // Liveness: inside, the level shown is the Subgraph's.
        expect(api.current!.nav.subgraphPath.map(f => f.nodeId)).toEqual([wrapperId])
        // A save from in here writes the root this rebuilds.
        const saved = api.current!.nav.reconstructRootGraph()
        expect((saved.annotations?.paths ?? []).map(p => p.id).join(",") || "none").toBe("p1")
        api.current!.nav.exitSubgraph(0)
        flushAll()
        expect(api.current!.nav.subgraphPath.length).toBe(0)
        expect(api.current!.graphRef.current.nodes.some(n => n.id === "fr")).toBe(true)
        expect((api.current!.graphRef.current.annotations?.paths ?? []).map(p => p.id).join(",") || "none").toBe("p1")
    })
})
