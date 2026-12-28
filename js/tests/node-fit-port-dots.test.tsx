// The port dots after an animated node fit (Alt+F, Alt+Shift+F): they must
// land where the instant fit puts them, with no pointer move after the press,
// and follow the body on every frame in between. The bug, on Windows: after
// Alt+Shift+F on an Image node the blue dots stayed at their old positions
// until the cursor went in and out of the node.
//
// The ease shows a node at the interaction store's live rect (useNodeSlot);
// the dots are placed by usePortPositions. Neither depends on the node type
// once the fit has its target rect; the fixtures are a Text node (fits to its
// text on both chords), a Frame's Alt+Shift+F (a centre-anchored scale, #759)
// and an Image node showing a real GPU texture through the playback store, as
// a pipeline run hands it one (a bare Image node has no size to fit to). A
// resize drag's end, the other gesture that hands a node a new rect, runs on
// a bare Image node.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, flushAndRender, getRect, elementExists, wallSleep, pointerSequence } from "./framework"
import { NodeGraphWithProviders, getPortCenter, selectNode } from "./node-graph-utils"
import { setViewTransitionClock, VIEW_TRANSITION_MAX_MS, createGraphNode } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import "../src/nodes"

const realSetTimeout = globalThis.setTimeout

type Chord = "imageFitRatio" | "imageRealSize"
const CHORD_NAME: Record<Chord, string> = { imageFitRatio: "Alt+F", imageRealSize: "Alt+Shift+F" }

interface Fixture {
    name: string
    nodeId: string
    portId: string
    chords: Chord[]
    graph: () => Graph
    /** Where the board reads node outputs from (a textured Image node). */
    playbackStore?: () => PlaybackStore
    /** After each test: release what playbackStore made. */
    cleanup?: () => void
}

const FIT_TEXT = Array.from({ length: 30 }, (_v, i) => `let line${i} = ${i}`).join("\n")

const TEXT: Fixture = {
    name: "Text node",
    nodeId: "text-a",
    portId: "out",
    chords: ["imageFitRatio", "imageRealSize"],
    graph: () => ({
        nodes: [{
            id: "text-a", type: "text", x: 200, y: 150, width: 320, height: 160, label: "Text",
            inputs: [], outputs: [{ id: "out", name: "Text", type: "text" }],
            params: { text: FIT_TEXT },
        }],
        connections: [],
    }),
}

function imageGraph(): Graph {
    return { nodes: [createGraphNode({ type: "image", x: 100, y: 100, id: "fit-img" })], connections: [] }
}

/** For the resize drag only (no texture to fit to here). */
const IMAGE: Fixture = {
    name: "Image node",
    nodeId: "fit-img",
    portId: imageGraph().nodes[0]!.outputs[0]!.id,
    chords: [],
    graph: imageGraph,
}

const FRAME: Fixture = {
    name: "Frame",
    nodeId: "vf1",
    portId: "vf1-out-image",
    chords: ["imageRealSize"],
    graph: () => ({
        nodes: [{
            id: "vf1", type: "vectorFrame", x: 300, y: 200, width: 200, height: 100, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
            params: { width: 200, height: 100, outputWidth: 1000, outputHeight: 500, backgroundColor: "#ffffff" },
        }],
        connections: [],
    }),
}

// 2:1: Alt+Shift+F goes to half the texture (320 x 160 of content), which
// moves the output dot. Alt+F only drops the letterbox here, which leaves the
// dot where it was (its liveness gate fails), so this fixture runs one chord.
const TEX_W = 640
const TEX_H = 320
let textured: { store: PlaybackStore; texId: string } | null = null

/** One texture and one store per test, shared by the instant-fit reference
 *  board and the animated one, so both fit to the same size. */
function texturedStore(): PlaybackStore {
    if (!textured) {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("no GPU in this harness: the textured Image fixture needs one")
        const rgba = new Uint8Array(TEX_W * TEX_H * 4)
        for (let i = 0; i < rgba.length; i += 4) {
            rgba[i] = 40
            rgba[i + 1] = 120
            rgba[i + 2] = 200
            rgba[i + 3] = 255
        }
        const texId = gpu.createTextureFromRGBA(rgba, TEX_W, TEX_H)
        const store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([[IMAGE.nodeId, texId]]) })
        textured = { store, texId }
    }
    return textured.store
}

