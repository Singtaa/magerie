// During a drag a node's preview takes each new picture natively, and React
// hears once when the drag ends (#1321). A React render of the previews on
// every paused pipeline flush was about 950 QuickJS allocations a move on the
// paint board. These pin that:
// - the listener set's live mode (live/): writers stand in, React waits and
//   catches up once;
// - on the board, mid-drag, both previews change and the flushes make no
//   React commit;
// - the transparency checker follows the texture's size mid-drag (a drag on
//   Output size is when someone looks at the preview);
// - React's state catches up however the drag ends: a release over the
//   track, a release outside the window, no release (the fast lane's
//   watchdog), the window losing focus, the dragged node deleted under the
//   hand. The live set's catch-up is what the outside release, the watchdog
//   and the delete rely on; a release over the track and a focus loss also
//   commit, and the final run's flush notifies. Param sliders take no
//   Escape, and a quit disposes the engine, so neither leaves a view to
//   catch up;
// - two previews of one node (a Video Render's input view beside the node's
//   own): each writes its own element, both checkers follow;
// - the texture hook: a value that comes back to React's mid-gesture is
//   written again (React sees no change, so the writer's last would stay);
// - a flush's picture is on screen by the next frame;
// - a dragged node whose run settles after the next move shows its runs one
//   behind the slider and ends on the final params (PipelineWaves::HoldsRun).

// A drag's liveness floor is on its frames, not a count of moves: the moves
// a window takes follow its frame rate (66-72 in the measured stretch on
// Windows' 60 Hz test window, about 200 on the Mac at 120 Hz), so a fixed 100
// was red on Windows with the previews live.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, settle, wallSleep, getText, readRegion, getRect } from "./framework"
import { createLiveListeners } from "../src/live"
import { containCheckerCellSize, NodePreview } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable, useNodeOutputTexture, PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { getCommitCount } from "../src/reconciler"
import { FixtureBuilder } from "../src/fixtures/helpers"
import { getNodeRegistry } from "../src/nodes"
import { DragBoard, dragBoardState, dragParam, frames, freshBytes, shownBytes } from "./test-helpers/dragBoard"
import type { DragEnd } from "./test-helpers/dragBoard"

describe("live listeners: writers stand in while live, React catches up once (#1321)", () => {
    test("live: a writer runs and its listener waits; one without a writer, or whose writer declines, runs now; leaving live runs the waiting ones once, in one batch", () => {
        const log: string[] = []
        let batches = 0
        const set = createLiveListeners(() => (work) => { batches++; work() })
        set.subscribe(() => log.push("a"), () => { log.push("write a"); return true })
        set.subscribe(() => log.push("b"))
        set.subscribe(() => log.push("c"), () => { log.push("write c"); return false })
        const offD = set.subscribe(() => log.push("d"), () => true)
        set.notify()
        expect(log.join(" ")).toBe("a b c d")
        log.length = 0
        set.setLive(true)
        set.notify()
        set.notify()
        offD()
        expect(log.join(" ")).toBe("write a write c b c write a write c b c")
        log.length = 0
        batches = 0
        set.setLive(false)
        set.setLive(false)
        expect(`${log.join(" ")}; ${batches} batch`).toBe("a; 1 batch")
    })
})

