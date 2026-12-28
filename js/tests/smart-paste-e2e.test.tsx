// Smart paste on the board (#1090): Cmd+V reads one clipboard snapshot, the
// classifier ranks what it could become, and the board acts on the first
// intent it has a handler for: a node package, files (what dropping them
// makes), a table (a Spreadsheet node, #1088; its sources are
// spreadsheet-board-paste.test.tsx), the clipboard image, a page address (a
// Webpage node, #1089), an image address (fetched into an Image node), SVG
// markup (a Frame), one colour (a Color node) and any other text (a
// Text node). docs/proposals/smart-paste.md is the rule list.
// The test clipboard is process-local (#590), so another app's copy is
// _setClipboardForTests.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, flushAll, stubNative, primaryModifier, expectElement, getText, hover, auditLayout, rightClickAt, getRect } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import type { ContextMenuItem } from "../src/node-graph/types"
import { _lastPasteDecisionForTests, VIDEO_DEFAULT_WIDTH, videoNodeHeight } from "../src/node-graph/testing"
import { releaseAllSheets } from "../src/spreadsheet"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { fileStem } from "../src/node-graph"
import type { NodeGraphAction, GraphNode } from "../src/node-graph/types"

/** A 1x1 red PNG, written to the temp folder: a pasted image file must exist. */
const RED_PIXEL_PNG = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
function writeRedPixelPng(name: string): string {
    const bytes = new Uint8Array(RED_PIXEL_PNG.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(RED_PIXEL_PNG.slice(i * 2, i * 2 + 2), 16)
    const path = magerie.fs.join(magerie.fs.tempDir, name)
    const wrote = magerie.fs.writeFileBuffer(path, bytes.buffer)
    if (!wrote.ok) throw new Error(`could not write ${path}: ${wrote.error.message}`)
    return path
}

function pressPaste(): void {
    magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
    magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
    advanceFrames(2)
}

/** Cmd/Ctrl+Shift+V: Paste as Text. */
function pressPasteAsText(): void {
    const mods = primaryModifier() | magerie.Modifier.Shift
    magerie.injectKeyboardEvent("down", "V", "KeyV", mods)
    magerie.injectKeyboardEvent("up", "V", "KeyV", mods)
    advanceFrames(2)
}

/** A small Lottie: one red ball (as lottie-drop-e2e.test.tsx builds it). */
const BALL_LOTTIE = JSON.stringify({
    v: "5.7.4", fr: 30, ip: 0, op: 30, w: 100, h: 100, nm: "ball",
    layers: [{
        ty: 4, ind: 1, nm: "Ball", ip: 0, op: 30,
        ks: { a: { a: 0, k: [0, 0] }, p: { a: 1, k: [{ t: 0, s: [20, 50] }, { t: 30, s: [80, 50] }] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
        shapes: [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }, { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } }],
    }],
})

describe("clipboard flavours: the native read smart paste classifies (#1090)", () => {
    test("another app's copy reads back as text, HTML, TSV, URLs, file paths and types", () => {
        expect(magerie.clipboardIsProcessLocal?.() ?? false).toBe(true)
        const before = magerie.getClipboardChangeCount()
        expect(magerie._setClipboardForTests?.({
            text: "a\tb", html: "<table><tr><td>a</td><td>b</td></tr></table>", tsv: "a\tb\n",
            urls: ["https://magerie.com/"], filePaths: ["/tmp/one.csv"], types: ["public.html", "public.utf8-tab-separated-values-text"],
        })).toBe(true)
        expect(magerie.getClipboardChangeCount()).toBe(before + 1)
        expect(magerie.getClipboardText()).toBe("a\tb")
        expect(magerie.getClipboardFilePaths()).toEqual(["/tmp/one.csv"])
        expect(magerie.getClipboardFlavors()).toEqual({
            types: ["public.html", "public.utf8-tab-separated-values-text"],
            html: "<table><tr><td>a</td><td>b</td></tr></table>", tsv: "a\tb\n",
            urls: ["https://magerie.com/"], truncated: false,
        })
    })

    test("a later text copy replaces the whole clipboard, flavours and files included", () => {
        magerie._setClipboardForTests?.({ html: "<p>x</p>", tsv: "x\ty", urls: ["https://a.com"], filePaths: ["/tmp/a.png"] })
        magerie.copyToClipboard("plain")
        expect(magerie.getClipboardText()).toBe("plain")
        expect(magerie.getClipboardFilePaths()).toEqual([])
        expect(magerie.getClipboardFlavors()).toEqual({ types: [], html: "", tsv: "", urls: [], truncated: false })
    })
})

describe("smart paste on the board, P0: today's paste, classified (#1090)", () => {
    const added: GraphNode[] = []
    const actions: Extract<NodeGraphAction, { type: "addNodes" }>[] = []

    beforeEach(() => {
        added.length = 0
        actions.length = 0
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [], connections: [] }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type === "addNode") added.push(a.node)
                    if (a.type === "addNodes") { added.push(...a.nodes); actions.push(a) }
                }}
            />,
        )
        advanceFrames(2)
    })

    // What a test put on the process clipboard must not reach the next file's
    // tests: one that stubs the image leaves these file paths in front of it.
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    /** The decision this paste made: liveness for every "made nothing". */
    function decided(): { intents: string[]; chosen: string | null } {
        const d = _lastPasteDecisionForTests()
        if (!d) throw new Error("the paste never reached the classifier")
        return { intents: d.intents.map(i => i.kind), chosen: d.chosen?.kind ?? null }
    }

    test("a page URL becomes a Webpage node that draws as it lands (#1089)", () => {
        // The render itself is webpage-node.test.tsx's; here only that one is asked for.
        const asked: unknown[] = []
        stubNative(magerie.webpage, "render", (request) => { asked.push((request as { url?: string }).url); return 0 })
        magerie._setClipboardForTests?.({ text: "https://magerie.com/handbook" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["webpage", "text"], chosen: "webpage" })
        expect(added.map(n => [n.type, (n.params as { url?: string }).url]))
            .toEqual([["webpage", "https://magerie.com/handbook"]])
        // The paste is the person's ask, held in the session, not in params (#1384).
        expect("pendingRender" in (added[0].params as object)).toBe(false)
        advanceFrames(2)
        expect(asked).toEqual(["https://magerie.com/handbook"])
    })

    test("a YouTube link becomes a 16:9 Webpage node in video mode that renders no page (docs/proposals/webpage-video.md)", () => {
        let renders = 0
        stubNative(magerie.webpage, "render", () => { renders++; return 0 })
        // The node's card asks oEmbed: offline here, so no test reaches the network.
        stubNative(magerie.http, "request", (_opts, cb) => { cb({ ok: false, status: 0, error: "offline" }) })
        magerie._setClipboardForTests?.({ text: "https://youtu.be/dQw4w9WgXcQ" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["videoLink", "webpage", "text"], chosen: "videoLink" })
        // Only the link is kept: no page picture.
        expect(added.map(n => [n.type, (n.params as { url?: string }).url, n.width, n.height]))
            .toEqual([["webpage", "https://youtu.be/dQw4w9WgXcQ", VIDEO_DEFAULT_WIDTH, videoNodeHeight(VIDEO_DEFAULT_WIDTH)]])
        advanceFrames(2)
        expect(renders).toBe(0)
    })

    test("a paste never covers an earlier node: the first lands centred, the next ones at the nearest free spot on the view (#1138)", () => {
        // The Intro pastes a page, then a YouTube link, then a colour: each
        // landed on the one before it.
        stubNative(magerie.webpage, "render", () => 0)
        stubNative(magerie.http, "request", (_opts, cb) => { cb({ ok: false, status: 0, error: "offline" }) })
        for (const text of ["https://magerie.com/handbook", "https://youtu.be/dQw4w9WgXcQ", "#ff8800"]) {
            magerie._setClipboardForTests?.({ text })
            pressPaste()
            magerie.flushLayout()
        }
        expect(added.map(n => n.type)).toEqual(["webpage", "webpage", "color"])
        const rects = added.map(n => getRect(`node-${n.id}`))
        expect(rects.every(r => r.width > 0 && r.height > 0)).toBe(true)
        const overlaps = (a: typeof rects[0], b: typeof rects[0]) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
        expect([overlaps(rects[0], rects[1]), overlaps(rects[0], rects[2]), overlaps(rects[1], rects[2])]).toEqual([false, false, false])
        // The first keeps the centre rule. Each centre stays on the view; the
        // Color node, small, shows whole (the video, beside a page wider than
        // half the view, cannot).
        const view = getRect("node-graph")
        const centre = (r: typeof rects[0]) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
        expect(Math.abs(centre(rects[0]).x - (view.x + view.width / 2))).toBeLessThan(2)
        expect(Math.abs(centre(rects[0]).y - (view.y + view.height / 2))).toBeLessThan(2)
        expect(rects.map(r => {
            const c = centre(r)
            return c.x >= view.x && c.x <= view.x + view.width && c.y >= view.y && c.y <= view.y + view.height
        })).toEqual([true, true, true])
        expectElement(`node-${added[2].id}`).toBeInsideOf("node-graph")
    })

    // A video's address downloads into a Video node: video-embed.test.tsx.
    test("an audio file's address becomes a Webpage node: Magerie plays only local audio", () => {
        stubNative(magerie.webpage, "render", () => 0)
        magerie._setClipboardForTests?.({ text: "https://cdn.example.com/clips/intro.mp3" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["mediaUrl", "webpage", "text"], chosen: "mediaUrl" })
        expect(added.map(n => [n.type, (n.params as { url?: string }).url]))
            .toEqual([["webpage", "https://cdn.example.com/clips/intro.mp3"]])
    })

    test("an image address that does not answer with an image makes nothing", async () => {
        const asked: string[] = []
        stubNative(magerie.http, "request", (opts, cb) => { asked.push(opts.url); cb({ ok: false, status: 404, error: "Not Found" }) })
        magerie._setClipboardForTests?.({ text: "https://cdn.example.com/art/cat.png?w=800" })
        pressPaste()
        expect(asked).toEqual(["https://cdn.example.com/art/cat.png?w=800"])
        expect(decided()).toEqual({ intents: ["mediaUrl", "webpage", "text"], chosen: "mediaUrl" })
        advanceFrames(2)
        expect(added.length).toBe(0)
    })

    test("a table copied from a spreadsheet app becomes a sheet, not the picture of its cells", () => {
        magerie._setClipboardForTests?.({ text: "Name\tQty\nApples\t3", tsv: "Name\tQty\nApples\t3\n", html: "<table><tr><td>Name</td><td>Qty</td></tr></table>" })
        // Excel and Numbers also put a picture of the cells on the clipboard;
        // the test clipboard holds one kind at a time, so the picture is stubbed.
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)
        pressPaste()
        expect(decided()).toEqual({ intents: ["spreadsheet", "image", "text"], chosen: "spreadsheet" })
        expect(added.map(n => n.type)).toEqual(["spreadsheet"])
    })

    test("CSV text becomes a sheet; other text becomes a Text node holding it", () => {
        magerie._setClipboardForTests?.({ text: "name,qty\napples,3\npears,5" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["spreadsheet", "text"], chosen: "spreadsheet" })
        expect(added.map(n => n.type)).toEqual(["spreadsheet"])
        added.length = 0
        magerie._setClipboardForTests?.({ text: "a note to self\nsecond line" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["text"], chosen: "text" })
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "a note to self\nsecond line"]])
        // On the board, in view, its words in the pad.
        advanceFrames(2)
        expectElement(`node-${added[0].id}`).toBeVisible()
        expectElement(`node-${added[0].id}`).toBeInsideOf("node-graph")
        expectElement(`text-editor-${added[0].id}`).toBeVisible()
    })

    test("text over 64 KB is too long for a Text node and makes nothing", () => {
        magerie._setClipboardForTests?.({ text: "word ".repeat(14000) })
        pressPaste()
        expect(decided()).toEqual({ intents: ["text"], chosen: null })
        expect(added.length).toBe(0)
    })

    test("one colour becomes a Color node of it, which feeds any colour input", () => {
        magerie._setClipboardForTests?.({ text: " #F80 " })
        pressPaste()
        expect(decided()).toEqual({ intents: ["color", "text"], chosen: "color" })
        expect(added.map(n => [n.type, (n.params as { color?: string }).color])).toEqual([["color", "#ff8800"]])
        advanceFrames(2)
        expectElement(`node-${added[0].id}`).toBeVisible()
        expectElement(`node-${added[0].id}`).toBeInsideOf("node-graph")
        added.length = 0
        magerie._setClipboardForTests?.({ text: "rgb(0, 128, 255)" })
        pressPaste()
        expect(added.map(n => [n.type, (n.params as { color?: string }).color])).toEqual([["color", "#0080ff"]])
    })

    test("SVG markup becomes a Frame holding its shapes, in one undo step", () => {
        magerie._setClipboardForTests?.({
            text: `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect x="10" y="10" width="50" height="30" fill="#e33"/><circle cx="90" cy="30" r="20" fill="#33e"/></svg>`,
        })
        pressPaste()
        expect(decided()).toEqual({ intents: ["svg", "text"], chosen: "svg" })
        expect(added.map(n => [n.type, n.width, n.height])).toEqual([["vectorFrame", 120, 60]])
        expect(actions.length).toBe(1)
        expect((actions[0].paths ?? []).length).toBe(2)
        advanceFrames(2)
        expectElement(`node-${added[0].id}`).toBeVisible()
        expectElement(`node-${added[0].id}`).toBeInsideOf("node-graph")
    })

    test("Lottie JSON becomes a Frame playing it, in one undo step", () => {
        magerie._setClipboardForTests?.({ text: BALL_LOTTIE })
        pressPaste()
        expect(decided()).toEqual({ intents: ["lottie", "text"], chosen: "lottie" })
        expect(added.map(n => n.type)).toEqual(["vectorFrame"])
        expect(actions.length).toBe(1)
        expect((actions[0].paths ?? []).length).toBe(1)
    })

    test("markup that is not an SVG it can read falls through to a Text node", () => {
        magerie._setClipboardForTests?.({ text: "<svg></svg>" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["svg", "text"], chosen: "text" })
        expect(added.map(n => n.type)).toEqual(["text"])
    })

    test("an image file that is gone falls through to the clipboard's image", () => {
        const gone = magerie.fs.join(magerie.fs.tempDir, "smart-paste-deleted-since-copy.png")
        expect(magerie.fs.exists(gone)).toBe(false)
        magerie._setClipboardForTests?.({ filePaths: [gone] })
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)
        pressPaste()
        expect(decided()).toEqual({ intents: ["files", "image"], chosen: "image" })
        expect(added.map(n => n.type)).toEqual(["image"])
    })

    test("a pasted file that is gone makes nothing, not a Text node of its name; an image file makes an Image node", () => {
        magerie._setClipboardForTests?.({ filePaths: ["/tmp/smart-paste-clip.mov"], text: "smart-paste-clip.mov" })
        pressPaste()
        expect(decided()).toEqual({ intents: ["files", "text"], chosen: null })
        expect(added.length).toBe(0)

        const picture = writeRedPixelPng("smart-paste-picture.png")
        try {
            magerie._setClipboardForTests?.({ filePaths: [picture] })
            pressPaste()
            expect(decided()).toEqual({ intents: ["files"], chosen: "files" })
            expect(added.map(n => n.type)).toEqual(["image"])
        } finally {
            magerie.fs.delete(picture)
        }
    })

    test("a pasted CSV file becomes what dropping it makes: a Spreadsheet named for it", async () => {
        const csv = magerie.fs.join(magerie.fs.tempDir, `smart-paste-fruit-${Date.now()}.csv`)
        expect(magerie.fs.writeFile(csv, "Fruit,Count\nApples,3\nPears,5\n").ok).toBe(true)
        try {
            magerie._setClipboardForTests?.({ filePaths: [csv], text: csv.split("/").pop() ?? "" })
            pressPaste()
            expect(decided()).toEqual({ intents: ["files", "text"], chosen: "files" })
            const start = Date.now()
            while (added.length === 0 && Date.now() - start < 8000) { await new Promise(r => setTimeout(r, 5)); flushAll() }
            expect(added.map(n => [n.type, n.label])).toEqual([["spreadsheet", fileStem(csv)]])
            expect(actions.length).toBe(1)
        } finally {
            magerie.fs.delete(csv)
        }
    })
})

