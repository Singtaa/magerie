// Timeline filmstrip thumbnails: tile policy + window mapping (pure), the
// fetch/cache module, and the clip-pill render wiring (seeded deterministic +
// real-fixture e2e through magerie.video.filmstrip).
//
// Ownership under test: strips belong to the SOURCE path (not clips, not the
// descriptor - that stays pure JSON), so trims only remap the visible slice.

import React from "react"
import { skip, describe, test, expect, mountTestHarness, getRect, elementExists, expectElement, auditLayout, settle, wallSleep, flushAll, repoPath, stubNative, missing, withMockTimers } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"
import { filmstripTileCount, filmstripTileCountAt, filmstripDensityMul, filmstripCells, FILMSTRIP_TILE_HEIGHT } from "../src/video"
import { subscribeFilmstrip, getCachedFilmstrip, getBestFilmstrip, FILMSTRIP_DENSITY_DEBOUNCE_MS } from "../src/node-graph/video/videoFilmstrip"
import { _filmstripCacheKeysForTests, _resetFilmstripCacheForTests, _seedFilmstripCacheForTests } from "../src/node-graph/testing"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

// Pure helpers

describe("filmstrip - tile count + cell layout", () => {
    test("tile count: ~1 per second, clamped [4, 32], stable fallback for unknown", () => {
        expect(filmstripTileCount(0)).toBe(8)
        expect(filmstripTileCount(-1)).toBe(8)
        expect(filmstripTileCount(2)).toBe(4)     // clamp up
        expect(filmstripTileCount(20)).toBe(20)   // 1 tile per second
        expect(filmstripTileCount(500)).toBe(32)  // clamp down
    })

    // Baseline cell geometry: a 42px pill with 3:2 tiles -> 63px cells.
    const base = {
        clipW: 400, clipH: 42,
        srcDurSec: 10, sourceInSec: 0, windowSec: 10,
        tileAspect: 1.5, tileCount: 10,
        visibleLeft: 0, visibleRight: 400,
    }

    test("cells keep the tile's natural aspect (width = pillH * aspect)", () => {
        const cells = filmstripCells(base)
        expect(cells.length).toBe(Math.ceil(400 / 63))
        for (const c of cells) {
            expect(c.width).toBeCloseTo(63, 6)
            expect(c.imageWidth).toBeCloseTo(63 * 10, 6)
            expect(c.imageLeft).toBeCloseTo(-c.tileIndex * 63, 6)
        }
    })

    test("zoom changes the cell COUNT, never the cell shape", () => {
        const zoomedIn = filmstripCells({ ...base, clipW: 800, visibleRight: 800 })
        const zoomedOut = filmstripCells({ ...base, clipW: 200, visibleRight: 200 })
        expect(zoomedIn.length).toBe(Math.ceil(800 / 63))
        expect(zoomedOut.length).toBe(Math.ceil(200 / 63))
        expect(zoomedIn[0].width).toBeCloseTo(63, 6)
        expect(zoomedOut[0].width).toBeCloseTo(63, 6)
        // Zoomed in, adjacent cells sample the source FINER (smaller time steps),
        // so the first few cells share early tiles; zoomed out they jump coarser.
        expect(zoomedIn[1].tileIndex <= zoomedOut[1].tileIndex).toBe(true)
    })

    test("cells pick the tile at their source-window position (trim shifts them)", () => {
        // Window [5, 10) of a 10s source with 10 tiles: the first cell's mid
        // (~0.5s into the window) sits at source ~5.5s -> tile 5.
        const trimmed = filmstripCells({ ...base, sourceInSec: 5, windowSec: 5 })
        expect(trimmed[0].tileIndex).toBe(5)
        // The last cell reaches the source tail -> tile 9.
        expect(trimmed[trimmed.length - 1].tileIndex).toBe(9)
    })

    test("a window past the source end clamps to the last tile (freeze-frame)", () => {
        const past = filmstripCells({ ...base, sourceInSec: 8, windowSec: 10 })
        expect(past[past.length - 1].tileIndex).toBe(9)
    })

    test("off-viewport cells are culled; extreme portrait aspect floors at 16px", () => {
        const culled = filmstripCells({ ...base, visibleLeft: 130, visibleRight: 200 })
        expect(culled[0].index).toBe(Math.floor(130 / 63))
        expect(culled[culled.length - 1].index).toBe(Math.ceil(200 / 63) - 1)
        const skinny = filmstripCells({ ...base, tileAspect: 0.1 })
        expect(skinny[0].width).toBe(16)
    })

    test("degenerate inputs yield no cells", () => {
        expect(filmstripCells({ ...base, clipW: 0 })).toEqual([])
        expect(filmstripCells({ ...base, srcDurSec: 0 })).toEqual([])
        expect(filmstripCells({ ...base, windowSec: 0 })).toEqual([])
        expect(filmstripCells({ ...base, tileAspect: 0 })).toEqual([])
        expect(filmstripCells({ ...base, visibleLeft: 400, visibleRight: 400 })).toEqual([])
    })
})

