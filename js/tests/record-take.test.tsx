// Record Mode phase 1 (docs/design/record-mode.md): a take is one .mgr, the
// board's .mage tables at Record plus take_* tables the native recorder fills
// from the App's input doors, the graph and the undo journal. The press that
// starts or stops a take is not in it.

import React from "react"
import { ThemeProvider } from "../src/theme"
import { RecorderPanel, setRecordHost, startTake, stopTake, getRecordState, noteTimeline, noteTerminalSession, recoverTakes, openReplayWindow, playReplay, closeReplayWindow } from "../src/record"
import { takeToken, boardNow } from "../src/determinism"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, askToStartOnMount } from "../src/node-graph"
import { _setWebpageTestHtmlForTests } from "../src/node-graph/testing"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { NativeTakeTable, NativeTakeResult } from "../src/magerie-record"
import { BANNER_PREFIX, hasPrompt } from "./terminal-shell"
import { isWindowsPlatform } from "../src/utils"
import { _setTakesFolderForTests, setRecordState } from "../src/record/testing"
import {
    describe,
    describeIf,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    getRect,

    flushAll,
    gesture,
    primaryModifier,
    advanceFrames,
    settle,
    stubNative,
    wallSleep,
    pointerSequence,
    pressKey,
} from "./framework"
import { View } from "magerie-react"
import { Slider } from "../src/components"

const TERMINAL = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

/** A 1x1 red PNG (smart-paste-e2e.test.tsx's). */
const RED_PIXEL_PNG = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082"
function writePng(name: string): string {
    const bytes = new Uint8Array(RED_PIXEL_PNG.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(RED_PIXEL_PNG.slice(i * 2, i * 2 + 2), 16)
    const path = magerie.fs.join(magerie.fs.tempDir, name)
    if (!magerie.fs.writeFileBuffer(path, bytes.buffer).ok) throw new Error(`could not write ${path}`)
    return path
}

type Row = Record<string, string | number | null>

const rec = () => magerie.record!

/** Stop, then wait for the writer to finish the file: the take's result. */
function stopped(via: "press" | "key" | "call"): NativeTakeResult {
    rec().stop(via)
    return rec()._finishEndingForTests!()!
}
const fs = () => magerie.fs

let dir = ""
let seq = 0

function freshDir(): string {
    const base = fs().processCacheDir("record-take")
    const d = fs().join(base, `case-${Date.now()}-${++seq}`)
    fs().mkdir(d, true)
    return d
}

/** A minimal board: a .mage with its three tables and a manifest. */
function makeBoard(path: string): void {
    const store = magerie.blobstore!.create(path)
    if (!store) throw new Error(`could not create ${path}`)
    store.writeManifest(JSON.stringify({ name: "Board" }))
    store.close()
}

function table(path: string, name: string): Row[] {
    const rows = rec().readTable(path, name)
    if (!rows) throw new Error(`${name} unreadable in ${path}`)
    return rows
}

/** A row table read as the app reads it: decoded by the native format,
 *  params inlined. */
function parsed(path: string, name: NativeTakeTable): Record<string, unknown>[] {
    const read = rec().rows(path, name)
    if (!read.ok) throw new Error(`${name} unreadable in ${path}: ${read.error}`)
    return read.rows as unknown as Record<string, unknown>[]
}

/** A JSON value with its object keys in order, to compare two encodings. */
function sorted(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sorted)
    if (v && typeof v === "object") {
        return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
    }
    return v
}

function meta(path: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const r of table(path, "take_meta")) out[String(r.key)] = String(r.value)
    return out
}

function timelineMd(path: string): string {
    const row = table(path, "take_text").find((r) => r.name === "timeline.md")
    return row ? String(row.text) : ""
}


/** A host's bake that writes the board at once and lands on its first poll. */
function bakeNow(write: (path: string) => void): (path: string) => { poll: () => { ok: true } } {
    return (path) => {
        write(path)
        return { poll: () => ({ ok: true }) }
    }
}

/** A board these tests never replay into. */
const noReplayEdits = {
    getBoardState: () => ({ nodes: [], wireIds: [] }),
    snapNode: () => {},
    addNode: () => {},
    removeNode: () => {},
    restartBoard: async () => false,
}

