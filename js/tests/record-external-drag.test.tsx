// Record Mode: a drag from another app (a Finder file on its way to the
// board). While it runs the OS owns the pointer and draws the cursor: the
// arrow with the operation's badge, the dragged files' icons and their count.
// The app gets no pointer events, so the take records the drag from the
// window's drag destination (src/platform/apple/macos/MagerieExternalDrag.mm,
// input/ExternalDrag.h) and an export draws what the OS drew. The drop keeps
// the files' bytes, so the replay drops them with the files gone.
//
// The drag here goes through the window's real NSDraggingDestination methods
// (magerie.injectExternalDrag): a person's Finder drag would move the
// person's own pointer.

import { describe, test, expect, beforeEach, afterEach, advanceFrames, wallSleep, stubNative, flushAndRender, readRegion, describeIf } from "./framework"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent } from "../src/magerie"
import { clearCursorImageCache } from "../src/brush"
import { isWindowsPlatform } from "../src/utils"
import { releaseBoard } from "./graph-content-area-harness"
import { recordAndReplay, hand } from "./take-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!
type Drawn = NonNullable<ReturnType<NonNullable<NonNullable<typeof magerie.record>["_exportCursorForTests"]>>>

function caseDir(): string {
    const dir = fs().join(fs().processCacheDir("record-external-drag"), `case-${Date.now()}-${Math.round(Math.random() * 1e6)}`)
    fs().mkdir(dir, true)
    return dir
}

/** A small PNG on disk, filled with one grey. */
function pngFile(dir: string, name: string, grey: number): string {
    const gpu = magerie.gpu!
    const path = fs().join(dir, name)
    const tex = gpu.createTextureFromRGBA(new Uint8Array(32 * 32 * 4).fill(grey), 32, 32)
    const ok = gpu.exportTexture(tex, path, "png", 100)
    gpu.releaseTexture(tex)
    if (!ok) throw new Error(`could not write ${path}`)
    return path
}

function bytesOf(path: string): number[] {
    const r = fs().readFileBuffer(path)
    if (!r.ok) throw new Error(r.error.message)
    return Array.from(new Uint8Array(r.value))
}

/** The export's capture, started for the replay's play. */
function exportForReplay(dir: string, events: NativeExportEvent[]) {
    return async () => {
        const started = rec().exportStart({ path: fs().join(dir, "out.mp4"), fps: 60, cursor: true }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        for (let i = 0; i < 50 && events.length === 0; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(events.map((e) => e.type)).toEqual(["started"])
    }
}

function drawnNow(): Drawn | null {
    flushAndRender()
    return rec()._exportCursorForTests!()
}

/** Pixels in `rect` of the frame just drawn that pass `pick`. */
function count(rect: { x: number; y: number; width: number; height: number }, pick: (r: number, g: number, b: number) => boolean): number {
    const px = readRegion(rect, { device: true })
    let n = 0
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            const p = px.at(x, y)
            if (pick(p.r, p.g, p.b)) n++
        }
    }
    return n
}

/** The luminance spread in `rect` of the frame just drawn. */
function contrast(rect: { x: number; y: number; width: number; height: number }): number {
    const px = readRegion(rect, { device: true })
    let lo = 255, hi = 0
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            const p = px.at(x, y)
            const l = 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b
            lo = Math.min(lo, l)
            hi = Math.max(hi, l)
        }
    }
    return hi - lo
}

type InputCell = { kind: string; json: string }
function inputRows(takePath: string): { k: string; [key: string]: unknown }[] {
    const cells = rec().readTable(takePath, "take_input") as unknown as InputCell[] | null
    if (!cells) throw new Error(`no take_input in ${takePath}`)
    return cells.map((c) => JSON.parse(String(c.json)))
}

const START = { nodes: [], connections: [] } as unknown as Graph
// From the window's right edge, where a Finder drag comes in, to the board.
const PATH = [{ x: 1270, y: 420 }, { x: 1150, y: 410 }, { x: 1020, y: 400 }, { x: 890, y: 395 }, { x: 760, y: 390 }, { x: 640, y: 390 }]

