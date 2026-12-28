// #1060: a Flipbook that was never rendered, wired into a filter. The rule:
// from a Flipbook, the frame is the Flipbook's currently selected one.
// So paused, the filter shows the selected frame over the paper, live, with no
// render. Playing needs video: the Flipbook's Video is a video with nothing to
// play yet that names the Flipbook, and the Monitor at the end says so and
// offers its Render. With nothing upstream that could render, the Monitor
// says only that it has no video: no Render, nothing to render.

import React, { useRef } from "react"
import { describe, test, expect, describeIf, mountTestHarness, settle, skip, missing, getText, flushAll, advanceFrames, click, expectElement, elementExists } from "./framework"
import { execNode, newEngine, videoOut, wire, previewPixel } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { ContextMenuProvider } from "../src/components"
import { useLiveFrameService } from "../src/app"
import { getFlipbookFrameSource, setFlipbookFrameSource } from "../src/image-array"
import type { Connection } from "../src/graph-model"

const SIDE = 32
const link = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

/** Three frames: red, green, and an empty one that shows the paper (blue). */
const flipbookParams = (activeFrame: number) => ({
    width: SIDE, height: SIDE, fps: 12, backgroundColor: "#0000c8", paperOpacity: 1, activeFrame,
    frames: [{ id: "f1", hold: 1 }, { id: "f2", hold: 1 }, { id: "f3", hold: 1 }],
})

/** Stand-in live frames for the Flipbook "fb": f1 red, f2 green, f3 clear. */
function installFrames(): () => void {
    const before = getFlipbookFrameSource()
    const solid = (r: number, g: number, b: number, a: number) => {
        const px = new Uint8Array(SIDE * SIDE * 4)
        for (let i = 0; i < px.length; i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a }
        return magerie.gpu!.createTextureFromRGBA(px, SIDE, SIDE)
    }
    const textures: Record<string, string> = { f1: solid(200, 0, 0, 255), f2: solid(0, 200, 0, 255), f3: solid(0, 0, 0, 0) }
    setFlipbookFrameSource({
        contentRevision: (nodeId) => nodeId === "fb" ? 1 : undefined,
        frameTextureId: (nodeId, frameId) => nodeId === "fb" ? textures[frameId] : undefined,
    })
    return () => {
        setFlipbookFrameSource(before)
        for (const id of Object.values(textures)) magerie.gpu!.releaseTexture(id)
    }
}

// Inverted: red, green, the blue paper.
const isCyan = (p: number[]) => p[0] < 100 && p[1] > 200 && p[2] > 200
const isMagenta = (p: number[]) => p[0] > 200 && p[1] < 100 && p[2] > 200
const isYellow = (p: number[]) => p[0] > 200 && p[1] > 200 && p[2] < 100
const show = (p: number[] | undefined) => p ? p.join(",") : "no picture"

/** previewPixel reads only a drawn picture, never the empty preview. */
async function settlePreview(nodeId: string, what: string, ok: (p: number[]) => boolean): Promise<void> {
    let last: number[] | undefined
    await settle(what, () => !!(last = previewPixel(nodeId)) && ok(last),
        { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: show(last) }) })
}

type Press = { type: string; nodeId?: string; nodeType?: string; buttonKey?: string }

let boardPipe: UsePipelineResult | null = null
/** The board over a live pipeline, its button presses kept. */
function BoardRig({ graph, presses }: { graph: Graph; presses: Press[] }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    boardPipe = pipe
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={pipe.playbackStore}
                onAction={(a) => { if (a.type === "nodeButtonPress") presses.push(a as Press) }} />
        </ContextMenuProvider>
    )
}

async function mountBoard(graph: Graph, presses: Press[] = []): Promise<UsePipelineResult> {
    magerie.setWindowSize(1200, 800)
    mountTestHarness(<BoardRig graph={graph} presses={presses} />)
    flushAll()
    const pipe = boardPipe!
    await pipe.execute()
    advanceFrames(2)
    return pipe
}