describe("Record Mode: the take file", () => {
    beforeEach(() => {
        dir = freshDir()
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        rec().setPanelRect(0, 0, 0, 0)
    })

    test("a take is the board plus take tables: input, deltas, undo labels, keyframes, the timeline", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        const graph = magerie.graph.create()!
        // The take hears what the graph binding hears: a subscribed graph.
        graph.onChange(() => {})
        const log = magerie.actionLog!.create()!
        log.onChange(() => {})
        try {
            const started = rec().start({
                path: fs().join(dir, "writing.mgr"),
                cloneFrom: board,
                metaJson: JSON.stringify({ boardName: "Board" }),
                saveBeside: fs().join(dir, "Board take"),
            })
            expect(started.ok).toBe(true)
            expect(rec().isRecording()).toBe(true)

            magerie.injectHover(200, 200)
            gesture().down(210, 205).moveTo(260, 230).up().run()
            magerie.injectKeyboardEvent("down", "j", "KeyJ")
            magerie.injectKeyboardEvent("up", "j", "KeyJ")
            magerie.injectScroll(300, 300, 0, 25)

            graph.addNode({ id: "n1", type: "blur", x: 10, y: 20, label: "Soften", params: { radius: 4, quality: "high" } })
            graph.setNodeParams("n1", { radius: 9, quality: "high" }, ["radius"])
            graph.moveNode("n1", 40, 60)
            log.append({ id: "a1", scope: "graph", kind: "graph-snapshot", label: "Move node", timestamp: Date.now(), oneShot: false })
            noteTimeline("key", "key J -> tool.spot")

            const result = stopped("call")
            expect(rec().isRecording()).toBe(false)
            expect(result.complete).toBe(true)
            // Moved beside the board under the next free name.
            expect(result.path).toBe(fs().join(dir, "Board take 1.mgr"))
            expect(fs().exists(result.path)).toBe(true)
            expect(fs().exists(fs().join(dir, "writing.mgr"))).toBe(false)

            // A superset of the .mage: the board opens as a board.
            const asBoard = magerie.blobstore!.openReadOnly(result.path)
            expect(asBoard).not.toBe(null)
            expect(JSON.parse(asBoard!.readManifest()!).name).toBe("Board")
            asBoard!.close()

            const input = parsed(result.path, "input")
            expect(input[0].k).toBe("state")
            const kinds = input.map((e) => `${e.k}:${e.e ?? ""}`)
            expect(kinds).toContain("ptr:down")
            expect(kinds).toContain("ptr:up")
            expect(kinds).toContain("key:down")
            expect(kinds).toContain("scroll:")
            const down = input.find((e) => e.k === "ptr" && e.e === "down")!
            expect(down.x).toBe(210)
            expect(down.y).toBe(205)
            const times = input.map((e) => Number(e.t))
            for (let i = 1; i < times.length; i++) expect(times[i] >= times[i - 1]).toBe(true)

            const deltas = parsed(result.path, "deltas")
            const added = deltas.find((d) => d.k === "nodeAdded" && d.node === "n1")!
            expect(added.type).toBe("blur")
            expect((added.params as { radius: number }).radius).toBe(4)
            const params = deltas.find((d) => d.k === "params" && d.node === "n1")!
            expect(params.keys).toEqual(["radius"])
            expect((params.values as { radius: number }).radius).toBe(9)
            const moved = deltas.find((d) => d.k === "nodeMoved" && d.node === "n1")!
            expect([moved.x, moved.y]).toEqual([40, 60])
            const action = deltas.find((d) => d.k === "action")!
            expect([action.e, action.label]).toEqual(["append", "Move node"])

            expect(table(result.path, "take_keyframes").length >= 2).toBe(true)
            const m = meta(result.path)
            expect(m.state).toBe("done")
            expect(m.boardName).toBe("Board")
            expect(m.stoppedBy).toBe("call")
            expect(Number(m.endMs) >= 0).toBe(true)

            const md = timelineMd(result.path)
            expect(md).toContain("Record")
            expect(md).toContain("add blur \"Soften\" at 10,20")
            expect(md).toContain("params on \"Soften\": radius")
            expect(md).toContain("move \"Soften\"")
            expect(md).toContain("Move node")
            expect(md).toContain("key J -> tool.spot")
            expect(md).toContain("Stop")
        } finally {
            graph.release()
            log.release()
        }
    })

    test("every row of every take table is valid JSON, keyframes past the first included", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        const graph = magerie.graph.create()!
        graph.onChange(() => {})
        try {
            expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Board take") }).ok).toBe(true)
            graph.addNode({ id: "k1", type: "blur", x: 10, y: 20, params: { radius: 4 } })
            const checkpoint = (x: number) => rec().note("checkpoint", JSON.stringify({ view: { x, y: 514.5, scale: 1 }, selection: ["k1"], tool: "pointer", subgraphPath: [] }))
            checkpoint(0)
            // Past two keyframe periods: each checkpoint there writes one.
            for (let i = 1; i <= 2; i++) {
                rec()._advanceClockForTests!(10_500)
                magerie.injectHover(100 + i, 100)
                checkpoint(864 + i)
            }
            const path = stopped("call").path
            const keyframes = table(path, "take_keyframes")
            // The liveness half: keyframes with a view, past the first.
            expect(keyframes.length >= 4).toBe(true)
            const bad: string[] = []
            for (const name of ["take_input", "take_deltas", "take_ui", "take_checkpoints", "take_keyframes", "take_params", "take_timeline", "take_cursors", "take_payloads", "take_text", "take_edits"]) {
                for (const row of rec().readTable(path, name) ?? []) {
                    if (typeof row.json !== "string") continue
                    try { JSON.parse(row.json) } catch { bad.push(`${name} seq ${row.seq}: ${row.json.slice(0, 80)}`) }
                }
            }
            expect(bad).toEqual([])
            const views = keyframes.map((k) => (JSON.parse(String(k.json)) as { view: { x: number } | null }).view?.x ?? null)
            expect(views.filter((x) => x !== null)).toEqual([865, 866])

            // Every stored row decodes and encodes back to itself.
            const drift: string[] = []
            for (const name of ["input", "deltas", "ui", "checkpoints", "keyframes"] as const) {
                for (const row of table(path, `take_${name}`)) {
                    const again = rec()._roundTripForTests!(name, String(row.json))
                    if (again === null || JSON.stringify(sorted(JSON.parse(again))) !== JSON.stringify(sorted(JSON.parse(String(row.json))))) {
                        drift.push(`${name} seq ${row.seq}: ${String(row.json).slice(0, 80)} -> ${again?.slice(0, 80)}`)
                    }
                }
            }
            expect(drift).toEqual([])

            // Params are stored once, by hash; rows() hands them back whole.
            const k1 = (k: Record<string, unknown>) =>
                (k.graphs as { nodes: { id: string; params: unknown }[] }[]).flatMap((g) => g.nodes).find((n) => n.id === "k1")
            // The keyframe at Record comes before k1.
            const stored = keyframes.map((k) => k1(JSON.parse(String(k.json)))?.params).filter((p) => p !== undefined)
            expect(stored.length).toBe(keyframes.length - 1)
            expect(stored.filter((h) => typeof h === "string" && /^[0-9a-f]{32}$/.test(h)).length).toBe(stored.length)
            expect(new Set(stored).size).toBe(1)
            expect(table(path, "take_params").filter((r) => r.hash === stored[0]).map((r) => r.json)).toEqual(['{"radius":4}'])
            expect(parsed(path, "keyframes").map((k) => k1(k)?.params).filter((p) => p !== undefined)).toEqual(stored.map(() => ({ radius: 4 })))
        } finally {
            graph.release()
        }
    })

    test("every row kind of the format decodes and encodes back to itself", () => {
        const kinds: [NativeTakeTable, Record<string, unknown>][] = [
            ["input", { t: 1.5, k: "state", x: 12.5, y: 7.25, bs: 1, m: 8, cursor: "pointer", override: "grab", custom: true, focus: "omni-search", w: 1280, h: 800, scale: 2, focused: false }],
            ["input", { t: 2, k: "ptr", e: "move", x: 3, y: 4, b: 0, bs: 0, m: 0 }],
            ["input", { t: 2.5, k: "ptr", e: "down", x: 3.5, y: 4.5, b: 1, bs: 1, m: 2, dev: "pen", p: 0.5, tx: 0.25, ty: -0.5, tw: 90, eraser: true, id: 7, ts: 1234.5, injected: true, ui: true }],
            ["input", { t: 3, k: "key", e: "down", key: "a", code: "KeyA", m: 1, repeat: true, composing: true }],
            ["input", { t: 3.2, k: "key", e: "down", key: "s", code: "KeyS", m: 8, door: "equivalent" }],
            ["input", { t: 3.5, k: "mods", m: 4 }],
            ["input", { t: 4, k: "scroll", dx: 1.5, dy: -2.25, x: 10, y: 20, wheel: true }],
            ["input", { t: 4.5, k: "pinch", mag: 0.125, x: 5, y: 6 }],
            ["input", { t: 5, k: "drop", x: 1, y: 2, files: [{ path: "/a/b c.png", size: 1024, mtime: 1700000000 }] }],
            ["input", { t: 5.5, k: "text", e: "mark", text: "\u3042", focus: "label-input" }],
            ["input", { t: 5.6, k: "key", e: "down", key: "", code: "", m: 0, hidden: true }],
            ["input", { t: 5.7, k: "text", e: "insert", text: "", focus: "term", hidden: true }],
            ["input", { t: 6, k: "cursor", style: "text", override: true }],
            ["input", { t: 6.5, k: "cursor", custom: "ab12", w: 32, h: 32, hx: 4, hy: 5 }],
            ["input", { t: 7, k: "cursor", custom: null }],
            ["input", { t: 7.5, k: "window", w: 1440, h: 900 }],
            ["input", { t: 7.6, k: "focus", in: false }],
            ["input", { t: 7.7, k: "lost" }],
            ["input", { t: 7.8, k: "scale", scale: 1.5 }],
            ["deltas", { t: 8, k: "nodeAdded", g: "g1", node: "n1", type: "blur", label: "Soft", x: 10, y: 20, w: 300, h: -1, rot: 0.5, flags: "hm@frame", params: "0123456789abcdef0123456789abcdef" }],
            ["deltas", { t: 8.5, k: "nodeRemoved", g: "g1", node: "n1" }],
            ["deltas", { t: 9, k: "nodeMoved", g: "g1", node: "n1", x: -4.5, y: 9.25 }],
            ["deltas", { t: 9.5, k: "nodeResized", g: "g1", node: "n1", w: 200, h: 100, rot: 0.125 }],
            ["deltas", { t: 10, k: "nodeRenamed", g: "g1", node: "n1", label: "Hard \"edge\"" }],
            ["deltas", { t: 10.5, k: "nodeFlags", g: "g1", node: "n1", flags: "e" }],
            ["deltas", { t: 11, k: "params", g: "g1", node: "n1", keys: ["radius", "mode"], values: "fedcba9876543210fedcba9876543210" }],
            ["deltas", { t: 11.5, k: "wireAdded", g: "g1", wire: "w1", from: "n1", fromPort: "out", to: "n2", toPort: "in" }],
            ["deltas", { t: 12, k: "wireRemoved", g: "g1", wire: "w1", from: "n1", fromPort: "out", to: "n2", toPort: "in" }],
            ["deltas", { t: 12.5, k: "action", id: "a1", e: "undo", log: "board", kind: "moveNode", scope: "graph", label: "Move node" }],
            ["checkpoints", { t: 13, k: "checkpoint", view: { x: 1.5, y: -2, scale: 0.75 }, selection: ["n1", "n2"], tool: "brush", subgraphPath: ["s1"], rects: { n1: [1, 2, 3, 4], n2: [0, 0, -1, -1] }, wires: 3 }],
            ["checkpoints", { t: 13.5, k: "checkpoint", view: null, selection: [], tool: "pointer", subgraphPath: [], rects: {}, wires: 0 }],
            ["keyframes", { t: 14, k: "keyframe", view: { x: 0, y: 0, scale: 1 }, graphs: [{ id: "g1", nodes: [{ id: "n1", type: "noise", label: "", x: 1, y: 2, w: -1, h: -1, rot: 0, flags: "", params: "0123456789abcdef0123456789abcdef" }], wires: [{ id: "w1", from: "n1", fromPort: "out", to: "n2", toPort: "in" }] }] }],
            ["keyframes", { t: 14.5, k: "keyframe", view: null, graphs: [] }],
            ["ui", { t: 15, k: "paste", what: "files", count: 2, nested: { a: [1, "b"] } }],
        ]
        const drift: string[] = []
        for (const [name, row] of kinds) {
            const json = JSON.stringify(row)
            const again = rec()._roundTripForTests!(name, json)
            if (again === null || JSON.stringify(sorted(JSON.parse(again))) !== JSON.stringify(sorted(row))) drift.push(`${json} -> ${again}`)
        }
        expect(drift).toEqual([])
        // The liveness half: a row the format does not know decodes to null.
        expect(rec()._roundTripForTests!("input", JSON.stringify({ t: 1, k: "teleport" }))).toBe(null)
        expect(rec()._roundTripForTests!("keyframes", JSON.stringify({ t: 1, k: "keyframe", view: null }))).toBe(null)
    })

    test("the readable layer is built from the stored rows: idle, coalesced steps, a change named as it left the node", () => {
        const graph = magerie.graph.create()!
        graph.onChange(() => {})
        try {
            graph.setGraph([{ id: "r1", type: "noise", x: 0, y: 0, label: "Old", params: {} }], [])
            expect(rec().start({ path: fs().join(dir, "readable.mgr") }).ok).toBe(true)
            magerie.injectHover(100, 100)
            // Two scrolls close together: one line, two steps.
            magerie.injectScroll(300, 300, 0, 25)
            magerie.injectScroll(300, 300, 0, 25)
            // Then nothing for 3 s: an idle range.
            rec()._advanceClockForTests!(3000)
            magerie.injectHover(120, 100)
            // One change that renames and moves the node: both lines name it as it is after.
            graph.setGraph([{ id: "r1", type: "noise", x: 50, y: 0, label: "New", params: {} }], [])
            noteTimeline("tool", "tool brush")
            const result = stopped("call")
            const md = timelineMd(result.path)
            expect(md).toContain("scroll (2 steps)")
            expect(/idle 3(\.\d+)? s/.test(md) ? "idle" : md).toBe("idle")
            expect(md).toContain('rename "Old" to "New"')
            expect(md).toContain('move "New"')
            expect(md).toContain("tool brush")

            // Built again from the file alone, the same lines Stop wrote.
            const again = rec()._timelineForTests!(result.path)!
            const stored = table(result.path, "take_timeline").map((r) => ({ t: Number(r.t), kind: String(r.kind), text: String(r.text), count: Number(r.count) }))
            expect(again.lines.map((l) => ({ t: l.t, kind: l.kind, text: l.text, count: l.count }))).toEqual(stored)
            expect(stored.map((l) => l.kind)).toContain("idle")
            // The markdown too, but for its title (the take was renamed at Stop).
            const body = (m: string) => m.split("\n").slice(1).join("\n")
            expect(body(again.markdown)).toBe(body(md))
        } finally {
            graph.release()
        }
    })

    test("a modifier change a key press brings is written at the press's time, so the input stays in time order", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        // No modifiers held when the take starts, whatever ran before.
        magerie.injectKeyboardEvent("up", "k", "KeyK")
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Board take") }).ok).toBe(true)
        // Each press changes the modifiers: the press is held back (it may be
        // the stopping key) while its modifier row is written.
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("down", "k", "KeyK")
        magerie.injectKeyboardEvent("up", "k", "KeyK")
        const input = parsed(stopped("call").path, "input")
        const rows = input.map((e) => ({ k: `${e.k}:${e.e ?? ""}`, t: Number(e.t) }))
        // The liveness half: mods rows ahead of the presses that brought them.
        const pairs = rows.flatMap((r, i) => (r.k === "mods:" && rows[i + 1]?.k === "key:down" ? [[r.t, rows[i + 1].t]] : []))
        expect(pairs.length).toBe(2)
        for (const [mods, press] of pairs) expect(mods).toBe(press)
        for (let i = 1; i < rows.length; i++) expect(rows[i].t >= rows[i - 1].t).toBe(true)
    })

    test("a focus loss is in the take: the window leaving, the drag it cut, the keys it let go, the window back", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        const ends: number[] = []
        mountTestHarness(
            <View testID="rf-host" style={{ width: 300, height: 40, padding: 8 }}>
                <Slider testID="rf-slider" value={10} min={0} max={100} step={1} onChange={() => {}} onChangeEnd={(v) => ends.push(v as number)} />
            </View>,
        )
        const r = getRect("rf-host")
        // The window has focus at Record, the OS's way: on Windows the hidden
        // test window hands the foreground back to whoever is at the machine
        // on its own, so an earlier test can leave it unfocused (seen with
        // nobody at the PC).
        expect(magerie._sendOSFocusForTests(true)).toBe(true)
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Board take") }).ok).toBe(true)
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + r.height / 2 }])
        pointerSequence([{ type: "move", x: r.x + 200, y: r.y + r.height / 2 }])
        expect(magerie._sendOSKeyForTests("KeyA", 0, "down")).toBe(true)
        // Cmd+Tab away and back, the OS's way.
        expect(magerie._sendOSFocusForTests(false)).toBe(true)
        expect(magerie._sendOSFocusForTests(true)).toBe(true)
        flushAll()
        // Liveness: the capture loss ended the slider's drag.
        expect(ends.length).toBe(1)
        const input = parsed(stopped("call").path, "input")
        const state = input.find((e) => e.k === "state")!
        expect(Number(state.scale) > 0).toBe(true)
        expect(state.focused).toBe(true)
        const seq = input.filter((e) => ["focus", "lost", "key"].includes(String(e.k))).map((e) => (e.k === "focus" ? `focus:${e.in}` : e.k === "key" ? `key:${e.e}:${e.code}` : String(e.k)))
        // The away and back the test sent, in order. On Windows the hidden
        // test window then hands the foreground back to whoever is at the
        // machine: a real focus change, which the take keeps after these.
        expect(seq.slice(0, 5)).toEqual(["key:down:KeyA", "focus:false", "lost", "key:up:KeyA", "focus:true"])
        expect(seq.slice(5).every((e) => e.startsWith("focus:")), seq.join(" ")).toBe(true)
    })

    test("a setGraph is diffed into node and wire deltas, on a graph JS never subscribed to", () => {
        // The app pushes its graphs from JS and never subscribes: the take
        // hears them through the registry, not a JS onChange.
        const graph = magerie.graph.create()!
        try {
            graph.setGraph([{ id: "a", type: "noise", x: 0, y: 0, params: { scale: 1 } }], [])
            expect(rec().start({ path: fs().join(dir, "bulk.mgr") }).ok).toBe(true)
            graph.setGraph([
                { id: "a", type: "noise", x: 0, y: 0, params: { scale: 2 } },
                { id: "b", type: "blur", x: 300, y: 0, label: "Blur" },
            ], [{ id: "w1", fromNodeId: "a", fromPortId: "out", toNodeId: "b", toPortId: "in" }])
            const result = stopped("call")
            expect(result.path).toBe(fs().join(dir, "bulk.mgr"))
            const deltas = parsed(result.path, "deltas")
            expect(deltas.some((d) => d.k === "nodeAdded" && d.node === "b")).toBe(true)
            const p = deltas.find((d) => d.k === "params" && d.node === "a")!
            expect((p.values as { scale: number }).scale).toBe(2)
            expect(deltas.some((d) => d.k === "wireAdded" && d.wire === "w1" && d.from === "a" && d.to === "b")).toBe(true)
            expect(deltas.some((d) => d.k === "nodeAdded" && d.node === "a")).toBe(false)
        } finally {
            graph.release()
        }
    })

    test("a push diffs by each node's content hash: the same push writes nothing, params a lone edit changed and a push put back are written back", () => {
        const graph = magerie.graph.create()!
        const nodes = (scale: number, withB = true) => [
            { id: "a", type: "noise", x: 0, y: 0, params: { scale, seed: 3 } },
            ...(withB ? [{ id: "b", type: "blur", x: 300, y: 0, params: { radius: 4 } }] : []),
        ]
        const wires = [{ id: "w1", fromNodeId: "a", fromPortId: "out", toNodeId: "b", toPortId: "in" }]
        try {
            graph.setGraph(nodes(1), wires)
            expect(rec().start({ path: fs().join(dir, "hash.mgr") }).ok).toBe(true)
            graph.setGraph(nodes(1), wires)
            // A lone edit (not a push): the next push's hash is not the one
            // the mirror read, so the push that puts scale 1 back compares.
            expect(graph.setNodeParams("a", { scale: 5, seed: 3 })).toBe(true)
            graph.setGraph(nodes(1), wires)
            graph.setGraph(nodes(1), wires)
            graph.setGraph(nodes(1, false), [])
            const rows = parsed(stopped("call").path, "deltas").filter((d) => d.k !== "action")
            expect(rows.map((d) => [d.k, d.node ?? d.wire, (d.values as { scale?: number } | undefined)?.scale ?? null])).toEqual([
                ["params", "a", 5],
                ["params", "a", 1],
                ["nodeRemoved", "b", null],
                ["wireRemoved", "w1", null],
            ])
        } finally {
            graph.release()
        }
    })

    test("an undo journal JS never subscribed to is in the take", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        const log = magerie.actionLog!.create()!
        try {
            expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Board take") }).ok).toBe(true)
            // Liveness: the journal took the record.
            expect(log.append({ id: "u1", scope: "graph", kind: "graph-snapshot", label: "Nudge", timestamp: Date.now(), oneShot: false })).toBe(true)
            const actions = parsed(stopped("call").path, "deltas").filter((d) => d.k === "action" && d.id === "u1")
            expect(actions.map((a) => a.label)).toEqual(["Nudge"])
        } finally {
            log.release()
        }
    })

    test("presses on the panel stay out; a press that stops ends the take at its down", () => {
        expect(rec().start({ path: fs().join(dir, "panel.mgr") }).ok).toBe(true)
        rec().setPanelRect(10, 700, 120, 40)
        gesture().down(400, 400).up().run()
        // On the panel: the press and its release are the panel's.
        magerie.injectHover(50, 720)
        gesture().down(50, 720).up().run()
        const stopAt = rec().nowMs()
        const result = stopped("press")
        const input = parsed(result.path, "input")
        const downs = input.filter((e) => e.k === "ptr" && e.e === "down")
        expect(downs.length).toBe(1)
        expect(downs[0].x).toBe(400)
        // A hover over the panel is kept, marked so a replay keeps it off the board.
        expect(input.some((e) => e.k === "ptr" && e.e === "move" && e.ui === true)).toBe(true)
        expect(result.counts.onPanel).toBe(2)
        expect(result.stoppedBy).toBe("press")
        expect(result.endMs <= stopAt).toBe(true)
        const md = timelineMd(result.path)
        expect(md.trim().endsWith("```")).toBe(true)
        expect(md).toContain("Stop")
    })

    test("the key that starts a take and the key that stops it are not in it", () => {
        // Down before Record: its release is the starting key's, not the take's.
        magerie.injectKeyboardEvent("down", "r", "KeyR", primaryModifier())
        expect(rec().start({ path: fs().join(dir, "keys.mgr") }).ok).toBe(true)
        magerie.injectKeyboardEvent("up", "r", "KeyR", primaryModifier())
        magerie.injectKeyboardEvent("down", "j", "KeyJ")
        magerie.injectKeyboardEvent("up", "j", "KeyJ")
        // The stopping key: its down is the end, and it is dropped.
        magerie.injectKeyboardEvent("down", "r", "KeyR", primaryModifier())
        const result = stopped("key")
        const keys = parsed(result.path, "input").filter((e) => e.k === "key")
        expect(keys.map((e) => `${e.e} ${e.code}`)).toEqual(["down KeyJ", "up KeyJ"])
        expect(result.counts.keys).toBe(2)
        expect(result.stoppedBy).toBe("key")
    })

    test("a chord the OS routes as a key equivalent is in the take once", () => {
        expect(rec().start({ path: fs().join(dir, "oskey.mgr") }).ok).toBe(true)
        // The Mac sends Cmd chords through performKeyEquivalent: (the menu,
        // then the keybindings) before keyDown:; Windows through the window
        // procedure. Either way the take holds one press and one release.
        expect(magerie._sendOSKeyForTests("KeyJ", primaryModifier(), "press")).toBe(true)
        const result = stopped("call")
        const keys = parsed(result.path, "input").filter((e) => e.k === "key" && e.code === "KeyJ")
        expect(keys.map((e) => e.e)).toEqual(["down", "up"])
        // The Mac's press says its door, so a replay can send it to the menu
        // bar first; the release comes through keyUp: as any key's does.
        expect(keys.map((e) => e.door ?? "")).toEqual(isWindowsPlatform() ? ["", ""] : ["equivalent", ""])
    })

    test("a second take beside the same board takes the next number", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        const beside = fs().join(dir, "Board take")
        for (const name of ["one.mgr", "two.mgr"]) {
            expect(rec().start({ path: fs().join(dir, name), cloneFrom: board, saveBeside: beside }).ok).toBe(true)
            stopped("call")
        }
        expect(fs().exists(fs().join(dir, "Board take 1.mgr"))).toBe(true)
        expect(fs().exists(fs().join(dir, "Board take 2.mgr"))).toBe(true)
    })

    test("a take never writes over another's file: its own name at Record, the next free number beside the board", () => {
        const board = fs().join(dir, "Board.mage")
        makeBoard(board)
        // Another window's take, live, under the same name; another's take
        // beside the board as number 1.
        const theirs = fs().join(dir, "same second.mgr")
        const theirsBeside = fs().join(dir, "Board take 1.mgr")
        for (const p of [theirs, theirsBeside]) expect(fs().writeFile(p, "theirs").ok).toBe(true)
        const started = rec().start({ path: theirs, cloneFrom: board, saveBeside: fs().join(dir, "Board take") })
        expect(started.ok).toBe(true)
        if (started.ok) expect(started.path).toBe(fs().join(dir, "same second 2.mgr"))
        const result = stopped("call")
        expect(result.path).toBe(fs().join(dir, "Board take 2.mgr"))
        for (const p of [theirs, theirsBeside]) {
            const read = fs().readFile(p)
            expect(read.ok ? read.value : read.error.message).toBe("theirs")
        }
        // A board JS bakes goes in a file reserved the same way (the take
        // above moved beside the board, so its name is free again).
        const reserved = [rec().reserve(theirs), rec().reserve(theirs)].map((r) => (r.ok ? r.path : r.error))
        expect(reserved).toEqual([fs().join(dir, "same second 2.mgr"), fs().join(dir, "same second 3.mgr")])
    })

    test("the board is cloned on the writer thread: a board that cannot be read fails the take there, and leaves no file", async () => {
        const path = fs().join(dir, "gone.mgr")
        let ended: NativeTakeResult | null = null
        const started = rec().start({ path, cloneFrom: fs().join(dir, "missing.mage") }, (r) => { ended = r })
        // Start returns at once: the copy has not been tried on this thread.
        expect(started.ok).toBe(true)
        await settle("the take fails", () => !rec().isRecording(), { pump: "wall", budgetMs: 5000 })
        rec()._finishEndingForTests!()
        await settle("the take ends", () => ended !== null, { pump: "wall", budgetMs: 5000 })
        expect(ended!.path).toBe("")
        expect(ended!.complete).toBe(false)
        expect(ended!.error ?? "").toContain("cannot copy the board")
        expect(fs().exists(path)).toBe(false)
    })

    test("a file that holds a take already is refused, and a take never starts twice", () => {
        const path = fs().join(dir, "once.mgr")
        expect(rec().start({ path }).ok).toBe(true)
        const again = rec().start({ path: fs().join(dir, "other.mgr") })
        expect(again.ok).toBe(false)
        stopped("call")
        const reuse = rec().start({ path })
        expect(reuse.ok).toBe(false)
        if (!reuse.ok) expect(reuse.error).toContain("holds a take already")
    })
})

