// Where Render is offered (#1060). A filter fed a video carries no Render on
// its face: it always shows its live result. Render sits in the menu of
// every node that makes video, and the Video Monitor at the end of a chain
// offers it when playback can't keep up, or "Render again" once the render
// it plays is out of date. A chain whose lowering fails offers no Render
// anywhere.

import React from "react"
import {
    describe, test, expect, mountTestHarness, mountWithProviders, settle, click, rightClick, flushAll, advanceFrames,
    expectElement, elementExists, auditLayout, getText, stubNative,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import type { ContextMenuItem, Graph, GraphNode } from "../src/node-graph"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { computeFedRenderHash, encodeRegionRef, RENDERED_VIDEO_PARAM, RENDER_VIDEO_BUTTON, COMPOSITE_INTO_FILTER } from "../src/video"
import type { FedVideoRender } from "../src/video"
import { getNodeRegistry, signingPortId } from "../src/nodes"
import { getRegisteredTooltip } from "../src/tooltip"

type Press = { type: string; nodeId?: string; nodeType?: string; buttonKey?: string }

const render = (graphHash: string): FedVideoRender => ({
    portId: "out-image", assetRef: "assets/r.mp4", matteRef: "", sourceGuid: "rendered",
    width: 64, height: 48, fps: 8, duration: 2, graphHash,
})

// Image to Video (not rendered) feeds an Invert, so the Invert is a filter
// fed a video; a second Invert is fed nothing. A Monitor plays the first.
function chainGraph(invertParams?: Record<string, unknown>): Graph {
    return {
        nodes: [
            createGraphNode({ type: "videoRender", x: 40, y: 60, id: "src" }),
            createGraphNode({ type: "invert", x: 340, y: 60, id: "i1", params: invertParams }),
            createGraphNode({ type: "videoMonitor", x: 640, y: 60, id: "m1" }),
            createGraphNode({ type: "invert", x: 340, y: 460, id: "x1" }),
        ],
        connections: [
            { id: "c1", fromNodeId: "src", fromPortId: "src-out-video", toNodeId: "i1", toPortId: "i1-in-image" },
            { id: "c2", fromNodeId: "i1", fromPortId: "i1-out-image", toNodeId: "m1", toPortId: "m1-in-video" },
        ],
    }
}

/** The last menu NodeGraph handed the app shell. */
let opened: ContextMenuItem[] = []

function mountBoard(graph: Graph, presses: Press[] = [], nodeErrors?: ReadonlyMap<string, string>): void {
    opened = []
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} nodeErrors={nodeErrors}
                onOpenContextMenu={(items) => { opened = items }}
                onAction={(a) => { if (a.type === "nodeButtonPress") presses.push(a as Press) }} />
        </ContextMenuProvider>,
    )
    flushAll()
    advanceFrames(2)
}

/** A right click on the node opens its menu; its labels, "" for a separator. */
function openMenu(nodeId: string): string[] {
    opened = []
    expect(rightClick(`node-${nodeId}`)).toBe(true)
    flushAll()
    // Liveness: a menu opened on the node.
    expect(opened.length > 0, `${nodeId}'s menu opened`).toBe(true)
    return opened.map(item => "label" in item ? item.label : "")
}

function pressMenu(labels: string[], label: string): void {
    const index = labels.indexOf(label)
    expect(index >= 0, `"${label}" in ${JSON.stringify(labels)}`).toBe(true)
    const item = opened[index]
    if ("onSelect" in item) item.onSelect()
    flushAll()
}

describe("Render offer: a filter fed a video", () => {
    test("carries no Render on its face, and keeps the size it has unfed", () => {
        mountBoard(chainGraph())
        // Liveness: the fed node shows its preview.
        expectElement("node-preview-i1").toBeVisible()
        expect(elementExists("fed-render-button-i1")).toBe(false)
        const fed = magerie.findElementByTestId("node-i1")!.getScreenRect()
        const plain = magerie.findElementByTestId("node-x1")!.getScreenRect()
        expect([fed.width, fed.height]).toEqual([plain.width, plain.height])
    })

    test("its menu offers Render; the press asks the node for it by key", () => {
        const presses: Press[] = []
        mountBoard(chainGraph(), presses)
        pressMenu(openMenu("i1"), "Render")
        expect(presses.map(p => `${p.nodeId} ${p.nodeType} ${p.buttonKey}`)).toEqual([`i1 invert ${RENDER_VIDEO_BUTTON}`])
    })

    test("a filter fed no video has no Render in its menu", () => {
        mountBoard(chainGraph())
        expect(openMenu("x1")).not.toContain("Render")
    })

    test("a chain whose lowering fails offers Render neither on the failed node nor after it (item 5)", () => {
        const g = chainGraph()
        g.nodes.push(createGraphNode({ type: "invert", x: 640, y: 460, id: "i2" }))
        g.connections.push({ id: "c3", fromNodeId: "i1", fromPortId: "i1-out-image", toNodeId: "i2", toPortId: "i2-in-image" })
        // The gate: with nothing failed, both offer it.
        mountBoard(g)
        expect(openMenu("i1")).toContain("Render")
        mountBoard(g)
        expect(openMenu("i2")).toContain("Render")

        const failed = new Map([["i1", COMPOSITE_INTO_FILTER]])
        mountBoard(g, [], failed)
        expect(openMenu("i1")).not.toContain("Render")
        mountBoard(g, [], failed)
        expect(openMenu("i2")).not.toContain("Render")
    })
})

