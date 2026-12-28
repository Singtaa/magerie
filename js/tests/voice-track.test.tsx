// The track (docs/design/voice-notes.md section 10.2g): everything a note
// recorded while the mic was on, for an agent's script, never its context.
// The cursor about 20 times a second and every laser point,
// each timed, as a node id and a place on its picture; each clip's play,
// pause and seek, so its playhead at any ms is exact, a Monitor's clips (an
// Audio Source's too) at their own times; a picture at each laser release.
// The note stays small: the words, Magerie's guess at each mark, each laser
// stroke inline with the words round it (people often underline or circle
// with no pointing word), the changes and a pointer to the track. The track
// answers `--at` and `--over` in a line or two, and `--track` writes it whole
// for a script. `--plain` leaves Magerie's guesses out, to test the marks
// against the raw track.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import {
    createTrackRecorder, findMarks, markedText, parseVoiceTime, playheadAt, saveVoiceNote,
} from "../src/voice"
import type { TrackRecorder, VoiceHost, VoiceTrack, VoiceWord } from "../src/voice"
import { _deliverVoiceNoteForTests, _dropVoiceNotesForTests, _laserKindForTests as laserKind } from "../src/voice/testing"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, getRect, elementExists } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

const SOURCE = "/Users/artist/Pictures/wow-ui-2026-12-15.png"

let tool = "pointer"
let clock = 0
/** The players live now, as the store would list them. */
let players: { node: string; time: number; duration: number; playing: boolean; fps: number }[] = []
let tell: ((e: { node: string; kind: "play" | "pause" | "seek"; time: number }) => void) | null = null