/** Flipbook > Invert, and a Monitor after the Invert when `monitor`. */
function chain(activeFrame: number, monitor = false): Graph {
    return {
        nodes: [
            createGraphNode({ type: "flipbook", id: "fb", x: 40, y: 60, params: flipbookParams(activeFrame) }),
            createGraphNode({ type: "invert", id: "inv", x: 420, y: 60 }),
            ...(monitor ? [createGraphNode({ type: "videoMonitor", id: "mon", x: 720, y: 60 })] : []),
        ],
        connections: [
            link("c1", "fb", "out-video", "inv", "in-image"),
            ...(monitor ? [link("c2", "inv", "out-image", "mon", "in-video")] : []),
        ],
    }
}

describe("the first gesture: the video of an unrendered Flipbook", () => {
    test("names the Flipbook and its selected frame, with nothing to play; a filter below carries both", async () => {
        const engine = newEngine(
            [execNode("fb", "flipbook", flipbookParams(1)), execNode("inv", "invert", {})],
            [wire("c1", "fb", "out-video", "inv", "in-image")])
        try {
            await engine.execute()
            const own = videoOut(engine, "fb", "out-video")
            expect(own.tracks.every(t => t.clips.length === 0), "nothing to play").toBe(true)
            expect(JSON.stringify(own.pending)).toBe(JSON.stringify({ nodeId: "fb", nodeType: "flipbook" }))
            expect(`${own.still?.nodeId} ${own.still?.frameId} ${own.still?.width}x${own.still?.height} ${own.still?.paper}`)
                .toBe(`fb f2 ${SIDE}x${SIDE} #0000c8`)
            const below = videoOut(engine, "inv", "out-image")
            expect(below.filters?.length, "Invert's region step").toBe(1)
            expect(below.still?.frameId).toBe("f2")
            expect(below.pending?.nodeId).toBe("fb")
        } finally {
            engine.dispose()
        }
    })
})

describeIf(isGPUAvailable(), "the first gesture: on the board", () => {
    test("paused, the filter shows the selected frame live, and follows the selection", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const restore = installFrames()
        try {
            const pipe = await mountBoard(chain(1))
            await settlePreview("inv", "the green frame, inverted", isMagenta)
            pipe.updateNodeParams("fb", flipbookParams(0))
            await pipe.execute()
            await settlePreview("inv", "the red frame, inverted", isCyan)
        } finally {
            restore()
        }
    })

    test("an empty frame shows the Flipbook's paper", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const restore = installFrames()
        try {
            await mountBoard(chain(2))
            await settlePreview("inv", "the blue paper, inverted", isYellow)
        } finally {
            restore()
        }
    })

    test("the Monitor at the end has nothing to play yet and offers the Flipbook's Render", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const restore = installFrames()
        const presses: Press[] = []
        try {
            await mountBoard(chain(1, true), presses)
            await settle("the Monitor's offer", () => elementExists("video-monitor-render-mon"), { budgetMs: 5000 })
            expect(getText("video-monitor-empty-mon")).toBe("No video yet.")
            expectElement("video-monitor-render-mon").toBeVisible()
            expectElement("video-monitor-render-mon").toBeInsideOf("node-mon")
            expect(getText("video-monitor-render-mon-label")).toBe("Render")
            expectElement("video-monitor-render-mon-label").toMeetWCAG("AA")
            click("video-monitor-render-mon")
            expect(presses.map(p => `${p.nodeId} ${p.nodeType} ${p.buttonKey}`)).toEqual(["fb flipbook renderButton"])
        } finally {
            restore()
        }
    })
})

describeIf(isGPUAvailable(), "the Monitor once its source is gone (pass 2, item 6)", () => {
    test("a filter with nothing upstream: no video yet, and no Render", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        await mountBoard({
            nodes: [
                createGraphNode({ type: "invert", id: "inv", x: 420, y: 60 }),
                createGraphNode({ type: "videoMonitor", id: "mon", x: 720, y: 60 }),
            ],
            connections: [link("c2", "inv", "out-image", "mon", "in-video")],
        })
        // Liveness: the Monitor is wired and shows its empty text.
        expect(elementExists("connection-c2")).toBe(true)
        expectElement("video-monitor-empty-mon").toBeVisible()
        expect(getText("video-monitor-empty-mon")).toBe("No video yet.")
        expect(elementExists("video-monitor-render-mon")).toBe(false)
    })
})
