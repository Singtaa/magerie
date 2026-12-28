// Record Mode: a Webpage node's render is in the take (docs/design/record-mode.md,
// H4). A take keeps each render's PNG (a `web` payload, noteWebSnapshot), and
// while a take plays, magerie.webpage.render never loads the page: the take's
// render of that address answers, at the take's time, copied to the
// request's outPath. A page that changed since the take, or a machine
// offline, replays as the take saw it. Pages here are local markup (test
// mode's `html`), a different colour at Record and at replay, so the colour
// says which drew it.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, settle, wallSleep, readTexture, stubNative, getText, expectElement, elementExists, auditLayout } from "./framework"
import { View } from "../src/magerie-react"
import { openReplayWindow, closeReplayWindow, playReplay, noteWebSnapshot, exportReplay, exportSettings, setRecordHost, startTake, stopTake } from "../src/record"
import type { NativeTakeResult } from "../src/magerie-record"
import type { WebpageRenderResult } from "../src/magerie-webpage"
import { _resetReplayForTests, _setTakesFolderForTests, setRecordState } from "../src/record/testing"
import { clearSessionPosters, fetchPoster, sessionPoster, videoLinkOf } from "../src/webvideo"
import type { SessionPoster, VideoLink } from "../src/webvideo"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import { webVideoHostTestId, videoNodeHeight } from "../src/node-graph/testing"
import { createDocument } from "../src/document"

const fs = () => magerie.fs
const rec = () => magerie.record!

const page = (colour: string, title: string) =>
    `<!doctype html><style>html,body{margin:0;height:100%;background:${colour}}</style><title>${title}</title><body></body>`
const RECORD_PAGE = page("#ff0000", "At Record")
const REPLAY_PAGE = page("#0000ff", "At replay")
const URL = "https://page.test/"

let dir = ""
let seq = 0

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

function boardFile(): string {
    const board = fs().join(dir, "Pad.mage")
    const created = createDocument(board, "Pad")
    if (!created.ok) throw new Error(created.error.message)
    created.value.close()
    return board
}

/** The colour at the middle of a PNG, as "r,g,b". */
function middlePixel(path: string): string {
    const loaded = magerie.gpu!.loadImageFromFile(path)
    if (!loaded) throw new Error(`could not load ${path}`)
    try {
        const pixels = readTexture(loaded.textureId)
        const p = pixels.at(pixels.width >> 1, pixels.height >> 1)
        return `${p.r},${p.g},${p.b}`
    } finally {
        magerie.gpu!.releaseTexture(loaded.textureId)
    }
}

// What each render answered, in order, with the outPath it was asked for.
let results: Array<{ result: WebpageRenderResult; outPath: string }> = []
// The page the renders draw now, and which presses ask for one.
let html = RECORD_PAGE
let rendersOn = new Set<string>()
let lastId = 0

function askRender(url: string): void {
    const outPath = fs().join(dir, `render-${++seq}.png`)
    lastId = magerie.webpage.render({ url, width: 200, height: 120, scale: 1, outPath, html }, (result) => {
        results.push({ result, outPath })
        // As the Webpage node does: the render goes into a take recording.
        if (result.ok && result.path) noteWebSnapshot("page", url, result.path, { width: 200, height: result.cssHeight || 120, title: result.title, timedOut: result.timedOut, fullPage: false, capped: !!result.capped })
    })
}

/** Two pads: a press on one asks for a render of URL when `rendersOn` names
 *  it, so a replay can ask on another press than the take did. */
function Pads() {
    const pad = (left: number) => ({ position: "absolute" as const, left, top: 0, width: 160, height: 100, backgroundColor: "#202020" })
    return (
        <View style={{ flex: 1 }}>
            <View testID="pad-a" style={pad(0)} onPointerDown={() => { if (rendersOn.has("a")) askRender(URL) }} />
            <View testID="pad-b" style={pad(200)} onPointerDown={() => { if (rendersOn.has("b")) askRender(URL) }} />
        </View>
    )
}