const TEXTURED_IMAGE: Fixture = {
    ...IMAGE,
    name: "Image node with a texture",
    chords: ["imageRealSize"],
    playbackStore: texturedStore,
    cleanup: () => {
        if (textured) magerie.gpu?.releaseTexture(textured.texId)
        textured = null
    },
}

const FIXTURES: Fixture[] = [TEXT, FRAME, TEXTURED_IMAGE]

function mountBoard(f: Fixture, animate: boolean, graph: Graph = f.graph()): () => GraphCommandBridge {
    let bridge: GraphCommandBridge | null = null
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            playbackStore={f.playbackStore?.()}
            animateTransitions={animate}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            onBridgeReady={(b) => { bridge = b }}
            onAction={(_a: NodeGraphAction) => {}}
        />,
    )
    magerie.flushLayout()
    return () => bridge!
}

function body(f: Fixture): { x: number; y: number; width: number; height: number } {
    const r = getRect(`node-${f.nodeId}`)
    return { x: r.x, y: r.y, width: r.width, height: r.height }
}

function bodyKey(f: Fixture): string {
    const r = body(f)
    return `${r.x},${r.y},${r.width},${r.height}`
}

function dot(f: Fixture): { x: number; y: number } {
    const c = getPortCenter(f.nodeId, f.portId)
    if (!c) throw new Error(`no port dot port-${f.nodeId}-${f.portId}`)
    return c
}

const dotKey = (f: Fixture) => { const d = dot(f); return `${d.x},${d.y}` }

/** The output dot sits on the body's right edge: its offset from it. */
const rightEdgeOffset = (f: Fixture) => dot(f).x - (body(f).x + body(f).width)

/** Where the instant fit puts the body and the dot. */
function instantFit(f: Fixture, chord: Chord): { body: string; dot: string } {
    const bridge = mountBoard(f, false)
    bridge().selectAll()
    flushAll()
    bridge()[chord]()
    flushAll()
    magerie.flushLayout()
    return { body: bodyKey(f), dot: dotKey(f) }
}

for (const f of FIXTURES) {
    describe(`node fit ease: the port dots land with the body - ${f.name}`, () => {
        // Stepped frames on a test clock, as view-transition.test.tsx does.
        let clockMs = 0
        beforeEach(() => {
            clockMs = 0
            setViewTransitionClock(() => clockMs)
        })
        afterEach(() => {
            setViewTransitionClock(null)
            f.cleanup?.()
        })
        function frame(ms = 16): void {
            clockMs += ms
            magerie.advanceTime(ms)
            magerie.forceRender()
            flushAll()
        }

        /** Animated fit, frames as given: the dot keeps to the body's edge
         *  on every frame, and both land on the instant fit. */
        function runFit(chord: Chord, frameMs: number[]): void {
            const want = instantFit(f, chord)
            const bridge = mountBoard(f, true)
            bridge().selectAll()
            flushAll()
            expect(elementExists(`port-${f.nodeId}-${f.portId}`)).toBe(true)
            const before = dotKey(f)
            // Liveness: this fit moves the dot.
            expect(want.dot === before ? "the fit does not move the dot" : "moves").toBe("moves")
            const edge = rightEdgeOffset(f)
            bridge()[chord]()
            flushAll()
            magerie.flushLayout()
            const drift: string[] = []
            const check = (when: string) => {
                const d = rightEdgeOffset(f) - edge
                if (Math.abs(d) > 0.5) drift.push(`${when}: ${d.toFixed(2)}`)
            }
            check("after the press")
            frameMs.forEach((ms, i) => { frame(ms); magerie.flushLayout(); check(`frame ${i + 1}`) })
            expect(bodyKey(f)).toBe(want.body)
            expect(dotKey(f)).toBe(want.dot)
            expect(drift.length === 0 ? "the dot kept to the body" : `the dot left the body's edge (px): ${drift.join(", ")}`).toBe("the dot kept to the body")
        }

        for (const chord of f.chords) {
            test(`${CHORD_NAME[chord]}: eased at 16 ms frames, the dot follows the body and lands where the instant fit puts it`, () => {
                runFit(chord, Array.from({ length: 60 }, () => 16))
            })

            // The ease's first frame, then one longer than the whole ease (a
            // slow frame, or the JS clock catching up a pause): it lands in
            // two steps, and the dot must still land with the body.
            test(`${CHORD_NAME[chord]}: an ease that lands in two steps leaves the dot where the instant fit puts it`, () => {
                runFit(chord, [16, VIEW_TRANSITION_MAX_MS * 4, 16])
            })
        }
    })
}

