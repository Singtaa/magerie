// Pixels that fail to load on open are kept, never replaced (#935).
//
// The Image executor cleared a layer's staged asset whether or not its load
// worked, so the bottom layer bootstrapped white and the next save wrote that
// over the stored art. An import that failed to load bootstrapped white too,
// and the save kept the white as the layer, shadowing the import for good. A
// stroke on such a layer landed on an empty canvas and was saved over the art.
// The failing read here is the document's own: the worker's read answers
// nothing (a stale hash) and so does the main-thread fallback.
//
// Pins, one part each:
//   - the executor keeps the stash and fails the run; a later run that can
//     read shows the art
//   - a stroke on a layer that has not loaded is refused and says why; once
//     the read works, the stroke lands on the art, the stash is consumed, and
//     the save carries both
//   - the bake keeps a canvas whose pixels never loaded, whatever a texture
//     shows over it, in an autosave archive too, and for a flipbook frame

import React, { useCallback, useRef } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, afterEach, settle, mountTestHarness, flushAll, advanceFrames, expectElement, getText, wallSleep } from "./framework"
import { paintStrokeOnNode } from "./node-graph-utils"
import { createGPUContext, isGPUAvailable, NativePipelineEngine, usePipeline } from "../src/pipeline"
import type { GPUContext, ExecutableNode, UsePipelineResult } from "../src/pipeline"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { bakeFlipbookFrames, bakePaintedTextures, restoreCanvasData } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import type { ImageParams } from "../src/node-types"
import type { Graph } from "../src/graph-model"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { brushSettingsToCanvasStrokeOpts, dropPendingFlipbookFrameBytes, ensureFlipbookFrame, ensureFlipbookSessions, releaseFlipbookEntry, setPendingFlipbookFrameBytes } from "../src/canvas"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import { DocumentProvider } from "../src/context"
import { READ_RETRY_WAITS_MS } from "../src/utils"
import { TransientError } from "../src/pipeline-core"
import { TransientRetry } from "../src/pipeline/testing"
import type { RetryTimers } from "../src/utils"

const W = 96
const H = 64
const NODE = "n1"

