// The Webpage node (#1089): a read-only render of a URL at the node's size.
// Pages here are local markup (magerie.webpage's `html`, test mode only), so
// nothing reaches the network; their background colour says which layout
// the width chose. docs/proposals/webpage-node.md is the design.

import React from "react"
import { describe, test, expect, settle, wallSleep, mountTestHarness, advanceFrames, flushAll, click, type, pressKey, stubNative, expectElement, elementExists, getText, getRect, readTexture, primaryModifier, scroll } from "./framework"
import { createGPUContext } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createMockContext } from "./test-helpers"
import { webpageNode } from "../src/nodes/io/webpage"
import { createGraphNode, refreshAllWebpages } from "../src/node-graph"
import { _setWebpageTestHtmlForTests } from "../src/node-graph/testing"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { WebpageRender } from "../src/node-types"
import type { WebpageRenderResult } from "../src/magerie-webpage"
/** Blue at 900 CSS px and wider, green from 501, red at 500 and narrower. */
const RESPONSIVE_PAGE = "<!doctype html><style>html,body{margin:0;height:100%;background:#0000ff}"
    + "@media (max-width:900px){html,body{background:#00ff00}}"
    + "@media (max-width:500px){html,body{background:#ff0000}}</style><title>Layouts</title><body></body>"

function renderPage(width: number, height: number, outPath: string): Promise<Parameters<Parameters<NonNullable<typeof magerie.webpage>["render"]>[1]>[0]> {
    return new Promise(resolve => {
        magerie.webpage.render({ url: "https://layouts.test/", width, height, scale: 1, outPath, html: RESPONSIVE_PAGE }, resolve)
    })
}

/** The colour at the middle of a texture, as "r,g,b". */
function middleOfTexture(textureId: string): string {
    const pixels = readTexture(textureId)
    const p = pixels.at(pixels.width >> 1, pixels.height >> 1)
    return `${p.r},${p.g},${p.b}`
}

/** The colour at the middle of a PNG, as "r,g,b". */
function middlePixel(path: string): string {
    const loaded = magerie.gpu!.loadImageFromFile(path)
    if (!loaded) throw new Error(`could not load ${path}`)
    try { return middleOfTexture(loaded.textureId) } finally { magerie.gpu!.releaseTexture(loaded.textureId) }
}

/** What the Webpage node outputs for a render record: its picture's size and
 *  middle colour. The executor the pipeline runs, on the record the body wrote
 *  (this harness has no pipeline, so the board's preview stays empty). */
async function nodeOutput(render: WebpageRender): Promise<string> {
    const outs = await webpageNode.execute({ url: render.url, render }, createMockContext({ gpu: createGPUContext()! }))
    const out = outs[0]?.output
    if (out?.type !== "image" || !("textureId" in out.handle)) throw new Error("the node gave no GPU picture")
    try {
        return `${out.handle.width}x${out.handle.height} ${middleOfTexture(out.handle.textureId)}`
    } finally {
        magerie.gpu!.releaseTexture(out.handle.textureId)
    }
}

describe("webpage: a YouTube or Vimeo link outputs nothing (docs/proposals/webpage-video.md)", () => {
    const pageRecord = (url: string): WebpageRender => ({ url, asset: "", width: 640, height: 480, at: 1, title: "", timedOut: false, error: "" })
    test("a page link outputs its picture; a video link outputs nothing, even with a page picture left in the record", async () => {
        const page = await webpageNode.execute({ url: "https://example.com/", render: pageRecord("https://example.com/") }, createMockContext())
        expect(page.map(o => o.portId)).toEqual(["out-image"])
        for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?t=30", "https://vimeo.com/76979871"]) {
            const video = await webpageNode.execute({ url, render: pageRecord("https://example.com/") }, createMockContext())
            expect(`${url}: ${video.length}`).toBe(`${url}: 0`)
        }
    })
})

