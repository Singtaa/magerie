// Color Drop's bottleneck map is exact (#1392): a minimax fill with a bucket
// queue on a worker, not min(w + h, 4096) GPU relaxation passes, which stopped
// short of a maze's far corridors at every size. Images are built here with
// integer maths only, so both platforms build the same bytes. The gesture
// waits for the map: a release before it lands commits when it lands, unless
// the layer or the history moved first.

import React from "react"
import {
    describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, getRect, elementExists,
    installMockTimers, uninstallMockTimers, settle, readTexture, type MockTimerHandle,
} from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { executeHeadlessFloodFill } from "../src/node-graph/colorDropFill"
import { computeBottleneckMap, startBottleneckMap } from "../src/nodes/_floodFillSeed"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, type ColorDropApi } from "../src/node-graph"
import { ActionLog } from "../src/actions"

/** mulberry32: a seeded integer PRNG. */
function rng(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6D2B79F5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/** A depth-first maze: white corridors `cell` px wide between black walls as
 *  wide, the top-left cell open. `open[i]` is 1 on a corridor pixel. */
function buildMaze(size: number, cell: number): { rgba: Uint8Array; open: Uint8Array } {
    const cells = Math.floor(size / (cell * 2))
    const open = new Uint8Array(size * size)
    const carve = (gx: number, gy: number) => {
        for (let y = gy * cell; y < gy * cell + cell && y < size; y++) {
            for (let x = gx * cell; x < gx * cell + cell && x < size; x++) open[y * size + x] = 1
        }
    }
    const rand = rng(3)
    const seen = new Uint8Array(cells * cells)
    const stack: number[] = [0]
    seen[0] = 1
    carve(1, 1)
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    while (stack.length > 0) {
        const c = stack[stack.length - 1]
        const cx = c % cells
        const cy = (c - cx) / cells
        const order = [0, 1, 2, 3]
        for (let i = 3; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1))
            const t = order[i]; order[i] = order[j]; order[j] = t
        }
        let moved = false
        for (const k of order) {
            const nx = cx + dirs[k][0]
            const ny = cy + dirs[k][1]
            if (nx < 0 || ny < 0 || nx >= cells || ny >= cells || seen[ny * cells + nx]) continue
            seen[ny * cells + nx] = 1
            carve(2 * cx + 1 + dirs[k][0], 2 * cy + 1 + dirs[k][1])
            carve(2 * nx + 1, 2 * ny + 1)
            stack.push(ny * cells + nx)
            moved = true
            break
        }
        if (!moved) stack.pop()
    }
    const rgba = new Uint8Array(size * size * 4)
    for (let i = 0; i < size * size; i++) {
        const v = open[i] ? 255 : 0
        rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255
    }
    return { rgba, open }
}

/** A photo-like picture: integer gradients, noise, hard-edged discs. */
function buildPhoto(size: number): Uint8Array {
    const rand = rng(7)
    const discs: Array<{ x: number; y: number; r2: number; c: number[] }> = []
    for (let i = 0; i < 30; i++) {
        const r = Math.floor(size * (0.02 + rand() * 0.1))
        discs.push({ x: Math.floor(rand() * size), y: Math.floor(rand() * size), r2: r * r, c: [Math.floor(rand() * 256), Math.floor(rand() * 256), Math.floor(rand() * 256)] })
    }
    const rgba = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let c = [Math.floor(x * 255 / (size - 1)), Math.floor(y * 255 / (size - 1)), Math.floor((x + y) * 255 / (2 * size - 2))]
            for (const d of discs) {
                if ((x - d.x) * (x - d.x) + (y - d.y) * (y - d.y) < d.r2) c = d.c
            }
            const i = (y * size + x) * 4
            for (let k = 0; k < 3; k++) rgba[i + k] = Math.max(0, Math.min(255, c[k] + Math.floor(rand() * 17) - 8))
            rgba[i + 3] = 255
        }
    }
    return rgba
}

/** FNV-1a over the map's 16-bit values (R the low byte, G the high). */
function mapHash(textureId: string): { hash: string; values: Uint16Array } {
    const rb = readTexture(textureId)
    const n = rb.width * rb.height
    const lo = rb.channel("r")
    const hi = rb.channel("g")
    const values = new Uint16Array(n)
    let h = 0x811c9dc5
    for (let i = 0; i < n; i++) {
        const v = lo[i] | (hi[i] << 8)
        values[i] = v
        h = Math.imul(h ^ (v & 0xff), 0x01000193)
        h = Math.imul(h ^ (v >>> 8), 0x01000193)
    }
    return { hash: (h >>> 0).toString(16), values }
}