function mountBoard(): { host: VoiceHost; picture: { x: number; y: number; width: number; height: number } } {
    const node = createGraphNode({ type: "image", id: "shot-1", x: 160, y: 60 })
    node.label = "Game screenshot"
    node.width = 480
    node.height = 300
    node.params = { ...node.params, canvasWidth: 1920, canvasHeight: 1080 }
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
    advanceFrames(2)
    const graph = {
        nodes: [
            { id: "shot-1", type: "image", label: "Game screenshot", x: node.x, y: node.y, width: node.width, height: node.height },
            { id: "trailer-1", type: "video", label: "Trailer", x: 900, y: 60 },
            { id: "mon-1", type: "videoMonitor", label: "Monitor", x: 900, y: 400 },
            { id: "music-1", type: "audioSource", label: "Music", x: 600, y: 400 },
        ],
        connections: [],
    }
    const host: VoiceHost = {
        getBoard: () => ({ name: "Board 1", target: "4120/w1", windowId: "w1" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => tool,
        getGraph: () => graph,
        getParams: () => ({}),
        subscribeEdits: () => () => {},
        pictureInfo: (id) => id === "shot-1" ? { size: { width: 1920, height: 1080 }, source: SOURCE } : {},
        mediaNow: () => players.map((p) => ({ ...p })),
        mediaClips: (id) => id === "mon-1" ? [{ node: "music-1", kind: "audio", source: "/tmp/music.m4a", start: 0, duration: 30, in: 5, speed: 1 }] : [],
        subscribeMedia: (listener) => {
            tell = listener
            return () => { tell = null }
        },
    }
    const id = elementExists("node-preview-shot-1") ? "node-preview-shot-1" : "node-shot-1"
    return { host, picture: getRect(id) }
}

const at = (x: number, y: number) => ({ x, y, containerX: x, containerY: y })

function words(line: string, start: number, step = 300): VoiceWord[] {
    return line.split(" ").map((w, i) => ({ w, t0: start + i * step, t1: start + i * step + 250 }))
}

/** The app's /cli, as the `magerie` script reaches it. */
function cliServer() {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice test", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    return createMCPServer(createMCPContext(refs))
}

const cli = (op: Record<string, unknown>) => handleCliRequest(cliServer(), JSON.stringify({ op: "voice", ...op }), { initialized: false })

/** A recorded note: the cursor across the screenshot, the laser circling its
 *  bottom centre while "these" is said, an underline with no pointing word,
 *  the trailer played, sought and paused, the Monitor playing the music. */
function recordScene(): { recorder: TrackRecorder; host: VoiceHost; said: VoiceWord[]; text: string } {
    const board = mountBoard()
    const p = board.picture
    players = [{ node: "trailer-1", time: 2, duration: 60, playing: false, fps: 24 }, { node: "mon-1", time: 0, duration: 30, playing: true, fps: 30 }]
    clock = 0
    const recorder = createTrackRecorder(board.host, () => clock, { timer: false })
    // The cursor across the picture's top, a move every 10 ms for 1 s.
    for (let i = 0; i <= 100; i++) {
        clock = i * 10
        recorder.pointerMove({ ...at(p.x + (0.1 + 0.008 * i) * p.width, p.y + 0.2 * p.height), buttons: 0 })
    }
    // The trailer plays from 2 s at 1.0 s (asked), the poll agrees at 1.5 s.
    clock = 1000
    players[0].playing = true
    tell?.({ node: "trailer-1", kind: "play", time: 2 })
    clock = 1500
    players[0].time = 2.5
    players[1].time = 1.5
    recorder.sampleMedia()
    // The laser loop round x 38-62 %, y 78-96 %, 25 points over 1.2 s from 1.6 s.
    tool = "laser"
    const cx = p.x + 0.5 * p.width, cy = p.y + 0.87 * p.height
    const loop = Array.from({ length: 25 }, (_, i) => ({ x: cx + 0.12 * p.width * Math.cos(i * Math.PI / 12), y: cy + 0.09 * p.height * Math.sin(i * Math.PI / 12) }))
    clock = 1600
    recorder.pointerDown({ ...at(loop[0].x, loop[0].y), button: 0 })
    for (const q of loop.slice(1)) {
        clock += 50
        recorder.pointerMove({ ...at(q.x, q.y), buttons: 1 })
    }
    clock += 20
    recorder.pointerMove({ ...at(loop[24].x, loop[24].y), buttons: 0 })
    // A seek to 10 s at 3.0 s; the poll finds it paused at 11.0 s at 4.0 s.
    clock = 3000
    players[0].time = 10
    tell?.({ node: "trailer-1", kind: "seek", time: 10 })
    clock = 4000
    players[0].time = 11
    players[0].playing = false
    players[1].time = 4
    recorder.sampleMedia()
    // An underline under the picture's top half, 4.5 s to 5.1 s, no pointing word.
    const y = p.y + 0.5 * p.height
    clock = 4500
    recorder.pointerDown({ ...at(p.x + 0.2 * p.width, y), button: 0 })
    for (let i = 1; i <= 12; i++) {
        clock = 4500 + i * 50
        recorder.pointerMove({ ...at(p.x + (0.2 + 0.05 * i) * p.width, y + (i % 2)), buttons: 1 })
    }
    clock = 5120
    recorder.pointerMove({ ...at(p.x + 0.8 * p.width, y), buttons: 0 })
    // The trailer's preview closes at 5.5 s.
    clock = 5500
    players = players.filter((x) => x.node !== "trailer-1")
    players[0].time = 5.5
    recorder.sampleMedia()
    tool = "pointer"
    const said = [...words("So I still want these 2 unitframes to be", 1200), ...words("and make that line straight", 4300)]
    return { recorder, host: board.host, said, text: "So I still want these 2 unitframes to be and make that line straight" }
}

/** A hand loop round (cx, cy), radius r, from angle a0 through `turn` radians, a point each 0.1 rad. */
function loop(cx: number, cy: number, r: number, a0: number, turn: number) {
    const out: { x: number; y: number }[] = []
    for (let a = 0; a <= turn; a += 0.1) out.push({ x: cx + r * Math.cos(a0 + a), y: cy + r * Math.sin(a0 + a) })
    return out
}
const line = (x0: number, y0: number, x1: number, y1: number) => Array.from({ length: 30 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / 29, y: y0 + ((y1 - y0) * i) / 29 }))

describe("voice notes: a laser stroke's shape", () => {
    test("a loop is a circle whether its ends meet or it runs on past its start", () => {
        const oval = (turn: number) => loop(300, 200, 150, 0, turn).map((p, i) => ({ x: p.x, y: 200 + 20 * Math.sin(i * 0.1) }))
        // A wide loop round a line of text, run on past its start.
        expect(laserKind(oval(Math.PI * 2.5))).toBe("circle")
        expect(laserKind(loop(200, 200, 60, 0, Math.PI * 2))).toBe("circle")
        // Drawn on past where it began by a third of a turn: the ends are far apart.
        expect(laserKind(loop(200, 200, 60, 0, Math.PI * 2.7))).toBe("circle")
        // Stopped short of its start, its ends half its size apart: common in real notes.
        expect(laserKind(loop(200, 200, 60, 0, Math.PI * 1.65))).toBe("circle")
        expect(laserKind(loop(200, 200, 60, 0, Math.PI * 1.85).reverse())).toBe("circle")
    })

    test("open paths stay lines: a U, a tick, an S, an underline and a scribble back along it", () => {
        const s = [...loop(200, 150, 40, -Math.PI / 2, Math.PI).map((p) => ({ x: 400 - p.x, y: p.y })), ...loop(200, 230, 40, -Math.PI / 2, Math.PI)]
        expect(laserKind(s)).toBe("trace")
        expect(laserKind(loop(200, 200, 60, 0, Math.PI))).toBe("trace")
        expect(laserKind([...line(100, 100, 130, 140), ...line(130, 140, 200, 40)])).toBe("trace")
        expect(laserKind(line(100, 200, 300, 205))).toBe("underline")
        // Right, back and right again: it passes over its start but encloses next to nothing.
        expect(laserKind([...line(100, 200, 300, 205), ...line(300, 205, 100, 212), ...line(100, 212, 300, 218)])).toBe("underline")
        expect(laserKind(line(100, 100, 104, 103))).toBe("point")
    })
})

describe("voice notes: the track", () => {
    let recorder: TrackRecorder | null = null
    afterEach(() => {
        recorder?.dispose()
        recorder = null
        tool = "pointer"
        clock = 0
        players = []
        tell = null
        _dropVoiceNotesForTests()
    })

    test("the cursor about 20 a second, each sample timed, its node and place on the picture, and the board point", () => {
        const scene = recordScene()
        recorder = scene.recorder
        const rec = recorder.finish()
        const first = rec.cursor.filter((c) => c.t <= 1000)
        expect(first.length).toBeGreaterThan(18)
        expect(first.length).toBeLessThan(23)
        for (let i = 1; i < first.length; i++) expect(first[i].t - first[i - 1].t).toBeGreaterThan(48)
        expect(first[0].node).toBe("shot-1")
        expect(Math.abs(first[0].u! - 0.1)).toBeLessThan(0.01)
        expect(Math.abs(first[0].v! - 0.2)).toBeLessThan(0.01)
        expect(Math.abs(first[first.length - 1].u! - 0.9)).toBeLessThan(0.02)
        // No viewport here: board points are window points.
        expect(typeof first[0].x).toBe("number")
        expect(rec.nodes["shot-1"].label).toBe("Game screenshot")
        expect(rec.nodes["shot-1"].size).toEqual({ width: 1920, height: 1080 })
    })

    test("every laser point, timed and on the picture; a circle and an underline, each with a picture at its release", () => {
        const scene = recordScene()
        recorder = scene.recorder
        const rec = recorder.finish()
        expect(rec.laser.map((s) => s.kind)).toEqual(["circle", "underline"])
        const loop = rec.laser[0]
        // Not thinned: all 25 points of the press.
        expect(loop.points.length).toBe(25)
        expect(loop.t).toBe(1600)
        expect(loop.tEnd).toBe(2800)
        for (let i = 1; i < loop.points.length; i++) expect(loop.points[i].t).toBe(loop.points[i - 1].t + 50)
        expect(loop.points.every((q) => q.node === "shot-1")).toBe(true)
        const us = loop.points.map((q) => q.u!), vs = loop.points.map((q) => q.v!)
        expect(Math.min(...us)).toBeGreaterThan(0.36)
        expect(Math.max(...us)).toBeLessThan(0.64)
        expect(Math.max(...vs)).toBeLessThan(0.98)
        expect(loop.shot).not.toBe(undefined)
        expect(loop.shot!.ring.length).toBeGreaterThan(8)
        expect(rec.laser[1].points.length).toBe(13)
    })

    test("each clip's play, pause and seek with its time: its playhead at any ms; a Monitor's audio clip at its own time", () => {
        const scene = recordScene()
        recorder = scene.recorder
        const rec = recorder.finish()
        const trailer = rec.media.filter((e) => e.node === "trailer-1").map((e) => `${e.t} ${e.kind} ${e.time}`)
        expect(trailer).toEqual(["0 start 2", "1000 play 2", "3000 seek 10", "4000 pause 11", "5500 stop 11"])
        // The Monitor played on from 0 the whole time: one event, no seek.
        expect(rec.media.filter((e) => e.node === "mon-1").map((e) => e.kind)).toEqual(["start"])
        expect(rec.nodes["mon-1"].clips![0].node).toBe("music-1")
        const track = { version: 1, media: rec.media, nodes: rec.nodes } as VoiceTrack
        expect(playheadAt(track, "trailer-1", 500)).toEqual({ time: 2, playing: false })
        expect(playheadAt(track, "trailer-1", 2000)).toEqual({ time: 3, playing: true })
        expect(playheadAt(track, "trailer-1", 3500)).toEqual({ time: 10.5, playing: true })
        expect(playheadAt(track, "trailer-1", 4500)).toEqual({ time: 11, playing: false })
        expect(playheadAt(track, "trailer-1", 6000)).toBe(null)
        expect(playheadAt(track, "mon-1", 2500)).toEqual({ time: 2.5, playing: true })
    })

    test("the times --at takes", () => {
        expect(parseVoiceTime("1:02.50")).toBe(62500)
        expect(parseVoiceTime("62.5s")).toBe(62500)
        expect(parseVoiceTime("2500")).toBe(2500)
        expect(parseVoiceTime("soon")).toBe(null)
    })

})

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "voice notes: the note and its track through the CLI", () => {
    let recorder: TrackRecorder | null = null
    beforeEach(() => { voiceEngine() })
    afterEach(() => {
        recorder?.dispose()
        recorder = null
        tool = "pointer"
        clock = 0
        players = []
        tell = null
        _dropVoiceNotesForTests()
    })

    test("the note: small, strokes inline with their words, the marks a guess, no raw data; --plain without the guesses", async () => {
        const scene = recordScene()
        recorder = scene.recorder
        const rec = recorder.finish()
        // The acts as capture.ts would have them: the circle, for "these".
        const acts = [{ kind: "circle" as const, t: 1600, tEnd: 2800, node: { id: "shot-1", type: "image", label: "Game screenshot" } }]
        const marks = findMarks(scene.said, acts, Infinity)
        expect(marks.map((m) => m.word)).toEqual(["these", "that"])
        const text = markedText([{ text: scene.text, words: scene.said }], marks)
        const n = saveVoiceNote({
            board: "Board 1", target: "4120/w1", recordedAt: "2026-12-17T10:00:00.000Z", durationMs: 6000, text, words: scene.said, marks,
            changes: ["0:04.00 moved Levels `levels-1`"], acts, recording: rec, markShots: new Map(),
        })
        _deliverVoiceNoteForTests(n)
        const read = await cli({ read: String(n) })
        expect(read.status).toBe(200)
        const note = read.body
        console.log(`[voice-track] the note:\n${note}`)
        expect(note).toContain("these[1] 2 unitframes")
        expect(note).toContain("Magerie's guess")
        expect(note).toContain("[1] \"these\" at 0:02.40: circled with the laser")
        expect(note).toContain("Stroke 1.")
        // Each stroke inline: shape, time, the words round it, the box on the picture, its path, the playheads, its picture.
        const stroke1 = note.split("\n").find((l) => l.startsWith("Stroke 1, circle, 0:01.60-0:02.80"))!
        expect(stroke1).toContain('saying "')
        expect(stroke1).toContain("these")
        expect(stroke1).toContain('on image "Game screenshot" `shot-1`, box x 0.3')
        expect(stroke1).toContain("px of 1920x1080")
        expect(/Path, x y on the picture: (0\.\d{3} 0\.\d{3}, ){20,}/.test(stroke1)).toBe(true)
        expect(stroke1).toContain('video "Trailer" `trailer-1` 2.60 s playing')
        expect(stroke1).toContain('videoMonitor "Monitor" `mon-1` 1.60 s playing (audioSource "Music" `music-1` 6.60 s)')
        expect(stroke1).toContain("Picture: ")
        expect(stroke1).toContain("laser-1.png")
        const stroke2 = note.split("\n").find((l) => l.startsWith("Stroke 2, underline, 0:04.50-0:05.10"))!
        expect(stroke2).toContain("and make that line straight")
        expect(stroke1.length / 4).toBeLessThan(260)
        expect(note).toContain("Changed while talking:")
        expect(note).toContain("magerie voice --target 4120/w1 --at 1 <m:ss.ss>")
        expect(note).toContain("magerie voice --target 4120/w1 --read 1 --track track.json")
        // No raw data: no JSON, no cursor samples.
        expect(note).not.toContain("{")
        expect(note).not.toContain("Data (JSON")
        expect(note.length).toBeLessThan(4000)
        // The picture is a PNG on disk.
        const pic = /Picture: (\S+laser-1\.png)/.exec(stroke1)![1]
        expect(magerie.fs.exists(pic)).toBe(true)
        // With the ring on it.
        const drawn = magerie.imaging!.decodeFileStraightRGBA8(pic, 4096)
        if ("error" in drawn) throw new Error(drawn.error)
        const px = new Uint8Array(drawn.data)
        let ring = 0
        for (let i = 0; i < px.length; i += 4) if (px[i] === 0 && px[i + 1] === 229 && px[i + 2] === 255) ring++
        expect(ring).toBeGreaterThan(50)

        const plain = (await cli({ read: String(n), plain: true })).body
        console.log(`[voice-track] plain:\n${plain}`)
        expect(plain).toContain("So I still want these 2 unitframes")
        expect(plain).not.toContain("[1]")
        expect(plain).not.toContain("guess")
        expect(plain).toContain("Stroke 1, circle, 0:01.60-0:02.80")
        expect(plain).toContain("Stroke 2, underline")
    })

    test("--track gives the whole track as JSON; --at and --over answer in a line or two", async () => {
        const scene = recordScene()
        recorder = scene.recorder
        const rec = recorder.finish()
        const n = saveVoiceNote({
            board: "Board 1", target: "", recordedAt: "2026-12-17T10:00:00.000Z", durationMs: 6000, text: scene.text, words: scene.said, marks: [],
            changes: [], acts: [], recording: rec, markShots: new Map(),
        })
        // Not handed on yet: nothing reads.
        expect((await cli({ read: String(n), track: true })).status).toBe(422)
        _deliverVoiceNoteForTests(n)

        const json = await cli({ read: String(n), track: true })
        expect(json.status).toBe(200)
        const track = JSON.parse(json.body) as VoiceTrack
        expect(track.version).toBe(1)
        expect(track.words.length).toBe(scene.said.length)
        expect(track.cursor.length).toBeGreaterThan(18)
        expect(track.laser[0].points.length).toBe(25)
        expect(track.laser[0].picture!.endsWith("laser-1.png")).toBe(true)
        expect(track.media.length).toBe(6)
        expect(track.pictures.length).toBe(2)

        const now = await cli({ read: String(n), at: "0:02.00" })
        expect(now.status).toBe(200)
        console.log(`[voice-track] --at 0:02.00:\n${now.body}`)
        const lines = now.body.split("\n")
        expect(lines.length).toBe(2)
        expect(lines[0]).toContain("0:02.00, saying")
        expect(lines[0]).toContain('cursor on image "Game screenshot" `shot-1`')
        expect(lines[0]).toContain("laser circle 1 (0:01.60-0:02.80) at image")
        expect(lines[1]).toContain('video "Trailer" `trailer-1` 3.00 s playing')
        expect(lines[1]).toContain('audioSource "Music" `music-1` 7.00 s')

        const over = await cli({ read: String(n), over: "Game screenshot" })
        console.log(`[voice-track] --over:\n${over.body}`)
        expect(over.status).toBe(200)
        const o = over.body.split("\n")
        expect(o[0]).toContain("laser strokes")
        expect(o.some((l) => /^0:00\.00-\d:\d\d\.\d\d cursor, x 0\.10-0\.\d\d, y 0\.20/.test(l))).toBe(true)
        expect(o.some((l) => l.startsWith("0:01.60-0:02.80 laser circle 1"))).toBe(true)
        expect(o.length).toBeLessThan(10)
        expect((await cli({ read: String(n), over: "Nothing here" })).status).toBe(422)
        expect((await cli({ read: String(n), at: "soon" })).status).toBe(422)
    })
})
