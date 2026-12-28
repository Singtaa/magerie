// P0 field bug: save a doc with a Flipbook, reopen it, ALL frames come
// back EMPTY (users lost hours of work). This is the production-shaped
// round trip the module-level persistence test in flipbook-node.test.tsx
// does NOT cover: paint through a REAL mounted NodeGraph (App-owned
// useGraphActions graph, exactly like index.tsx), save with the exact
// useDocumentSave call order (updateGraph -> bakes -> gcOrphanAssets ->
// save), then reopen with the exact applyOpenedDocument order
// (restoreFlipbookFrames -> buildGraphFromMageDoc -> fresh NodeGraph
// mount -> hydration) and READ BACK PIXELS on every frame.

import React, { useCallback, useMemo, useState } from "react"
import {
    skip,
    describe, test, expect, beforeEach, mountTestHarness, flushAll,
    advanceFrames, click, rightClick, elementExists, wallSleep,
    missing,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import { NodeGraph, createGraphNode, useGraphActions, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import {
    getFlipbookFrame, getFlipbookSessions, releaseAllFlipbookSessions,
    ensureFlipbookSessions, ensureFlipbookFrame, pendingFlipbookFrameLoads,
} from "../src/canvas"
import { applyOpenedDocument, bakeFlipbookFrames, restoreFlipbookFrames, buildGraphFromMageDoc } from "../src/app"
import type { ApplyOpenedDocumentActions } from "../src/app"
import { createDocument, openDocumentForEdit, flipbookAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { paintStrokeOnNode } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()

// App-shaped harness: useGraphActions owns the canonical graph (flipbookOp
// snapshots land in it exactly as in index.tsx) and NodeGraph renders it.
let harnessApi: {
    getGraph: () => Graph
    actionLog: ActionLog
} | null = null

function AppShapedHarness({ initialGraph }: { initialGraph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const { graph, handleAction, actionLog } = useGraphActions(
        useMemo(() => initialGraph, [initialGraph]),
    )
    const graphRef = React.useRef(graph)
    graphRef.current = graph
    harnessApi = { getGraph: () => graphRef.current, actionLog }
    const onAction = useCallback((a: NodeGraphAction) => handleAction(a), [handleAction])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <Pressable testID="set-tool-select" onPress={() => setTool("select")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <View style={{ flex: 1 }}>
                                <NodeGraph
                                    initialGraph={graph}
                                    actionLog={actionLog}
                                    toolMode={tool}
                                    onAction={onAction}
                                />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function readFramePixel(nodeId: string, frameId: string, fx: number, fy: number): { a: number } | null {
    const entry = getFlipbookFrame(nodeId, frameId)
    if (!entry || !magerie.gpu?.readbackTexture) return null
    const tex = entry.session.layerTextureId(entry.layerId)
    if (!tex || !magerie.gpu.hasTexture(tex)) return null
    const rb = magerie.gpu.readbackTexture(tex)
    if (!rb) return null
    const x = Math.min(rb.width - 1, Math.max(0, Math.floor(fx * rb.width)))
    const y = Math.min(rb.height - 1, Math.max(0, Math.floor(fy * rb.height)))
    return { a: rb.data[(y * rb.width + x) * 4 + 3] }
}

/** The #469 pinned centre-stroke spot for the default 280x368 node. */
const C1 = { fx: 0.5, fy: 0.657 }

function paintCenterStroke(nodeId: string): void {
    click("set-tool-brush")
    flushAll()
    paintStrokeOnNode(nodeId, 10, 0, { steps: 2 })
    advanceFrames(3)
    click("set-tool-select")
    flushAll()
}

/** Paint two frames through a real NodeGraph mount, then save with the
 *  exact useDocumentSave order. Returns the doc path + frame ids. */
function paintAndSaveDoc(): { docPath: string; frame1: string; frame2: string } {
    const node = createGraphNode({ type: "flipbook", id: "fbSR", x: 300, y: 150 })
    mountTestHarness(<AppShapedHarness initialGraph={{ nodes: [node], connections: [] }} />)
    advanceFrames(3)

    const store = getFlipbookSessions("fbSR")!
    const [frame1] = [...store.frames.keys()]
    paintCenterStroke("fbSR")
    expect(readFramePixel("fbSR", frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

    // Duplicate the frame via the strip context menu (frame 2 active,
    // same pixels) — exercises the flipbookOp -> canonical-graph path.
    rightClick("flipbook-thumb-fbSR-0")
    advanceFrames(2)
    click("context-menu-item-0")
    advanceFrames(3)
    const frame2 = [...store.frames.keys()].find(id => id !== frame1)!
    expect(readFramePixel("fbSR", frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

    // The App graph must carry both frames (flipbookOp updated it).
    const liveGraph = harnessApi!.getGraph()
    const liveParams = liveGraph.nodes[0].params as { frames?: Array<{ id: string }> }
    expect(liveParams.frames).toHaveLength(2)

    // Save: the EXACT useDocumentSave order
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook-save-reload")
    magerie.fs.mkdir(dir, true)
    const docPath = magerie.fs.join(dir, `fb-sr-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mage`)
    const created = createDocument(docPath, "fb-save-reload")
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
    const handle = created.value
    handle.updateGraph(graphToDocumentGraph(liveGraph))
    bakeFlipbookFrames(liveGraph, handle)
    handle.gcOrphanAssets()
    expect(handle.save().ok).toBe(true)

    // The saved file must contain BOTH frame assets — if these are
    // missing the user's pixels are unrecoverable from disk.
    expect(handle.readAsset(flipbookAssetId("fbSR", frame1))).not.toBe(null)
    expect(handle.readAsset(flipbookAssetId("fbSR", frame2))).not.toBe(null)
    handle.close()
    return { docPath, frame1, frame2 }
}

/** Production-shaped reopen: providers mount ONCE (their mount effects
 *  spend their re-renders up front, exactly like the long-lived App),
 *  and opening a doc remounts ONLY NodeGraph via a key bump (the
 *  documentKey contract). The full-remount harness above cannot
 *  reproduce the field's idle-board race because its provider mounts
 *  re-render the fresh NodeGraph's slots incidentally. */
let remountApi: { openDoc: (g: Graph, log: ActionLog) => void } | null = null

function RemountHarness() {
    const [phase, setPhase] = useState<{ key: number; graph: Graph; log: ActionLog }>(
        () => ({ key: 1, graph: { nodes: [], connections: [] }, log: new ActionLog() }),
    )
    remountApi = { openDoc: (graph, log) => setPhase(p => ({ key: p.key + 1, graph, log })) }
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <View style={{ flex: 1 }}>
                                <NodeGraph
                                    key={phase.key}
                                    initialGraph={phase.graph}
                                    actionLog={phase.log}
                                    toolMode="select"
                                    onAction={handleAction}
                                />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** Display-path pins for a freshly reopened flipbook, WITHOUT any user
 *  interaction (the "empty until you drag the node" field report):
 *  1. the frame <Image> element exists — it only renders once the slot
 *     re-resolved paintedTextureId after the post-render hydration, and
 *  2. the active frame's COMPOSITE (what that element samples) holds the
 *     stroke — the raw-blit hydration used to leave it stale/blank. */
function expectReopenedFlipbookDisplays(nodeId: string): void {
    expect(elementExists(`flipbook-frame-image-${nodeId}`)).toBe(true)
    const store = getFlipbookSessions(nodeId)!
    const active = store.frames.get(store.activeFrameId!)!
    const rb = magerie.gpu!.readbackTexture(active.session.compositeTextureId)!
    const x = Math.floor(C1.fx * rb.width)
    const y = Math.floor(C1.fy * rb.height)
    expect(rb.data[(y * rb.width + x) * 4 + 3]).toBeGreaterThan(0)
}

/** A reopened document's frames are read on a worker: wall
 *  time passes, with no input and nothing else re-rendered, until every one
 *  has landed. */
async function untilFramesLanded(nodeId: string, frameIds: string[]): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < 10000) {
        advanceFrames(1)
        if (pendingFlipbookFrameLoads(nodeId).length === 0 && frameIds.every(id => getFlipbookFrame(nodeId, id))) break
        await wallSleep(10)
    }
    advanceFrames(2)
}

/** Decode a saved frame asset and sample the C1 spot's alpha. */
function assetAlphaAtC1(handle: DocumentHandle, nodeId: string, frameId: string): number {
    const bytes = handle.readAsset(flipbookAssetId(nodeId, frameId))
    if (!bytes) return -1
    const decoded = magerie.gpu!.loadImageFromBytes(bytes)
    if (!decoded) return -1
    const rb = magerie.gpu!.readbackTexture(decoded.textureId)
    magerie.gpu!.releaseTexture(decoded.textureId)
    if (!rb) return -1
    const x = Math.floor(C1.fx * rb.width)
    const y = Math.floor(C1.fy * rb.height)
    return rb.data[(y * rb.width + x) * 4 + 3]
}

describe("Flipbook save -> reopen round trip (P0 field bug)", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        harnessApi = null
    })

    test("paint 2 frames via NodeGraph, save with the production order, reopen: pixels survive", async () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const saved = paintAndSaveDoc()
        const { docPath, frame1, frame2 } = saved

        // Session 2: reopen with the applyOpenedDocument order
        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const handle2 = reopened.value
        const loadedGraph = buildGraphFromMageDoc(handle2.document)
        restoreFlipbookFrames(handle2.document, handle2)

        // Fresh mount on the loaded graph = the post-open NodeGraph remount
        // (documentKey bump). Its sync effect creates the frame sessions and
        // hydrates the parked bytes.
        mountTestHarness(<AppShapedHarness initialGraph={loadedGraph} />)
        advanceFrames(4)
        await untilFramesLanded("fbSR", [frame1, frame2])

        const loadedParams = loadedGraph.nodes.find(n => n.id === "fbSR")!.params as { frames?: Array<{ id: string }> }
        expect(loadedParams.frames).toHaveLength(2)

        // THE field bug: every frame came back EMPTY. Pixels must survive.
        expect(readFramePixel("fbSR", frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel("fbSR", frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        // ...and DISPLAY without any interaction.
        expectReopenedFlipbookDisplays("fbSR")

        handle2.close()
        releaseAllFlipbookSessions()
    })

    test("applyOpenedDocument (the ONE canonical post-open sequence) restores flipbook pixels", async () => {
        // The field bug: the app-LAUNCH open path (Finder double-click,
        // reopen-last-file) hand-rolled its own post-open sequence and
        // skipped restoreFlipbookFrames — every frame loaded BLANK and the
        // next save baked the blanks over the real assets. The fix routes
        // launch-open through applyOpenedDocument; this pins that the
        // canonical sequence hydrates flipbook pixels end to end.
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const saved = paintAndSaveDoc()
        const { docPath, frame1, frame2 } = saved

        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const handle2 = reopened.value
        const actions: ApplyOpenedDocumentActions = {
            updateGraphRef: () => {},
            setDocumentName: () => {},
            setFilePath: () => {},
            setIsDirty: () => {},
            setInitialView: () => {},
            openSubgraphPath: () => {},
            bumpDocumentKey: () => {},
            purgeRemovedInstanceStates: () => {},
            setPipelineGraph: () => {},
            restoreCanvasData: () => {},
            addRecentDocument: () => {},
            setInitialBrushSlotIds: () => {},
            seedActionBar: () => {},
            documentHandle: handle2,
        }
        const graph = applyOpenedDocument(handle2.document, docPath, actions)

        mountTestHarness(<AppShapedHarness initialGraph={graph} />)
        advanceFrames(4)
        await untilFramesLanded("fbSR", [frame1, frame2])
        expect(readFramePixel("fbSR", frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel("fbSR", frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expectReopenedFlipbookDisplays("fbSR")

        handle2.close()
        releaseAllFlipbookSessions()
    })

    test("production-shaped remount: reopened flipbook DISPLAYS with zero interaction and zero provider churn", async () => {
        // The field repro: providers long-lived, only NodeGraph remounts
        // on documentKey, board then sits idle. Pre-fix, the slots resolved
        // paintedTextureId before the sync effect hydrated the sessions and
        // nothing re-rendered them — frames LOOKED blank until a drag.
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const saved = paintAndSaveDoc()
        const { docPath, frame1, frame2 } = saved

        // Long-lived providers: mount with an EMPTY board and let every
        // provider mount effect spend its re-renders now.
        releaseAllFlipbookSessions()
        remountApi = null
        mountTestHarness(<RemountHarness />)
        advanceFrames(6)

        // Reopen: restore parks bytes, then ONLY NodeGraph remounts.
        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const handle2 = reopened.value
        const loadedGraph = buildGraphFromMageDoc(handle2.document)
        restoreFlipbookFrames(handle2.document, handle2)
        remountApi!.openDoc(loadedGraph, new ActionLog())
        advanceFrames(4)
        await untilFramesLanded("fbSR", [frame1, frame2])

        // No clicks, no drags: the frames must DISPLAY.
        expectReopenedFlipbookDisplays("fbSR")
        expect(readFramePixel("fbSR", frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel("fbSR", frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        handle2.close()
        releaseAllFlipbookSessions()
    })

    test("File>Open shape: REAL applyOpenedDocument with a LIVE remount wire displays frames", async () => {
        // The launch path runs applyOpenedDocument inside a React effect
        // (batched), but File > Open / Open Recent run it inside a NATIVE
        // DIALOG CALLBACK — no batching. bumpDocumentKey() there remounts
        // NodeGraph SYNCHRONOUSLY mid-function: the new mount's sync
        // effect created BLANK frame sessions before restoreFlipbookFrames
        // (later in the function) parked the bytes — and the restore's
        // releaseAllFlipbookSessions then killed the just-registered
        // sessions. Frames stayed blank until any nodes change re-ran the
        // sync effect (the "drag the node and it appears" field report).
        // This drives the REAL function with bumpDocumentKey wired to a
        // live NodeGraph remount, unbatched, exactly like the dialog path.
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const saved = paintAndSaveDoc()
        const { docPath, frame1, frame2 } = saved

        releaseAllFlipbookSessions()
        remountApi = null
        mountTestHarness(<RemountHarness />)
        advanceFrames(6)

        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const handle2 = reopened.value
        const actions: ApplyOpenedDocumentActions = {
            updateGraphRef: () => {},
            setDocumentName: () => {},
            setFilePath: () => {},
            setIsDirty: () => {},
            setInitialView: () => {},
            openSubgraphPath: () => {},
            // THE live wire: remount NodeGraph the moment the key bumps,
            // flushing renders/effects like the unbatched dialog callback.
            bumpDocumentKey: () => {
                remountApi!.openDoc(buildGraphFromMageDoc(handle2.document), new ActionLog())
                flushAll()
                advanceFrames(2)
            },
            purgeRemovedInstanceStates: () => {},
            setPipelineGraph: () => {},
            restoreCanvasData: () => {},
            addRecentDocument: () => {},
            setInitialBrushSlotIds: () => {},
            seedActionBar: () => {},
            documentHandle: handle2,
        }
        applyOpenedDocument(handle2.document, docPath, actions)
        advanceFrames(4)
        await untilFramesLanded("fbSR", [frame1, frame2])

        // No clicks, no drags: the frames must DISPLAY.
        expectReopenedFlipbookDisplays("fbSR")
        expect(readFramePixel("fbSR", frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
        expect(readFramePixel("fbSR", frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        handle2.close()
        releaseAllFlipbookSessions()
    })

    test("tripwire: a save BEFORE hydration serves the parked bytes, never blank sessions", () => {
        // The destructive half of the field bug: with frames loaded blank
        // (restore skipped, or a save racing hydration), the next save used
        // to encode the blank sessions OVER the user's real assets — that's
        // the moment the pixels became unrecoverable. Now any frame whose
        // parked bytes were never consumed bakes those bytes verbatim.
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas || !magerie.fs) return skip(missing("gpu", "canvas", "fs"))
        const saved = paintAndSaveDoc()
        const { docPath, frame1, frame2 } = saved

        const reopened = openDocumentForEdit(docPath, getNodeRegistry())
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const handle2 = reopened.value
        restoreFlipbookFrames(handle2.document, handle2)

        // Simulate the pre-hydration window: blank sessions exist for both
        // frames (the old launch-open bug shape), pending bytes unconsumed.
        ensureFlipbookSessions("fbSR", 1024, 1024)
        ensureFlipbookFrame("fbSR", frame1)
        ensureFlipbookFrame("fbSR", frame2)

        const loadedGraph = buildGraphFromMageDoc(handle2.document)
        bakeFlipbookFrames(loadedGraph, handle2)
        handle2.gcOrphanAssets()
        expect(handle2.save().ok).toBe(true)

        // The re-saved assets still hold the PAINTED pixels, not blanks.
        expect(assetAlphaAtC1(handle2, "fbSR", frame1)).toBeGreaterThan(0)
        expect(assetAlphaAtC1(handle2, "fbSR", frame2)).toBeGreaterThan(0)

        handle2.close()
        releaseAllFlipbookSessions()
    })
})

// History-free writes must still move the #493 bake-staleness revision

describe("clonePixels pushHistory=false (r1 review, cache-poisoning fix)", () => {
    test("bumps the content revision without touching undo/redo stacks", () => {
        // The bake caches key on <textureId>@<contentRev>. A history-free
        // write (lasso float cut/restore, flipbook hydration) changes the
        // pixels IN PLACE; if the revision does not move, an autosave
        // firing mid-gesture caches the transient pixels under the
        // pre-gesture key and every later save serves them into the .mage.
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas?.contentRevisionForTexture) return skip(missing("gpu", "canvas"))
        const dst = magerie.canvas.create(16, 16)
        const src = magerie.canvas.create(16, 16)
        if (!dst || !src) throw new Error("magerie.canvas.create failed")
        const dstLayer = dst.addLayer()
        const srcLayer = src.addLayer()
        const dstTex = dst.layerTextureId(dstLayer)
        const revBefore = magerie.canvas.contentRevisionForTexture(dstTex)
        const histBefore = dst.historySize()

        expect(magerie.canvas.clonePixels(src.id, srcLayer, dst.id, dstLayer, false)).toBe(true)

        expect(magerie.canvas.contentRevisionForTexture(dstTex)).toBeGreaterThan(revBefore)
        expect(dst.historySize()).toBe(histBefore) // no entry pushed, no redo clear
        src.release()
        dst.release()
    })
})
