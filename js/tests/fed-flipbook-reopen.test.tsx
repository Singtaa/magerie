// A filter fed a Flipbook's video shows the selected frame after the document
// reopens (on Windows, Flipbook > Levels read "No output" after a
// relaunch, the Flipbook itself showing its frame).
//
// On open, a Flipbook's frames are read off the main thread and each frame's
// canvas is made when its pixels land (flipbook-open-reads-off-main). The fed
// preview keeps the selected frame from that canvas (useFedFilterFrame,
// keepStill), so it must look again once the frame lands, not keep the
// "no canvas yet" it found at mount.

import React, { useRef } from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, settle, skip, missing } from "./framework"
import { previewPixel } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import { useLiveFrameService, restoreFlipbookFrames, buildGraphFromMageDoc } from "../src/app"
import { getFlipbookFrame, releaseAllFlipbookSessions } from "../src/canvas"
import { createDocument, openDocumentForEdit, flipbookAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { createDefaultFrame, getNodeRegistry } from "../src/nodes"
import { getDefaultSettings, saveSettings } from "../src/settings"

const SIDE = 64
const FB = "fbReopen"
const LV = "lvReopen"
const READ_DELAY_MS = 200

/** The second frame, selected: a uniform orange the paper (white) cannot pass for. */
const FRAME_RGB = [230, 120, 20]

function solid(rgb: number[]): Uint8Array {
    const px = new Uint8Array(SIDE * SIDE * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = rgb[0]; px[i + 1] = rgb[1]; px[i + 2] = rgb[2]; px[i + 3] = 255 }
    return px
}

function Board({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ debounceMs: 0 })
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={pipe.playbackStore} />
        </ContextMenuProvider>
    )
}

describeIf(isGPUAvailable(), "a filter fed a Flipbook, after the document reopens", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const docPath = `${magerie.fs?.tempDir}/fed-flipbook-reopen-${stamp}.mage`
    const pngPath = `${magerie.fs?.tempDir}/fed-flipbook-reopen-${stamp}.png`
    const handles: DocumentHandle[] = []

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
    })

    afterEach(() => {
        magerie.blobstore!.setReadDelayForTests(null)
        releaseAllFlipbookSessions()
        for (const h of handles.splice(0)) h.close()
        magerie.fs!.delete(docPath)
        magerie.fs!.delete(pngPath)
    })

    /** Flipbook (two frames, the second selected) > Levels, saved and reopened. */
    function reopened(): { handle: DocumentHandle; graph: Graph; frames: string[] } {
        const fb = createGraphNode({ type: "flipbook", id: FB, x: 40, y: 60 })
        const params = fb.params as { width: number; height: number; activeFrame: number; frames: Array<{ id: string; hold: number }> }
        params.width = SIDE
        params.height = SIDE
        params.frames = [params.frames[0], createDefaultFrame()]
        params.activeFrame = 1
        const frames = params.frames.map(f => f.id)
        const lv = createGraphNode({ type: "levels", id: LV, x: 460, y: 60 })
        const made = createDocument(docPath, "Fed Flipbook Reopen")
        expect(made.ok).toBe(true)
        if (!made.ok) throw new Error("create failed")
        frames.forEach((frameId, k) => {
            const src = magerie.gpu!.createTextureFromRGBA(solid(k === 1 ? FRAME_RGB : [20, 160, 60]), SIDE, SIDE)
            expect(magerie.gpu!.exportTexture(src, pngPath, "png", 100)).toBe(true)
            magerie.gpu!.releaseTexture(src)
            const read = magerie.fs!.readFileBuffer(pngPath)
            if (!read.ok) throw new Error("png unreadable")
            expect(made.value.writeAsset(flipbookAssetId(FB, frameId), "canvasData", read.value)).toBe(true)
        })
        made.value.updateGraph({
            nodes: [{ ...fb, label: "Flipbook" }, { ...lv, label: "Levels" }],
            connections: [{ id: "c1", fromNodeId: FB, fromPortId: `${FB}-out-video`, toNodeId: LV, toPortId: `${LV}-in-image` }],
            annotations: [],
        } as never)
        expect(made.value.save().ok).toBe(true)
        made.value.close()
        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("reopen failed")
        handles.push(opened.value)
        return { handle: opened.value, graph: buildGraphFromMageDoc(opened.value.document), frames }
    }

    test("Levels shows the selected frame once it lands, with no input", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const o = reopened()
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        restoreFlipbookFrames(o.handle.document, o.handle)
        magerie.setWindowSize(1200, 800)
        mountTestHarness(<Board graph={o.graph} />)
        flushAll()
        // Liveness: the frames do land (the Flipbook's own canvases).
        const start = Date.now()
        while (Date.now() - start < 10000 && !o.frames.every(id => getFlipbookFrame(FB, id))) {
            advanceFrames(1)
            await wallSleep(10)
        }
        expect(o.frames.every(id => getFlipbookFrame(FB, id)), "the frames landed").toBe(true)
        let last: number[] | undefined
        const near = (p: number[]) => p.slice(0, 3).every((v, i) => Math.abs(v - FRAME_RGB[i]) <= 6)
        await settle("Levels' preview shows the selected frame", () => {
            advanceFrames(1)
            magerie.forceRender?.()
            return !!(last = previewPixel(LV)) && near(last)
        }, { budgetMs: 5000, intervalMs: 16, diagnose: () => ({ px: last ? last.join(",") : "no picture (No output)" }) })
    })
})
