// The Webpage node in video mode (docs/proposals/webpage-video.md section
// 4): a YouTube or Vimeo address plays in the platform's official player, a
// native view (magerie.webVideo) over the body's host View. A recording fake
// stands in for the service here, so no player loads from the network: the
// JS side opens one player per node on its host, closes it on unmount and on
// Refresh, keeps the video's aspect on resize, renders no page, is the video
// edge to edge with its controls in the title pill, and says
// why the out port is empty on that port. The player itself is
// webvideo-player.test.tsx's.

import React, { useRef } from "react"
import { describe, describeIf, test, expect, afterEach, skip, missing, primaryModifier, mountTestHarness, advanceFrames, flushAll, pointerSequence, stubNative, click, type, pressKey, getRect, expectElement, getText, elementExists, auditLayout } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, useGraphActions, graphToDocumentGraph } from "../src/node-graph"
import { webVideoHostTestId, VIDEO_MIN_WIDTH, videoNodeHeight } from "../src/node-graph/testing"
import { nodeRegistry, getNodeRegistry } from "../src/nodes"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode } from "../src/graph-model"
import type { WebVideoEvent } from "../src/magerie-webvideo"
import { clearSessionPosters, setPosterSource } from "../src/webvideo"
import { View } from "magerie-react"
import { DocumentProvider } from "../src/context"
import { createDocument, openDocumentForEdit, setAssetStagingDir, type DocumentHandle } from "../src/document"
import type { WebpagePoster } from "../src/node-types"


const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42"

interface Opened {
    id: number; anchorTestId: string; html: string; baseUrl: string; ownerTestId?: string; onEvent: (e: WebVideoEvent) => void; closed: boolean
    /** Clicks handed on: x, y (the host's layout units), click count. */
    clicks: Array<[number, number, number]>
    /** The control strip that takes presses itself, in the player's points. */
    strip: number
}

/** A recording stand-in for the native player service. `refuse` makes
 *  open() answer 0, as at the cap of live players. */
function fakePlayerService(options: { refuse?: boolean } = {}): Opened[] {
    const opened: Opened[] = []
    let next = 1
    // Test mode does not stop a real browser opening: a stray press on Watch
    // or an openExternal goes nowhere unless a test stubs it to record.
    stubNative(magerie.shell, "openUrl", () => {})
    stubNative(magerie, "webVideo", {
        maxLive: () => 6,
        open: (request: { anchorTestId: string; html: string; baseUrl: string; ownerTestId?: string }, onEvent: (e: WebVideoEvent) => void) => {
            if (options.refuse) return 0
            const id = next++
            opened.push({ id, ...request, onEvent, closed: false, clicks: [], strip: 0 })
            return id
        },
        setShown: () => {},
        pause: () => {},
        close: (id: number) => { const o = opened.find(p => p.id === id); if (o) o.closed = true },
        _liveForTests: () => [],
        _followCostUsForTests: () => 0,
        _eventForTests: () => {},
        setPassthroughBottom: (id: number, points: number) => { const o = opened.find(p => p.id === id); if (o) o.strip = points },
        click: (id: number, x: number, y: number, clickCount: number) => {
            const o = opened.find(p => p.id === id)
            if (o) o.clicks.push([Math.round(x), Math.round(y), clickCount])
            return !!o
        },
        _takesPressAtForTests: () => false,
    })
    return opened
}

interface Host { graph: Graph; undo: () => void; redo: () => void; bridge: GraphCommandBridge | null }