describe("Record Mode: a take on the board's App", () => {
    let board = ""
    beforeEach(() => {
        dir = freshDir()
        board = fs().join(dir, "Intro.mage")
        makeBoard(board)
        _setTakesFolderForTests(fs().join(dir, "takes"))
        setRecordHost({
            getBoard: () => ({ filePath: board, name: "Intro", dirty: false }),
            bakeBoard: bakeNow(makeBoard),
            getUiState: () => ({ view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            ...noReplayEdits,
        })
        setRecordState({ lastTake: null, error: null })
    })
    afterEach(() => {
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
    })

    function Harness() {
        return (
            <ThemeProvider>
                <RecorderPanel />
            </ThemeProvider>
        )
    }

    test("a take is saved beside the board, with what was pressed on it", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        await flushAll()
        expect([getRecordState().recording, rec().isRecording()]).toEqual([true, true])
        gesture().down(640, 300).up().run()
        stopTake("call")
        await flushAll()
        // The writer finishes the file off the main thread; then lastTake.
        rec()._finishEndingForTests!()
        const take = getRecordState().lastTake!
        expect(getRecordState().recording).toBe(false)
        expect(take.path).toBe(fs().join(dir, "Intro take 1.mgr"))
        const downs = parsed(take.path, "input").filter((e) => e.k === "ptr" && e.e === "down")
        expect(downs.map((d) => [d.x, d.y])).toEqual([[640, 300]])
        expect(meta(take.path).boardName).toBe("Intro")
    })

    test("an idle take draws no frame and writes no checkpoint: nothing on the board shows it", async () => {
        const counters = () => magerie.getActivityCounters()!
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        await flushAll()
        expect(rec().isRecording()).toBe(true)
        await wallSleep(300)
        flushAll()
        const before = counters()
        const outside0 = magerie._frameLoopCountsForTests()
        const t0 = Date.now()
        while (Date.now() - t0 < 2300) {
            await wallSleep(50)
            flushAll()
        }
        const after = counters()
        // The window's own changes (another app taking focus, #1112) and agent
        // requests draw frames that are not the take's.
        const outside = (magerie._frameLoopCountsForTests().windowEvents - outside0.windowEvents)
            + (after.agentRequestUpdates - before.agentRequestUpdates)
        const frames = after.framesRendered - before.framesRendered - outside
        expect(frames <= 0 ? "none" : `${frames} frames in 2.3 s`).toBe("none")
        stopTake("call")
        const take = rec()._finishEndingForTests!()!
        // Nothing happened: the checkpoints at Record and at Stop only. A
        // row the OS sent meanwhile (the Windows test window handing the
        // foreground back) is activity, and may add one a second.
        const came = parsed(take.path, "input").filter((e) => e.k !== "state")
        const seconds = new Set(came.map((e) => Math.floor(Number(e.t) / 1000))).size
        expect(table(take.path, "take_checkpoints").length - 2 <= seconds, came.map((e) => `${e.t}:${e.k}`).join(" ")).toBe(true)
    })

    test("a checkpoint follows activity, at most once a second", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const t0 = Date.now()
        let x = 100
        while (Date.now() - t0 < 2600) {
            magerie.injectHover((x += 3), 200)
            advanceFrames(1)
            await wallSleep(40)
        }
        stopTake("call")
        const take = rec()._finishEndingForTests!()!
        const times = table(take.path, "take_checkpoints").map((r) => Number(r.t))
        // Record, two or three in 2.6 s of moves, and Stop.
        expect(times.length >= 4 && times.length <= 5 ? "paced" : JSON.stringify(times)).toBe("paced")
        for (let i = 2; i < times.length - 1; i++) expect(times[i] - times[i - 1] >= 1000).toBe(true)
    })

    test("an unsaved board is baked into the take instead of cloned", async () => {
        let baked = ""
        setRecordHost({
            getBoard: () => ({ filePath: board, name: "Intro", dirty: true }),
            bakeBoard: bakeNow((path) => { baked = path; makeBoard(path) }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            ...noReplayEdits,
        })
        expect(startTake("call")).toBe(true)
        expect(baked.endsWith("Intro.mgr")).toBe(true)
        // The board lands on the bake's first poll, a frame on.
        advanceFrames(1)
        stopTake("call")
        rec()._finishEndingForTests!()
        expect(fs().exists(getRecordState().lastTake!.path)).toBe(true)
    })

    test("a take mints its ids and seeds from its own stream, and its replay from the start mints the same ones", () => {
        expect(takeToken("stroke"), "before Record: the board's own random ids").toBe(null)
        expect(startTake("call")).toBe(true)
        const minted = [takeToken("stroke"), takeToken("stroke"), takeToken("layer")]
        // The board's clock is take time from the take's epoch.
        const recordedAt = boardNow() - rec().status()!.elapsedMs
        stopTake("call")
        expect(takeToken("stroke"), "after Stop").toBe(null)
        const take = rec()._finishEndingForTests!()!
        const salt = meta(take.path).takeSalt
        expect(salt.length).toBe(16)
        const epoch = Number(meta(take.path).boardClockEpochMs)
        expect(Math.abs(recordedAt - epoch) < 1).toBe(true)
        // The settings the replay runs on, and none of the person's files.
        const settings = JSON.parse(meta(take.path).settings) as Record<string, unknown>
        expect(Object.keys(settings).length > 10 && !("recentDocuments" in settings)).toBe(true)
        // A second take on the same board mints its own.
        expect(startTake("call")).toBe(true)
        const second = takeToken("stroke")
        stopTake("call")
        expect(meta(rec()._finishEndingForTests!()!.path).takeSalt === salt).toBe(false)
        expect(second === minted[0]).toBe(false)
        expect(openReplayWindow(take.path, fs().join(dir, "replays")).ok).toBe(true)
        try {
            expect(playReplay({ rate: 0 })).toBe(true)
            expect([takeToken("stroke"), takeToken("stroke"), takeToken("layer")]).toEqual(minted)
            expect(boardNow()).toBe(epoch + rec().playStatus()!.nowMs)
        } finally {
            closeReplayWindow({ discard: true })
        }
        expect(takeToken("stroke"), "the window is a board again").toBe(null)
    })
})

describe("Record Mode: a take survives what goes wrong", () => {
    let board = ""
    beforeEach(() => {
        dir = freshDir()
        board = fs().join(dir, "Intro.mage")
        makeBoard(board)
        _setTakesFolderForTests(fs().join(dir, "takes"))
        setRecordHost({
            getBoard: () => ({ filePath: board, name: "Intro", dirty: false }),
            bakeBoard: bakeNow(makeBoard),
            getUiState: () => ({ view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            ...noReplayEdits,
        })
        setRecordState({ lastTake: null, error: null })
    })
    afterEach(() => {
        rec()._failWritesForTests!(false)
        rec()._setChunkBytesForTests!(0)
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
    })

    function Harness() {
        return (
            <ThemeProvider>
                <RecorderPanel />
            </ThemeProvider>
        )
    }

    /** The take's rows reached the file (the writer commits every 200 ms). */
    async function landed(what: string, rows: () => number): Promise<void> {
        await settle(what, () => {
            try { return rows() > 0 } catch { return false }
        }, { pump: "wall", budgetMs: 5000 })
    }

    test("a payload over the chunk size goes in whole, a chunk at a time, and the same bytes again once", () => {
        rec()._setChunkBytesForTests!(1000)
        const bytes = new Uint8Array(3500)
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff
        const file = fs().join(dir, "big.bin")
        expect(fs().writeFileBuffer(file, bytes.buffer).ok).toBe(true)
        expect(rec().start({ path: fs().join(dir, "chunks.mgr") }).ok).toBe(true)
        rec().addPayload({ kind: "pasteFile", name: "big.bin", path: file })
        rec().addPayload({ kind: "pasteFile", name: "again.bin", path: file })
        rec().addPayload({ kind: "pasteText", text: "x".repeat(2500) })
        const result = stopped("call")
        expect(result.complete).toBe(true)
        const payloads = table(result.path, "take_payloads")
        expect(payloads.map((p) => [p.name, Number(p.size)])).toEqual([["big.bin", 3500], ["again.bin", 3500], ["", 2500]])
        const chunks = table(result.path, "take_chunks")
        const of = (hash: unknown) => chunks.filter((c) => c.hash === hash).map((c) => [Number(c.n), Number(c.data)])
        // 3500 bytes: three full chunks and the rest, stored once for both pastes.
        expect(payloads[0].hash).toBe(payloads[1].hash)
        expect(of(payloads[0].hash)).toEqual([[0, 1000], [1, 1000], [2, 1000], [3, 500]])
        expect(of(payloads[2].hash)).toEqual([[0, 1000], [1, 1000], [2, 500]])
        expect(chunks.length).toBe(7)
    })

    test("a write the disk refuses stops the take at once and says so; the file keeps what reached it", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        magerie.injectHover(100, 100)
        await landed("the first rows", () => table(path, "take_input").length)
        rec()._failWritesForTests!(true)
        magerie.injectHover(140, 100)
        await settle("the take stops", () => !rec().isRecording(), { pump: "wall", budgetMs: 5000 })
        rec()._failWritesForTests!(false)
        rec()._finishEndingForTests!()
        await flushAll()
        const state = getRecordState()
        expect(state.recording).toBe(false)
        expect(state.lastTake!.complete).toBe(false)
        expect(state.lastTake!.stoppedBy).toBe("failure")
        expect(/^Take stopped: the disk is full\. Saved up to 0:\d\d\.$/.test(state.error ?? "") ? "said" : state.error).toBe("said")
        // What reached the file before the refusal is there, and readable.
        const input = parsed(state.lastTake!.path, "input")
        expect(input.some((e) => e.k === "ptr" && e.x === 100)).toBe(true)
        expect(meta(state.lastTake!.path).state === "done").toBe(false)
    })

    // Cold review finding 7: a pass wrote its rows, then its payloads, so a
    // crash or a full disk part way through a large file kept the paste note
    // and lost its bytes.
    test("a payload the disk refuses takes the note that names it with it: no paste row without its bytes", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        magerie.injectHover(100, 100)
        await landed("the first rows", () => table(path, "take_input").length)
        rec()._failNextPayloadForTests!()
        // As session.ts notes a paste: its payloads, then the note.
        expect(rec().addPayload({ kind: "pasteText", name: "", text: "hello" }) > 0).toBe(true)
        rec().note("ui", JSON.stringify({ k: "paste", what: "text" }))
        await settle("the take stops", () => !rec().isRecording(), { pump: "wall", budgetMs: 5000 })
        rec()._finishEndingForTests!()
        await flushAll()
        const take = getRecordState().lastTake!
        expect(take.complete).toBe(false)
        // Liveness: what came before the refusal is there.
        expect(parsed(take.path, "input").some((e) => e.k === "ptr" && e.x === 100)).toBe(true)
        expect({ notes: parsed(take.path, "ui").filter((u) => u.k === "paste").length, payloads: table(take.path, "take_payloads").length }).toEqual({ notes: 0, payloads: 0 })
    })

    // Cold review finding 4: the writer reads a pasted file later, on its own
    // thread, and stored 0 bytes for one gone by then in a take marked complete.
    test("a pasted file gone before the writer reads it: the take is saved incomplete, names it, and keeps no bytes for it", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const dir = magerie.fs.dirname(rec().status()!.path)
        const kept = magerie.fs.join(dir, "kept.txt")
        expect(magerie.fs.writeFile(kept, "kept bytes").ok).toBe(true)
        // Gone by the time the writer thread reads it (here, gone already).
        const gone = magerie.fs.join(dir, "moved-away.png")
        expect(rec().addPayload({ kind: "pasteFile", name: "kept.txt", path: kept })).toBeGreaterThan(0)
        expect(rec().addPayload({ kind: "pasteFile", name: "moved-away.png", path: gone })).toBeGreaterThan(0)
        stopTake("call")
        rec()._finishEndingForTests!()
        await flushAll()
        const state = getRecordState()
        expect(state.lastTake!.complete).toBe(false)
        expect(state.lastTake!.failed ?? false).toBe(false)
        expect(state.lastTake!.lost).toEqual(["moved-away.png"])
        expect(state.error).toBe("Saved. A pasted file could not be read: moved-away.png.")
        expect(meta(state.lastTake!.path).state).toBe("incomplete")
        const rows = table(state.lastTake!.path, "take_payloads")
        expect(rows.map((r) => [r.name, r.size])).toEqual([["kept.txt", 10], ["moved-away.png", -1]])
    })

    test("a disk that cannot keep up fails the take loudly instead of growing the queue without bound", async () => {
        let ended: NativeTakeResult | null = null
        // A queue cap a few rows deep.
        rec()._setQueueCapForTests!(2048)
        try {
            expect(rec().start({ path: fs().join(dir, "slow.mgr") }, (r) => { ended = r }).ok).toBe(true)
            // Liveness: the rows go to the take until the cap.
            for (let i = 0; i < 200 && rec().isRecording(); i++) magerie.injectHover(100 + i, 100)
            await settle("the take fails", () => !rec().isRecording(), { pump: "wall", budgetMs: 5000 })
        } finally {
            rec()._setQueueCapForTests!(0)
        }
        rec()._finishEndingForTests!()
        await settle("the take ends", () => ended !== null, { pump: "wall", budgetMs: 5000 })
        expect(ended!.stoppedBy).toBe("failure")
        expect(ended!.complete).toBe(false)
        expect(ended!.error ?? "").toContain("the disk cannot keep up")
    })

    test("a take a crash cut short is finished at the next launch from its rows", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        magerie.injectHover(100, 100)
        gesture().down(300, 300).up().run()
        await landed("the rows", () => table(path, "take_input").filter((r) => r.kind === "ptr").length)
        // A take this process still writes is never taken for a crashed one.
        expect(rec().recover(fs().join(dir, "takes"))).toEqual([])
        rec()._abandonForTests!()
        // The next launch: this window knows of no take.
        stopTake("call")
        expect(meta(path).state).toBe("recording")
        // Its identity was written at Record, so it survived.
        expect(meta(path).boardName).toBe("Intro")

        // Off the main thread: the call returns before the take is finished.
        let finished: NativeTakeResult[] | null = null
        void recoverTakes().then((r) => { finished = r })
        expect(finished).toBe(null)
        await settle("the recovery lands", () => finished !== null, { pump: "wall", budgetMs: 10000 })
        await flushAll()
        const recovered: NativeTakeResult[] = finished ?? []
        expect(recovered.length).toBe(1)
        const take = recovered[0]
        expect([take.stoppedBy, take.complete, take.path]).toEqual(["crash", true, fs().join(dir, "Intro take 1.mgr")])
        expect(take.endMs >= 0).toBe(true)
        const m = meta(take.path)
        expect([m.state, m.boardName, m.stoppedBy]).toEqual(["recovered", "Intro", "crash"])
        const md = timelineMd(take.path)
        expect(md).toContain("Record")
        expect(md).toContain("Stop")
        expect(getRecordState().error).toBe(null)
        // Recovered once: the next look finds nothing.
        expect(rec().recover(fs().join(dir, "takes"))).toEqual([])
    })

    test("another instance's launch leaves a take this one writes alone, and recovers it once its writer is killed (#1123)", async () => {
        mountTestHarness(<Harness />)
        await flushAll()
        expect(startTake("call")).toBe(true)
        const path = rec().status()!.path
        const takes = fs().join(dir, "takes")
        gesture().down(300, 300).up().run()
        await landed("the rows", () => table(path, "take_input").filter((r) => r.kind === "ptr").length)
        // Another instance's launch: the take is not its own, and its lock
        // is held, so the take stays as it is.
        expect(rec()._recoverAsAnotherInstanceForTests!(takes)).toEqual([])
        expect(meta(path).state).toBe("recording")
        // Liveness: the writer goes on writing into it after that look.
        const before = table(path, "take_input").length
        magerie.injectHover(120, 120)
        gesture().down(320, 320).up().run()
        await landed("rows after the look", () => table(path, "take_input").length - before)
        // Killed: the OS drops the writer's lock, so the other instance
        // finishes it.
        rec()._abandonForTests!()
        stopTake("call")
        const recovered = rec()._recoverAsAnotherInstanceForTests!(takes)
        expect(recovered.map((r) => [r.stoppedBy, r.complete])).toEqual([["crash", true]])
        expect(meta(recovered[0].path).state).toBe("recovered")
        expect(fs().exists(`${path}.lock`)).toBe(false)
    })
})