describe("webpage: which addresses may render (#1089)", () => {
    const rows: Array<[string, string]> = [
        ["https://example.com/page?q=1", ""],
        ["http://example.com", ""],
        ["https://93.184.216.34/", ""],
        ["file:///etc/passwd", "Only http and https pages render"],
        ["javascript:alert(1)", "Not a web address"],
        ["https://localhost:3000/", "Blocked: a local or private address"],
        ["https://app.localhost/", "Blocked: a local or private address"],
        ["https://printer.local/", "Blocked: a local or private address"],
        ["http://127.0.0.1/", "Blocked: a local or private address"],
        ["http://10.0.0.8/", "Blocked: a local or private address"],
        ["http://172.20.1.1/", "Blocked: a local or private address"],
        ["http://192.168.1.1/admin", "Blocked: a local or private address"],
        ["http://169.254.169.254/latest/meta-data", "Blocked: a local or private address"],
        ["http://[::1]:8080/", "Blocked: a local or private address"],
        ["http://[fd00::1]/", "Blocked: a local or private address"],
        ["http://router/", "Blocked: a local or private address"],
        ["http://2130706433/", "Blocked: a local or private address"],
        ["http://0x7f.0.0.1/", "Blocked: a local or private address"],
        ["http://0177.0.0.1/", "Blocked: a local or private address"],
        ["https://user:pw@example.com/", "Addresses with a login in them do not render"],
    ]
    for (const [url, why] of rows) {
        test(`${url} -> ${why || "renders"}`, () => {
            expect(magerie.webpage._isRenderableUrlForTests?.(url)).toBe(why)
        })
    }
})

describe("webpage: the page lays out at the node's width (#1089)", () => {
    test("three widths, three layouts, each image at the asked size", async () => {
        const cases: Array<[number, string]> = [[1280, "0,0,255"], [768, "0,255,0"], [390, "255,0,0"]]
        for (const [width, colour] of cases) {
            const out = magerie.fs.join(magerie.fs.tempDir, `webpage-test-${width}.png`)
            const result = await renderPage(width, 300, out)
            expect(`${width}: ok=${result.ok} ${result.error ?? ""}`).toBe(`${width}: ok=true `)
            expect([result.pixelWidth, result.pixelHeight]).toEqual([width, 300])
            expect(result.title).toBe("Layouts")
            expect(`${width}: ${middlePixel(out)}`).toBe(`${width}: ${colour}`)
            magerie.fs.delete(out)
        }
    })

    test("a page taller than the node lays out at the node's width, no scrollbar in the picture", async () => {
        const out = magerie.fs.join(magerie.fs.tempDir, "webpage-test-tall.png")
        const tall = "<!doctype html><style>html,body{margin:0;background:#0000ff}</style><body><div style=\"height:3000px\"></div>"
            + "<script>document.title = String(document.documentElement.clientWidth)</script></body>"
        const result = await new Promise<{ ok: boolean; title?: string; error?: string }>(resolve => {
            magerie.webpage.render({ url: "https://tall.test/", width: 400, height: 300, scale: 1, outPath: out, html: tall }, resolve)
        })
        expect([result.ok, result.title, result.error ?? ""]).toEqual([true, "400", ""])
        const loaded = magerie.gpu!.loadImageFromFile(out)
        if (!loaded) throw new Error(`could not load ${out}`)
        try {
            const p = readTexture(loaded.textureId).at(397, 150)
            expect(`${p.r},${p.g},${p.b}`).toBe("0,0,255")
        } finally {
            magerie.gpu!.releaseTexture(loaded.textureId)
            magerie.fs.delete(out)
        }
    })

    test("a blocked address answers with its reason and writes nothing", async () => {
        const out = magerie.fs.join(magerie.fs.tempDir, "webpage-test-blocked.png")
        const result = await new Promise<{ ok: boolean; error?: string }>(resolve => {
            magerie.webpage.render({ url: "http://192.168.1.1/", width: 400, height: 300, outPath: out }, resolve)
        })
        expect([result.ok, result.error]).toEqual([false, "Blocked: a local or private address"])
        expect(magerie.fs.exists(out)).toBe(false)
    })

    test("a cancelled render answers Cancelled, once", async () => {
        const answers: string[] = []
        const out = magerie.fs.join(magerie.fs.tempDir, "webpage-test-cancel.png")
        const first = new Promise<void>(resolve => {
            const id = magerie.webpage.render({ url: "https://layouts.test/", width: 400, height: 300, outPath: out, html: RESPONSIVE_PAGE }, r => {
                answers.push(r.ok ? "ok" : (r.error ?? "?"))
                resolve()
            })
            magerie.webpage.cancel(id)
        })
        await first
        // Room for a second answer that must not come.
        await wallSleep(300)
        expect(answers).toEqual(["Cancelled"])
    })
})

