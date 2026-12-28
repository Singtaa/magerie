// #1327: after a relaunch, a Frame Grid wired from a Flipbook made a sheet
// with frames missing (every cell after a crash Restore, one of four after a
// save, quit and reopen), and kept it until one of the grid's params changed.
//
// Why: a reopened document's frames are read on a worker while the board
// mounts. The board's first pass runs meanwhile: a frame not landed yet
// has no layer, so the materializer falls back to the frame's saved
// asset, but it asked by bare id and the pipeline's reader reads only
// `assets/<id>` refs: the cell came out empty. When the pixels landed nothing
// re-keyed the Flipbook's consumers (no param, no texture id changed), so the
// empty sheet stayed cached, and a new grid with the same params got the same
// entry (the key has no node id).
//
// This drives the production order: a document with four coloured frames is
// reopened (restoreFlipbookFrames, then a fresh NodeGraph mount whose sync
// starts the worker reads), a real pipeline engine reading assets as App's
// does (readPipelineAsset) runs Flipbook -> Frame Grid BEFORE the frames
// land, then again after. The app's wiring is the function App mounts
// (invalidateFlipbookWhenFramesLand).

import React, { useCallback } from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, wallSleep, readTexture } from "./framework"
import { View } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import { NodeGraph, createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import {
    ensureFlipbookSessions, ensureFlipbookFrame, writeFramePixels, releaseAllFlipbookSessions,
    getFlipbookFrame, pendingFlipbookFrameLoads, hasPendingFlipbookFrameBytes,
} from "../src/canvas"
import { bakeFlipbookFrames, restoreFlipbookFrames, buildGraphFromMageDoc, invalidateFlipbookWhenFramesLand, readPipelineAsset } from "../src/app"
import { createDocument, openDocumentForEdit } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { NativePipelineEngine, isGPUAvailable, toExecutableNodes } from "../src/pipeline"

const SIZE = 64
const CELL = 32
const COLOURS: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]]
// Real frame ids start with "frame-": the asset name is parsed by it.
const FRAME_IDS = COLOURS.map((_, i) => `frame-${i}`)
const registry = new CommandRegistry<{}>()

