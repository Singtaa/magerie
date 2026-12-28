// A reopened Flipbook's frames are read off the main thread (measured
// 2026-10-19).
//
// restoreFlipbookFrames read every frame's PNG out of the document on the
// main thread at open, and the board's sync then decoded each one there too:
// on the showcase board, 8 reads, 1.6 s on a store that takes 200 ms a read
// (a document on a network share). Now the open parks each frame as being in
// the document, and a worker reads and decodes it from where the document
// lists it (gpu.loadImageFromDocumentAsync, uncached: a frame is copied into
// its canvas and let go). A frame's canvas is made when its pixels land, so
// no frame is ever blank in the meantime; a stroke on one still loading
// reads it on the main thread first, so the stroke lands on its pixels.

import React, { useCallback, useMemo, useState } from "react"
import { View, Pressable } from "magerie-react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, click, wallSleep, getElement } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraph, createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getFlipbookFrame, releaseAllFlipbookSessions } from "../src/canvas"
import { restoreFlipbookFrames, buildGraphFromMageDoc } from "../src/app"
import { createDocument, openDocumentForEdit, flipbookAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { createDefaultFrame, getNodeRegistry } from "../src/nodes"
import { isGPUAvailable } from "../src/pipeline"
import { paintStrokeOnNode } from "./node-graph-utils"

// Square, as the default canvas is: the node centre is on it.
const W = 256
const H = 256
const NODE = "fbOpen"
const READ_DELAY_MS = 200

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ initialGraph }: { initialGraph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const { graph, handleAction, actionLog } = useGraphActions(useMemo(() => initialGraph, [initialGraph]))
    const onAction = useCallback((a: NodeGraphAction) => handleAction(a), [handleAction])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <View style={{ flex: 1 }}>
                                <NodeGraph initialGraph={graph} actionLog={actionLog} toolMode={tool} onAction={onAction} />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** A uniform opaque colour per frame, so a frame in the wrong place shows. */
function frameRGBA(seed: number): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let i = 0; i < px.length; i += 4) {
        px[i] = 40 + seed * 60
        px[i + 1] = 200 - seed * 50
        px[i + 2] = 120 + seed * 30
        px[i + 3] = 255
    }
    return px
}

function frameLayer(frameId: string): Uint8Array | null {
    const entry = getFlipbookFrame(NODE, frameId)
    const tex = entry?.session.layerTextureId(entry.layerId)
    return tex ? magerie.gpu!.readbackTexture(tex)?.data ?? null : null
}

/** Pixels within 1 level of `want`; how many differ by more. */
function differing(got: Uint8Array, want: Uint8Array): number {
    let n = 0
    for (let i = 0; i < want.length; i += 4) {
        if (Math.abs(got[i] - want[i]) > 1 || Math.abs(got[i + 1] - want[i + 1]) > 1 || Math.abs(got[i + 2] - want[i + 2]) > 1) n++
    }
    return n
}

async function untilFramesLanded(frameIds: string[]): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < 10000) {
        advanceFrames(1)
        if (frameIds.every(id => getFlipbookFrame(NODE, id))) return true
        await wallSleep(10)
    }
    return false
}

