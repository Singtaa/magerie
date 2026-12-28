// A video dropped on the board asks what it becomes, a proxy or a full
// copy of the video: a small chooser at the drop point, "Copy into Board"
// (Enter) or "Link to File", and "Don't Ask Again", which keeps the pick in
// Settings (Files > Dropped Videos). A video over the most a board can hold
// offers Link only.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, flushAll, settle, stubNative, repoPath, fileDropAt, click, getText, pressKey, getComputedLayout, expectElement, auditLayout } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { DocumentProvider } from "../src/context"
import { ContextMenuProvider, AppOverlayProvider } from "../src/components"
import { SettingsProvider, useSettings } from "../src/settings"
import type { SettingsContextValue } from "../src/settings"
import { createDocument, setAssetStagingDir, hasArchive } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { hasNativeFS } from "../src/fs"
import type { NodeGraphAction, GraphNode } from "../src/node-graph/types"

const videoReady = typeof magerie !== "undefined" && !!magerie.video?.isAvailable?.() && hasArchive() && hasNativeFS()

const DROP = { x: 600, y: 400 }

let settingsCtx: SettingsContextValue | null = null
function SettingsProbe(): null {
    settingsCtx = useSettings()
    return null
}

function setDroppedVideos(mode: "ask" | "copy" | "link"): void {
    settingsCtx!.updateSettings({ droppedVideos: mode }, { immediate: true })
    flushAll()
}

async function pump(what: string, until: () => boolean, budgetMs = 10000): Promise<void> {
    await settle(what, () => { flushAll(); return until() }, { budgetMs })
}

const menuOpen = () => !!magerie.findElementByTestId("context-menu")