describe("webpage node: the address is in the title pill", () => {
    test("a Webpage node made from the Add menu opens its address panel, the field taking the keys", () => {
        let adds = 0
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [], connections: [] }}
                onAction={(a: NodeGraphAction) => { if (a.type === "addNode") adds++ }}
            />,
        )
        advanceFrames(2)
        magerie.setFocusByTestId("node-graph")
        pressKey("p", "KeyP", primaryModifier())
        expect(elementExists("omni-menu")).toBe(true)
        type("omni-search", "Webpage")
        pressKey("Enter", "Enter")
        flushAll()
        advanceFrames(2)
        expect(adds).toBe(1)
        const panel = magerie.getRegisteredTestIds().filter(t => t.startsWith("webpage-address-panel-") && !t.endsWith("-backdrop"))
        expect(panel.length).toBe(1)
        const id = panel[0].slice("webpage-address-panel-".length)
        expectElement(`webpage-url-${id}`).toBeVisible()
        expect(magerie.getFocusedTestId()).toBe(`webpage-url-${id}`)
    })
})

describe("webpage node: no WebView2 Runtime links Microsoft's download page (#1089)", () => {
    test("the render says what is missing and a button opens the download page", () => {
        const opened: string[] = []
        stubNative(magerie.webpage, "render", (_req: unknown, done: (r: WebpageRenderResult) => void) => {
            done({ ok: false, error: "Needs the Microsoft Edge WebView2 Runtime", pixelWidth: 0, pixelHeight: 0, cssHeight: 0, capped: false, finalUrl: "", title: "", timedOut: false })
            return 1
        })
        stubNative(magerie.shell, "openUrl", (url: string) => { opened.push(url) })
        const node = createGraphNode({ type: "webpage", id: "rt", x: 40, y: 40 })
        node.width = 640
        node.height = 300
        node.params = { ...node.params, url: "https://example.com/" }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
        advanceFrames(2)
        // Liveness: no render yet, so no button.
        expect(elementExists("webpage-get-runtime-rt")).toBe(false)
        click("webpage-tab-refresh-rt")
        flushAll()
        advanceFrames(2)
        expect(getText("webpage-status-rt")).toBe("Needs the Microsoft Edge WebView2 Runtime")
        expectElement("webpage-get-runtime-rt").toBeVisible()
        expectElement("webpage-get-runtime-rt").toBeInsideOf("node-rt")
        click("webpage-get-runtime-rt")
        expect(opened).toEqual(["https://developer.microsoft.com/microsoft-edge/webview2/"])
    })
})

