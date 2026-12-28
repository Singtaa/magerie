// Record Mode punch-in, the writer (docs/design/record-mode.md section 9,
// "Writing a punch-in"): a recording made from a point of a replay goes into
// its take at Stop as one more recording, by one atomic replace, and no row
// of an older recording changes. A take that changed meanwhile, or a fold
// that fails, leaves the take as it was and saves the recording on its own;
// a punch-in a crash cut short goes in at the next launch.
import { describe, test, expect, beforeEach, afterEach, repoPath, wallSleep } from "./framework"
import { createDocument } from "../src/document"
import type { DocumentGraph } from "../src/document"
import type { NativeTakeResult } from "../src/magerie-record"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

function bytesOf(path: string): Uint8Array {
    const r = fs().readFileBuffer(path)
    if (!r.ok) throw new Error(`cannot read ${path}`)
    return new Uint8Array(r.value)
}

function same(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

/** A saved board with one node. */
function makeBoard(): string {
    const board = fs().join(dir, "Intro.mage")
    const created = createDocument(board, "Intro")
    if (!created.ok) throw new Error(created.error.message)
    created.value.updateGraph({
        nodes: [{ id: "n1", type: "noise", x: 120, y: 80, params: { scale: 3 } }],
        connections: [],
    } as unknown as DocumentGraph)
    const saved = created.value.save()
    created.value.close()
    if (!saved.ok) throw new Error(saved.error.message)
    return board
}

/** A take of the board: hovers along a line, `n` of them, 5 ms apart. */
async function record(board: string, n: number, x0: number, extra: Partial<Parameters<NonNullable<typeof magerie.record>["start"]>[0]> = {}): Promise<NativeTakeResult> {
    const started = rec().start({ path: fs().join(dir, `writing-${++seq}.mgr`), cloneFrom: board, saveBeside: fs().join(dir, "Intro take"), ...extra })
    expect(started.ok ? "started" : started.error).toBe("started")
    for (let i = 0; i < n; i++) {
        magerie.injectHover(x0 + i * 10, 300)
        await wallSleep(5)
    }
    return stopped()
}

type Cell = Record<string, string | number | null>
const cells = (path: string, table: string): Cell[] => rec().readTable(path, table) ?? []
const ROW_TABLES = ["take_input", "take_deltas", "take_checkpoints", "take_ui", "take_keyframes", "take_payloads", "take_timeline"]

/** Every row of recording 1 as stored, its seg aside (a format 2 take has none). */
function recordingOne(path: string): Record<string, Cell[]> {
    const out: Record<string, Cell[]> = {}
    for (const t of ROW_TABLES) {
        out[t] = cells(path, t).filter((r) => r.seg === undefined || r.seg === 1).map((r) => {
            const { seg: _seg, ...rest } = r
            return rest
        })
    }
    return out
}

describe("Record Mode punch-in: a recording goes into its take", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-punch-in"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })
    afterEach(() => {
        if (rec().isRecording()) stopped()
    })

    test("as recording 2, its rows on the played path from the press, and recording 1's rows as they were", async () => {
        const board = makeBoard()
        const first = await record(board, 6, 100)
        expect(first.path.endsWith("Intro take 1.mgr")).toBe(true)
        const take = first.path
        const before = recordingOne(take)
        const input1 = rec().rows(take, "input")
        expect(input1.ok).toBe(true)
        if (!input1.ok) return
        // The press: 1 ms after recording 1's third hover (before its fourth,
        // 5 ms on), found among the pointer rows: a window or focus row may
        // sit between them (Windows: the test window took the foreground
        // mid-take). A take keeps times to the microsecond, the press's too,
        // and a sum of doubles may land a hair off one.
        const hovers = input1.rows.filter((r) => r.k === "ptr")
        expect(hovers.length).toBe(6)
        const at = Math.round((hovers[2].t + 1) * 1000) / 1000

        const second = await record(board, 3, 600, { punchInto: take, punchParent: 1, punchAtMs: at })
        expect([second.foldedInto, second.recording, second.onItsOwn ?? false, second.path]).toEqual([take, 2, false, take])
        // The support folder's file went into the take: nothing left of it.
        expect(fs().readDir(dir).ok && (fs().readDir(dir) as { ok: true; value: { name: string }[] }).value.map((e) => e.name).filter((n) => n.startsWith("writing-") || n.startsWith("."))).toEqual([])

        expect(cells(take, "take_meta").find((r) => r.key === "format")?.value).toBe("3")
        const segs = cells(take, "take_segments").map((r) => [r.id, r.parent, r.at_ms])
        expect(segs).toEqual([[1, 0, 0], [2, 1, at]])
        expect(String(cells(take, "take_segments")[1].board).length).toBe(64)
        // No row of recording 1 changed.
        expect(recordingOne(take)).toEqual(before)

        // The played path: recording 1 up to the press, then recording 2 from it.
        const path = rec().rows(take, "input")
        expect(path.ok).toBe(true)
        if (!path.ok) return
        const xs = path.rows.filter((r) => r.k === "ptr").map((r) => (r as { x?: number }).x)
        expect(xs).toEqual([100, 110, 120, 600, 610, 620])
        const ts = path.rows.map((r) => r.t)
        expect(ts.every((t, i) => i === 0 || t >= ts[i - 1])).toBe(true)
        expect(ts[ts.length - 1] > at).toBe(true)
        // The readable layer says it is one take.
        const md = cells(take, "take_text").find((r) => r.name === "timeline.md")?.text
        expect(typeof md === "string" && md.length > 0).toBe(true)
    })

    test("into a format 2 take: the take is upgraded and its rows stay as they were", async () => {
        const board = makeBoard()
        const take = fs().join(dir, "Board take 1.mgr")
        const src = bytesOf(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        const copy = new Uint8Array(src.length)
        copy.set(src)
        expect(fs().writeFileBuffer(take, copy.buffer).ok).toBe(true)
        const before = recordingOne(take)
        expect(cells(take, "take_meta").find((r) => r.key === "format")?.value).toBe("2")

        const second = await record(board, 3, 600, { punchInto: take, punchParent: 1, punchAtMs: 300 })
        expect([second.foldedInto, second.recording]).toEqual([take, 2])
        expect(cells(take, "take_meta").find((r) => r.key === "format")?.value).toBe("3")
        expect(recordingOne(take)).toEqual(before)
        // Recording 1 ends where the format 2 take did.
        expect(cells(take, "take_segments").map((r) => [r.id, r.end_ms])[0]).toEqual([1, 1176.719])
        const deltas = rec().rows(take, "deltas")
        // The moves before 300 ms only: recording 1's later undos are skipped.
        expect(deltas.ok && deltas.rows.map((r) => r.t)).toEqual([192.276, 192.316])
    })

    test("a take that changed while recording keeps what it had, and the recording is saved on its own", async () => {
        const board = makeBoard()
        const take = (await record(board, 4, 100)).path
        const started = rec().start({ path: fs().join(dir, `writing-${++seq}.mgr`), cloneFrom: board, punchInto: take, punchParent: 1, punchAtMs: 10 })
        expect(started.ok).toBe(true)
        magerie.injectHover(600, 300)
        await wallSleep(5)
        // Another window, a sync, a person: the take is not the file the press saw.
        expect(rec()._setTakeMetaForTests!(take, "note", "changed")).toBe(true)
        const changed = bytesOf(take)
        const result = stopped()
        expect([result.onItsOwn, result.recording, result.foldedInto ?? null]).toEqual([true, 2, null])
        expect(result.foldError).toBe("Intro take 1 changed while recording")
        expect(result.path).toBe(fs().join(dir, "Intro take 1 recording 2.mgr"))
        expect(same(bytesOf(take), changed)).toBe(true)
        // A whole take of its own: it opens as one.
        expect(rec().isTake(result.path)).toBe(true)
    })

    test("a fold that fails leaves the take as it was, and the recording is saved on its own", async () => {
        const board = makeBoard()
        const take = (await record(board, 4, 100)).path
        const before = bytesOf(take)
        rec()._failNextFoldForTests!()
        const result = await record(board, 2, 600, { punchInto: take, punchParent: 1, punchAtMs: 10 })
        expect([result.onItsOwn, result.foldError]).toEqual([true, "the disk refused the fold"])
        expect(same(bytesOf(take), before)).toBe(true)
        // No half-made copy beside the take.
        const listed = fs().readDir(dir)
        expect(listed.ok && listed.value.map((e) => e.name).filter((n) => n.includes("folding"))).toEqual([])
    })

    test("a take that is gone refuses the punch-in at its press", () => {
        const board = makeBoard()
        const started = rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, punchInto: fs().join(dir, "gone.mgr"), punchParent: 1, punchAtMs: 0 })
        expect(started.ok ? "started" : started.error).toBe("This take is no longer where it was opened from.")
    })

    test("a punch-in a crash cut short goes into its take at the next launch", async () => {
        const board = makeBoard()
        const take = (await record(board, 4, 100)).path
        const before = recordingOne(take)
        const takes = fs().join(dir, "support")
        const started = rec().start({ path: fs().join(takes, "writing.mgr"), cloneFrom: board, punchInto: take, punchParent: 1, punchAtMs: 10 })
        expect(started.ok).toBe(true)
        for (let i = 0; i < 3; i++) {
            magerie.injectHover(600 + i * 10, 300)
            await wallSleep(5)
        }
        // Wait for the rows on disk, then the crash.
        for (let i = 0; i < 100 && (rec().readTable(started.ok ? started.path : "", "take_input") ?? []).length < 4; i++) await wallSleep(10)
        rec()._abandonForTests!()
        rec().stop("call")
        const recovered = rec()._recoverAsAnotherInstanceForTests!(takes)
        expect(recovered.map((r) => [r.stoppedBy, r.foldedInto, r.recording])).toEqual([["crash", take, 2]])
        expect(recordingOne(take)).toEqual(before)
        expect(cells(take, "take_segments").map((r) => r.id)).toEqual([1, 2])
    })
})