describeIf(videoReady, "Dropping a video asks: copy it into the board, or link to its file", () => {
    let dir = ""
    let src = ""
    let doc: DocumentHandle | null = null
    const added: GraphNode[] = []
    const failures: string[] = []

    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-video-drop-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(dir, true)
        added.length = 0
        failures.length = 0
        setAssetStagingDir(magerie.fs.join(dir, "session"))
        magerie.fs.mkdir(magerie.fs.join(dir, "session"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
        src = magerie.fs.join(dir, "Harbour.mp4")
        const bytes = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/video/tiny.mp4"))
        if (!bytes.ok || !magerie.fs.writeFileBuffer(src, bytes.value).ok) throw new Error("no fixture clip")
        const created = createDocument(magerie.fs.join(dir, "board.mage"), "board")
        if (!created.ok) throw new Error(created.error.message)
        doc = created.value
        const realFail = magerie.progress.fail.bind(magerie.progress)
        stubNative(magerie.progress, "fail", (id: number, message?: string) => { failures.push(message ?? ""); realFail(id, message) })
        mountTestHarness(
            <SettingsProvider>
                <SettingsProbe />
                <DocumentProvider handle={doc}>
                    <NodeGraphTestWrapper
                        initialGraph={{ nodes: [], connections: [] }}
                        initialViewport={{ x: 0, y: 0, scale: 1 }}
                        onAction={(a: NodeGraphAction) => {
                            if (a.type === "addNode") added.push(a.node)
                            if (a.type === "addNodes") added.push(...a.nodes)
                        }}
                        renderAround={(board) => (
                            <ContextMenuProvider>
                                <AppOverlayProvider>{board}</AppOverlayProvider>
                            </ContextMenuProvider>
                        )}
                    />
                </DocumentProvider>
            </SettingsProvider>,
        )
        advanceFrames(2)
        setDroppedVideos("ask")
    })

    afterEach(() => {
        settingsCtx?.updateSettings({ droppedVideos: "ask" }, { immediate: true })
        settingsCtx = null
        doc?.close()
        doc = null
        setAssetStagingDir(null)
        magerie.video.setProxyCacheDir("")
        if (magerie.fs.exists(dir)) magerie.fs.deleteRecursive(dir)
    })

    test("the chooser opens at the drop point with Copy into Board, Link to File and Don't Ask Again; Enter copies", async () => {
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser", menuOpen)
        expect([0, 1, 3].map(i => getText(`context-menu-item-${i}-label`))).toEqual(["Copy into Board", "Link to File", "Don't Ask Again"])
        expect(!!magerie.findElementByTestId("context-menu-separator-2"), "a line above Don't Ask Again").toBe(true)
        expect(!!magerie.findElementByTestId("context-menu-item-4"), "nothing else in it").toBe(false)
        const menu = magerie.findElementByTestId("context-menu")!.getScreenRect()
        expect(Math.abs(menu.x - DROP.x) < 2 && Math.abs(menu.y - DROP.y) < 2, `menu at (${menu.x}, ${menu.y})`).toBe(true)
        for (const i of [0, 1, 3]) {
            expectElement(`context-menu-item-${i}`).toBeVisible()
            expectElement(`context-menu-item-${i}`).toBeInsideOf("context-menu")
            expectElement(`context-menu-item-${i}-label`).toNotBeTruncated()
            expectElement(`context-menu-item-${i}-label`).toMeetWCAG("AA")
        }
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        // Nothing lands while it asks.
        expect(added.length).toBe(0)

        pressKey("Enter", "Enter")
        await pump("the Video node", () => added.length === 1)
        expect(menuOpen()).toBe(false)
        const node = added[0]
        expect([node.type, node.label]).toEqual(["video", "Harbour"])
        const ref = (node.params as { assetRef?: string }).assetRef ?? ""
        expect(ref.startsWith("assets/"), `assetRef ${ref}`).toBe(true)
        expect(doc!.locateAsset(ref)?.hash, "the document holds its bytes").toBeTruthy()
        expect(failures).toEqual([])
    })

    test("Link to File makes a Video Proxy on the file, and copies nothing in", async () => {
        const before = doc!.document.assets.length
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser", menuOpen)
        click("context-menu-item-1")
        await pump("the Video Proxy", () => added.length === 1)
        expect(added[0].type).toBe("videoProxy")
        expect((added[0].params as { sourcePath?: string }).sourcePath).toBe(src)
        expect(doc!.document.assets.length, "no bytes copied in").toBe(before)
    })

    test("Don't Ask Again stays open, ticks, and keeps the pick: the next drop asks nothing", async () => {
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser", menuOpen)
        expect(!!magerie.findElementByTestId("context-menu-item-3-check"), "unticked at first").toBe(false)
        click("context-menu-item-3")
        expect(menuOpen(), "the tick keeps the chooser open").toBe(true)
        expect(!!magerie.findElementByTestId("context-menu-item-3-check"), "ticked").toBe(true)
        click("context-menu-item-1")
        await pump("the first Video Proxy", () => added.length === 1)
        expect(settingsCtx!.settings.droppedVideos).toBe("link")

        fileDropAt(DROP.x + 200, DROP.y, [src])
        let asked = false
        await pump("the second Video Proxy", () => { asked = asked || menuOpen(); return added.length === 2 })
        expect(asked, "the second drop asked").toBe(false)
        expect(added[1].type).toBe("videoProxy")
    })

    test("with Copy into Board kept, a drop copies at once", async () => {
        setDroppedVideos("copy")
        fileDropAt(DROP.x, DROP.y, [src])
        let asked = false
        await pump("the Video node", () => { asked = asked || menuOpen(); return added.length === 1 })
        expect(asked).toBe(false)
        expect(added[0].type).toBe("video")
    })

    test("Escape drops nothing, and the next drop asks again", async () => {
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser", menuOpen)
        pressKey("Escape", "Escape")
        expect(menuOpen()).toBe(false)
        advanceFrames(10)
        flushAll()
        expect(added.length).toBe(0)
        // Liveness: drops still land on this board.
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser again", menuOpen)
        click("context-menu-item-1")
        await pump("the Video Proxy", () => added.length === 1)
    })

    test("a video over the most a board holds offers Link only", async () => {
        const realStat = magerie.fs.stat.bind(magerie.fs)
        stubNative(magerie.fs, "stat", (path: string) => {
            const st = realStat(path)
            return path === src && st.ok ? { ...st, value: { ...st.value, size: 2 * 1024 * 1024 * 1024 } } : st
        })
        fileDropAt(DROP.x, DROP.y, [src])
        await pump("the chooser", menuOpen)
        expect(getText("context-menu-item-0-label")).toBe("Copy into Board")
        expect(getComputedLayout("context-menu-item-0").opacity, "Copy into Board is off").toBeLessThan(1)
        click("context-menu-item-0")
        expect(menuOpen(), "Copy into Board does nothing").toBe(true)
        click("context-menu-item-1")
        await pump("the Video Proxy", () => added.length === 1)
        expect(added[0].type).toBe("videoProxy")
    })
})