describe("smart paste: an image address is fetched into an Image node (#1090)", () => {
    test("the image's bytes land embedded in the document, the node sized to them", async () => {
        const created = createDocument(magerie.fs.join(magerie.fs.tempDir, `smart-paste-url-${Date.now()}.mage`), "board")
        if (!created.ok) throw new Error(created.error.message)
        const doc: DocumentHandle = created.value
        const added: GraphNode[] = []
        try {
            mountTestHarness(
                <DocumentProvider handle={doc}>
                    <NodeGraphTestWrapper
                        initialGraph={{ nodes: [], connections: [] }}
                        onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node) }}
                    />
                </DocumentProvider>,
            )
            advanceFrames(2)
            const png = magerie.fs.readFileBuffer(writeRedPixelPng("smart-paste-url-source.png"))
            if (!png.ok) throw new Error("no png")
            const asked: { url: string; binary: boolean }[] = []
            stubNative(magerie.http, "request", (opts, cb) => {
                asked.push({ url: opts.url, binary: opts.binaryResponse === true })
                cb({ ok: true, status: 200, data: png.value })
            })
            magerie._setClipboardForTests?.({ text: "https://cdn.example.com/art/red.png" })
            pressPaste()
            expect(asked).toEqual([{ url: "https://cdn.example.com/art/red.png", binary: true }])
            advanceFrames(2)
            expect(added.map(n => [n.type, (n.params as { canvasWidth?: number }).canvasWidth, n.label])).toEqual([["image", 1, "red"]])
            expect(String((added[0].params as { assetRef?: string }).assetRef).startsWith("assets/")).toBe(true)
        } finally {
            magerie.copyToClipboard("")
            doc.close()
        }
    })
})