describe("Record Mode: the shell's three doors for a take", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-punch-in"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })

    test("the videos folder is one under --test, never the person's", () => {
        const videos = magerie.shell.videosFolder()
        expect(videos.length > 0).toBe(true)
        expect(fs().basename(videos)).toBe("magerie-test-videos")
    })

    test("Show in Finder shows a file that is there, and refuses one that is not", () => {
        const file = fs().join(dir, "Intro take 1.mgr")
        expect(fs().writeFile(file, "x").ok).toBe(true)
        expect(magerie.shell.revealInFolder(file)).toBe(true)
        expect(magerie.shell._lastRevealedForTests!()).toBe(file)
        expect(magerie.shell.revealInFolder(fs().join(dir, "gone.mgr"))).toBe(false)
        expect(magerie.shell._lastRevealedForTests!()).toBe(file)
    })

    test("Move to Trash moves the file out of its folder, and says when it is not there", () => {
        const file = fs().join(dir, "Intro take 1.mgr")
        expect(fs().writeFile(file, "x").ok).toBe(true)
        expect(magerie.shell.moveToTrash(file)).toEqual({ ok: true })
        expect(fs().exists(file)).toBe(false)
        expect(magerie.shell.moveToTrash(file)).toEqual({ ok: false, error: "it is not there" })
    })
})