function Board({ graph }: { graph: Graph }) {
    const onAction = useCallback((_a: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View style={{ width: 1200, height: 900 }}>
                            <NodeGraph initialGraph={graph} actionLog={new ActionLog()} toolMode="select" onAction={onAction} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** Flipbook "fbR" (four 64x64 frames, each one colour) wired to Frame Grid
 *  "grid" (4 across, 32 px cells), saved with the save's own bake. */
function savedDocument(): string {
    const book = createGraphNode({ type: "flipbook", id: "fbR", x: 200, y: 150 })
    book.params = { ...book.params, width: SIZE, height: SIZE, frames: FRAME_IDS.map(id => ({ id, hold: 1 })), activeFrame: 0 }
    const grid = createGraphNode({ type: "frameGrid", id: "grid", x: 700, y: 150 })
    grid.params = { ...grid.params, columns: 4, cellSize: CELL }
    const graph: Graph = {
        nodes: [book, grid],
        connections: [{ id: "c1", fromNodeId: "fbR", fromPortId: "fbR-out-frames", toNodeId: "grid", toPortId: "grid-in-frames" }],
    }
    ensureFlipbookSessions("fbR", SIZE, SIZE)
    FRAME_IDS.forEach((id, i) => {
        const entry = ensureFlipbookFrame("fbR", id)!
        const [r, g, b] = COLOURS[i]
        const tex = magerie.gpu!.createBlankTexture(SIZE, SIZE, r, g, b, 1)
        expect(writeFramePixels(entry, tex, SIZE, SIZE, SIZE, SIZE)).toBe(true)
        magerie.gpu!.releaseTexture(tex)
    })
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-frames-after-reopen")
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, `reopen-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`)
    const created = createDocument(path, "frames-after-reopen")
    if (!created.ok) throw new Error(created.error.message)
    created.value.updateGraph(graphToDocumentGraph(graph))
    bakeFlipbookFrames(graph, created.value)
    expect(created.value.save().ok).toBe(true)
    created.value.close()
    releaseAllFlipbookSessions()
    return path
}

/** Each cell's centre: the frame's colour, opaque. "blank" when it is not. */
function cells(textureId: string | undefined): string[] {
    if (!textureId) return ["no output"]
    const sheet = readTexture(textureId)
    return COLOURS.map(([r, g, b], i) => {
        const px = sheet.at(i * CELL + CELL / 2, CELL / 2)
        const near = Math.abs(px.r - r * 255) < 40 && Math.abs(px.g - g * 255) < 40 && Math.abs(px.b - b * 255) < 40 && px.a > 200
        return near ? `cell ${i} drawn` : `cell ${i} blank (${px.r},${px.g},${px.b},${px.a})`
    })
}

const ALL_DRAWN = COLOURS.map((_, i) => `cell ${i} drawn`)

describeIf(isGPUAvailable(), "Flipbook frames after a reopen (#1327)", () => {
    test("a Frame Grid run before the frames land draws every frame, runs again when they land, and a new grid with the same params draws them too", async () => {
        const path = savedDocument()
        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        const handle = reopened.value
        const graph = buildGraphFromMageDoc(handle.document)
        restoreFlipbookFrames(handle.document, handle)

        let current: Graph = graph
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const stop = invalidateFlipbookWhenFramesLand(engine, () => current)
        const outputs = new Map<string, string>()
        const runs = new Map<string, number>()
        engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
            runs.set(r.nodeId, (runs.get(r.nodeId) ?? 0) + 1)
            for (const p of r.outputs) if (p.output.type === "image" && p.output.handle?.textureId) outputs.set(r.nodeId, p.output.handle.textureId)
        })
        try {
            // App's own reader: embedded refs only.
            engine.setAssetReader((ref) => readPipelineAsset(handle, ref))
            engine.setGraph(toExecutableNodes(graph.nodes), graph.connections)

            // The relaunch's race: the board's first pass runs while no frame
            // is on the board yet (each lands from its worker read later).
            expect(FRAME_IDS.map(id => `${!!getFlipbookFrame("fbR", id)} ${hasPendingFlipbookFrameBytes("fbR", id)}`)).toEqual(FRAME_IDS.map(() => "false true"))
            await engine.execute()
            expect(cells(outputs.get("grid"))).toEqual(ALL_DRAWN)
            const gridRuns = runs.get("grid") ?? 0

            // The board mounts and the frames land (the worker reads, on real ticks).
            mountTestHarness(<Board graph={graph} />)
            const start = Date.now()
            while (Date.now() - start < 10000 && (pendingFlipbookFrameLoads("fbR").length > 0 || FRAME_IDS.some(id => hasPendingFlipbookFrameBytes("fbR", id)))) {
                advanceFrames(1)
                await wallSleep(10)
            }
            expect(FRAME_IDS.map(id => hasPendingFlipbookFrameBytes("fbR", id))).toEqual([false, false, false, false])
            await engine.execute()
            // It ran again on its own: nothing a person did.
            expect((runs.get("grid") ?? 0) > gridRuns).toBe(true)
            expect(cells(outputs.get("grid"))).toEqual(ALL_DRAWN)

            // A second grid with the same params, and the first one's params
            // moved and moved back: each draws every frame.
            const second = createGraphNode({ type: "frameGrid", id: "grid2", x: 700, y: 500 })
            second.params = { ...second.params, columns: 4, cellSize: CELL }
            current = {
                nodes: [...graph.nodes, second],
                connections: [...graph.connections, { id: "c2", fromNodeId: "fbR", fromPortId: "fbR-out-frames", toNodeId: "grid2", toPortId: "grid2-in-frames" }],
            }
            engine.setGraph(toExecutableNodes(current.nodes), current.connections)
            await engine.execute()
            expect(cells(outputs.get("grid2"))).toEqual(ALL_DRAWN)
            engine.updateNodeParams("grid", { columns: 2 })
            await engine.execute()
            engine.updateNodeParams("grid", { columns: 4 })
            await engine.execute()
            expect(cells(outputs.get("grid"))).toEqual(ALL_DRAWN)
        } finally {
            stop()
            engine.dispose()
            handle.close()
            releaseAllFlipbookSessions()
        }
    })
})