function pressPad(testID: string): void {
    expect(magerie.injectClickOnElement(testID), `liveness: the press hit ${testID}`).toBe(true)
    advanceFrames(2)
    flushAll()
}

function playToEnd(): void {
    expect(playReplay({ rate: 0 })).toBe(true)
    for (let i = 0; i < 2000 && rec().playStatus()!.playing; i++) advanceFrames(1)
    expect(rec().playStatus()!.playing).toBe(false)
    flushAll()
}

describe("Record Mode: a replay draws a Webpage from the take, never the page", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-web"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        results = []
        html = RECORD_PAGE
        rendersOn = new Set(["a"])
    })
    afterEach(() => {
        if (rec().isRecording()) stopped()
        rec()._fakeExportCaptureForTests?.(false)
        _resetReplayForTests()
    })

    /** A take where pad A renders URL (the red page), then pad B is pressed. */
    async function recordTake(): Promise<string> {
        mountTestHarness(<Pads />)
        advanceFrames(2)
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        pressPad("pad-a")
        // WebKit answers on wall time; the clock pump never waits for it.
        await settle("the render at Record", () => results.length > 0, { pump: "wall", budgetMs: 15000 })
        pressPad("pad-b")
        const take = stopped().path
        expect(results[0].result.ok, `liveness: the render at Record drew (${results[0].result.error ?? ""})`).toBe(true)
        expect(middlePixel(results[0].outPath)).toBe("255,0,0")
        results = []
        return take
    }

    /** The take's board up, the take open to replay, and the replay's page
     *  a blue one. */
    function loadForReplay(take: string): void {
        mountTestHarness(<Pads />)
        advanceFrames(2)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        html = REPLAY_PAGE
    }

    test("the take's render answers the replay's, at the take's outPath, with the take's title: the page is never drawn", async () => {
        const take = await recordTake()
        loadForReplay(take)
        playToEnd()
        expect(results.length, "liveness: the replay's press asked for a render").toBe(1)
        const { result, outPath } = results[0]
        expect([result.ok, result.path, result.title, result.finalUrl]).toEqual([true, outPath, "At Record", URL])
        // Red: the take's PNG. A live render would be the blue page.
        expect(middlePixel(outPath)).toBe("255,0,0")
        expect(rec().playStatus()!.web).toEqual({ answered: 1, missed: 0, cancelled: 0, refused: 0, waiting: 0 })
    })

    test("an address the take never rendered is refused with an error, not loaded", async () => {
        const take = await recordTake()
        loadForReplay(take)
        expect(playReplay({ rate: 0 })).toBe(true)
        askRender("https://other.test/")
        expect(results.length, "the refusal answers inside render()").toBe(1)
        expect([results[0].result.ok, results[0].result.error, lastId]).toEqual([false, "This page isn't in the take", 0])
        expect(fs().exists(results[0].outPath)).toBe(false)
        expect(rec().playStatus()!.web.refused).toBe(1)
    })

    test("a render cancelled while it waits for the take is answered once, Cancelled", async () => {
        const take = await recordTake()
        loadForReplay(take)
        // Only this test's ask: the replayed press asks nothing.
        rendersOn = new Set()
        expect(playReplay({ rate: 0 })).toBe(true)
        askRender(URL)
        expect(lastId > 0, "liveness: the ask waits for the take's render").toBe(true)
        expect(rec().playStatus()!.web.waiting).toBe(1)
        magerie.webpage.cancel(lastId)
        expect(results.map(r => [r.result.ok, r.result.error])).toEqual([[false, "Cancelled"]])
        for (let i = 0; i < 2000 && rec().playStatus()!.playing; i++) advanceFrames(1)
        expect(results.length, "never answered twice").toBe(1)
        expect(rec().playStatus()!.web).toEqual({ answered: 0, missed: 1, cancelled: 1, refused: 0, waiting: 0 })
    })

    test("a take's render reached before the replay asks waits for the ask, and the clock does not stop for it", async () => {
        const take = await recordTake()
        loadForReplay(take)
        // The replay asks on pad B, after the take's render came.
        rendersOn = new Set(["b"])
        playToEnd()
        expect(results.length, "liveness: pad B asked").toBe(1)
        expect([results[0].result.ok, results[0].result.error ?? ""]).toEqual([true, ""])
        expect(middlePixel(results[0].outPath)).toBe("255,0,0")
        expect(rec().playStatus()!.web).toEqual({ answered: 1, missed: 0, cancelled: 0, refused: 0, waiting: 0 })
        // No hold: a render's answer never stops the clock.
        expect(rec().playStatus()!.dialogs.holdMs).toBe(-1)
    })

    test("a take's render no replay asks for counts missed, and the take plays on", async () => {
        const take = await recordTake()
        loadForReplay(take)
        rendersOn = new Set()
        playToEnd()
        expect(results.length).toBe(0)
        expect(rec().playStatus()!.web).toEqual({ answered: 0, missed: 1, cancelled: 0, refused: 0, waiting: 0 })
    })

    test("an export draws the take's render too: the page is never loaded", async () => {
        const take = await recordTake()
        rec()._fakeExportCaptureForTests!(true)
        loadForReplay(take)
        const done = exportReplay({ ...exportSettings(), folder: dir })
        let settled = false
        void done.finally(() => { settled = true })
        for (let i = 0; i < 600 && !settled; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(settled).toBe(true)
        const result = await done
        if (!result.ok) throw new Error(result.error)
        expect(result.endedBy).toBe("end")
        expect(results.length, "liveness: the export's play asked for a render").toBe(1)
        expect([results[0].result.ok, results[0].result.title]).toEqual([true, "At Record"])
        expect(middlePixel(results[0].outPath)).toBe("255,0,0")
        expect(rec().playStatus()!.web.answered).toBe(1)
    })

    test("outside a replay, a render draws the page", async () => {
        mountTestHarness(<Pads />)
        advanceFrames(2)
        html = REPLAY_PAGE
        pressPad("pad-a")
        await settle("the live render", () => results.length > 0, { pump: "wall", budgetMs: 15000 })
        expect([results[0].result.ok, results[0].result.title]).toEqual([true, "At replay"])
        expect(middlePixel(results[0].outPath)).toBe("0,0,255")
    })
})