describe("smart paste, P1: Paste as Text and the Paste as menu (#1090)", () => {
    const added: GraphNode[] = []
    let menus: ContextMenuItem[][] = []

    beforeEach(() => {
        added.length = 0
        menus = []
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={{ nodes: [], connections: [] }}
                onAction={(a: NodeGraphAction) => {
                    if (a.type === "addNode") added.push(a.node)
                    if (a.type === "addNodes") added.push(...a.nodes)
                }}
                onOpenContextMenu={(items) => { menus.push(items) }}
            />,
        )
        advanceFrames(2)
    })

    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    function decided(): { intents: string[]; chosen: string | null } {
        const d = _lastPasteDecisionForTests()
        if (!d) throw new Error("the paste never reached the classifier")
        return { intents: d.intents.map(i => i.kind), chosen: d.chosen?.kind ?? null }
    }

    /** The board's right-click menu, opened on empty board. */
    function boardMenu(): ContextMenuItem[] {
        const r = magerie.findElementByTestId("node-graph")!.getScreenRect()
        rightClickAt(r.x + r.width / 2, r.y + r.height / 2)
        advanceFrames(2)
        expect(menus.length).toBe(1)
        return menus[0]
    }
    const labelOf = (i: ContextMenuItem) => ("label" in i ? i.label : "-")

    test("Cmd+Shift+V pastes an address as a Text node, not a page", () => {
        magerie._setClipboardForTests?.({ text: "https://magerie.com/handbook" })
        pressPasteAsText()
        expect(decided()).toEqual({ intents: ["webpage", "text"], chosen: "text" })
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "https://magerie.com/handbook"]])
    })

    test("Cmd+Shift+V pastes CSV text as text, and a file copy's name too", () => {
        magerie._setClipboardForTests?.({ text: "name,qty\napples,3\npears,5" })
        pressPasteAsText()
        expect(added.map(n => n.type)).toEqual(["text"])
        added.length = 0
        magerie._setClipboardForTests?.({ filePaths: ["/tmp/smart-paste-gone.mov"], text: "smart-paste-gone.mov" })
        pressPasteAsText()
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "smart-paste-gone.mov"]])
    })

    test("Cmd+Shift+V with no text on the clipboard makes nothing", () => {
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)
        magerie._setClipboardForTests?.({ html: "<img src=\"https://example.com/cat.png\">" })
        pressPasteAsText()
        expect(decided()).toEqual({ intents: ["image"], chosen: null })
        expect(added.length).toBe(0)
    })

    test("right-click on the board offers Paste as when the copy could become more than one thing", () => {
        stubNative(magerie.webpage, "render", () => 0)
        magerie._setClipboardForTests?.({ text: "https://magerie.com/handbook" })
        const items = boardMenu()
        const paste = items.find(i => "id" in i && i.id === "paste")
        expect(paste && "disabled" in paste ? paste.disabled ?? false : "no Paste").toBe(false)
        const pasteAs = items.find(i => "id" in i && i.id === "paste-as")
        if (!pasteAs || !("submenu" in pasteAs)) throw new Error(`no Paste as in ${items.map(labelOf).join(", ")}`)
        expect(pasteAs.submenu.map(labelOf)).toEqual(["Webpage", "Text"])
        const asText = pasteAs.submenu[1]
        if (!("onSelect" in asText)) throw new Error("Text has no action")
        asText.onSelect()
        advanceFrames(2)
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "https://magerie.com/handbook"]])
    })

    test("one possible result: a plain Paste, no Paste as; right-click Paste runs the key's paste", () => {
        magerie._setClipboardForTests?.({ text: "a note to self" })
        const items = boardMenu()
        expect(items.some(i => "id" in i && i.id === "paste-as")).toBe(false)
        const paste = items.find(i => "id" in i && i.id === "paste")
        if (!paste || !("onSelect" in paste)) throw new Error("no Paste")
        expect(paste.disabled ?? false).toBe(false)
        paste.onSelect()
        advanceFrames(2)
        expect(decided()).toEqual({ intents: ["text"], chosen: "text" })
        expect(added.map(n => n.type)).toEqual(["text"])
    })
})