describe("Render offer: nodes that bake video", () => {
    const bakers: Array<{ type: string; params?: Record<string, unknown> }> = [
        { type: "videoRender" },
        { type: "videoTimelapse" },
        { type: "flipbook" },
        { type: "framesToVideo" },
        { type: "vectorFrame", params: { width: 200, height: 150, states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }] } },
    ]
    for (const b of bakers) {
        test(`${b.type}: Render in its menu, pressed by its own key`, () => {
            const presses: Press[] = []
            const node = createGraphNode({ type: b.type as never, x: 80, y: 80, id: "b1", params: b.params })
            mountBoard({ nodes: [node], connections: [] }, presses)
            pressMenu(openMenu("b1"), "Render")
            expect(presses.map(p => `${p.nodeId} ${p.nodeType} ${p.buttonKey}`)).toEqual([`b1 ${b.type} renderButton`])
        })
    }

    test("a Frame with nothing to animate has no Render in its menu", () => {
        const node = createGraphNode({ type: "vectorFrame", x: 80, y: 80, id: "f1", params: { width: 200, height: 150 } })
        mountBoard({ nodes: [node], connections: [] })
        expect(openMenu("f1")).not.toContain("Render")
    })
})

describe("Render offer: the Monitor at the end of a chain", () => {
    test("reads Render again once its filter's render is out of date; the press asks that filter", () => {
        const presses: Press[] = []
        mountBoard(chainGraph({ [RENDERED_VIDEO_PARAM]: render("another graph") }), presses)
        expectElement("video-monitor-render-m1").toBeVisible()
        expectElement("video-monitor-render-m1").toBeInsideOf("node-m1")
        expect(getText("video-monitor-render-m1-label")).toBe("Render again")
        expectElement("video-monitor-render-m1-label").toMeetWCAG("AA")
        expectElement("video-monitor-render-m1-label").toNotBeTruncated()
        expectElement("video-monitor-render-tip-m1").toBeVisible()
        expect(auditLayout("node-m1").filter(i => i.severity === "error").map(i => i.message)).toEqual([])
        click("video-monitor-render-m1")
        expect(presses.map(p => `${p.nodeId} ${p.nodeType} ${p.buttonKey}`)).toEqual([`i1 invert ${RENDER_VIDEO_BUTTON}`])
    })

    test("offers nothing while the render matches what feeds it, or before a render that keeps up", () => {
        const g = chainGraph()
        const hash = computeFedRenderHash("i1", g.nodes, g.connections, signingPortId)
        mountBoard(chainGraph({ [RENDERED_VIDEO_PARAM]: render(hash) }))
        // Liveness: the Monitor is on the board, wired to the fed filter.
        expectElement("node-m1").toBeVisible()
        expect(elementExists("video-monitor-render-m1")).toBe(false)
        mountBoard(chainGraph())
        expectElement("node-m1").toBeVisible()
        expect(elementExists("video-monitor-render-m1")).toBe(false)
    })

    test("offers nothing for a chain whose lowering fails (item 5)", () => {
        const stale = chainGraph({ [RENDERED_VIDEO_PARAM]: render("another graph") })
        // The gate: this board offers Render again.
        mountBoard(stale)
        expectElement("video-monitor-render-m1").toBeVisible()
        mountBoard(stale, [], new Map([["i1", COMPOSITE_INTO_FILTER]]))
        expectElement("node-m1").toBeVisible()
        expect(elementExists("video-monitor-render-m1")).toBe(false)
    })
})

// The Monitor alone, its session stubbed playing: the engine names the
// filter whose frames come late.
const STUB_DESC = JSON.stringify({
    schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2,
    tracks: [{ clips: [{ sourceRef: { path: "c.mp4", guid: "c", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false }] }],
})

function monitorNode(): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }], params: {},
    } as unknown as GraphNode
}