/** A 1x1 red PNG: a thumbnail that decodes. */
const RED_PIXEL_PNG = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
function pngBytes(): ArrayBuffer {
    const bytes = new Uint8Array(RED_PIXEL_PNG.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(RED_PIXEL_PNG.slice(i * 2, i * 2 + 2), 16)
    return bytes.buffer
}
const hex = (b: ArrayBuffer | null) => b ? Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("") : "none"
const oembed = (title: string, id: string) => JSON.stringify({ type: "video", title, author_name: "A Channel", thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, thumbnail_width: 480, thumbnail_height: 360 })

const HELD = "https://www.youtube.com/watch?v=aaaaaaaaaaa"
const FETCHED = "https://youtu.be/bbbbbbbbbbb"
const NEVER = "https://www.youtube.com/watch?v=ccccccccccc"
const link = (url: string): VideoLink => videoLinkOf(url)!

/** The hosts' oEmbed and image servers, answering `title` for every video
 *  (null: offline). Returns the URLs asked. */
function stubHosts(title: string | null): string[] {
    const asked: string[] = []
    stubNative(magerie.http, "request", (opts, cb) => {
        asked.push(opts.url)
        if (!title) { cb({ ok: false, status: 0, error: "offline" }); return }
        if (opts.binaryResponse) cb({ ok: true, status: 200, data: pngBytes() })
        else cb({ ok: true, status: 200, body: oembed(title, "x") })
    })
    return asked
}

function fetched(url: string): SessionPoster | null {
    let got: SessionPoster | null | undefined
    fetchPoster(link(url), (p) => { got = p })
    expect(got !== undefined, `the poster of ${url} answered at once`).toBe(true)
    return got ?? null
}

describe("Record Mode: a take keeps the video posters its board showed, and a replay draws them with no network", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-web"), `poster-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        const board = fs().join(dir, "Intro.mage")
        const created = createDocument(board, "Intro")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        _setTakesFolderForTests(fs().join(dir, "takes"))
        setRecordHost({
            getBoard: () => ({ filePath: board, name: "Intro", dirty: false }),
            bakeBoard: () => null,
            getUiState: () => ({ view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        setRecordState({ lastTake: null, error: null })
        clearSessionPosters()
    })
    afterEach(() => {
        closeReplayWindow({ discard: true })
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
        clearSessionPosters()
    })

    /** A take started with HELD's poster in hand, that fetches FETCHED's. */
    function recordPosters(): string {
        stubHosts("Live")
        expect(fetched(HELD)?.poster.title, "liveness: the board holds a poster at Record").toBe("Live")
        expect(startTake("call")).toBe(true)
        expect(fetched(FETCHED)?.poster.title).toBe("Live")
        stopTake("call")
        return rec()._finishEndingForTests!()!.path
    }

    test("each poster is in the take: its words and its thumbnail's bytes", () => {
        const take = recordPosters()
        const ui = rec().rows(take, "ui")
        const notes = (ui.ok ? ui.rows : []).filter((u) => u.k === "webPoster")
        expect(notes.map((n) => [n.key, (n.poster as { title: string }).title])).toEqual([["youtube-aaaaaaaaaaa", "Live"], ["youtube-bbbbbbbbbbb", "Live"]])
        const payloads = rec().readTable(take, "take_payloads") ?? []
        expect(payloads.filter((p) => p.kind === "webPoster").map((p) => [p.name, p.size])).toEqual([["youtube-aaaaaaaaaaa", pngBytes().byteLength], ["youtube-bbbbbbbbbbb", pngBytes().byteLength]])
    })

    test("a replay's posters are the take's, the thumbnail's bytes included; nothing is fetched, and a video the take never showed draws the offline card", () => {
        const take = recordPosters()
        clearSessionPosters()
        const asked = stubHosts("Changed since")
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        for (const url of [HELD, FETCHED]) {
            const p = fetched(url)
            expect([url, p?.poster.title, hex(p?.thumbnail ?? null)]).toEqual([url, "Live", hex(pngBytes())])
            expect(sessionPoster(link(url))?.poster.title).toBe("Live")
        }
        expect(fetched(NEVER)).toBe(null)
        expect(asked).toEqual([])
        // A board again: the network.
        closeReplayWindow({ discard: true })
        expect(fetched(NEVER)?.poster.title).toBe("Changed since")
        expect(asked.length).toBe(2)
    })

    test("in a replay, a video node's card draws the take's thumbnail and title, offline", () => {
        const take = recordPosters()
        clearSessionPosters()
        const asked = stubHosts(null)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        // No live player here: the card shows.
        stubNative(magerie.webVideo, "maxLive", () => 0)
        stubNative(magerie.shell, "openUrl", () => {})
        const node = createGraphNode({ type: "webpage", id: "page", x: 40, y: 40 })
        node.width = 480
        node.height = videoNodeHeight(480)
        node.params = { ...node.params, url: HELD }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        advanceFrames(3)
        expect(asked).toEqual([])
        expect(getText("webvideo-card-title-page")).toBe("Live")
        expectElement("webvideo-thumb-page").toBeVisible()
        expectElement("webvideo-thumb-page").toBeInsideOf(webVideoHostTestId("page"))
        expectElement("webvideo-card-title-page").toMeetWCAG("AA")
        expect(auditLayout("node-page").filter((i) => i.severity === "error")).toHaveLength(0)
        expect(elementExists("webvideo-card-url-page"), "the thumbnail card, not the offline one").toBe(false)
    })
})