describe("useNodeOutputTexture with a writer (#1321)", () => {
    test("live, the writer shows each new texture and React holds; one back at React's value is written too; the end renders once if it moved", () => {
        const store = new PlaybackStore()
        const shot = (tex: string) => ({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([["n", tex]]) })
        store.update(shot("A"))
        // What the element shows: React's render, or the writer's last write.
        let element = "none"
        let renders = 0
        function Probe() {
            const tex = useNodeOutputTexture(store, "n", (t) => { element = t ?? "none"; return true }) ?? "none"
            renders++
            element = tex
            return <Text testID="probe-tex">{tex}</Text>
        }
        mountTestHarness(<Probe />)
        flushAll()
        const state = () => `element ${element}, React ${getText("probe-tex")}`
        expect(state()).toBe("element A, React A")
        const r0 = renders
        store.setGestureLive(true)
        store.update(shot("B"))
        flushAll()
        expect(state()).toBe("element B, React A")
        store.update(shot("A"))
        flushAll()
        expect(state()).toBe("element A, React A")
        store.setGestureLive(false)
        flushAll()
        expect(`${state()}; renders ${renders - r0}`).toBe("element A, React A; renders 0")
        store.setGestureLive(true)
        store.update(shot("C"))
        store.setGestureLive(false)
        flushAll()
        expect(`${state()}; renders ${renders - r0}`).toBe("element C, React C; renders 1")
        mountTestHarness(<View />)
    })
})

describeIf(isGPUAvailable(), "two previews of one node, live (#1321)", () => {
    test("live, both previews take a texture of a new size, each on its own element, checker included", () => {
        const gpu = magerie.gpu!
        const white = { r: 1, g: 1, b: 1, a: 1 }, black = { r: 0, g: 0, b: 0, a: 1 }
        const small = gpu.createCheckerboardTexture(64, 64, 8, white, black)
        const large = gpu.createCheckerboardTexture(512, 512, 8, white, black)
        const store = new PlaybackStore()
        const shot = (tex: string) => ({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([["n", tex]]) })
        try {
            store.update(shot(small))
            mountTestHarness(
                <View style={{ flexDirection: "row" }}>
                    <NodePreview nodeId="n" playbackStore={store} size={160} />
                    <NodePreview nodeId="n" instanceKey="n-second" playbackStore={store} size={96} />
                </View>,
            )
            flushAll()
            const cell = (key: string) => (magerie.findElementByTestId(`node-preview-image-${key}`) as unknown as { getTransparencyCheckerCellSize(): number }).getTransparencyCheckerCellSize()
            const want = (tex: string, side: number) => containCheckerCellSize(gpu.getTextureSize(tex)!, { width: side, height: side })
            const cells = () => `${cell("n")} ${cell("n-second")}`
            expect(cells()).toBe(`${want(small, 160)} ${want(small, 96)}`)
            // Liveness: the new size moves both cells.
            expect(want(large, 160) !== want(small, 160) && want(large, 96) !== want(small, 96)).toBe(true)
            store.setGestureLive(true)
            const commits = getCommitCount()
            store.update(shot(large))
            flushAll()
            expect(`${cells()}; commits ${getCommitCount() - commits}`).toBe(`${want(large, 160)} ${want(large, 96)}; commits 0`)
            store.setGestureLive(false)
            flushAll()
            expect(cells()).toBe(`${want(large, 160)} ${want(large, 96)}`)
        } finally {
            mountTestHarness(<View />)
            gpu.releaseTexture(small)
            gpu.releaseTexture(large)
        }
    })
})