// The Mac has the drag destination; Windows records drops only, so far.
describeIf(!isWindowsPlatform() && !!magerie.gpu, "Record Mode: a drag from another app", () => {
    let drops: { phase: "record" | "replay"; files: string[] }[] = []
    let phase: "record" | "replay" = "record"
    beforeEach(() => {
        releaseBoard()
        clearCursorImageCache()
        rec()._fakeExportCaptureForTests!(true)
        drops = []
        phase = "record"
        // Every drop the board is handed, recorded and replayed.
        const real = magerie.registerFileDrop
        stubNative(magerie, "registerFileDrop", (cb) => {
            real.call(magerie, cb ? (files: string[], x: number, y: number) => {
                drops.push({ phase, files: [...files] })
                cb(files, x, y)
            } : null)
        })
    })
    afterEach(() => {
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        releaseBoard()
    })

    test("two Finder files dragged in and dropped: the take holds the drag; every export frame along it draws the arrow with its plus, both icons and the count badge; the replayed drop lands from the take's bytes with the files gone", async () => {
        const dir = caseDir()
        const files = [pngFile(dir, "moss.png", 90), pngFile(dir, "slate.png", 170)]
        const original = files.map(bytesOf)
        const events: NativeExportEvent[] = []
        const frames: Drawn[] = []
        let badgeRed = -1, iconInk = -1
        const outcome = await recordAndReplay({
            start: START,
            script: async () => {
                await hand.move(400, 300, 2)
                expect(magerie.injectExternalDrag("enter", PATH[0].x, PATH[0].y, files)).toBe(true)
                await hand.pause(120)
                for (const p of PATH.slice(1)) {
                    expect(magerie.injectExternalDrag("move", p.x, p.y, files)).toBe(true)
                    // Long enough a stop for a loaded machine to draw frames at each.
                    await hand.pause(120)
                }
                const end = PATH[PATH.length - 1]
                expect(magerie.injectExternalDrag("drop", end.x, end.y, files)).toBe(true)
                await hand.pause(150)
                await hand.move(420, 300, 3)
                await hand.pause(100)
            },
            replay: {
                beforePlay: async () => {
                    // No Finder and no files: the replay has only the take.
                    for (const f of files) expect(fs().delete(f).ok).toBe(true)
                    phase = "replay"
                    await exportForReplay(dir, events)()
                },
                eachFrame: () => {
                    const d = drawnNow()
                    if (!d || d.kind === "") return
                    frames.push(d)
                    // Sampled once the badge is wholly inside the window.
                    if (d.kind === "drag-copy" && d.badge && badgeRed < 0 && d.badgeX + d.badgeWidth < 1270 && d.badgeY > 0) {
                        badgeRed = count({ x: d.badgeX, y: d.badgeY, width: d.badgeWidth, height: d.badgeHeight }, (r, g, b) => r > 170 && g < 110 && b < 110)
                        iconInk = contrast({ x: d.itemX, y: d.itemY, width: d.itemWidth, height: d.itemHeight })
                    }
                },
            },
        })
        expect(outcome.dispatched).toBe(outcome.rows)

        // The take: the drag's enter with its count and both icons, a row
        // for each move, then the drop; the icons stored once each.
        const rows = inputRows(outcome.takePath)
        const drag = rows.filter((r) => r.k === "drag")
        expect(drag.map((r) => r.ph)).toEqual(["enter", "move", "move", "move", "move", "move"])
        const enter = drag[0] as unknown as { op: string; n: number; items: { img: string; x: number; y: number; pw: number; ph: number }[] }
        expect(enter.op).toBe("copy")
        expect(enter.n).toBe(2)
        expect(enter.items.length).toBe(2)
        expect(enter.items[0]).toMatchObject({ x: -32, y: -32, pw: 64, ph: 64 })
        const stored = (rec().readTable(outcome.takePath, "take_cursors") ?? []).map((c) => String(c.hash))
        for (const item of enter.items) expect(stored).toContain(item.img)
        expect(rows.filter((r) => r.k === "drop").length).toBe(1)
        const payloads = (rec().readTable(outcome.takePath, "take_payloads") ?? []).filter((p) => p.kind === "dropFile")
        expect(payloads.map((p) => p.name)).toEqual(["moss.png", "slate.png"])

        // The export, frame by frame along the drag: the arrow with the
        // plus, both icons, the count; then, after the drop, the app's own.
        const dragFrames = frames.filter((f) => f.kind.startsWith("drag"))
        expect(dragFrames.length).toBeGreaterThan(4)
        for (const f of dragFrames) {
            const got = `${f.kind} drawn=${f.drawn} items=${f.dragItems} count=${f.dragCount} badge=${f.badge}`
            expect(got).toBe("drag-copy drawn=true items=2 count=2 badge=true")
            // The first icon centred under the pointer; the badge on its top right.
            expect(f.itemX).toBeCloseTo(f.pointerX - 32, 0)
            expect(f.itemY).toBeCloseTo(f.pointerY - 32, 0)
            expect(f.badgeX + f.badgeWidth / 2).toBeCloseTo(f.itemX + f.itemWidth, 0)
            expect(f.badgeY + f.badgeHeight / 2).toBeCloseTo(f.itemY, 0)
        }
        // It follows the drag in from the edge.
        const xs = [...new Set(dragFrames.map((f) => f.pointerX))]
        expect(xs.length).toBeGreaterThan(3)
        expect(xs[0]).toBeGreaterThan(xs[xs.length - 1])
        expect(Math.max(...xs)).toBeGreaterThan(1200)
        // In the pixels: the badge is red, the icon is drawn.
        expect(badgeRed).toBeGreaterThan(40)
        expect(iconInk).toBeGreaterThan(60)
        const lastDrag = frames.lastIndexOf(dragFrames[dragFrames.length - 1])
        const after = frames.slice(lastDrag + 1)
        expect(after.length).toBeGreaterThan(0)
        expect(after.every((f) => !f.kind.startsWith("drag"))).toBe(true)

        // The replayed drop: the take's bytes, under the replay's own folder.
        const replayed = drops.filter((d) => d.phase === "replay")
        expect(replayed.length).toBe(1)
        expect(replayed[0].files.length).toBe(2)
        for (let i = 0; i < 2; i++) {
            const path = replayed[0].files[i]
            expect(path === files[i]).toBe(false)
            expect(fs().basename(path)).toBe(fs().basename(files[i]))
            expect(bytesOf(path)).toEqual(original[i])
        }
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
    })

    test("a drag that leaves the window: its exit ends it, the export draws the app's cursor again, and nothing drops", async () => {
        const dir = caseDir()
        const files = [pngFile(dir, "one.png", 120)]
        const events: NativeExportEvent[] = []
        const frames: Drawn[] = []
        const outcome = await recordAndReplay({
            start: START,
            script: async () => {
                await hand.move(400, 300, 2)
                expect(magerie.injectExternalDrag("enter", 1270, 300, files)).toBe(true)
                await hand.pause(120)
                expect(magerie.injectExternalDrag("move", 1100, 320, files)).toBe(true)
                await hand.pause(120)
                expect(magerie.injectExternalDrag("move", 1270, 340, files)).toBe(true)
                await hand.pause(120)
                expect(magerie.injectExternalDrag("exit", 1279, 340, files)).toBe(true)
                await hand.pause(60)
                await hand.move(420, 300, 3)
                await hand.pause(100)
            },
            replay: {
                beforePlay: exportForReplay(dir, events),
                eachFrame: () => {
                    const d = drawnNow()
                    if (d && d.kind !== "") frames.push(d)
                },
            },
        })
        expect(outcome.dispatched).toBe(outcome.rows)
        const drag = inputRows(outcome.takePath).filter((r) => r.k === "drag")
        expect(drag.map((r) => r.ph)).toEqual(["enter", "move", "move", "exit"])
        // One item: no count badge.
        const dragFrames = frames.filter((f) => f.kind.startsWith("drag"))
        expect(dragFrames.length).toBeGreaterThan(1)
        for (const f of dragFrames) expect(`${f.kind} items=${f.dragItems} badge=${f.badge}`).toBe("drag-copy items=1 badge=false")
        const lastDrag = frames.lastIndexOf(dragFrames[dragFrames.length - 1])
        expect(frames.slice(lastDrag + 1).some((f) => f.kind === "default")).toBe(true)
        expect(drops.length).toBe(0)
    })
}, { platformGated: isWindowsPlatform() })

// The rows are the same on every platform.
describe("Record Mode: drag rows", () => {
    test("the drag rows read back as written", () => {
        const enter = "{\"t\":12.5,\"k\":\"drag\",\"ph\":\"enter\",\"x\":1270,\"y\":420,\"op\":\"copy\",\"n\":2,\"items\":[{\"img\":\"00ff00ff00ff00ff\",\"w\":128,\"h\":128,\"x\":-32,\"y\":-32,\"pw\":64,\"ph\":64}]}"
        const move = "{\"t\":13,\"k\":\"drag\",\"ph\":\"move\",\"x\":1150.5,\"y\":410,\"op\":\"copy\"}"
        const exit = "{\"t\":14,\"k\":\"drag\",\"ph\":\"exit\"}"
        for (const row of [enter, move, exit]) expect(rec()._roundTripForTests!("input", row)).toBe(row)
        expect(rec()._roundTripForTests!("input", "{\"t\":1,\"k\":\"drag\",\"ph\":\"wobble\"}")).toBe(null)
    })
})