describe("smart paste, P1: the Paste as submenu on screen (#1090)", () => {
    beforeEach(() => releaseBoard())
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseBoard()
    })

    test("it opens beside Paste, lists the choices, and its Text row pastes a Text node", () => {
        const added: GraphNode[] = []
        mountTestHarness(
            <GraphContentAreaBoard
                graph={{ nodes: [], connections: [] }}
                activeTool="pointer"
                onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node) }}
            />,
        )
        advanceFrames(3)
        stubNative(magerie.webpage, "render", () => 0)
        magerie._setClipboardForTests?.({ text: "https://magerie.com/handbook" })
        const r = magerie.findElementByTestId("node-graph")!.getScreenRect()
        rightClickAt(r.x + r.width / 2, r.y + r.height / 2)
        flushAll()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        let row = -1
        for (let i = 0; i < 20 && row < 0; i++) {
            if (magerie.findElementByTestId(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === "Paste as") row = i
        }
        expect(row >= 0 ? "Paste as row" : "none").toBe("Paste as row")
        hover(`context-menu-item-${row}`)
        flushAll()
        advanceFrames(2)
        expectElement("context-menu-submenu").toBeVisible()
        expect([0, 1].map(i => getText(`context-menu-submenu-item-${i}-label`))).toEqual(["Webpage", "Text"])
        expectElement("context-menu-submenu-item-1-label").toMeetWCAG("AA", "context-menu-submenu")
        expect(auditLayout("context-menu-submenu").filter(i => i.severity === "error")).toHaveLength(0)
        magerie.injectClickOnElement("context-menu-submenu-item-1")
        flushAll()
        advanceFrames(2)
        expect(magerie.findElementByTestId("context-menu-submenu") ? "open" : "closed").toBe("closed")
        expect(added.map(n => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "https://magerie.com/handbook"]])
        expectElement(`node-${added[0].id}`).toBeVisible()
    })
})