function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, redo, actionLog } = useGraphActions(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    host.current = { graph, undo, redo, bridge: bridgeRef.current }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={(b: GraphCommandBridge | null) => { bridgeRef.current = b; if (host.current) host.current.bridge = b }}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

/** A board with one Webpage node `page` at 480 wide. */
/** A 1x1 red PNG: a thumbnail that decodes. */
const RED_PIXEL_PNG = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
function pngBytes(): ArrayBuffer {
    const bytes = new Uint8Array(RED_PIXEL_PNG.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(RED_PIXEL_PNG.slice(i * 2, i * 2 + 2), 16)
    return bytes.buffer
}
const YT_OEMBED = JSON.stringify({ type: "video", title: "Never Gonna Give You Up", author_name: "Rick Astley", thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", thumbnail_width: 480, thumbnail_height: 360 })

/** The hosts' oEmbed and image servers: offline unless given a poster, so
 *  no test here reaches the network. Returns the URLs asked. */
function stubHosts(oembed: string | null = null, thumb: ArrayBuffer | null = null): string[] {
    const asked: string[] = []
    stubNative(magerie.http, "request", (opts, cb) => {
        asked.push(opts.url)
        if (opts.binaryResponse) cb(thumb ? { ok: true, status: 200, data: thumb } : { ok: false, status: 404 })
        else cb(oembed ? { ok: true, status: 200, body: oembed } : { ok: false, status: 0, error: "offline" })
    })
    return asked
}

function mountBoard(url: string, height = videoNodeHeight(480), params: Record<string, unknown> = {}, hosts?: () => void, others: GraphNode[] = []): { current: Host | null } {
    if (hosts) hosts()
    else stubHosts()
    const node = createGraphNode({ type: "webpage", id: "page", x: 40, y: 40 })
    node.width = 480
    node.height = height
    node.params = { ...node.params, url, ...params }
    const host: { current: Host | null } = { current: null }
    mountTestHarness(<RoundTrip initial={{ nodes: [node, ...others], connections: [] }} host={host} />)
    flushAll()
    advanceFrames(2)
    return host
}

const pageNode = (host: { current: Host | null }) => host.current!.graph.nodes.find(n => n.id === "page")!
const rectOf = (r: { x: number; y: number; width: number; height: number }) =>
    `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`

describe("webpage video mode: the live player (docs/proposals/webpage-video.md)", () => {
    afterEach(() => { clearSessionPosters() })

    test("a video address opens one player on the body's host, the whole node at 16:9, and renders no page", () => {
        const opened = fakePlayerService()
        let renders = 0
        stubNative(magerie.webpage, "render", () => { renders++; return 0 })
        mountBoard(VIDEO)
        expect(opened.map(o => o.anchorTestId)).toEqual([webVideoHostTestId("page")])
        // The node owns it: its handles and selection ring do not cover it.
        expect(opened[0].ownerTestId).toBe("node-page")
        // The page is ours, with the stock embed at the link's start time.
        expect(opened[0].baseUrl).toBe("https://com.magerie.app/")
        expect(opened[0].html.includes("youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBe(true)
        expect(opened[0].html.includes("start=42")).toBe(true)
        expect(renders).toBe(0)
        // The host is the whole node: no bar above or below, 16:9.
        const hostRect = getRect(webVideoHostTestId("page"))
        const node = getRect("node-page")
        expect([Math.round(hostRect.width), Math.round(hostRect.height)]).toEqual([480, videoNodeHeight(480)])
        expect([Math.round(hostRect.x - node.x), Math.round(hostRect.y - node.y), Math.round(node.height)]).toEqual([0, 0, videoNodeHeight(480)])
        expectElement(webVideoHostTestId("page")).toBeInsideOf("node-page")
    })

    test("the controls are tabs in the title pill: Address, Refresh; no Watch tab (the player's own logo opens the browser), no page controls", () => {
        fakePlayerService()
        mountBoard(VIDEO)
        expect(elementExists("webpage-url-page")).toBe(false)
        expect(elementExists("webpage-render-page")).toBe(false)
        for (const tab of ["address", "refresh"]) {
            expectElement(`webpage-tab-${tab}-page`).toBeVisible()
            expectElement(`webpage-tab-${tab}-page`).toBeInsideOf("node-title-pill-page")
        }
        // The player's own YouTube logo already opens the video.
        expect(elementExists("webpage-tab-watch-page")).toBe(false)
        // The pill sits under the node, off the player.
        expect(getRect("node-title-pill-page").y >= getRect("node-page").y + getRect("node-page").height).toBe(true)
        expect(auditLayout("node-page").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Address opens a panel under the pill; Enter changes the video, Escape closes it", () => {
        const opened = fakePlayerService()
        const host = mountBoard(VIDEO)
        click("webpage-tab-address-page")
        advanceFrames(2)
        expectElement("webpage-address-panel-page").toBeVisible()
        expectElement("webpage-url-page").toBeInsideOf("webpage-address-panel-page")
        expect(getRect("webpage-address-panel-page").y >= getRect("node-title-pill-page").y + getRect("node-title-pill-page").height).toBe(true)
        // A video's panel is the address alone.
        expect(elementExists("webpage-fullpage-page")).toBe(false)
        expect(magerie.getFocusedTestId()).toBe("webpage-url-page")
        pressKey("a", "KeyA", primaryModifier())
        type("webpage-url-page", "https://vimeo.com/76979871")
        pressKey("Enter", "Enter")
        flushAll()
        advanceFrames(2)
        expect((pageNode(host).params as { url: string }).url).toBe("https://vimeo.com/76979871")
        expect(elementExists("webpage-address-panel-page")).toBe(false)
        expect(opened.map(o => o.closed)).toEqual([true, false])
        click("webpage-tab-address-page")
        advanceFrames(2)
        pressKey("Escape", "Escape")
        flushAll()
        advanceFrames(2)
        expect(elementExists("webpage-address-panel-page")).toBe(false)
        expect((pageNode(host).params as { url: string }).url).toBe("https://vimeo.com/76979871")
    })

    test("the out port's note says why nothing comes out; a page's port has none", () => {
        const note = nodeRegistry.get("webpage")!.portNote!
        expect(note({ url: VIDEO }, "out-image")).toBe("Plays here only. YouTube and Vimeo videos can't be used in filters, the Timeline or exports.")
        expect(note({ url: "https://example.com/" }, "out-image")).toBe(null)
        expect(note({ url: "" }, "out-image")).toBe(null)
    })

    test("a drag that starts on the video moves the node; a click on it selects the node", () => {
        fakePlayerService()
        const host = mountBoard(VIDEO)
        expect(host.current!.bridge!.hasSelection()).toBe(false)
        click(webVideoHostTestId("page"))
        flushAll()
        advanceFrames(1)
        // Selected: its resize handle shows.
        expect(host.current!.bridge!.hasSelection()).toBe(true)
        expectElement("resize-handle-page").toBeVisible()
        const before = { x: pageNode(host).x, y: pageNode(host).y }
        expect(magerie.injectDragOnElement(webVideoHostTestId("page"), 60, 40)).toBe(true)
        flushAll()
        advanceFrames(2)
        expect([pageNode(host).x - before.x, pageNode(host).y - before.y]).toEqual([60, 40])
    })

    test("a click on the video goes on to the player where it was pressed; a quick second is a double-click; a drag hands nothing on", () => {
        const opened = fakePlayerService()
        const host = mountBoard(VIDEO)
        const r = getRect(webVideoHostTestId("page"))
        magerie.injectClick(r.x + 100, r.y + 50)
        flushAll()
        // The first click selects the node and reaches the player too.
        expect(host.current!.bridge!.hasSelection()).toBe(true)
        expect(opened[0].clicks).toEqual([[100, 50, 1]])
        magerie.injectClick(r.x + 100, r.y + 50)
        flushAll()
        expect(opened[0].clicks).toEqual([[100, 50, 1], [100, 50, 2]])
        const x0 = pageNode(host).x
        expect(magerie.injectDragOnElement(webVideoHostTestId("page"), 80, 0)).toBe(true)
        flushAll()
        advanceFrames(2)
        expect(pageNode(host).x - x0).toBe(80)
        expect(opened[0].clicks.length).toBe(2)
        // A click on the pill's title reaches the board alone (it ends as a
        // click on the node, as a click on the video does).
        const selects = opened[0].clicks.length
        click("node-title-page")
        flushAll()
        expect(host.current!.bridge!.hasSelection()).toBe(true)
        expect(opened[0].clicks.length).toBe(selects)
    })

    // A click on the player's YouTube logo opened the browser, and back in
    // Magerie the node followed the cursor; the next click opened the link
    // again. The up went to the browser, so the press never ended here.
    test("a press whose button came up in another app ends at the next move: the node stays, and no click goes on", () => {
        const opened = fakePlayerService()
        const host = mountBoard(VIDEO)
        const r = getRect(webVideoHostTestId("page"))
        const x0 = pageNode(host).x
        const y0 = pageNode(host).y
        // Liveness: a held press that moves drags the node.
        pointerSequence([
            { type: "down", x: r.x + 100, y: r.y + 50 },
            { type: "move", x: r.x + 130, y: r.y + 50 },
            { type: "up", x: r.x + 130, y: r.y + 50 },
        ])
        advanceFrames(2)
        expect(pageNode(host).x - x0).toBe(30)
        const x1 = pageNode(host).x
        // Mid-drag the node moves on screen only (the graph takes it at the end).
        const onScreen = () => { const n = getRect("node-page"); return [Math.round(n.x), Math.round(n.y)] }
        const at = onScreen()
        // A press, then the up lands in another app: the next moves come with no button held.
        pointerSequence([{ type: "down", x: r.x + 130, y: r.y + 50 }])
        pointerSequence([
            { type: "move", x: r.x + 200, y: r.y + 120, buttons: 0 },
            { type: "move", x: r.x + 260, y: r.y + 160, buttons: 0 },
        ])
        advanceFrames(2)
        expect(onScreen(), "the node followed a cursor with no button held").toEqual(at)
        expect([pageNode(host).x - x1, pageNode(host).y - y0]).toEqual([0, 0])
        expect(opened[0].clicks, "the unfinished press went on as a click").toEqual([])
        // The same when the OS took the capture first (the app lost focus mid-press).
        pointerSequence([{ type: "down", x: r.x + 130, y: r.y + 50 }])
        magerie.injectPointerCaptureLoss()
        pointerSequence([{ type: "move", x: r.x + 200, y: r.y + 120, buttons: 0 }])
        advanceFrames(2)
        expect(onScreen(), "the node followed the cursor after the capture went").toEqual(at)
        expect([pageNode(host).x - x1, pageNode(host).y - y0]).toEqual([0, 0])
        expect(opened[0].clicks).toEqual([])
        // And the next click is an ordinary one again: it goes on to the player once.
        magerie.injectClick(r.x + 100, r.y + 50)
        flushAll()
        expect(opened[0].clicks.length).toBe(1)
    })

    test("the player's control strip takes presses only while the node is the sole selection", () => {
        const opened = fakePlayerService()
        const other = createGraphNode({ type: "blur", id: "other", x: 700, y: 40 })
        const host = mountBoard(VIDEO, undefined, {}, undefined, [other])
        expect(opened[0].strip).toBe(0)
        host.current!.bridge!.setSelection(["page"])
        flushAll()
        advanceFrames(1)
        expect(opened[0].strip).toBe(48)
        host.current!.bridge!.setSelection(["page", "other"])
        flushAll()
        advanceFrames(1)
        expect(opened[0].strip).toBe(0)
        host.current!.bridge!.setSelection(["page"])
        flushAll()
        advanceFrames(1)
        expect(opened[0].strip).toBe(48)
        host.current!.bridge!.setSelection([])
        flushAll()
        advanceFrames(1)
        expect(opened[0].strip).toBe(0)
    })

    test("at the narrowest a video node goes, the pill's tabs still fit", () => {
        fakePlayerService()
        const host = mountBoard(VIDEO)
        click("node-page")
        // Far past the minimum: the width stops at it, the height follows.
        expect(magerie.injectDragOnElement("resize-handle-page", -400, -400)).toBe(true)
        advanceFrames(2)
        expect([pageNode(host).width, pageNode(host).height]).toEqual([VIDEO_MIN_WIDTH, videoNodeHeight(VIDEO_MIN_WIDTH)])
        expectElement("webpage-tab-refresh-page").toBeInsideOf("node-title-pill-page")
        expectElement("node-title-pill-page").toNotBeTruncated()
    })

    test("a resize keeps the video's aspect: the width leads and the height follows", () => {
        fakePlayerService()
        const host = mountBoard(VIDEO)
        click("node-page")
        // Mostly downward: a free resize would make it tall.
        expect(magerie.injectDragOnElement("resize-handle-page", 120, 300)).toBe(true)
        advanceFrames(2)
        const n = pageNode(host)
        expect(n.width).toBe(600)
        expect(n.height).toBe(videoNodeHeight(600))
        const hostRect = getRect(webVideoHostTestId("page"))
        expect([Math.round(hostRect.width), Math.round(hostRect.height)]).toEqual([600, videoNodeHeight(600)])
    })

    test("selected, the resize handle sits outside the player's host: a live player view never covers it", () => {
        fakePlayerService()
        mountBoard(VIDEO)
        click("node-page")
        expectElement("resize-handle-page").toBeVisible()
        const h = getRect("resize-handle-page")
        const b = getRect(webVideoHostTestId("page"))
        const overlaps = h.x < b.x + b.width && h.x + h.width > b.x && h.y < b.y + b.height && h.y + h.height > b.y
        expect(`${rectOf(h)} over ${rectOf(b)}: ${overlaps}`).toBe(`${rectOf(h)} over ${rectOf(b)}: false`)
    })

    test("removing the node closes its player; Refresh loads it again", () => {
        const opened = fakePlayerService()
        const host = mountBoard(VIDEO)
        click("node-page")
        click("webpage-tab-refresh-page")
        advanceFrames(2)
        expect(opened.map(o => [o.id, o.closed])).toEqual([[1, true], [2, false]])
        host.current!.bridge!.setSelection(["page"])
        host.current!.bridge!.deleteSelected()
        flushAll()
        advanceFrames(2)
        expect(host.current!.graph.nodes.length).toBe(0)
        expect(opened.map(o => [o.id, o.closed])).toEqual([[1, true], [2, true]])
    })

    test("the player's error shows on the card; a link it refuses opens in the browser", () => {
        const opened = fakePlayerService()
        const external: string[] = []
        stubNative(magerie.shell, "openUrl", (url: string) => { external.push(url) })
        mountBoard(VIDEO)
        opened[0].onEvent({ type: "openExternal", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
        expect(external).toEqual(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"])
        opened[0].onEvent({ type: "error", message: "Error 153: Video player configuration error" })
        advanceFrames(2)
        expect(getText("webvideo-status-page")).toBe("Error 153: Video player configuration error")
        opened[0].onEvent({ type: "ready" })
        advanceFrames(2)
        expect(elementExists("webvideo-status-page")).toBe(false)
    })

    test("a player that could not open leaves the card, which says to use the browser", () => {
        fakePlayerService({ refuse: true })
        mountBoard(VIDEO)
        expect(getText("webvideo-card-host-page")).toBe("YouTube")
        expect(getText("webvideo-status-page")).toBe("The player could not open here. Open the link in your browser.")
    })

    test("with no player in this build, the card shows the link and says so", () => {
        // maxLive() 0 is how a platform with no player answers.
        stubNative(magerie.webVideo, "maxLive", () => 0)
        mountBoard("https://vimeo.com/76979871")
        expect(getText("webvideo-card-host-page")).toBe("Vimeo")
        expect(getText("webvideo-card-url-page")).toBe("https://vimeo.com/76979871")
        expect(getText("webvideo-status-page")).toBe("Video can't play here. Open the link in your browser.")
        expectElement("webvideo-card-host-page").toBeVisible()
        expectElement("webvideo-card-host-page").toMeetWCAG("AA")
    })

    test("typing a video address into a page node: the address, the dropped page picture and the video's aspect are one undo step", () => {
        const opened = fakePlayerService()
        // A page node with its picture, as a render left it.
        const picture = { asset: "assets/abc", url: "https://example.com/", width: 480, height: 300, at: 1, title: "Example", timedOut: false, error: "" }
        const host = mountBoard("https://example.com/", 300, { render: picture })
        click("webpage-tab-address-page")
        advanceFrames(2)
        // Over the page's address, as a person selects it first.
        pressKey("a", "KeyA", primaryModifier())
        type("webpage-url-page", "youtu.be/dQw4w9WgXcQ")
        pressKey("Enter", "Enter")
        advanceFrames(2)
        let n = pageNode(host)
        expect((n.params as { url: string }).url).toBe("https://youtu.be/dQw4w9WgXcQ")
        expect((n.params as { render: unknown }).render).toBe(null)
        expect(n.height).toBe(videoNodeHeight(480))
        expect(opened.length).toBe(1)
        // One Cmd+Z puts the address, the picture and the size back.
        host.current!.undo()
        flushAll()
        advanceFrames(2)
        n = pageNode(host)
        expect([n.height, (n.params as { url: string }).url, (n.params as { render: { asset: string } | null }).render?.asset]).toEqual([300, "https://example.com/", "assets/abc"])
        expect(opened[0].closed).toBe(true)
        // And one redo brings all three again.
        host.current!.redo()
        flushAll()
        advanceFrames(2)
        n = pageNode(host)
        expect([n.height, (n.params as { url: string }).url, (n.params as { render: unknown }).render]).toEqual([videoNodeHeight(480), "https://youtu.be/dQw4w9WgXcQ", null])
    })
})

describe("webpage video mode: the card (docs/proposals/webpage-video.md section 5)", () => {
    afterEach(() => { clearSessionPosters() })

    test("online, the card shows the video's thumbnail, title and channel, fetched live", () => {
        fakePlayerService()
        let asked: string[] = []
        mountBoard(VIDEO, undefined, {}, () => { asked = stubHosts(YT_OEMBED, pngBytes()) })
        advanceFrames(2)
        expect(asked.length).toBe(2)
        expect(getText("webvideo-card-title-page")).toBe("Never Gonna Give You Up")
        expect(getText("webvideo-card-host-page")).toBe("Rick Astley · YouTube")
        expectElement("webvideo-thumb-page").toBeVisible()
        expectElement("webvideo-thumb-page").toBeInsideOf(webVideoHostTestId("page"))
        expectElement("webvideo-card-title-page").toMeetWCAG("AA")
        expectElement("webvideo-card-title-page").toBeInsideOf(webVideoHostTestId("page"))
        expect(auditLayout("node-page").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("offline, the card is the host's name and the link; nothing is remembered", () => {
        fakePlayerService()
        let asked: string[] = []
        mountBoard(VIDEO, undefined, {}, () => { asked = stubHosts() })
        expect(asked.length).toBe(1)
        expect(getText("webvideo-card-host-page")).toBe("YouTube")
        // The video's own page (oEmbed's canonical address), not the pasted one.
        expect(getText("webvideo-card-url-page")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        expect(elementExists("webvideo-thumb-page")).toBe(false)
    })

    test("deleting the node releases its thumbnail texture", () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        fakePlayerService()
        const released: string[] = []
        const release = gpu.releaseTexture.bind(gpu)
        stubNative(gpu, "releaseTexture", (id: string) => { released.push(id); release(id) })
        let loadedId = ""
        const load = gpu.loadImageFromBytes.bind(gpu)
        stubNative(gpu, "loadImageFromBytes", (bytes: ArrayBuffer) => { const r = load(bytes); if (r) loadedId = r.textureId; return r })
        const host = mountBoard(VIDEO, undefined, {}, () => { stubHosts(YT_OEMBED, pngBytes()) })
        advanceFrames(2)
        expectElement("webvideo-thumb-page").toBeVisible()
        expect(loadedId.length > 0).toBe(true)
        host.current!.bridge!.setSelection(["page"])
        host.current!.bridge!.deleteSelected()
        flushAll()
        advanceFrames(2)
        expect(released).toEqual([loadedId])
    })
})

// The real service (WKWebView on the Mac, WebView2 on Windows): the node's player sits on its host, and goes with
// the node. The page needs the network, so only the open and the rect are
// asserted, never "ready".
// The node keeps the poster it last fetched, on boards too: quietly, its
// thumbnail embedded, so an offline open shows it.
const VIDEO_KEY = "youtube-dQw4w9WgXcQ"
const nativeDocs = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.blobstore && !!magerie.fs
const keptOf = (host: { current: Host | null }) => (pageNode(host).params as { poster?: WebpagePoster }).poster

/** The board of mountBoard on a real document, so embeds land in it. */
function mountBoardOn(handle: DocumentHandle, url: string, params: Record<string, unknown>, hosts: () => void): { current: Host | null } {
    hosts()
    const node = createGraphNode({ type: "webpage", id: "page", x: 40, y: 40 })
    node.width = 480
    node.height = videoNodeHeight(480)
    node.params = { ...node.params, url, ...params }
    const host: { current: Host | null } = { current: null }
    mountTestHarness(<DocumentProvider handle={handle}><RoundTrip initial={{ nodes: [node], connections: [] }} host={host} /></DocumentProvider>)
    flushAll()
    advanceFrames(2)
    return host
}

describe("webpage video mode: the node keeps its poster", () => {
    afterEach(() => { clearSessionPosters(); setPosterSource(null) })

    test("a fetched poster is kept on the node quietly: Cmd+Z does not take it away", () => {
        fakePlayerService()
        const host = mountBoard(VIDEO, undefined, {}, () => { stubHosts(YT_OEMBED, pngBytes()) })
        advanceFrames(2)
        // Liveness: the fetch landed and the node kept it.
        expect(getText("webvideo-card-title-page")).toBe("Never Gonna Give You Up")
        expect({ key: keptOf(host)?.key, title: keptOf(host)?.title, author: keptOf(host)?.author })
            .toEqual({ key: VIDEO_KEY, title: "Never Gonna Give You Up", author: "Rick Astley" })
        host.current!.undo()
        flushAll()
        advanceFrames(2)
        expect(keptOf(host)?.title).toBe("Never Gonna Give You Up")
        expect((pageNode(host).params as { url: string }).url).toBe(VIDEO)
    })

    test("offline, the card shows the kept poster's words; another video's kept poster is not shown", () => {
        fakePlayerService()
        const kept: WebpagePoster = { key: VIDEO_KEY, title: "Kept Title", author: "Kept Channel", thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", width: 480, height: 360, thumbnail: "" }
        let asked: string[] = []
        const host = mountBoard(VIDEO, undefined, { poster: kept }, () => { asked = stubHosts() })
        expect(asked.length).toBe(1)
        expect(getText("webvideo-card-title-page")).toBe("Kept Title")
        expect(getText("webvideo-card-host-page")).toBe("Kept Channel · YouTube")
        expect(keptOf(host)).toEqual(kept)
        mountBoard(VIDEO, undefined, { poster: { ...kept, key: "youtube-otherVideo1" } })
        expect(elementExists("webvideo-card-title-page")).toBe(false)
        expect(getText("webvideo-card-url-page")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    })

    test("Refresh asks the host again and the node keeps the new poster; a Refresh offline keeps what shows", () => {
        fakePlayerService()
        const host = mountBoard(VIDEO, undefined, {}, () => { stubHosts(YT_OEMBED, pngBytes()) })
        advanceFrames(2)
        expect(keptOf(host)?.title).toBe("Never Gonna Give You Up")
        const renamed = JSON.stringify({ ...JSON.parse(YT_OEMBED), title: "Renamed Upload" })
        let asked = stubHosts(renamed, pngBytes())
        click("node-page")
        click("webpage-tab-refresh-page")
        flushAll()
        advanceFrames(2)
        expect(asked.length).toBe(2)
        expect(getText("webvideo-card-title-page")).toBe("Renamed Upload")
        expect(keptOf(host)?.title).toBe("Renamed Upload")
        asked = stubHosts()
        click("webpage-tab-refresh-page")
        flushAll()
        advanceFrames(2)
        expect(asked.length).toBe(1)
        expect(getText("webvideo-card-title-page")).toBe("Renamed Upload")
        expect(keptOf(host)?.title).toBe("Renamed Upload")
    })

    test("while a take replays, the card draws the take's poster and the node keeps nothing", () => {
        fakePlayerService()
        setPosterSource(key => key === VIDEO_KEY ? { poster: { title: "From The Take", author: "", thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", width: 480, height: 360 }, thumbnail: null } : null)
        let asked: string[] = []
        const host = mountBoard(VIDEO, undefined, {}, () => { asked = stubHosts(YT_OEMBED, pngBytes()) })
        advanceFrames(2)
        // Liveness: the take's poster shows; nothing was fetched.
        expect(getText("webvideo-card-title-page")).toBe("From The Take")
        expect(asked.length).toBe(0)
        expect(keptOf(host)).toBe(undefined)
    })
})

describeIf(nativeDocs, "webpage video mode: the kept poster through a save and an offline reopen", () => {
    const dirs: string[] = []
    afterEach(() => {
        clearSessionPosters()
        mountTestHarness(<View />)
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    test("the thumbnail is embedded, a save moves it into the file, and the board reopened offline shows it", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-poster-keep-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const path = magerie.fs.join(dir, "poster.mage")
        const created = createDocument(path, "Poster")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        let saved: Record<string, unknown> = {}
        try {
            fakePlayerService()
            const host = mountBoardOn(handle, VIDEO, {}, () => { stubHosts(YT_OEMBED, pngBytes()) })
            advanceFrames(2)
            const kept = keptOf(host)
            expect({ title: kept?.title, embedded: (kept?.thumbnail ?? "").startsWith("assets/") }).toEqual({ title: "Never Gonna Give You Up", embedded: true })
            const id = kept!.thumbnail.slice("assets/".length)
            expect(handle.hasAsset(id)).toBe(true)
            expect(handle.save(() => handle.updateGraph(graphToDocumentGraph(host.current!.graph))).ok).toBe(true)
            mountTestHarness(<View />)
        } finally {
            handle.close()
        }

        clearSessionPosters()
        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        const again = reopened.value
        try {
            const docNode = again.document.graph.nodes.find(n => n.id === "page")
            saved = (docNode?.params ?? {}) as Record<string, unknown>
            const kept = saved.poster as WebpagePoster | undefined
            expect({ title: kept?.title, readable: !!kept && again.readAsset(kept.thumbnail) !== null }).toEqual({ title: "Never Gonna Give You Up", readable: true })
            fakePlayerService()
            let asked: string[] = []
            const host = mountBoardOn(again, VIDEO, { poster: saved.poster }, () => { asked = stubHosts() })
            advanceFrames(2)
            // Liveness: it asked the host, and the host was not there.
            expect(asked.length).toBe(1)
            expect(getText("webvideo-card-title-page")).toBe("Never Gonna Give You Up")
            expectElement("webvideo-thumb-page").toBeVisible()
            expectElement("webvideo-thumb-page").toBeInsideOf(webVideoHostTestId("page"))
            expect(keptOf(host)).toEqual(kept)
        } finally {
            mountTestHarness(<View />)
            again.close()
        }
    })
})

describe("webpage video mode: the real player sits on the node's host", () => {

    test("one live player on webvideo-host-<id>, at its rect; deleting the node closes it", () => {
        expect(magerie.webVideo._liveForTests().length).toBe(0)
        const host = mountBoard(VIDEO)
        advanceFrames(2)
        const live = magerie.webVideo._liveForTests()
        expect(live.map(p => `${p.anchorTestId} ${rectOf(p)} ${p.shown}`))
            .toEqual([`${webVideoHostTestId("page")} ${rectOf(getRect(webVideoHostTestId("page")))} true`])
        host.current!.bridge!.setSelection(["page"])
        host.current!.bridge!.deleteSelected()
        flushAll()
        advanceFrames(2)
        expect(magerie.webVideo._liveForTests().length).toBe(0)
    })

    test("a click reaches the real player; a drag moves the node and reaches nothing; selected alone, its control strip is live", () => {
        const host = mountBoard(VIDEO)
        advanceFrames(2)
        expect(magerie.webVideo._liveForTests().map(p => `${p.shown} ${p.clicks} ${p.passthroughBottom}`)).toEqual(["true 0 0"])
        click(webVideoHostTestId("page"))
        flushAll()
        advanceFrames(1)
        expect(magerie.webVideo._liveForTests().map(p => `${p.clicks} ${p.passthroughBottom}`)).toEqual(["1 48"])
        const x0 = pageNode(host).x
        expect(magerie.injectDragOnElement(webVideoHostTestId("page"), 60, 0)).toBe(true)
        flushAll()
        advanceFrames(2)
        expect(pageNode(host).x - x0).toBe(60)
        expect(magerie.webVideo._liveForTests()[0].clicks).toBe(1)
        host.current!.bridge!.setSelection([])
        flushAll()
        advanceFrames(1)
        expect(magerie.webVideo._liveForTests()[0].passthroughBottom).toBe(0)
    })

    test("selected alone, the board takes the resize handle's press, not the player: a drag on it resizes the node", () => {
        const host = mountBoard(VIDEO)
        host.current!.bridge!.setSelection(["page"])
        flushAll()
        advanceFrames(2)
        // Live: the player's control strip takes presses itself, at the scrub bar.
        const p = magerie.webVideo._liveForTests()[0]
        expect(`${p.shown} ${p.passthroughBottom}`).toBe("true 48")
        expect(magerie.webVideo._takesPressAtForTests(p.x + p.width / 2, p.y + p.height - 10)).toBe(true)
        // The handle's centre: the window's own hit test gives it to the board.
        const h = getRect("resize-handle-page")
        expect(magerie.webVideo._takesPressAtForTests(h.x + h.width / 2, h.y + h.height / 2)).toBe(false)
        expect(magerie.injectDragOnElement("resize-handle-page", 120, 0)).toBe(true)
        flushAll()
        advanceFrames(2)
        expect(pageNode(host).width).toBe(600)
    })

    test("its own selection handle never hides it; a node over it does, unloading after 10 s, and it comes back when uncovered", () => {
        // Later in the document paints above: a Blur over the player's right
        // edge (40..520), clear of the card's centred text.
        const over = createGraphNode({ type: "blur", id: "over", x: 440, y: 160, width: 160 })
        const host = mountBoard(VIDEO, undefined, {}, undefined, [over])
        const row = () => {
            const p = magerie.webVideo._liveForTests().find(l => l.anchorTestId === webVideoHostTestId("page"))!
            return `shown ${p.shown} loaded ${p.loaded}`
        }
        // Covered, even in part: hidden at once, and the card is what shows.
        expect(row().startsWith("shown false")).toBe(true)
        expectElement("webvideo-card-host-page").toBeVisible()
        magerie.advanceTime(10500)
        flushAll()
        advanceFrames(1)
        expect(row()).toBe("shown false loaded false")
        // Uncovered: it reloads and shows.
        host.current!.bridge!.setSelection(["over"])
        host.current!.bridge!.deleteSelected()
        flushAll()
        advanceFrames(2)
        expect(row()).toBe("shown true loaded true")
        // Selected, the node's own handle (outside its corner) leaves it shown.
        host.current!.bridge!.setSelection(["page"])
        flushAll()
        advanceFrames(2)
        expectElement("resize-handle-page").toBeVisible()
        expect(row()).toBe("shown true loaded true")
    })
})