// Adaptive density ladder (#426)

describe("filmstrip - adaptive density", () => {
    test("density steps up when base tiles span too many cells", () => {
        // 10s source -> base 10 tiles -> tile span = pxPerSec * 1s; 63px cells.
        expect(filmstripDensityMul(60, 10, 63)).toBe(1)    // < 2 cells/tile
        expect(filmstripDensityMul(150, 10, 63)).toBe(2)   // ~2.4 cells/tile
        expect(filmstripDensityMul(300, 10, 63)).toBe(4)   // ~4.8 cells/tile
        expect(filmstripDensityMul(0, 10, 63)).toBe(1)     // degenerate
        expect(filmstripDensityMul(300, 10, 0)).toBe(1)
    })
    test("tile count per step: base x mul, capped at 64", () => {
        expect(filmstripTileCountAt(10, 1)).toBe(10)
        expect(filmstripTileCountAt(10, 4)).toBe(40)
        expect(filmstripTileCountAt(30, 4)).toBe(64)   // 30*4 = 120 -> cap
    })
    test("cache keys per density step; rendering picks the finest resolved", () => {
        _resetFilmstripCacheForTests()
        const lo = { textureId: "lo", width: 228, height: 36, tileWidth: 57, tileCount: 4 }
        const hi = { textureId: "hi", width: 456, height: 36, tileWidth: 57, tileCount: 8 }
        _seedFilmstripCacheForTests("/adaptive/a.mp4", lo, 1)
        expect(getBestFilmstrip("/adaptive/a.mp4")).toEqual(lo)
        _seedFilmstripCacheForTests("/adaptive/a.mp4", hi, 2)
        expect(getBestFilmstrip("/adaptive/a.mp4")).toEqual(hi)
        expect(getCachedFilmstrip("/adaptive/a.mp4", 1)).toEqual(lo)   // exact lookups intact
        _resetFilmstripCacheForTests()
    })
})

// Cache module

describe("filmstrip - cache", () => {
    test("seeded entries resolve synchronously and reset clears them", () => {
        _resetFilmstripCacheForTests()
        const info = { textureId: "fake-strip", width: 228, height: 36, tileWidth: 57, tileCount: 4 }
        _seedFilmstripCacheForTests("/seeded/a.mp4", info)
        expect(getCachedFilmstrip("/seeded/a.mp4")).toEqual(info)
        // Subscribing to a seeded path never refetches (info already present).
        let fired = 0
        const unsub = subscribeFilmstrip("/seeded/a.mp4", 2, () => { fired += 1 })
        expect(getCachedFilmstrip("/seeded/a.mp4")).toEqual(info)
        expect(fired).toBe(0)
        unsub()
        _resetFilmstripCacheForTests()
        expect(getCachedFilmstrip("/seeded/a.mp4")).toBe(null)
    })

    // A failed fetch waits to ask again only while a pill shows the source:
    // the last pill going takes the wait with it, so no timer outlives the
    // board (#897), and the next pill asks at once.
    test("a failed strip's retry wait goes with the last pill, and the next pill asks at once", () => {
        _resetFilmstripCacheForTests()
        let asks = 0
        stubNative(magerie.video, "filmstrip", ((_path, _count, _tileHeight, done) => {
            asks++
            done(null)
        }) as typeof magerie.video.filmstrip)
        withMockTimers(timers => {
            const unsub = subscribeFilmstrip("/nope/retry-idle.mp4", 2, () => {})
            const waiting = timers.pending
            unsub()
            const left = timers.pending
            const again = subscribeFilmstrip("/nope/retry-idle.mp4", 2, () => {})
            expect(`waiting: ${waiting}, left: ${left}, asks: ${asks}`).toBe("waiting: 1, left: 0, asks: 2")
            again()
        })
        _resetFilmstripCacheForTests()
    })
})

// Clip-pill render wiring (seeded, platform-independent)

const FAKE_PATH = "/nope/strip-fake.mp4"

function proxyNode(id: string, path: string) {
    return {
        id, type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
        inputs: [],
        outputs: [{ id: `${id}-out-video`, name: "Video", type: "video" as const }],
        params: {
            sourcePath: path, sourceGuid: "gA",
            duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
            hasAudio: false, codec: "avc1",
            proxyRef: "", proxyEnabled: false, proxyHeight: 540,
        },
    }
}