describeIf(isGPUAvailable(), "Color Drop: the exact fill (#1392)", () => {
    test("a maze fills to its far corridors: the map is exact however long the path", () => {
        const gpu = magerie.gpu!
        const SIZE = 512
        const { rgba, open } = buildMaze(SIZE, 8)
        const maze = gpu.createTextureFromRGBA(rgba, SIZE, SIZE)
        // Magenta: R and B the same, so either channel order reads the same.
        const filled = executeHeadlessFloodFill(gpu, {
            layerTextureId: maze, canvasW: SIZE, canvasH: SIZE, seedX: 12, seedY: 12,
            color: { r: 1, g: 0, b: 1 }, threshold: 0.15, alphaLock: false, lassoMaskId: null,
        })
        gpu.releaseTexture(maze)
        expect(filled).not.toBe(null)
        const out = readTexture(filled)
        gpu.releaseTexture(filled!)
        let corridors = 0
        let unfilled = 0
        let wallsTouched = 0
        for (let i = 0; i < SIZE * SIZE; i++) {
            const g = out.data[i * 4 + 1]
            if (open[i]) {
                corridors++
                if (g > 128) unfilled++
            } else if (out.data[i * 4] > 128) {
                wallsTouched++
            }
        }
        // Liveness: a maze, most of it corridor.
        expect(corridors > SIZE * SIZE / 5).toBe(true)
        expect(`${unfilled} of ${corridors} corridor px unfilled, ${wallsTouched} wall px filled`)
            .toBe(`0 of ${corridors} corridor px unfilled, 0 wall px filled`)
    })

    test("a photo inside the old pass cap: the old GPU map to within 1 of 65535, pinned", () => {
        const gpu = magerie.gpu!
        const SIZE = 512
        const photo = gpu.createTextureFromRGBA(buildPhoto(SIZE), SIZE, SIZE)
        const map = computeBottleneckMap(gpu, photo, 170, 256)
        gpu.releaseTexture(photo)
        expect(map).not.toBe(undefined)
        const { hash, values } = mapHash(map!)
        gpu.releaseTexture(map!)
        // Liveness: a map with a spread of values, the seed at 0.
        expect(values[256 * SIZE + 170]).toBe(0)
        expect(new Set(values).size > 1000).toBe(true)
        // The old GPU kernel's map of this photo was c80027b6 (its 1024
        // capped passes and 8192 passes the same). Measured against it before
        // it went (#1392): 339 of 262144 px differ, each by 1 of 65535, its
        // float distance rounding the other way; the mask's feather spans
        // 256. The exact map, the same bytes on both platforms:
        expect(hash).toBe("c63a0ffb")
    })

    test("the async map lands on a later frame, the same as the synchronous one", async () => {
        const gpu = magerie.gpu!
        const SIZE = 512
        const { rgba } = buildMaze(SIZE, 8)
        const maze = gpu.createTextureFromRGBA(rgba, SIZE, SIZE)
        const syncMap = computeBottleneckMap(gpu, maze, 12, 12)!
        let landed: string | null | undefined
        const cancel = startBottleneckMap(gpu, maze, 12, 12, (m) => { landed = m })
        expect(cancel).not.toBe(null)
        // The source is read as it was at the call: a later write is not in it.
        const blank = gpu.createBlankTexture(SIZE, SIZE, 0, 0, 0, 1)
        gpu.blitTexture(maze, blank, 0, 0, 0, 0, SIZE, SIZE, 0, 1)
        gpu.releaseTexture(blank)
        expect(landed).toBe(undefined)
        await settle("the async map lands", () => landed !== undefined)
        gpu.releaseTexture(maze)
        expect(landed).not.toBe(null)
        expect(mapHash(landed!).hash).toBe(mapHash(syncMap).hash)
        gpu.releaseTexture(landed!)
        gpu.releaseTexture(syncMap)
    })

    test("a cancelled map never calls back", async () => {
        const gpu = magerie.gpu!
        const SIZE = 256
        const photo = gpu.createTextureFromRGBA(buildPhoto(SIZE), SIZE, SIZE)
        let cancelledCalled = false
        let probe: string | null | undefined
        const cancel = startBottleneckMap(gpu, photo, 10, 10, () => { cancelledCalled = true })!
        cancel()
        startBottleneckMap(gpu, photo, 20, 20, (m) => { probe = m })
        // Liveness: a job started after it lands.
        await settle("the probe map lands", () => probe !== undefined)
        gpu.releaseTexture(photo)
        if (probe) gpu.releaseTexture(probe)
        expect(cancelledCalled).toBe(false)
    })
})

