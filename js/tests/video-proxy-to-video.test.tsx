// A Video Proxy becomes a Video node holding its file, the full video
// data: Copy into Board on the proxy's right-click menu copies the file in
// on a worker and swaps the node in place, in one undo step. The node keeps
// its id, its wires, its place and size, its name and its guid.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, settle, rightClick, click, elementExists, getText, repoPath, expectElement, auditLayout } from "./framework"
import { View, ContextMenuProvider, useContextMenu } from "../src/components"
import type { MenuItemOrSeparator } from "../src/components/types"
import { SettingsProvider } from "../src/settings"
import { DocumentProvider } from "../src/context"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction, ContextMenuItem, GraphNode } from "../src/node-graph/types"
import { createDocument, setAssetStagingDir, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { probeVideoParams } from "../src/video"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

const videoReady = typeof magerie !== "undefined" && !!magerie.video?.isAvailable?.() && hasArchive() && hasNativeFS()

const CLIP = "clip", MONITOR = "monitor"
const h: { graph: Graph | null; undo: () => void; redo: () => void; steps: () => number; open: ((items: MenuItemOrSeparator[], at: { x: number; y: number }) => void) | null } = {
    graph: null, undo: () => {}, redo: () => {}, steps: () => 0, open: null,
}

function MenuBridge() {
    h.open = useContextMenu().openContextMenu
    return null
}

/** NodeGraph's items to the ContextMenu component, as GraphContentArea adapts them. */
function openMenu(items: ContextMenuItem[], at: { x: number; y: number }): void {
    h.open?.(items.map(item => ("separator" in item || "stepper" in item || "submenu" in item)
        ? { separator: true as const }
        : { label: item.label, onSelect: item.onSelect, disabled: item.disabled, shortcut: item.shortcut, checked: item.checked }), at)
}

function Harness({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    h.graph = graph
    h.undo = () => actionLog.undo()
    h.redo = () => actionLog.redo()
    h.steps = () => actionLog.getState().undoCount
    return (
        <SettingsProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                graphUndo={() => actionLog.undo()}
                graphRedo={() => actionLog.redo()}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onOpenContextMenu={openMenu}
                renderAround={b => (
                    <ContextMenuProvider>
                        <View testID="proxy-root" style={{ flex: 1 }}>
                            {b}
                            <MenuBridge />
                        </View>
                    </ContextMenuProvider>
                )}
            />
        </SettingsProvider>
    )
}

function menuRows(): Map<string, number> {
    magerie.flushLayout()
    advanceFrames(2)
    const rows = new Map<string, number>()
    for (let i = 0; i < 40; i++) if (elementExists(`context-menu-item-${i}-label`)) rows.set(getText(`context-menu-item-${i}-label`), i)
    return rows
}

async function pump(what: string, until: () => boolean, budgetMs = 10000): Promise<void> {
    await settle(what, () => { flushAll(); return until() }, { budgetMs })
}

const node = (id: string): GraphNode | undefined => h.graph?.nodes.find(n => n.id === id)

describeIf(videoReady, "Copy into Board turns a Video Proxy into a Video node holding its file", () => {
    let dir = ""
    let src = ""
    let doc: DocumentHandle | null = null

    beforeEach(async () => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-to-video-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
        src = magerie.fs.join(dir, "Harbour.mp4")
        const bytes = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/video/tiny.mp4"))
        if (!bytes.ok || !magerie.fs.writeFileBuffer(src, bytes.value).ok) throw new Error("no fixture clip")
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
        let info: Parameters<Parameters<typeof probeVideoParams>[1]>[0] = null
        await new Promise<void>(resolve => probeVideoParams(src, (p) => { info = p; resolve() }))
        if (!info) throw new Error("the fixture clip does not probe")
        const clip = createGraphNode({ type: "videoProxy", x: 40, y: 60, id: CLIP, label: "Harbour" })
        clip.width = 320
        clip.height = 180
        clip.params = { ...clip.params, sourcePath: src, sourceGuid: "guid-harbour", ...(info as object) }
        const monitor = createGraphNode({ type: "videoMonitor", x: 500, y: 60, id: MONITOR })
        const graph: Graph = {
            nodes: [clip, monitor],
            connections: [{ id: "w1", fromNodeId: CLIP, fromPortId: `${CLIP}-out-video`, toNodeId: MONITOR, toPortId: `${MONITOR}-in-video` }],
        }
        mountTestHarness(<DocumentProvider handle={doc}><Harness initial={graph} /></DocumentProvider>)
        flushAll()
        advanceFrames(2)
    })

    afterEach(() => {
        doc?.close()
        doc = null
        setAssetStagingDir(null)
        magerie.video.setProxyCacheDir("")
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    test("the proxy becomes a Video node in place: same id, wire, place, size, name and guid, its file inside the document; one undo step", async () => {
        const before = node(CLIP)!
        const steps = h.steps()
        rightClick(`node-title-${CLIP}`)
        const rows = menuRows()
        expect(rows.has("Copy into Board"), `rows: ${[...rows.keys()].join(", ")}`).toBe(true)
        const row = `context-menu-item-${rows.get("Copy into Board")}`
        expectElement(row).toBeVisible()
        expectElement(row).toBeInsideOf("context-menu")
        expectElement(`${row}-label`).toMeetWCAG("AA")
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        click(row)
        await pump("the Video node", () => node(CLIP)?.type === "video")

        const after = node(CLIP)!
        expect([after.x, after.y, after.width, after.height, after.label]).toEqual([before.x, before.y, before.width, before.height, before.label])
        const p = after.params as { assetRef?: string; sourceGuid?: string; duration?: number; width?: number; sourcePath?: string }
        expect(p.assetRef?.startsWith("assets/"), `assetRef ${p.assetRef}`).toBe(true)
        expect(doc!.locateAsset(p.assetRef!)?.hash, "the document holds its bytes").toBeTruthy()
        expect(p.sourceGuid).toBe("guid-harbour")
        expect(p.duration).toBe((before.params as { duration: number }).duration)
        expect(p.sourcePath, "no path left behind").toBe(undefined)
        expect(h.graph!.connections.map(c => `${c.fromNodeId}.${c.fromPortId}>${c.toNodeId}.${c.toPortId}`))
            .toEqual([`${CLIP}.${CLIP}-out-video>${MONITOR}.${MONITOR}-in-video`])
        await pump("the Video node's poster", () => elementExists(`video-poster-${CLIP}`))
        expect(h.steps(), "one undo step").toBe(steps + 1)

        h.undo()
        flushAll()
        expect(node(CLIP)?.type).toBe("videoProxy")
        expect((node(CLIP)!.params as { sourcePath?: string }).sourcePath).toBe(src)
        expect(h.graph!.connections.length).toBe(1)
        h.redo()
        flushAll()
        expect(node(CLIP)?.type).toBe("video")
    })

    test("with its file gone, the row is there and off", () => {
        magerie.fs.delete(src)
        rightClick(`node-title-${CLIP}`)
        const rows = menuRows()
        expect(rows.has("Copy into Board")).toBe(true)
        // Liveness: the menu is the node's, a live row beside it.
        expect(rows.has("Copy")).toBe(true)
        click(`context-menu-item-${rows.get("Copy into Board")}`)
        flushAll()
        advanceFrames(5)
        expect(node(CLIP)?.type).toBe("videoProxy")
    })

    test("no other kind of node offers it", () => {
        rightClick(`node-title-${MONITOR}`)
        const rows = menuRows()
        expect(rows.has("Copy")).toBe(true)
        expect(rows.has("Copy into Board")).toBe(false)
    })
})