function pictureRGBA(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let i = 0; i < px.length; i += 4) {
        px[i] = (i * 7) & 255
        px[i + 1] = (i * 13) & 255
        px[i + 2] = (i * 29) & 255
        px[i + 3] = 255
    }
    return px
}

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${magerie.fs?.tempDir}/image-restore-failed-${stamp}.mage`
const pngPath = `${magerie.fs?.tempDir}/image-restore-failed-${stamp}.png`
const archivePath = `${magerie.fs?.tempDir}/image-restore-archive-${stamp}.mage`
const cleanups: Array<() => void> = []
function cleanUp(): void {
    for (const c of cleanups.splice(0).reverse()) c()
    for (const p of [docPath, pngPath, archivePath]) magerie.fs!.delete(p)
}

interface Saved { params: ImageParams; assetId: string; bytes: Uint8Array; pixels: Uint8Array }

/** A saved document whose Image node has one painted layer, or (`import`)
 *  starts from an imported picture it was never painted over. */
function saved(gpu: GPUContext, from: "layer" | "import" = "layer"): Saved {
    const src = gpu.createTextureFromRGBA(pictureRGBA(), W, H)
    cleanups.push(() => magerie.gpu?.releaseTexture(src))
    expect(magerie.gpu!.exportTexture(src, pngPath, "png", 100)).toBe(true)
    const png = magerie.fs!.readFileBuffer(pngPath)
    if (!png.ok) throw new Error("png unreadable")
    const params = getNodeRegistry().get("image")!.getDefaultParams() as ImageParams
    params.canvasWidth = W
    params.canvasHeight = H
    const assetId = from === "layer" ? `canvas-${NODE}-${params.layers![0].id}.png` : `import-${NODE}.png`
    if (from === "import") params.assetRef = `assets/${assetId}`
    const made = createDocument(docPath, "Restore")
    if (!made.ok) throw new Error("create failed")
    expect(made.value.writeAsset(assetId, from === "layer" ? "canvasData" : "importedImage", png.value)).toBe(true)
    made.value.updateGraph(graphOf(params) as never)
    expect(made.value.save().ok).toBe(true)
    made.value.close()
    return { params, assetId, bytes: new Uint8Array(png.value), pixels: magerie.gpu!.readbackTexture(src)!.data }
}

function graphOf(params: ImageParams): Graph {
    return {
        nodes: [{ id: NODE, type: "image", x: 100, y: 100, width: 300, height: 220, label: "Painted", params, inputs: [], outputs: [] }],
        connections: [], annotations: [],
    } as unknown as Graph
}

/** The stored bytes of an asset, read from the file. */
function storedBytes(assetId: string, path = docPath): Uint8Array {
    const opened = openDocumentForEdit(path, getNodeRegistry())
    if (!opened.ok) throw new Error("reopen failed")
    try {
        const bytes = opened.value.readAsset(`assets/${assetId}`)
        if (!bytes) throw new Error(`${assetId} is gone`)
        return new Uint8Array(bytes)
    } finally { opened.value.close() }
}

/** An open of the saved document whose reads fail while `reads.failing`:
 *  the worker's read answers a stale hash, the main-thread read null. */
function openFailing(): { handle: DocumentHandle; close: () => void; reads: { failing: boolean; asked: number } } {
    const reopened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!reopened.ok) throw new Error("reopen failed")
    const real = reopened.value
    let isOpen = true
    const close = () => { if (isOpen) { isOpen = false; real.close() } }
    cleanups.push(close)
    const reads = { failing: true, asked: 0 }
    const handle = Object.create(real) as DocumentHandle
    handle.readAsset = (ref) => {
        reads.asked++
        return reads.failing ? null : real.readAsset(ref)
    }
    handle.locateAsset = (ref) => {
        const at = real.locateAsset(ref)
        return at && reads.failing ? { ...at, hash: "0".repeat(64) } : at
    }
    return { handle, close, reads }
}

/** The useDocumentSave body over a pipeline's state. */
function save(handle: DocumentHandle, params: ImageParams,
              state: { get: <T>(id: string, key: string) => T | undefined; keys: (id: string) => string[]; set: (id: string, key: string, v: unknown) => void }): void {
    handle.updateGraph(graphOf(params) as never)
    bakePaintedTextures(graphOf(params), handle, state.get, state.keys, undefined, state.set)
    expect(handle.save().ok).toBe(true)
}

// The executor

describeIf(isGPUAvailable(), "a saved layer that fails to load is kept (#935)", () => {
    afterEach(cleanUp)

    /** The document opened as the app opens it: the engine wired as usePipeline wires it. */
    function open(params: ImageParams, retryTimers?: RetryTimers) {
        const doc = openFailing()
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0, retryTimers })
        cleanups.push(() => engine.dispose())
        engine.setAssetReader((ref) => doc.handle.readAsset(ref))
        engine.setAssetLocator((ref) => doc.handle.locateAsset(ref))
        const run = { completes: 0, errors: [] as string[] }
        engine.on("nodeComplete", (r: { nodeId: string }) => { if (r.nodeId === NODE) run.completes++ })
        engine.on("error", (e: { nodeId?: string; message: string }) => { if (e.nodeId === NODE) run.errors.push(e.message) })
        const node = {
            id: NODE, type: "image", x: 0, y: 0, label: "Painted",
            inputs: [{ id: "in-image", name: "Image", type: "image" }],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params,
        } as unknown as ExecutableNode
        engine.setGraph([node], [])
        restoreCanvasData(doc.handle.document, (id, key, value) => engine.setNodeInstanceState(id, key, value),
                          (id) => engine.invalidateNodeOutput(id))
        const state = {
            get: <T,>(id: string, key: string) => engine.getNodeInstanceState<T>(id, key),
            keys: (id: string) => engine.getNodeInstanceStateKeys(id),
            set: (id: string, key: string, v: unknown) => engine.setNodeInstanceState(id, key, v),
        }
        return { ...doc, engine, run, state }
    }
    type Opened = ReturnType<typeof open>

    /** Runs the engine until `done`: an async executor lands on a later pass. */
    async function runUntil(o: Opened, what: string, done: () => boolean): Promise<void> {
        await settle(what, () => {
            if (!done()) void o.engine.execute()
            return done()
        })
    }

    async function firstRun(o: Opened): Promise<void> {
        await runUntil(o, "the Image node's first run", () => o.run.completes + o.run.errors.length > 0)
        // Liveness: the open staged the layer and its read was asked, and failed.
        expect(o.reads.asked).toBeGreaterThan(0)
    }

    /** The layer's pixels once a run that can read has landed. */
    async function layerPixels(o: Opened, params: ImageParams): Promise<Uint8Array> {
        const layerKey = `paintCanvasTextureId:${params.layers![0].id}`
        await runUntil(o, "the layer's pixels", () => !!o.engine.getNodeInstanceState<string>(NODE, layerKey) && o.run.completes > 0)
        return magerie.gpu!.readbackTexture(o.engine.getNodeInstanceState<string>(NODE, layerKey)!)!.data
    }

    test("the next save leaves the stored layer byte-for-byte", async () => {
        const s = saved(createGPUContext()!)
        const o = open(s.params)
        await firstRun(o)
        save(o.handle, s.params, o.state)
        o.close()
        expect(storedBytes(s.assetId)).toEqual(s.bytes)
    })

    test("an import that fails to read is not saved as a white layer", async () => {
        const s = saved(createGPUContext()!, "import")
        const o = open(s.params)
        await firstRun(o)
        save(o.handle, s.params, o.state)
        o.close()
        const again = open(s.params)
        again.reads.failing = false
        expect(await layerPixels(again, s.params)).toEqual(s.pixels)
    })

    test("a later run that can read it shows the art again", async () => {
        const s = saved(createGPUContext()!)
        const o = open(s.params)
        await firstRun(o)
        o.reads.failing = false
        o.engine.invalidateNodeOutput(NODE)
        expect(await layerPixels(o, s.params)).toEqual(s.pixels)
    })

    test("a read that fails once comes back on its own, with no graph edit (#947)", async () => {
        const s = saved(createGPUContext()!)
        const o = open(s.params)
        await firstRun(o)
        // The node said why while it waited.
        const said = o.run.errors.some((m) => m.includes("Could not read saved layer"))
        o.reads.failing = false
        // Passes only: nothing dirties the node, so only the retry runs it again.
        const layerKey = `paintCanvasTextureId:${s.params.layers![0].id}`
        for (let waited = 0; waited < 3000 && !(o.engine.getNodeInstanceState<string>(NODE, layerKey) && o.run.completes > 0); waited += 50) {
            void o.engine.execute()
            await wallSleep(50)
        }
        const id = o.engine.getNodeInstanceState<string>(NODE, layerKey)
        const shown = !!id && o.run.completes > 0 && magerie.gpu!.readbackTexture(id)!.data.every((v, i) => v === s.pixels[i])
        expect(JSON.stringify({ said, ranAgain: o.run.completes > 0, shown }))
            .toBe(JSON.stringify({ said: true, ranAgain: true, shown: true }))
    })

    /** The retry waits on a clock the test moves: `armed` is each wait as set. */
    function manualTimers() {
        let now = 0
        let next = 1
        const due: { id: number; at: number; fire: () => void }[] = []
        const armed: number[] = []
        const timers: RetryTimers = {
            set(fire, ms) { armed.push(ms); due.push({ id: next, at: now + ms, fire }); return next++ },
            clear(handle) { const i = due.findIndex((d) => d.id === handle); if (i >= 0) due.splice(i, 1) },
        }
        const advance = (ms: number) => {
            now += ms
            for (const d of due.filter((x) => x.at <= now)) { due.splice(due.indexOf(d), 1); d.fire() }
        }
        return { timers, armed, advance }
    }

    test("a read that never recovers is asked again on the waits, then stays Errored (#947)", async () => {
        const s = saved(createGPUContext()!)
        const clock = manualTimers()
        const o = open(s.params, clock.timers)
        await firstRun(o)
        const failedAt = o.run.errors.length
        // Each wait wakes one run, not before it ends, and that run fails again.
        const early: number[] = []
        for (const wait of READ_RETRY_WAITS_MS) {
            const before = o.run.errors.length
            clock.advance(wait - 1)
            await o.engine.execute()
            early.push(o.run.errors.length - before)
            clock.advance(1)
            await runUntil(o, `the run after the ${wait} ms wait`, () => o.run.errors.length > before)
        }
        // Past the last wait nothing wakes the node: it stays Errored.
        clock.advance(60_000)
        await o.engine.execute()
        const last = o.run.errors[o.run.errors.length - 1] ?? ""
        expect(JSON.stringify({ armed: clock.armed, early, retries: o.run.errors.length - failedAt, errored: o.engine.getState().errors.has(NODE), says: last.includes("Could not read saved layer") }))
            .toBe(JSON.stringify({ armed: [...READ_RETRY_WAITS_MS, READ_RETRY_WAITS_MS[READ_RETRY_WAITS_MS.length - 1]], early: [0, 0, 0], retries: 3, errored: true, says: true }))
    })

    // The bake's tripwire

    test("a texture shown over a layer that never loaded is not saved over it", async () => {
        const s = saved(createGPUContext()!)
        const o = open(s.params)
        await firstRun(o)
        // Some other writer put a blank canvas on the layer.
        const blank = magerie.gpu!.createBlankTexture(W, H, 0, 0, 0, 0)
        cleanups.push(() => magerie.gpu?.releaseTexture(blank))
        o.engine.setNodeInstanceState(NODE, `paintCanvasTextureId:${s.params.layers![0].id}`, blank)
        save(o.handle, s.params, o.state)
        o.close()
        expect(storedBytes(s.assetId)).toEqual(s.bytes)
    })

    test("an autosave archive carries a layer that never loaded, read from the open document", async () => {
        const s = saved(createGPUContext()!)
        const o = open(s.params)
        await firstRun(o)
        o.reads.failing = false
        const made = createDocument(archivePath, "Archive")
        if (!made.ok) throw new Error("archive create failed")
        const archive = made.value
        archive.updateGraph(graphOf(s.params) as never)
        bakePaintedTextures(graphOf(s.params), archive, o.state.get, o.state.keys, undefined, undefined,
                            { freshDocument: true, readSource: (ref) => o.handle.readAsset(ref) })
        expect(archive.save().ok).toBe(true)
        archive.close()
        expect(storedBytes(s.assetId, archivePath)).toEqual(s.bytes)
    })

    test("a flipbook frame painted while its pixels stayed parked is saved as parked", () => {
        const s = saved(createGPUContext()!)
        const FB = "fb935"
        cleanups.push(() => { dropPendingFlipbookFrameBytes(FB, "f1"); releaseFlipbookEntry(FB) })
        expect(!!ensureFlipbookSessions(FB, W, H)).toBe(true)
        const frame = ensureFlipbookFrame(FB, "f1")!
        setPendingFlipbookFrameBytes(FB, "f1", s.bytes.slice().buffer)
        // A stroke on the blank frame its failed read left.
        expect(frame.session.begin(frame.layerId, brushSettingsToCanvasStrokeOpts({ size: 8, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }))).toBe(true)
        frame.session.dab(W / 2, H / 2, 8, 1, 0, true)
        frame.session.commit()
        expect(frame.session.historySize()).toBeGreaterThan(0)
        const made = createDocument(archivePath, "Flipbook")
        if (!made.ok) throw new Error("create failed")
        const graph = { nodes: [{ id: FB, type: "flipbook", x: 0, y: 0, params: { frames: [{ id: "f1" }] } }], connections: [], annotations: [] } as unknown as Graph
        made.value.updateGraph(graph as never)
        bakeFlipbookFrames(graph, made.value)
        expect(made.value.save().ok).toBe(true)
        made.value.close()
        expect(storedBytes(`flipbook-${FB}-f1.png`, archivePath)).toEqual(s.bytes)
    })
})

// A stroke on the board

const emptyRegistry = new CommandRegistry<Record<string, never>>()
let board: { pipe: UsePipelineResult } | null = null

/** The board as the app wires it: usePipeline, NodeGraph in brush mode
 *  (GraphContentArea's paint-canvas callbacks), the document's context and
 *  the tooltip HUD. */
function Board({ graph, handle }: { graph: Graph; handle: DocumentHandle }) {
    const readAsset = useCallback((ref: string) => ref.startsWith("assets/") ? handle.readAsset(ref) : null, [handle])
    const locateAsset = useCallback((ref: string) => handle.locateAsset(ref), [handle])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0, readAsset, locateAsset })
    const onActionApplied = useCallback((action: NodeGraphAction) => {
        if (action.type === "paramChange") pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
    }, [pipe])
    const { graph: live, handleAction } = useGraphActions(graph, { onActionApplied })
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        pipe.setGraph(live.nodes as unknown as ExecutableNode[], live.connections)
        restoreCanvasData(handle.document, pipe.setNodeInstanceState, (id) => pipe.engine.invalidateNodeOutput(id))
    }
    board = { pipe }
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <TooltipProvider>
                        <DocumentProvider handle={handle}>
                            <View testID="harness-root" style={{ width: 1200, height: 760 }}>
                                <NodeGraph
                                    initialGraph={graph}
                                    toolMode="brush"
                                    onAction={handleAction}
                                    playbackStore={pipe.playbackStore}
                                    getNodeInstanceState={pipe.getNodeInstanceState}
                                    setNodeInstanceState={pipe.setNodeInstanceState}
                                    onRegisterPaintCanvas={(id, tex, key) => pipe.setNodeInstanceState(id, key ?? "paintCanvasTextureId", tex)}
                                    onClearPaintCanvas={(id, key) => pipe.setNodeInstanceState(id, key ?? "paintCanvasTextureId", undefined)}
                                />
                            </View>
                        </DocumentProvider>
                    </TooltipProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describeIf(isGPUAvailable(), "no stroke lands on a layer whose art has not loaded (#935)", () => {
    afterEach(() => {
        // The board's engine goes with the test: a read-retry wait the
        // failed load armed must not outlive it (#897).
        board?.pipe.dispose()
        board = null
        cleanUp()
    })

    async function mountBoard(s: Saved) {
        const doc = openFailing()
        mountTestHarness(<Board graph={graphOf(s.params)} handle={doc.handle} />)
        flushAll()
        advanceFrames(2)
        const pipe = board!.pipe
        const layer = s.params.layers![0]
        const state = {
            get: <T,>(id: string, key: string) => pipe.getNodeInstanceState<T>(id, key),
            keys: (id: string) => pipe.getNodeInstanceStateKeys(id),
            set: (id: string, key: string, v: unknown) => pipe.setNodeInstanceState(id, key, v),
        }
        const staged = () => !!pipe.getNodeInstanceState<string>(NODE, `canvasDataAssetId:${layer.id}`)
        const layerTexture = () => pipe.getNodeInstanceState<string>(NODE, `paintCanvasTextureId:${layer.id}`)
        // The executor's read was asked, and failed.
        await settle("the Image node's first run", () => {
            void pipe.execute(true)
            flushAll()
            return doc.reads.asked > 0 && board!.pipe.nodeErrors.has(NODE)
        })
        return { ...doc, pipe, layer, state, staged, layerTexture }
    }

    test("a stroke there is refused, says why, and changes nothing", async () => {
        const s = saved(createGPUContext()!)
        const b = await mountBoard(s)
        const asked = b.reads.asked
        paintStrokeOnNode(NODE, 120, 60)
        flushAll()
        advanceFrames(2)
        // The stroke asked for the read again.
        expect(b.reads.asked).toBeGreaterThan(asked)
        expectElement("tooltip").toBeVisible()
        expectElement("tooltip-description").toMeetWCAG("AA")
        expect(getText("tooltip-title")).toBe("Can't paint here")
        expect(getText("tooltip-description")).toContain(`Could not read saved layer "${b.layer.name}"`)
        expect({ staged: b.staged(), painted: b.layerTexture() !== undefined }).toEqual({ staged: true, painted: false })
        save(b.handle, s.params, b.state)
        b.close()
        expect(storedBytes(s.assetId)).toEqual(s.bytes)
    })

    test("once the read works, the stroke lands on the art and is saved with it", async () => {
        const s = saved(createGPUContext()!)
        const b = await mountBoard(s)
        b.reads.failing = false
        paintStrokeOnNode(NODE, 120, 60)
        flushAll()
        advanceFrames(2)
        // The read that worked consumed the stash: nothing is left to keep over the strokes.
        expect(b.staged()).toBe(false)
        const tex = b.layerTexture()
        expect(tex !== undefined && magerie.gpu!.hasTexture(tex)).toBe(true)
        const live = magerie.gpu!.readbackTexture(tex!)!.data
        // The art is under the stroke: its corner is untouched, and the stroke changed some of it.
        expect(Array.from(live.slice(0, 4))).toEqual(Array.from(s.pixels.slice(0, 4)))
        expect(live).not.toEqual(s.pixels)
        save(b.handle, s.params, b.state)
        b.close()
        const stored = magerie.gpu!.loadImageFromBytes(storedBytes(s.assetId).slice().buffer)!
        cleanups.push(() => magerie.gpu?.releaseTexture(stored.textureId))
        expect(magerie.gpu!.readbackTexture(stored.textureId)!.data).toEqual(live)
    })
})

// A run still out when its engine is disposed (an async executor that rejects
// after dispose) must arm no wait: nothing is left to re-run, and the timer
// outlived the engine, into the next test's clock (#897).
describe("the transient-retry waits end with the engine (#897)", () => {
    test("a throw or a transient settle after dispose arms no wait and re-runs nothing", () => {
        const armed: number[] = []
        let pending = 0
        const reruns: string[] = []
        const timers = {
            set(_fire: () => void, ms: number) { armed.push(ms); pending++; return armed.length },
            clear() { pending-- },
        }
        const retry = new TransientRetry((id) => { reruns.push(id) }, timers)
        // Liveness: before dispose, a transient throw arms the first wait.
        retry.threw("a", new TransientError("not yet"))
        const before = armed.length
        retry.dispose()
        retry.threw("b", new TransientError("not yet"))
        retry.settled("c", [{ portId: "out", transient: true } as never])
        expect(`armed before: ${before}, armed after: ${armed.length - before}, pending: ${pending}, reruns: ${reruns.length}`)
            .toBe("armed before: 1, armed after: 0, pending: 0, reruns: 0")
    })
})
