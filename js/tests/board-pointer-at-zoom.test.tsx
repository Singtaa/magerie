// Pointer positions inside zoomed board UI (hero-video prep, 5 Oct).
//
// `containerX/Y` are SCREEN pixels from the handler element's screen rect.
// Node UI lives in the world layer, scaled by the board zoom, so any panel
// that turned containerX/Y into a row or a time with LAYOUT sizes (row
// height, px per second) was off by the zoom everywhere but 100%: a Frame
// Contents click selected the row above, a Keyframes ruler press landed at
// half the time, a Layers reorder moved one row for two. `localPointer`
// (utils) maps the pointer through the element's full transform; every such
// site now uses it. The Video Monitor's clip pick and transform handles use
// the same helper (pinned here through the helper, not the Monitor).

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    mountWithProviders,
    flushAll,
    click,
    drag,
    getElement,
    getText,
    advanceFrames,
    pointerSequence,
} from "./framework"
import { View, Text, ReorderableList } from "magerie-react"
import type { ReorderableRenderItemInfo } from "magerie-react"
import { localPointer } from "../src/utils"
import { VectorFrameTree } from "../src/node-graph/frame/VectorFrameHierarchy"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"
import type { PointerEvent } from "../src/styles"

/** A parent scaled the way the board zoom scales node UI. */
function Zoomed({ scale, children }: { scale: number; children: React.ReactNode }) {
    return (
        <View style={{ position: "absolute", left: 40, top: 40, transformOrigin: [0, 0], transform: [{ scale }] }}>
            {children}
        </View>
    )
}

// The helper

describe("localPointer under a scaled parent", () => {
    test("maps a press to layout coordinates; containerX/Y stay in screen px", () => {
        let seen: { local: { x: number; y: number }; container: { x: number; y: number } } | null = null
        mountTestHarness(
            <Zoomed scale={0.5}>
                <View
                    testID="zoom-pad"
                    style={{ width: 400, height: 200, backgroundColor: "#203040" }}
                    onPointerDown={(e: PointerEvent) => { seen = { local: localPointer(e), container: { x: e.containerX, y: e.containerY } } }}
                />
            </Zoomed>,
        )
        flushAll()
        const r = getElement("zoom-pad")!.getScreenRect()
        // Liveness: the parent really is scaled (400 layout px -> 200 on screen).
        expect(Math.round(r.width)).toBe(200)
        pointerSequence([
            { type: "down", x: r.x + 40, y: r.y + 20 },
            { type: "up", x: r.x + 40, y: r.y + 20 },
        ])
        expect(seen).toBeTruthy()
        const s = seen!
        expect(Math.round(s.container.x)).toBe(40)
        expect(Math.round(s.local.x)).toBe(80)
        expect(Math.round(s.local.y)).toBe(40)
    })
})

// Frame Contents rows

function p(id: string, order: number): VectorPath {
    const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, frameId: "vf1", order, closed: true,
        anchors: [a(0, 0), a(10, 0), a(10, 10)],
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
    } as unknown as VectorPath
}

describe("Frame Contents rows on a zoomed board", () => {
    for (const scale of [0.5, 2]) {
        test(`at zoom ${scale} a row click selects that row`, () => {
            const select: string[] = []
            mountWithProviders(
                <Zoomed scale={scale}>
                    <VectorFrameTree
                        nodeId="vf1"
                        members={Array.from({ length: 8 }, (_, i) => p(`m${i}`, i))}
                        groups={[]}
                        onVectorMemberAction={() => {}}
                        onSelectMember={(id) => select.push(id)}
                        onDeleteMember={() => {}}
                    />
                </Zoomed>,
            )
            flushAll()
            click("vfrow-m5")
            flushAll()
            expect(select).toEqual(["m5"])
        })
    }
})

// Layers-style reorder (ReorderableList)

const ITEM_H = 40

function ReorderHarness() {
    const [items, setItems] = useState(["a", "b", "c", "d", "e"])
    return (
        <Zoomed scale={0.5}>
            <View style={{ width: 300 }}>
                <ReorderableList
                    data={items}
                    itemHeight={ITEM_H}
                    keyExtractor={(s) => s}
                    renderItem={({ item }: ReorderableRenderItemInfo<string>) => (
                        <View style={{ height: ITEM_H, backgroundColor: "#222" }}><Text style={{ color: "#fff" }}>{item}</Text></View>
                    )}
                    onReorder={(from, to) => setItems(prev => {
                        const next = [...prev]
                        const [m] = next.splice(from, 1)
                        next.splice(to, 0, m)
                        return next
                    })}
                    testID="zoom-list"
                />
            </View>
            <Text testID="zoom-order">{items.join(",")}</Text>
        </Zoomed>
    )
}

describe("Reorder drag on a zoomed board", () => {
    test("at zoom 0.5, dragging down two rows on screen moves the item two rows", () => {
        mountTestHarness(<ReorderHarness />)
        flushAll()
        const row = getElement("zoom-list-item-0")!.getScreenRect()
        expect(Math.round(row.height)).toBe(ITEM_H / 2)  // liveness: really zoomed
        drag("zoom-list-item-0", 0, row.height * 2, { steps: 6 })
        advanceFrames(15)
        expect(getText("zoom-order")).toBe("b,c,a,d,e")
    })
})

// Keyframes ruler on a zoomed board (the real board, not a scaled wrapper)

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0 } },
    }
}

/** Press-and-release on the ruler at `frac` of its width; returns the playhead written. */
function rulerPressAt(scale: number, frac: number): number {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [p("m1", 0)] } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale }}
        />,
    )
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    click("vector-frame-tab-states-vf1")
    flushAll()
    const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
    const x = r.x + r.width * frac
    const y = r.y + r.height / 2
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === "keyframes") return (a.value as FrameKeyframes).playhead ?? 0
    }
    throw new Error("the ruler press wrote no playhead")
}

describe("Keyframes ruler on a zoomed board", () => {
    test("a press at the same point of the ruler gives the same time at zoom 1 and 0.5", () => {
        const at1 = rulerPressAt(1, 0.6)
        const atHalf = rulerPressAt(0.5, 0.6)
        expect(at1 > 0.2).toBe(true)  // liveness: the press landed mid-ruler
        expect(Math.abs(atHalf - at1) < 0.05).toBe(true)
    })
})