function stubPlayingSession(playing: { value: boolean }): void {
    const v = magerie.video as unknown as Record<string, unknown>
    stubNative(v, "isAvailable", () => true)
    stubNative(v, "createSession", () => "sess1")
    stubNative(v, "setDescriptor", () => {})
    stubNative(v, "destroySession", () => {})
    stubNative(v, "getStatus", () => ({ textureId: "tex1", time: 0, duration: 2, playing: playing.value }))
    stubNative(v, "seek", () => {})
    stubNative(v, "play", () => { playing.value = true })
    stubNative(v, "pause", () => { playing.value = false })
    stubNative(v, "setSessionVolume", () => {})
    stubNative(v, "setLooping", () => {})
}

function mountMonitor(state: "none" | "fresh" | "stale", presses: Press[]): void {
    const store = new PlaybackStore()
    store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vm1", STUB_DESC]]) })
    mountWithProviders(
        <VideoMonitorNode
            node={monitorNode()} getScale={() => 1} isSelected
            playbackStore={store}
            chrome={{ onSelect: () => {}, onMove: () => {} }}
            renderSourceId="lv1" renderSourceType="levels" renderSourceState={state}
            onButtonPress={(nodeId, nodeType, buttonKey) => presses.push({ type: "nodeButtonPress", nodeId, nodeType, buttonKey })}
        />,
    )
    flushAll()
}

describe("Render offer: a Monitor that can't keep up", () => {
    const behind = encodeRegionRef({ g: "root", in: [["lv1", "lv1-in-image"]], out: ["lv1", "lv1-out-image"] })

    test("offers Render once its filter's frames come late while playing, and keeps it after a pause", async () => {
        const playing = { value: false }
        stubPlayingSession(playing)
        stubNative(magerie.video, "getLiveDegradedRefs", () => [behind])
        const presses: Press[] = []
        mountMonitor("none", presses)
        // Paused, nothing is late yet.
        expectElement("video-play-vm1").toBeVisible()
        expect(elementExists("video-monitor-render-vm1")).toBe(false)
        click("video-play-vm1")
        await settle("the Render offer", () => elementExists("video-monitor-render-vm1"), { budgetMs: 3000 })
        expect(getText("video-monitor-render-vm1-label")).toBe("Render")
        click("video-play-vm1")
        await settle("paused", () => !playing.value)
        advanceFrames(2)
        expectElement("video-monitor-render-vm1").toBeVisible()
        click("video-monitor-render-vm1")
        expect(presses.map(p => `${p.nodeId} ${p.nodeType} ${p.buttonKey}`)).toEqual([`lv1 levels ${RENDER_VIDEO_BUTTON}`])
    })

    test("a fresh render plays, so a late report offers nothing", async () => {
        const playing = { value: false }
        stubPlayingSession(playing)
        stubNative(magerie.video, "getLiveDegradedRefs", () => [behind])
        mountMonitor("fresh", [])
        click("video-play-vm1")
        await settle("playing", () => playing.value)
        advanceFrames(4)
        // Liveness: the transport is up and playing.
        expectElement("video-play-vm1").toBeVisible()
        expect(elementExists("video-monitor-render-vm1")).toBe(false)
    })
})

describe("Render offer: one name", () => {
    test("every node that renders names its press Render, for a person and for an agent", () => {
        for (const type of ["videoRender", "videoTimelapse", "flipbook", "framesToVideo", "vectorFrame"]) {
            const press = (getNodeRegistry().get(type)?.agentSurface?.buttons ?? []).find(b => b.key === "renderButton")
            expect(`${type}: ${press?.label}`).toBe(`${type}: Render`)
        }
        const params = getNodeRegistry().get("framesToVideo")!.parameters as Record<string, { buttonLabel?: string }>
        expect(params.renderButton.buttonLabel).toBe("Render")
        expect(getRegisteredTooltip("frameAnimate.render")?.title).toBe("Render")
    })

    test("the Flipbook's reads Render, then Render again once it holds a render, with a tooltip saying what it does", () => {
        mountBoard({ nodes: [createGraphNode({ type: "flipbook", x: 80, y: 80, id: "fb1" })], connections: [] })
        click("flipbook-gear-fb1")
        flushAll()
        expect(getText("flipbook-render-fb1-label")).toBe("Render")
        // The settings panel runs past the window's foot here; the tip wraps
        // the row, and says what Render does.
        expect(elementExists("flipbook-render-tip-fb1")).toBe(true)
        expect(getRegisteredTooltip("render.flipbook")?.description).toBe("Bake the frames to a video clip")
        const baked = { assetRef: "assets/fb.mp4", bakeFrameCount: 4, bakeFps: 12, bakeDurationSec: 0.33 }
        mountBoard({ nodes: [createGraphNode({ type: "flipbook", x: 80, y: 80, id: "fb1", params: baked })], connections: [] })
        click("flipbook-gear-fb1")
        flushAll()
        expect(getText("flipbook-render-fb1-label")).toBe("Render again")
    })
})