describeIf(isGPUAvailable(), "a reopened Flipbook's frames are read off the main thread", () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    const docPath = `${magerie.fs?.tempDir}/flipbook-open-reads-${stamp}.mage`
    const pngPath = `${magerie.fs?.tempDir}/flipbook-open-reads-${stamp}.png`
    const handles: DocumentHandle[] = []

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
    })

    afterEach(() => {
        magerie.blobstore!.setReadDelayForTests(null)
        magerie.blobstore!.countThreadIoForTests(false)
        releaseAllFlipbookSessions()
        for (const h of handles.splice(0)) h.close()
        magerie.fs!.delete(docPath)
        magerie.fs!.delete(pngPath)
    })

    /** A saved document with a two-frame Flipbook, reopened and restored as
     *  applyOpenedDocument does; the board not mounted yet. */
    function reopened(): { handle: DocumentHandle; graph: Graph; frames: string[]; pixels: Uint8Array[] } {
        const node = createGraphNode({ type: "flipbook", id: NODE, x: 300, y: 150 })
        const params = node.params as { width: number; height: number; frames: Array<{ id: string; hold: number }> }
        params.width = W
        params.height = H
        params.frames = [params.frames[0], createDefaultFrame()]
        const frames = params.frames.map(f => f.id)
        const made = createDocument(docPath, "Flipbook Open Reads")
        expect(made.ok).toBe(true)
        if (!made.ok) throw new Error("create failed")
        const pixels: Uint8Array[] = []
        frames.forEach((frameId, k) => {
            pixels.push(frameRGBA(k + 1))
            const src = magerie.gpu!.createTextureFromRGBA(pixels[k], W, H)
            expect(magerie.gpu!.exportTexture(src, pngPath, "png", 100)).toBe(true)
            magerie.gpu!.releaseTexture(src)
            const read = magerie.fs!.readFileBuffer(pngPath)
            if (!read.ok) throw new Error("png unreadable")
            expect(made.value.writeAsset(flipbookAssetId(NODE, frameId), "canvasData", read.value)).toBe(true)
        })
        made.value.updateGraph({ nodes: [{ ...node, label: "Flipbook" }], connections: [], annotations: [] } as never)
        expect(made.value.save().ok).toBe(true)
        made.value.close()

        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("reopen failed")
        handles.push(opened.value)
        return { handle: opened.value, graph: buildGraphFromMageDoc(opened.value.document), frames, pixels }
    }

    test("the open and the board's first sync run not one statement on the main thread, on a slow store", async () => {
        const o = reopened()
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        magerie.blobstore!.countThreadIoForTests(true)
        restoreFlipbookFrames(o.handle.document, o.handle)
        mountTestHarness(<Harness initialGraph={o.graph} />)
        advanceFrames(4)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        // Then every frame lands, with its own pixels.
        expect(await untilFramesLanded(o.frames)).toBe(true)
        o.frames.forEach((frameId, k) => {
            const got = frameLayer(frameId)
            expect(got !== null).toBe(true)
            expect(differing(got!, o.pixels[k])).toBe(0)
        })
    })

    test("each strip thumbnail shows its frame once the frames land, with no input", async () => {
        const o = reopened()
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        restoreFlipbookFrames(o.handle.document, o.handle)
        mountTestHarness(<Harness initialGraph={o.graph} />)
        expect(await untilFramesLanded(o.frames)).toBe(true)
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender?.()
        const thumbs = o.frames.map((_, k) => {
            const el = getElement(`flipbook-thumb-${NODE}-${k}`)
            if (!el) throw new Error(`no thumb ${k}`)
            const r = el.getScreenRect()
            const px = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
            return px ? `${px.r},${px.g},${px.b}` : "none"
        })
        const near = (got: string, k: number) => got.split(",").map(Number).every((v, i) => Math.abs(v - o.pixels[k][i]) <= 3)
        expect(thumbs.map((t, k) => (near(t, k) ? "frame" : `not its frame: ${t}`))).toEqual(o.frames.map(() => "frame"))
    })

    test("a stroke on a frame still loading lands on its pixels", async () => {
        const o = reopened()
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        restoreFlipbookFrames(o.handle.document, o.handle)
        mountTestHarness(<Harness initialGraph={o.graph} />)
        advanceFrames(2)
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode(NODE, 10, 0, { steps: 2 })
        advanceFrames(3)
        expect(await untilFramesLanded(o.frames)).toBe(true)
        const got = frameLayer(o.frames[0])
        expect(got !== null).toBe(true)
        const changed = differing(got!, o.pixels[0])
        // The stroke landed on the active frame (dropped without the settle:
        // no canvas is registered while its pixels load)...
        expect(changed).toBeGreaterThan(0)
        // ...over its pixels: the rest is the saved frame, not a blank one.
        expect(changed).toBeLessThan((W * H) / 2)
    })

    test("a frame whose bytes no longer hash to the listed name is read on the main thread, and still shows", async () => {
        const o = reopened()
        // As a save that rewrote the frame after the list was read leaves it.
        for (const a of o.handle.document.assets) {
            if (a.id === flipbookAssetId(NODE, o.frames[1])) (a as { hash: string }).hash = "0".repeat(64)
        }
        magerie.blobstore!.countThreadIoForTests(true)
        restoreFlipbookFrames(o.handle.document, o.handle)
        mountTestHarness(<Harness initialGraph={o.graph} />)
        advanceFrames(4)
        expect(await untilFramesLanded(o.frames)).toBe(true)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Liveness: the worker refused it, so the main thread read it.
        expect(io.readBytes).toBeGreaterThan(0)
        o.frames.forEach((frameId, k) => {
            const got = frameLayer(frameId)
            expect(got !== null).toBe(true)
            expect(differing(got!, o.pixels[k])).toBe(0)
        })
    })
})