const CANVAS_W = 64
const CANVAS_H = 48

describeIf(isGPUAvailable() && !!magerie.canvas, "Color Drop: the gesture waits for its map (#1392)", () => {
    let timers: MockTimerHandle
    let log: ActionLog
    const apiRef: { current: ColorDropApi | null } = { current: null }

    beforeEach(() => {
        log = new ActionLog()
        apiRef.current = null
        const img = createGraphNode({
            type: "image", id: "img", x: 100, y: 100, width: 400, height: 300,
            params: { canvasWidth: CANVAS_W, canvasHeight: CANVAS_H },
        })
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} actionLog={log} colorDropApiRef={apiRef} />,
        )
        flushAll()
        timers = installMockTimers()
    })
    afterEach(() => {
        apiRef.current?.cancel()
        uninstallMockTimers()
    })

    function layerCentre(): { r: number; a: number } {
        const ids = magerie.canvas!.list()
        if (ids.length !== 1) throw new Error(`expected the node's one paint canvas, found ${ids.length}`)
        const px = readTexture(magerie.canvas!.get(ids[0])!.compositeTextureId())
        const { r, a } = px.at(Math.round(px.width / 2), Math.round(px.height / 2))
        return { r, a }
    }

    /** Onto the node's centre, armed; returns the centre. */
    function hoverNode(api: ColorDropApi, color = { r: 1, g: 0, b: 0 }): { cx: number; cy: number } {
        const node = getRect("node-img")
        const cx = node.x + node.width / 2
        const cy = node.y + node.height / 2
        api.begin(color, node.x - 40, cy)
        flushAll()
        api.move(cx, cy)
        flushAll()
        return { cx, cy }
    }

    test("after the dwell the chip shows at once and the preview joins it when the map lands", async () => {
        const api = apiRef.current!
        hoverNode(api)
        timers.fireUpTo(600)
        flushAll()
        expect(elementExists("color-drop-chip")).toBe(true)
        await settle("the preview shows", () => elementExists("color-drop-preview"))
        api.end()
        flushAll()
        expect(log.peekUndo()?.label).toBe("Color Drop")
        expect(layerCentre()).toEqual({ r: 255, a: 255 })
    })

    test("a release before the map lands commits when it lands: one undo step", async () => {
        const api = apiRef.current!
        hoverNode(api)
        api.end()
        // end() only started the map: nothing can have landed inside it.
        expect(log.peekUndo()).toBe(null)
        expect(layerCentre()).toEqual({ r: 0, a: 0 })
        await settle("the released fill lands", () => log.peekUndo()?.label === "Color Drop")
        expect(layerCentre()).toEqual({ r: 255, a: 255 })
        expect(log.getStepCounts().undoSteps).toBe(1)
    })

    test("an undo before the map lands drops the fill: no late fill on the changed layer", async () => {
        const api = apiRef.current!
        // A first fill to undo.
        hoverNode(api)
        api.end()
        await settle("the first fill lands", () => log.peekUndo()?.label === "Color Drop")
        expect(layerCentre()).toEqual({ r: 255, a: 255 })
        // A second drop, in green, released at once; then Cmd+Z before it lands.
        hoverNode(api, { r: 0, g: 1, b: 0 })
        api.end()
        log.undo()
        expect(layerCentre()).toEqual({ r: 0, a: 0 })
        // Liveness: the drop holds one texture (its layer snapshot) until its
        // map lands; both go then.
        const held = magerie.gpu!.getTextureCount()
        await settle("the dropped fill's map landed", () => magerie.gpu!.getTextureCount() <= held - 1)
        expect(layerCentre()).toEqual({ r: 0, a: 0 })
        expect(log.getStepCounts()).toEqual({ undoSteps: 0, redoSteps: 1 })
    })

    test("a new drop before the map lands drops the waiting fill", async () => {
        const api = apiRef.current!
        hoverNode(api)
        api.end()
        // Another drop at once: the first fill is dropped with its map.
        hoverNode(api, { r: 0, g: 0, b: 1 })
        timers.fireUpTo(600)
        flushAll()
        // Liveness: the second drop's map landed (its preview shows).
        await settle("the second preview shows", () => elementExists("color-drop-preview"))
        expect(log.peekUndo()).toBe(null)
        expect(layerCentre()).toEqual({ r: 0, a: 0 })
    })
})