// Timeline showing the source window [0.5, 1.5) of the 2s source in clip c1.
function timelineGraph(path: string): Graph {
    const params: VideoTimelineParams = {
        width: 1280, height: 720, fps: 30,
        showClipLabels: true,   // labels are OFF by default (#444 feedback); this file pins label rendering
        tracks: [{ clips: [
            { id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 1, sourceIn: 0.5, speed: 1 } as TimelineClip,
        ] }],
    }
    return {
        nodes: [
            proxyNode("vp1", path),
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260,
                label: "Video Timeline",
                inputs: [
                    { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                    { id: "vt1-in-video-2", name: "Video 2", type: "video" },
                ],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params,
            },
        ],
        connections: [
            { id: "cx1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
        ],
    }
}

function seededStore(path: string): PlaybackStore {
    const store = new PlaybackStore()
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path, guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map([["vp1", desc]]),
    }
    store.update(snap)
    return store
}

async function mountTimelineWith(path: string): Promise<void> {
    magerie.setWindowSize(1400, 1200)
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={timelineGraph(path)} playbackStore={seededStore(path)} />
        </ContextMenuProvider>,
    )
    await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
}

describe("filmstrip - clip pill render", () => {
    test("a resolved strip renders aspect-correct cells picking source-window tiles", async () => {
        _resetFilmstripCacheForTests()
        // 4 tiles of a 2s source; tile aspect 57/36. The pill is 42px tall,
        // so cells are 42 * 57/36 = 66.5px wide regardless of zoom.
        _seedFilmstripCacheForTests(FAKE_PATH, { textureId: "fake-strip", width: 228, height: 36, tileWidth: 57, tileCount: 4 })
        await mountTimelineWith(FAKE_PATH)

        expect(elementExists("timeline-clip-filmstrip-c1")).toBe(true)
        const CELL = 42 * (57 / 36)
        const clip = getRect("timeline-clip-c1")
        const cell0 = getRect("timeline-clip-filmstrip-cell-c1-0")
        expect(Math.abs(cell0.width - CELL)).toBeLessThan(2)
        expect(Math.abs(cell0.x - clip.x)).toBeLessThan(4)
        // The pill is packed with ceil(clipW / cellW) cells - no more, no less.
        const lastIndex = Math.ceil(clip.width / CELL) - 1
        expect(elementExists(`timeline-clip-filmstrip-cell-c1-${lastIndex}`)).toBe(true)
        expect(elementExists(`timeline-clip-filmstrip-cell-c1-${lastIndex + 1}`)).toBe(false)
        // Cell 0 shows the tile at its source-window position: the clip starts
        // at sourceIn 0.5 of the 2s source (tile span 0.5s) -> tile 1, so the
        // inner strip image (4 tiles wide) is shifted one cell left.
        const img0 = getRect("timeline-clip-filmstrip-img-c1-0")
        expect(Math.abs(img0.width - CELL * 4)).toBeLessThan(4)
        expect(Math.abs((img0.x - cell0.x) + CELL * 1)).toBeLessThan(4)
        expect(auditLayout("node-graph").filter(i => i.severity === "error")).toHaveLength(0)
        _resetFilmstripCacheForTests()
    })

    test("hi-density fetch waits out the debounce, then lands as its own cache entry", async () => {
        _resetFilmstripCacheForTests()
        _seedFilmstripCacheForTests(FAKE_PATH, { textureId: "fake-strip", width: 228, height: 36, tileWidth: 57, tileCount: 4 })
        const t0 = Date.now()
        await mountTimelineWith(FAKE_PATH)
        // At this zoom the 2s source WANTS the x2 step (base tiles span ~2.7
        // cells), but the fetch must NOT fire inside the debounce window.
        // (Guarded: only assert absence when the mount itself was fast enough
        // for the window to still be open.)
        if (Date.now() - t0 < FILMSTRIP_DENSITY_DEBOUNCE_MS - 100) {
            expect(_filmstripCacheKeysForTests().includes(`${FAKE_PATH}|x2`)).toBe(false)
        }
        await settle("_filmstripCacheKeysForTests().includes(`${FAKE_PATH}|x2`)", () => _filmstripCacheKeysForTests().includes(`${FAKE_PATH}|x2`), { budgetMs: 3000 })
        // Missing file -> the x2 attempt fails; rendering keeps the seeded base.
        expect(getBestFilmstrip(FAKE_PATH)!.textureId).toBe("fake-strip")
        expect(elementExists("timeline-clip-filmstrip-c1")).toBe(true)
        _resetFilmstripCacheForTests()
    })

    test("no strip renders while unresolved (label-only pill)", async () => {
        _resetFilmstripCacheForTests()
        await mountTimelineWith(FAKE_PATH)   // missing file -> fetch fails -> no strip
        await wallSleep(50)
        flushAll()
        expect(elementExists("timeline-clip-filmstrip-c1")).toBe(false)
        // The label sits inside the pill (hit-test occlusion by design); size
        // is the render pin.
        expectElement("timeline-clip-label-c1").toHaveNonZeroSize()
        _resetFilmstripCacheForTests()
    })

    test("a strip whose fetch failed once is fetched again and shows (#901)", async () => {
        _resetFilmstripCacheForTests()
        const base = filmstripTileCountAt(2, 1)
        let baseAsks = 0
        stubNative(magerie.video, "filmstrip", ((_path, count, _tileHeight, done) => {
            // Only the base strip is under test: a finer step stays unanswered.
            if (count !== base) return done(null)
            baseAsks++
            if (baseAsks === 1) return done(null)
            const textureId = magerie.gpu!.createTextureFromRGBA(new Uint8Array(228 * 36 * 4).fill(200), 228, 36)
            done({ textureId, width: 228, height: 36, tileWidth: 57, tileCount: 4 })
        }) as typeof magerie.video.filmstrip)
        await mountTimelineWith(FAKE_PATH)
        await settle("the strip fetched again after its failure", () => getRect("timeline-clip-filmstrip-c1").width > 0, { budgetMs: 3000 })
        expect(baseAsks).toBe(2)
        expectElement("timeline-clip-filmstrip-cell-c1-0").toHaveNonZeroSize()
        expectElement("timeline-clip-filmstrip-img-c1-0").toHaveNonZeroSize()
        _resetFilmstripCacheForTests()
    })
})