function twoNodeBoard(): { graph: Graph, noise: string, color: string } {
    const g = new FixtureBuilder()
    const noise = g.addNode({ type: "noise", x: 120, y: 120, label: "Noise", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    const color = g.addNode({ type: "colorAdjust", x: 520, y: 120, label: "Color" })
    g.connect(noise, "out-image", color, "in-image")
    return { graph: g.build() as unknown as Graph, noise: noise.id, color: color.id }
}

/** A Noise into a Resize at a percentage: the Resize's Scale slider changes its texture's size. */
function resizeBoard(): { graph: Graph, resize: string } {
    const g = new FixtureBuilder()
    const noise = g.addNode({ type: "noise", x: 120, y: 120, label: "Noise", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    const resize = g.addNode({ type: "resize", x: 520, y: 120, label: "Resize", params: { mode: "percentage", percentage: 100 } as never })
    g.connect(noise, "out-image", resize, "in-image")
    return { graph: g.build() as unknown as Graph, resize: resize.id }
}

/** A Noise as a Material's albedo, into a Material Preview. */
function materialBoard(): { graph: Graph, noise: string, preview: string } {
    const g = new FixtureBuilder()
    const noise = g.addNode({ type: "noise", x: 120, y: 120, label: "Noise", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    const material = g.addNode({ type: "material", x: 520, y: 120, label: "Material" })
    const preview = g.addNode({ type: "materialPreview", x: 920, y: 120, label: "Preview" })
    g.connect(noise, "out-image", material, "in-albedo")
    g.connect(material, "out-material", preview, "in-material")
    return { graph: g.build() as unknown as Graph, noise: noise.id, preview: preview.id }
}

/** A sum over a node's preview on screen: changes when its picture does. */
function previewSum(nodeId: string): number {
    return regionSum(`node-preview-${nodeId}`)
}

function regionSum(testID: string): number {
    const px = readRegion(testID)
    let s = 0
    for (let i = 0; i < px.data.length; i += 4) s += px.data[i] * 3 + px.data[i + 1] * 5 + px.data[i + 2] * 7
    return s
}

/** The texture the node's subscription shows in React, in a Text: covered by a
 *  writer, as NodePreview's is, so it stays put through a drag. */
function ReactSide({ nodeId }: { nodeId: string }) {
    const tex = useNodeOutputTexture(dragBoardState.pipe?.playbackStore, nodeId, () => true)
    return (
        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
            <Text testID="react-side-texture">{tex ?? "none"}</Text>
        </View>
    )
}

async function mountBoard(graph: Graph, ids: string[], watch = ids[0]): Promise<void> {
    dragBoardState.paramChanges = 0
    dragBoardState.lastParams = new Map()
    mountTestHarness(<View style={{ flex: 1 }}><DragBoard graph={graph} /><ReactSide nodeId={watch} /></View>)
    flushAll()
    await settle("every preview draws", () => ids.every(id => magerie.findElementByTestId(`node-preview-image-${id}`) !== undefined), { budgetMs: 15000 })
    await wallSleep(300)
}

function shownTexture(nodeId: string): string {
    return dragBoardState.pipe!.playbackStore.getSnapshot().nodeOutputTextures.get(nodeId) ?? "none"
}

let lateMs = 0
/** `type`'s executor, made to settle `ms` late; returns the undo. */
function settleLate(type: string, ms: number): () => void {
    const def = getNodeRegistry().get(type) as unknown as { execute: (p: unknown, c: unknown) => Promise<unknown> }
    const execute = def.execute
    lateMs = ms
    def.execute = async (p, c) => {
        const out = await execute.call(def, p, c)
        if (lateMs > 0) await wallSleep(lateMs)
        return out
    }
    return () => { def.execute = execute; lateMs = 0 }
}

type Parks = { parked: number, settled: number, superseded: number, held: number }
function parks(): Parks {
    const p = magerie.getActivityCounters()!.pipeline
    return { parked: p.asyncParked, settled: p.asyncSettled, superseded: p.asyncSuperseded, held: p.asyncHeld }
}
const outstanding = (p: Parks) => p.parked - p.settled - p.superseded

/** Waits for the drag's end and checks the node shows its final params'
 *  picture, byte for byte against a fresh engine's, and stays so (no older
 *  run lands on it). */
async function endsOnFinal(graph: Graph, nodeId: string): Promise<void> {
    const engine = dragBoardState.pipe!.engine
    // The up's value lands a frame after the hand lets go, and it ends the gesture.
    await settle("the gesture ends", () => !engine.isGestureActive(), { budgetMs: 3000 })
    // A fresh engine's execute() does not wait for a late run: render it on time.
    const late = lateMs
    lateMs = 0
    const [want] = await freshBytes(graph.nodes, graph.connections, [nodeId])
    lateMs = late
    await settle("the drag ends on its final params", () => !engine.isGestureActive() && shownBytes(nodeId) === want, {
        budgetMs: 8000,
        diagnose: () => ({ gesture: engine.isGestureActive(), parks: JSON.stringify(parks()), shown: shownTexture(nodeId),
            engineParams: JSON.stringify((engine as unknown as { nodeMap: Map<string, { params: unknown }> }).nodeMap.get(nodeId)?.params),
            last: JSON.stringify(dragBoardState.lastParams.get(nodeId)) }),
    })
    await wallSleep(400)
    expect(shownBytes(nodeId) === want).toBe(true)
}

/** Drags a param track as dragParam does and calls `probe` before every move. */
const dragProbing = (nodeId: string, paramKey: string, ms: number, probe: (elapsed: number) => void) =>
    dragParam(nodeId, paramKey, ms, undefined, ms, "up", probe)

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "a drag's previews are written natively; React hears once at the end (#1321)", () => {
    test("mid-drag both previews change, and the pipeline's flushes make no React commit", async () => {
        const { graph, noise, color } = twoNodeBoard()
        await mountBoard(graph, [noise, color])
        const sums0 = [previewSum(noise), previewSum(color)]
        let from: { commits: number, moves: number, frames: number } | null = null
        let to = { commits: 0, moves: 0, frames: 0 }
        let sums = sums0
        await dragProbing(noise, "scale", 1600, (el) => {
            const now = { commits: getCommitCount(), moves: dragBoardState.paramChanges, frames: frames() }
            if (el >= 300 && !from) from = now
            if (el <= 1500) to = now
            if (el > 800 && sums === sums0) sums = [previewSum(noise), previewSum(color)]
        })
        await settle("the release commits", () => !dragBoardState.pipe!.engine.isGestureActive())
        const moves = to.moves - from!.moves
        // Liveness: the window took the drag's moves, at least one every other frame.
        expect(moves).toBeGreaterThan((to.frames - from!.frames) / 2)
        // The row writes its value natively too (slider-row-live), so a drag commits nothing.
        const commits = to.commits - from!.commits
        expect(`previews changed ${sums[0] !== sums0[0]} ${sums[1] !== sums0[1]}; commits mid-drag ${commits <= 3 ? "none" : commits}`)
            .toBe("previews changed true true; commits mid-drag none")
    })

    test("a Material Preview downstream takes each flush natively: its picture changes mid-drag, and the drag commits nothing", async () => {
        const { graph, noise, preview } = materialBoard()
        dragBoardState.paramChanges = 0
        dragBoardState.lastParams = new Map()
        mountTestHarness(<DragBoard graph={graph} />)
        flushAll()
        const image = `material-preview-image-${preview}`
        await settle("the Material Preview draws", () => magerie.findElementByTestId(image) !== undefined && regionSum(image) > 0, { budgetMs: 15000 })
        await wallSleep(300)
        const sum0 = regionSum(image)
        let from: { commits: number, moves: number, frames: number } | null = null
        let to = { commits: 0, moves: 0, frames: 0 }
        let sum = sum0
        await dragProbing(noise, "scale", 1600, (el) => {
            const now = { commits: getCommitCount(), moves: dragBoardState.paramChanges, frames: frames() }
            if (el >= 300 && !from) from = now
            if (el <= 1500) to = now
            if (el > 800 && sum === sum0) sum = regionSum(image)
        })
        await settle("the release commits", () => !dragBoardState.pipe!.engine.isGestureActive())
        // Liveness: the drag's moves reached the pipeline, at least one every other frame.
        expect(to.moves - from!.moves).toBeGreaterThan((to.frames - from!.frames) / 2)
        const commits = to.commits - from!.commits
        expect(`picture changed ${sum !== sum0}; commits mid-drag ${commits <= 3 ? "none" : commits}`).toBe("picture changed true; commits mid-drag none")
    })

    test("mid-drag on a size, the preview's checker follows the texture's size", async () => {
        const { graph, resize: noise } = resizeBoard()
        await mountBoard(graph, [noise])
        const cell = () => (magerie.findElementByTestId(`node-preview-image-${noise}`) as unknown as { getTransparencyCheckerCellSize(): number } | undefined)?.getTransparencyCheckerCellSize() ?? -2
        const side = getRect(`node-preview-${noise}`).width
        const want = () => {
            const s = magerie.gpu?.getTextureSize(shownTexture(noise))
            return s ? containCheckerCellSize(s, { width: side, height: side }) : -1
        }
        // At rest React set it: the drag must keep it right.
        expect(`at rest ${cell()} for ${want()}`).toBe(`at rest ${want()} for ${want()}`)
        const seen = new Set<number>()
        const wrong: string[] = []
        await dragProbing(noise, "percentage", 1600, () => {
            const w = want(), got = cell()
            seen.add(w)
            if (w !== got && wrong.length < 3) wrong.push(`${got} for ${w} (texture ${shownTexture(noise)})`)
        })
        // Liveness: the drag changed the texture's size, so the cell had to move.
        expect(seen.size).toBeGreaterThan(2)
        expect(wrong).toEqual([])
    })

    type End = DragEnd | "the window loses focus" | "the dragged node is deleted"
    for (const end of ["up", "up outside the window", "no up", "the window loses focus", "the dragged node is deleted"] as End[]) {
        test(`React's view of the preview catches up when the drag ends (${end})`, async () => {
            const { graph, noise, color } = twoNodeBoard()
            const deleted = end === "the dragged node is deleted"
            // Deleted: React watches the Color node, whose input goes.
            const watch = deleted ? color : noise
            await mountBoard(graph, [noise, color], watch)
            const start = getText("react-side-texture")
            let mid = { react: "", shown: "" }
            const remove = () => {
                // From outside, as an agent's edit: the board's Delete waits out a drag.
                const pipe = dragBoardState.pipe!
                for (const c of graph.connections) pipe.removeConnection(c.id)
                pipe.removeNode(noise)
                dragBoardState.showGraph({ ...graph, nodes: graph.nodes.filter(n => n.id !== noise), connections: [] })
            }
            const hand: DragEnd = end === "the window loses focus" ? "no up" : deleted ? "up" : end
            try {
                await dragParam(noise, "scale", 1000, () => {
                    mid = { react: getText("react-side-texture"), shown: shownTexture(watch) }
                    if (deleted) remove()
                }, 700, hand)
                // The OS sends no up after a focus loss.
                if (end === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
                // Liveness: the picture changed mid-drag while React held its first.
                expect(`mid-drag: picture changed ${mid.shown !== start}, React held ${mid.react === start}`).toBe("mid-drag: picture changed true, React held true")
                await settle(`the drag ends (${end})`, () => !dragBoardState.pipe!.engine.isGestureActive(), { budgetMs: 3000 })
                await settle("React catches up", () => getText("react-side-texture") === shownTexture(watch), {
                    budgetMs: 2000,
                    diagnose: () => ({ react: getText("react-side-texture"), shown: shownTexture(watch) }),
                })
            } finally {
                if (end === "the window loses focus") magerie._sendOSFocusForTests?.(true)
            }
        })
    }

    test("a size drag whose Resize settles 12 ms late shows its runs mid-drag, one in flight, and ends on the final size", async () => {
        const { graph, resize } = resizeBoard()
        await mountBoard(graph, [resize])
        const undo = settleLate("resize", 12)
        const textures = new Set<string>()
        let most = 0
        const p0 = parks()
        try {
            await dragProbing(resize, "percentage", 1600, () => {
                textures.add(shownTexture(resize))
                most = Math.max(most, outstanding(parks()) - outstanding(p0))
            })
            const p1 = parks()
            console.log(`[preview-live] 12 ms late: ${textures.size} textures; parked ${p1.parked - p0.parked}, held ${p1.held - p0.held}, superseded ${p1.superseded - p0.superseded}, most in flight ${most}`)
            // Liveness: the moves outran the runs, so runs were held.
            expect(p1.held - p0.held).toBeGreaterThan(0)
            // Before the hold this drag showed 1 or 2.
            expect(textures.size).toBeGreaterThan(10)
            expect(`most in flight ${most}, superseded ${p1.superseded - p0.superseded}`).toBe("most in flight 1, superseded 0")
            await endsOnFinal(graph, resize)
        } finally {
            undo()
        }
    })

    test("a Color Adjust drag whose runs settle 12 ms late changes the picture mid-drag and ends on the final params", async () => {
        const { graph, color } = twoNodeBoard()
        await mountBoard(graph, [color])
        const undo = settleLate("colorAdjust", 12)
        const textures = new Set<string>()
        const p0 = parks()
        try {
            await dragProbing(color, "brightness", 1600, () => { textures.add(shownTexture(color)) })
            const p1 = parks()
            console.log(`[preview-live] Color Adjust 12 ms late: ${textures.size} pictures; held ${p1.held - p0.held}, superseded ${p1.superseded - p0.superseded}`)
            expect(p1.held - p0.held).toBeGreaterThan(0)
            expect(textures.size).toBeGreaterThan(10)
            await endsOnFinal(graph, color)
        } finally {
            undo()
        }
    })

    for (const end of ["up", "the window loses focus"] as const) {
        test(`a drag that ends while the dragged node's run is out ends on the final params (${end})`, async () => {
            const { graph, color } = twoNodeBoard()
            await mountBoard(graph, [color])
            const undo = settleLate("colorAdjust", 300)
            const p0 = parks()
            try {
                await dragParam(color, "brightness", 1000, undefined, 1000, end === "up" ? "up" : "no up")
                if (end === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
                // Liveness: a run was out when the hand let go.
                expect(outstanding(parks()) - outstanding(p0)).toBe(1)
                await endsOnFinal(graph, color)
            } finally {
                undo()
                if (end === "the window loses focus") magerie._sendOSFocusForTests?.(true)
            }
        })
    }

    test("a dragged node slower than the whole drag runs once during it, not once a move, and ends on the final params", async () => {
        const { graph, color } = twoNodeBoard()
        await mountBoard(graph, [color])
        const undo = settleLate("colorAdjust", 2500)
        const p0 = parks()
        try {
            const drag = await dragProbing(color, "brightness", 1600, () => {})
            const p1 = parks()
            // Liveness: the moves reached the pipeline, at least one every other frame.
            expect(drag.paramChanges).toBeGreaterThan(drag.frames / 2)
            expect(`parked ${p1.parked - p0.parked}, superseded ${p1.superseded - p0.superseded}`).toBe("parked 1, superseded 0")
            await endsOnFinal(graph, color)
        } finally {
            undo()
        }
    })

    test("a flush's picture is on screen by the next frame", async () => {
        const { graph, noise } = twoNodeBoard()
        await mountBoard(graph, [noise])
        const store = dragBoardState.pipe!.playbackStore
        const flushes: Array<{ frame: number, sum: number }> = []
        const update = store.update.bind(store)
        store.update = (snap) => {
            if (flushes.length < 12) flushes.push({ frame: frames(), sum: previewSum(noise) })
            update(snap)
        }
        const late: string[] = []
        let checked = 0
        try {
            await dragProbing(noise, "scale", 1600, () => {
                // One frame drawn since a flush: its picture is up.
                while (flushes.length > 0 && frames() >= flushes[0].frame + 1) {
                    const f = flushes.shift()!
                    checked++
                    if (previewSum(noise) === f.sum) late.push(`flush at frame ${f.frame}`)
                }
            })
        } finally {
            store.update = update
        }
        expect(checked).toBeGreaterThan(5)
        expect(late).toEqual([])
    })
})