describe("webpage node on the board (#1089)", () => {
    const renders: WebpageRender[] = []
    const urls: unknown[] = []

    function mountBoard(params: Record<string, unknown> = {}): string {
        renders.length = 0
        urls.length = 0
        const node = createGraphNode({ type: "webpage", id: "page", x: 40, y: 40 })
        node.width = 640
        node.height = 300
        node.params = { ...node.params, ...params }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [node], connections: [] }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type !== "paramChange") return
                    if (a.paramKey === "render") renders.push(a.value as WebpageRender)
                    if (a.paramKey === "url") urls.push(a.value)
                }}
            />,
        )
        advanceFrames(2)
        return node.id
    }

    test("an address typed in renders the page at the node's size; a narrower node gets the narrow layout", async () => {
        _setWebpageTestHtmlForTests(RESPONSIVE_PAGE)
        try {
            const id = mountBoard()
            expect(getText(`webpage-empty-${id}`)).toBe("A web page, drawn at this node's size")
            // The empty node's button opens the address panel under the pill.
            click(`webpage-add-address-${id}`)
            advanceFrames(2)
            expectElement(`webpage-address-panel-${id}`).toBeVisible()
            type(`webpage-url-${id}`, "layouts.test")
            pressKey("Enter", "Enter")
            // The address is the person's edit; the render lands quietly.
            expect(urls).toEqual(["https://layouts.test"])
            // WebKit answers on wall time; the clock pump never waits for it.
            await settle("the first render", () => renders.length > 0, { pump: "wall", budgetMs: 15000 })
            const first = renders[0]
            expect([first.url, first.width, first.height, first.title, first.error]).toEqual(["https://layouts.test", 640, 300, "Layouts", ""])
            expect(renders[0].asset.length > 0).toBe(true)
            advanceFrames(2)
            expectElement(`webpage-render-${id}`).toBeVisible()
            // 640 CSS px is the middle layout, at twice the pixels.
            expect(await nodeOutput(first)).toBe("1280x600 0,255,0")

            // Narrower: 640 -> 380 wide. One render after the resize is let go.
            click(`node-${id}`)
            expect(magerie.injectDragOnElement(`resize-handle-${id}`, -260, 0)).toBe(true)
            advanceFrames(2)
            await settle("the render after the resize", () => renders.length > 1, { pump: "wall", budgetMs: 15000 })
            expect(renders.length).toBe(2)
            expect([renders[1].width, renders[1].height]).toEqual([380, 300])
            expect(await nodeOutput(renders[1])).toBe("760x600 255,0,0")
        } finally {
            _setWebpageTestHtmlForTests(null)
        }
    })

    test("a board opened with an address fetches nothing until Refresh", async () => {
        let calls = 0
        stubNative(magerie.webpage, "render", (_req: unknown, done: (r: WebpageRenderResult) => void) => {
            calls++
            done({ ok: false, error: "Cancelled", pixelWidth: 0, pixelHeight: 0, cssHeight: 0, capped: false, finalUrl: "", title: "", timedOut: false })
            return calls
        })
        const id = mountBoard({ url: "https://example.com/" })
        advanceFrames(10)
        // Liveness: the body is up and says how to draw the page.
        expect(getText(`webpage-empty-${id}`)).toBe("Press Refresh to draw this page")
        expect(calls).toBe(0)
        click(`webpage-tab-refresh-${id}`)
        expect(calls).toBe(1)
    })
})

/** A page 3000 CSS px tall: red at the top, blue in the middle, green at the bottom. */
const TALL_PAGE = "<!doctype html><style>html,body{margin:0}div{height:1000px}</style><title>Tall</title>"
    + "<body><div style='background:#ff0000'></div><div style='background:#0000ff'></div><div style='background:#00ff00'></div></body>"

describe("webpage: full page (#1089 P2)", () => {
    test("the height grows to the page's; past the cap it stops there and says so", async () => {
        const out = magerie.fs.join(magerie.fs.tempDir, "webpage-test-full.png")
        const whole = await new Promise<Parameters<Parameters<typeof magerie.webpage.render>[1]>[0]>(resolve => {
            magerie.webpage.render({ url: "https://tall.test/", width: 400, height: 300, scale: 1, fullPage: true, outPath: out, html: TALL_PAGE }, resolve)
        })
        expect([whole.ok, whole.cssHeight, whole.capped, whole.pixelWidth, whole.pixelHeight]).toEqual([true, 3000, false, 400, 3000])
        // The bottom third is the page's last block: the snapshot covers it all.
        const loaded = magerie.gpu!.loadImageFromFile(out)!
        try {
            const p = readTexture(loaded.textureId).at(200, 2900)
            expect(`${p.r},${p.g},${p.b}`).toBe("0,255,0")
        } finally {
            magerie.gpu!.releaseTexture(loaded.textureId)
        }

        // At 4x a texture holds 4096 CSS px; a 6000 px page stops there.
        const taller = TALL_PAGE.replace(/height:1000px/, "height:2000px")
        const capped = await new Promise<Parameters<Parameters<typeof magerie.webpage.render>[1]>[0]>(resolve => {
            expect(magerie.webpage.render({ url: "https://tall.test/", width: 100, height: 300, scale: 4, fullPage: true, outPath: out, html: taller }, resolve)).toBeGreaterThan(0)
        })
        expect([capped.ok, capped.cssHeight, capped.capped, capped.pixelHeight]).toEqual([true, 4096, true, 16384])
        magerie.fs.delete(out)
    })
})