describe("node resize: the port dot lands with the body at the drag's end", () => {
    test("released, the dot is where a board opened at the committed size puts it", () => {
        let committed: { width: number; height: number; x?: number; y?: number } | null = null
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={imageGraph()}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type === "resizeNode" || a.type === "resizeNodes") {
                        const r = a.type === "resizeNode" ? a : a.resizes[0]
                        if (r) committed = { width: r.width, height: r.height, x: r.x, y: r.y }
                    }
                }}
            />,
        )
        magerie.flushLayout()
        selectNode(IMAGE.nodeId)
        flushAll()
        const before = dotKey(IMAGE)
        const h = getRect(`resize-handle-${IMAGE.nodeId}`)
        const sx = h.x + h.width / 2
        const sy = h.y + h.height / 2
        pointerSequence([{ type: "down", x: sx, y: sy }])
        for (let i = 1; i <= 5; i++) {
            pointerSequence([{ type: "move", x: sx + 24 * i, y: sy + 18 * i }], { flush: "none" })
            flushAndRender()
        }
        pointerSequence([{ type: "up", x: sx + 120, y: sy + 90 }])
        magerie.flushLayout()
        const got = dotKey(IMAGE)
        // Liveness: the drag resized the node and moved the dot.
        expect(committed !== null).toBe(true)
        expect(got === before).toBe(false)
        // The reference: the same node, opened at the committed rect.
        const g = imageGraph()
        const n = g.nodes[0]!
        const c = committed!
        g.nodes[0] = { ...n, width: c.width, height: c.height, x: c.x ?? n.x, y: c.y ?? n.y }
        mountBoard(IMAGE, false, g)
        expect(got).toBe(dotKey(IMAGE))
    })
})

const postHook = typeof magerie !== "undefined" && typeof magerie._postToMainThreadQueueForTests === "function"

for (const f of [TEXT]) {
    describeIf(postHook, `node fit ease, real frames after an idle pause - ${f.name}`, () => {
        // The platform's own frame loop: no stepping, no test clock, no
        // pointer. The fit starts from the main-thread queue after a second
        // with nothing to do, as a key press after a pause does: outside any
        // frame or timer pass. The frame timestamps the ease saw are logged.
        for (const chord of f.chords) {
            test(`${CHORD_NAME[chord]}: started after an idle second, the dot lands where the instant fit puts it`, async () => {
                const want = instantFit(f, chord)
                const bridge = mountBoard(f, true)
                bridge().selectAll()
                flushAll()
                const before = dotKey(f)
                expect(want.dot === before ? "the fit does not move the dot" : "moves").toBe("moves")
                const stamps: number[] = []
                const realRaf = globalThis.requestAnimationFrame
                globalThis.requestAnimationFrame = ((cb: (ts: number) => void) => realRaf((ts: number) => { stamps.push(ts); cb(ts) })) as typeof requestAnimationFrame
                let fired = false
                try {
                    await new Promise<void>(resolve => {
                        magerie._postToMainThreadQueueForTests(() => {
                            fired = true
                            bridge()[chord]()
                            resolve()
                        }, 1000)
                    })
                    await wallSleep(VIEW_TRANSITION_MAX_MS + 600)
                } finally {
                    globalThis.requestAnimationFrame = realRaf
                }
                magerie.flushLayout()
                const gaps = stamps.slice(1).map((s, i) => Math.round(s - stamps[i]!))
                console.log(`[node-fit-port-dots] ${f.name} ${CHORD_NAME[chord]}: ${stamps.length} frame callbacks, gaps ms ${gaps.join(" ")}; dot ${dotKey(f)} want ${want.dot} before ${before}`)
                expect(fired).toBe(true)
                expect(bodyKey(f)).toBe(want.body)
                expect(dotKey(f)).toBe(want.dot)
            })
        }
    })
}