describe("Record Mode: results from outside, for a replay to supply", () => {
    beforeEach(() => {
        dir = freshDir()
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        magerie.copyToClipboard("")
    })

    function payloads(path: string): Row[] {
        return table(path, "take_payloads")
    }

    describeIf(TERMINAL, "a terminal", () => {
        test("its output is in the take as the screen parsed it, one payload a drain, named by its session", async () => {
            expect(rec().start({ path: fs().join(dir, "term.mgr") }).ok).toBe(true)
            const id = magerie.terminal.createSession(80, 24)
            try {
                noteTerminalSession("term-node", id)
                // The engine writes the board-control banner as output; the
                // shell's prompt follows.
                await settle("output on the screen", () => (magerie.terminal.debugGetScreenText(id) ?? "").trim().length > 0, { pump: "wall", budgetMs: 10000 })
                const result = stopped("call")
                const rows = payloads(result.path).filter((p) => p.kind === "terminal")
                expect(rows.length > 0).toBe(true)
                expect(rows.every((p) => p.name === id)).toBe(true)
                const bytes = rows.reduce((n, p) => n + Number(p.size), 0)
                expect(bytes >= BANNER_PREFIX.length).toBe(true)
                const notes = parsed(result.path, "ui")
                expect(notes.some((n) => n.k === "terminal" && n.node === "term-node" && n.session === id)).toBe(true)
            } finally {
                noteTerminalSession("term-node", "")
                magerie.terminal.killSession(id)
            }
        })

        test("a take names the terminals already running when it starts", () => {
            noteTerminalSession("early-node", "term-early")
            _setTakesFolderForTests(dir)
            setRecordHost({
                getBoard: () => ({ filePath: "", name: "Untitled", dirty: true }),
                bakeBoard: bakeNow(makeBoard),
                getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
                setView: () => {},
                ...noReplayEdits,
            })
            try {
                expect(startTake("call")).toBe(true)
                advanceFrames(1)
                stopTake("call")
                rec()._finishEndingForTests!()
                const note = parsed(getRecordState().lastTake!.path, "ui").find((n) => n.k === "terminals")!
                expect((note.sessions as Record<string, string>)["early-node"]).toBe("term-early")
            } finally {
                noteTerminalSession("early-node", "")
                setRecordHost(null)
                _setTakesFolderForTests(null)
            }
        })
    })

    describeIf(TERMINAL && !isWindowsPlatform(), "a terminal's password prompt", () => {
        test("keys typed at a password prompt keep their time, not their keys; the shell's own line keeps both", { timeout: 30000 }, async () => {
            const id = magerie.terminal.createSession(60, 12)
            const screen = () => magerie.terminal.debugGetScreenText(id) ?? ""
            mountTestHarness(
                <View style={{ flex: 1 }}>
                    <magerie-terminal testID="rec-term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>,
            )
            try {
                await settle("shell prompt", () => hasPrompt(screen()), { pump: "wall", budgetMs: 10000 })
                magerie.setFocusByTestId("rec-term")
                // A shell's line editor turns echo off too: not a password prompt.
                expect(magerie.terminal.getStatus(id)!.secretInput).toBe(0)
                expect(rec().start({ path: fs().join(dir, "term.mgr") }).ok).toBe(true)
                const command = "read -s pw && echo len${#pw}"
                for (const ch of command) pressKey(ch, ch)
                pressKey("Enter", "Enter")
                await settle("the prompt reads a secret", () => magerie.terminal.getStatus(id)!.secretInput === 1, { pump: "wall", budgetMs: 10000 })
                for (const ch of "hunter2") pressKey(ch, ch)
                pressKey("Enter", "Enter")
                // Liveness: the shell read the secret.
                await settle("the shell read it", () => /len7/.test(screen()), { pump: "wall", budgetMs: 10000 })
                const downs = parsed(stopped("call").path, "input").filter((e) => e.k === "key" && e.e === "down")
                const hidden = downs.filter((e) => e.hidden === true)
                expect(hidden.length).toBe(8)
                expect(hidden.every((e) => e.key === "" && e.code === "")).toBe(true)
                expect(downs.filter((e) => e.hidden !== true).map((e) => (e.key === "Enter" ? "\n" : e.key)).join("")).toBe(command + "\n")
            } finally {
                magerie.terminal.killSession(id)
            }
        })
    }, { platformGated: isWindowsPlatform() })

    describeIf(TERMINAL, "a terminal in a talk's take", () => {
        test("it says that something was typed, and when: no key, no text, no output", { timeout: 30000 }, async () => {
            const id = magerie.terminal.createSession(60, 12)
            const screen = () => magerie.terminal.debugGetScreenText(id) ?? ""
            mountTestHarness(
                <View style={{ flex: 1 }}>
                    <magerie-terminal testID="rec-term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>,
            )
            try {
                await settle("the terminal says something", () => screen().trim().length > 0, { pump: "wall", budgetMs: 10000 })
                magerie.setFocusByTestId("rec-term")
                expect(magerie.getFocusedTestId()).toBe("rec-term")
                expect(rec().start({ path: fs().join(dir, "light.mgr"), light: true }).ok).toBe(true)
                for (const ch of "hunter2") pressKey(ch, ch)
                await settle("the shell shows it", () => screen().includes("hunter2"), { pump: "wall", budgetMs: 10000 })
                rec()._advanceClockForTests!(1500)
                pressKey("x", "KeyX")
                const path = stopped("call").path
                const keys = parsed(path, "input").filter((e) => e.k === "key")
                expect(keys.length).toBeGreaterThan(0)
                expect(keys.every((e) => e.hidden === true && e.key === "" && e.code === "")).toBe(true)
                const typed = parsed(path, "ui").filter((e) => e.k === "voice" && e.do === "typed")
                expect(typed.length).toBe(2)
                expect(Math.abs((typed[1].at as number) - (typed[1].t as number))).toBeLessThan(1)
                expect(payloads(path).filter((p) => p.kind === "terminal").length).toBe(0)
            } finally {
                magerie.terminal.killSession(id)
            }
        })
    })

    describeIf(TERMINAL && isWindowsPlatform(), "a terminal on Windows", () => {
        test("ConPTY cannot say when a password prompt reads, so nothing typed into a terminal is kept", async () => {
            const id = magerie.terminal.createSession(60, 12)
            mountTestHarness(
                <View style={{ flex: 1 }}>
                    <magerie-terminal testID="rec-term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>,
            )
            try {
                expect(magerie.terminal.getStatus(id)!.secretInput).toBe(-1)
                magerie.setFocusByTestId("rec-term")
                // Liveness: the terminal took the focus the keys go to.
                expect(magerie.getFocusedTestId()).toBe("rec-term")
                expect(rec().start({ path: fs().join(dir, "term.mgr") }).ok).toBe(true)
                pressKey("x", "KeyX")
                const downs = parsed(stopped("call").path, "input").filter((e) => e.k === "key" && e.e === "down")
                expect(downs.length).toBe(1)
                expect(downs[0].hidden).toBe(true)
                expect(downs[0].code).toBe("")
            } finally {
                magerie.terminal.killSession(id)
            }
        })
    }, { platformGated: !isWindowsPlatform() })

    test("a pasted clipboard image's bytes and the clipboard the paste read are in the take", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
        advanceFrames(2)
        const png = writePng("record-paste.png")
        magerie._setClipboardForTests?.({ text: "", types: ["public.png"] })
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (dest: string) => {
            const r = magerie.fs.readFileBuffer(png)
            return r.ok && magerie.fs.writeFileBuffer(dest, r.value).ok ? dest : ""
        })
        expect(rec().start({ path: fs().join(dir, "paste.mgr") }).ok).toBe(true)
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        advanceFrames(2)
        const result = stopped("call")
        const rows = payloads(result.path)
        const image = rows.find((p) => p.kind === "pasteImage")!
        expect(image.mime).toBe("image/png")
        expect(Number(image.size)).toBe(RED_PIXEL_PNG.length / 2)
        const clip = rows.find((p) => p.kind === "pasteClip")!
        expect(clip.name).toBe("image")
        expect(Number(clip.size) > 0).toBe(true)
        const note = parsed(result.path, "ui").find((n) => n.k === "paste")!
        expect(note.what).toBe("image")
        expect(note.clip).toBe(Number(clip.seq))
    })

    test("a Webpage node's render is in the take as the PNG it drew, with its address and size", async () => {
        _setWebpageTestHtmlForTests("<!doctype html><style>html,body{margin:0;height:100%;background:#00ff00}</style><title>Green</title>")
        try {
            expect(rec().start({ path: fs().join(dir, "web.mgr") }).ok).toBe(true)
            const node = createGraphNode({ type: "webpage", id: "page", x: 40, y: 40 })
            node.width = 320
            node.height = 200
            node.params = { ...node.params, url: "https://green.test" }
            askToStartOnMount(node.id)
            const renders: unknown[] = []
            mountTestHarness(
                <NodeGraphTestWrapper
                    initialGraph={{ nodes: [node], connections: [] }}
                    onAction={(a: NodeGraphAction) => { if (a.type === "paramChange" && a.paramKey === "render") renders.push(a.value) }}
                />,
            )
            advanceFrames(2)
            await settle("the render", () => renders.length > 0, { pump: "wall", budgetMs: 15000 })
            const result = stopped("call")
            const web = payloads(result.path).find((p) => p.kind === "web")!
            expect(web.name).toBe("https://green.test")
            expect(web.mime).toBe("image/png")
            expect(Number(web.size) > 0).toBe(true)
            const note = parsed(result.path, "ui").find((n) => n.k === "web")!
            expect([note.node, note.url, note.width, note.title, note.payload]).toEqual(["page", "https://green.test", 320, "Green", Number(web.seq)])
        } finally {
            _setWebpageTestHtmlForTests(null)
        }
    })
})