// Native e2e (real decode; macOS engine)

describe("filmstrip - native e2e (fixture)", () => {
    // Gate on the FILMSTRIP capability, not isAvailable(): Windows runs a full
    // playback engine (isAvailable true) but GenerateFilmstrip is Apple-only
    // until the Media Foundation port lands (#426).
    test("magerie.video.filmstrip composes a uniform strip texture", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        let result: Parameters<Parameters<typeof magerie.video.filmstrip>[3]>[0] | undefined
        magerie.video.filmstrip(fixturePath(), 4, 32, (r) => { result = r })
        await settle("result !== undefined", () => result !== undefined)
        expect(result).not.toBe(null)
        if (!result) return
        expect(result.textureId.length > 0).toBe(true)
        expect(result.tileCount).toBe(4)
        expect(result.width).toBe(result.tileWidth * result.tileCount)
        // 64x36 source scaled to <= 32 px tall, aspect preserved.
        expect(result.height <= 32 && result.height >= 16).toBe(true)
        expect(Math.abs(result.tileWidth - Math.round((64 / 36) * result.height))).toBeLessThan(3)
        magerie.gpu?.releaseTexture(result.textureId)
    })

    test("filmstrip fails gracefully on a missing file", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        let settled = false
        let result: unknown = "unset"
        magerie.video.filmstrip("/nonexistent/nope.mp4", 4, FILMSTRIP_TILE_HEIGHT, (r) => { result = r; settled = true })
        await settle("the filmstrip callback", () => settled)
        expect(result).toBe(null)
    })

    test("the full chain resolves: fixture source -> cache fetch -> pill Image", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        _resetFilmstripCacheForTests()
        await mountTimelineWith(fixturePath())
        // The hook fetches on mount; the strip Image appears when the native
        // decode lands (utility queue -> main-thread upload). Wait for a LAID
        // OUT strip (nonzero rect), not mere existence - the audit below runs
        // in the same tick and a freshly-committed element is 0x0 until its
        // layout pass. The proxy node's poster (video-poster-vp1) is a SEPARATE
        // async decode; the whole-graph audit is only meaningful once it has
        // settled too, so wait for both (whichever decode wins the race, the
        // slower one must not still be mid-commit when we audit).
        await settle("the filmstrip and the poster", () =>
            getRect("timeline-clip-filmstrip-c1").width > 0 && getRect("video-poster-vp1").width > 0, { budgetMs: 8000 })
        // The wait is real time, so real input runs during it: a hover that
        // reaches a clip mounts its trim handles after the last layout pass
        // (on Windows, a window opening or closing elsewhere sends a mouse
        // move to the window under a still cursor). auditLayout lays out
        // before it reads (#809).
        // Stringified so a failure prints the offending audit items verbatim.
        expect(JSON.stringify(auditLayout("node-graph").filter(i => i.severity === "error"))).toBe("[]")
        // Adaptive upgrade (#426): at this zoom the 2s fixture wants the x2
        // step; after the debounce the finer strip (4*2 = 8 tiles) decodes
        // and takes over rendering (getBestFilmstrip prefers it).
        await settle("getBestFilmstrip(fixturePath())?.tileCount === 8", () => getBestFilmstrip(fixturePath())?.tileCount === 8, { budgetMs: 8000 })
        _resetFilmstripCacheForTests()
    })
})