describe("webpage node: full page, Refresh Web Pages, Cmd+R (#1089 P2)", () => {
    const renders: WebpageRender[] = []
    let calls = 0

    function mountPages(nodes: Array<{ id: string; params: Record<string, unknown> }>): void {
        renders.length = 0
        const graphNodes = nodes.map((n, i) => {
            const node = createGraphNode({ type: "webpage", id: n.id, x: 40 + i * 700, y: 40 })
            node.width = 400
            node.height = 300
            node.params = { ...node.params, ...n.params }
            return node
        })
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: graphNodes, connections: [] }}
                onAction={(a: NodeGraphAction) => { if (a.type === "paramChange" && a.paramKey === "render") renders.push(a.value as WebpageRender) }}
            />,
        )
        advanceFrames(2)
    }

    function countRenders(): void {
        calls = 0
        stubNative(magerie.webpage, "render", () => ++calls)
    }

    test("Refresh Web Pages asks every Webpage node with an address, and only those", () => {
        countRenders()
        mountPages([
            { id: "a", params: { url: "https://a.test/" } },
            { id: "b", params: { url: "https://b.test/" } },
            { id: "empty", params: {} },
        ])
        // Liveness: all three bodies are up.
        expect(getText("webpage-empty-empty")).toBe("A web page, drawn at this node's size")
        expect(calls).toBe(0)
        expect(refreshAllWebpages()).toBe(2)
        expect(calls).toBe(2)
    })

    test("Cmd+R on a selected Webpage node draws it again; unselected, it does nothing", () => {
        countRenders()
        mountPages([{ id: "a", params: { url: "https://a.test/" } }])
        pressKey("r", "KeyR", primaryModifier())
        expect(calls).toBe(0)
        click("node-a")
        pressKey("r", "KeyR", primaryModifier(), { expectTaken: true })
        expect(calls).toBe(1)
    })

    test("the Full page toggle is one edit, and draws the whole page", () => {
        const asked: Array<boolean | undefined> = []
        stubNative(magerie.webpage, "render", (req: { fullPage?: boolean }) => { asked.push(req.fullPage); return asked.length })
        const edits: unknown[] = []
        renders.length = 0
        const node = createGraphNode({ type: "webpage", id: "t", x: 40, y: 40 })
        node.width = 400
        node.height = 300
        node.params = { ...node.params, url: "https://t.test/" }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [node], connections: [] }}
                onAction={(a: NodeGraphAction) => { if (a.type === "paramChange" && a.paramKey === "fullPage") edits.push(a.value) }}
            />,
        )
        advanceFrames(2)
        // A page's Full page toggle is in its address panel.
        click("webpage-tab-address-t")
        advanceFrames(2)
        click("webpage-fullpage-t")
        advanceFrames(1)
        expect(edits).toEqual([true])
        expect(asked).toEqual([true])
        click("webpage-fullpage-t")
        advanceFrames(1)
        expect(edits).toEqual([true, false])
        expect(asked).toEqual([true, false])
    })

    test("a full page shows from the top, with no fade over it; a taller node draws nothing new, a wider one does", async () => {
        _setWebpageTestHtmlForTests(TALL_PAGE)
        try {
            mountPages([{ id: "full", params: { url: "https://tall.test/", fullPage: true } }])
            click("webpage-tab-refresh-full")
            await settle("the full-page render", () => renders.length > 0, { pump: "wall", budgetMs: 15000 })
            expect([renders[0].fullPage, renders[0].width, renders[0].height, renders[0].capped]).toEqual([true, 400, 3000, false])
            advanceFrames(2)
            // 3000 CSS px at the node's 400 is far taller than its 300: cropped,
            // and nothing drawn over its bottom edge.
            expect(`${Math.round(getRect("webpage-render-full").height)} in ${Math.round(getRect("node-full").height)}`).toBe("3000 in 300")
            expect(elementExists("webpage-more-full")).toBe(false)

            click("node-full")
            expect(magerie.injectDragOnElement("resize-handle-full", 0, 200)).toBe(true)
            advanceFrames(2)
            // Liveness: the node did grow, 300 to 500.
            expect(Math.round(getRect("node-full").height)).toBe(500)
            await wallSleep(800)
            expect(renders.length).toBe(1)

            expect(magerie.injectDragOnElement("resize-handle-full", 100, 0)).toBe(true)
            advanceFrames(2)
            await settle("the render after a wider node", () => renders.length > 1, { pump: "wall", budgetMs: 15000 })
            expect([renders[1].width, renders[1].fullPage]).toEqual([500, true])
        } finally {
            _setWebpageTestHtmlForTests(null)
        }
    })

    // Selected, the wheel moves through the page: a drawing of
    // the full page, cropped to the node. Unselected, it pans the board. The
    // picture is the node's pipeline output, which this harness does not
    // run: these pin where the drawing sits in its clipping node.
    const offset = (id: string) => Math.round(getRect(`webpage-render-${id}`).y - getRect(`node-${id}`).y)

    test("selected, the wheel scrolls the page and not the board; unselected, the board takes it", async () => {
        _setWebpageTestHtmlForTests(TALL_PAGE)
        try {
            mountPages([{ id: "full", params: { url: "https://tall.test/", fullPage: true } }])
            click("webpage-tab-refresh-full")
            await settle("the full-page render", () => renders.length > 0, { pump: "wall", budgetMs: 15000 })
            advanceFrames(2)
            expect(offset("full")).toBe(0)

            // Unselected: the page stays at its top and the board takes the
            // wheel. On the Mac the board consumes it and pans. On Windows the
            // board has no onScroll: the wheel comes back unconsumed and the
            // platform layer (WindowsPointer) zooms toward the cursor, a step
            // the injector does not run, so there the pin is "not consumed".
            const at = (r: { x: number; y: number; width: number }) => `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}`
            const before = at(getRect("node-full"))
            const unselectedTaken = scroll("node-full", 0, 120)
            advanceFrames(2)
            expect(`${unselectedTaken} ${at(getRect("node-full")) !== before}`).toBe(isWindowsPlatform() ? "false false" : "true true")
            expect(offset("full")).toBe(0)

            // Selected: the page scrolls; the board holds still. The app's
            // sign: every scroll subtracts the delta (ScrollView), so a negative
            // one moves down the page.
            click("node-full")
            const y1 = getRect("node-full").y
            // Consumed, so Windows does not zoom the board under the page either.
            expect(scroll("node-full", 0, -1200)).toBe(true)
            advanceFrames(2)
            expect(`${Math.round(getRect("node-full").y - y1)} ${offset("full")}`).toBe("0 -1200")
            // It stops at the bottom (3000 at the node's 400 wide, the node 300 tall).
            scroll("node-full", 0, -99999)
            advanceFrames(2)
            expect(offset("full")).toBe(-2700)
            scroll("node-full", 0, 99999)
            advanceFrames(2)
            expect(offset("full")).toBe(0)
        } finally {
            _setWebpageTestHtmlForTests(null)
        }
    })

    test("selected, the first scroll of a page drawn at the node's height draws the full page, with no undo step", () => {
        const asked: Array<boolean | undefined> = []
        stubNative(magerie.webpage, "render", (req: { fullPage?: boolean }) => { asked.push(req.fullPage); return asked.length })
        const edits: Array<[string, unknown, boolean | undefined]> = []
        const node = createGraphNode({ type: "webpage", id: "s", x: 40, y: 40 })
        node.width = 400
        node.height = 300
        node.params = { ...node.params, url: "https://s.test/", render: { asset: "missing-s.png", url: "https://s.test/", width: 400, height: 300, at: 1, title: "S", timedOut: false, error: "" } }
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [node], connections: [] }}
                onAction={(a: NodeGraphAction) => { if (a.type === "paramChange") edits.push([a.paramKey, a.value, a.transient]) }}
            />,
        )
        advanceFrames(2)
        // Unselected: nothing is drawn.
        scroll("node-s", 0, 100)
        expect(asked).toEqual([])
        click("node-s")
        expect(scroll("node-s", 0, 100)).toBe(true)
        advanceFrames(1)
        expect(asked).toEqual([true])
        expect(edits.filter(e => e[0] === "fullPage")).toEqual([["fullPage", true, true]])
        // A second scroll while it draws asks nothing more.
        scroll("node-s", 0, 100)
        expect(asked).toEqual([true])
    })
})
