// What a voice note says about the person's pointing, so the AI session
// reading it knows exactly what they did. A real note rebuilt as a script: one
// screenshot of a game on the board, the laser circling the two unit frames at
// its bottom centre while they say "So I still want these 2 unitframes to be
// at their regular vanilla position." The note must say they circled, which
// picture, its file, and what the loop enclosed in the picture's own pixels.
// Text only (the agent can look at the board as it chooses): no crop, but the
// node's id, the part and the file, so the agent looks itself. Then a hover,
// the empty board (a point, a loop), and the pointing words.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import { createActCapture, findMarks, markedText, noteSections } from "../src/voice"
import type { ActCapture, VoiceHost, VoiceWord } from "../src/voice"
import { describe, test, expect, afterEach, mountTestHarness, advanceFrames, getRect, elementExists } from "./framework"

const SAID = "So I still want these 2 unitframes to be at their regular vanilla position."
const SOURCE = "/Users/artist/Pictures/wow-ui-2026-12-15.png"

let tool = "laser"
let clock = 0
/** What the second node, standing in for a Video Proxy, shows. */
let video: { time: number; frame: number; fps: number; playing: boolean } | null = null

function mountShot(): { host: VoiceHost; capture: ActCapture; picture: { x: number; y: number; width: number; height: number } } {
    const node = createGraphNode({ type: "image", id: "shot-1", x: 160, y: 60 })
    node.label = "Game screenshot"
    node.width = 480
    node.height = 300
    node.params = { ...node.params, canvasWidth: 1920, canvasHeight: 1080 }
    const other = createGraphNode({ type: "levels", id: "levels-1", x: 760, y: 60 })
    other.label = "Levels"
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node, other], connections: [] }} />)
    advanceFrames(2)
    const nodes = [node, other].map((n) => ({ id: n.id, type: n.id === "levels-1" ? "videoProxy" : n.type, label: n.id === "levels-1" ? "Trailer" : n.label, x: n.x, y: n.y, width: n.width, height: n.height }))
    const host: VoiceHost = {
        getBoard: () => ({ name: "Board 1", target: "4120/w1", windowId: "w1" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => tool,
        getGraph: () => ({ nodes, connections: [] }),
        getParams: () => ({}),
        subscribeEdits: () => () => {},
        pictureInfo: (id) => id === "shot-1" ? { size: { width: 1920, height: 1080 }, source: SOURCE } : id === "levels-1" ? { size: { width: 1280, height: 720 }, source: "/Users/artist/Movies/trailer.mov" } : {},
        videoAt: (id) => id === "levels-1" ? video : null,
    }
    const id = elementExists("node-preview-shot-1") ? "node-preview-shot-1" : "node-shot-1"
    return { host, capture: createActCapture(host, () => clock), picture: getRect(id) }
}

function words(line: string, start: number, step = 300): VoiceWord[] {
    return line.split(" ").map((w, i) => ({ w, t0: start + i * step, t1: start + i * step + 250 }))
}

const at = (x: number, y: number) => ({ x, y, containerX: x, containerY: y })

describe("voice notes: what the pointing says", () => {
    let capture: ActCapture | null = null
    afterEach(() => {
        capture?.dispose()
        capture = null
        tool = "laser"
        clock = 0
        video = null
    })

    test("a real note: the laser circling the unit frames at the bottom centre of a screenshot", () => {
        const shot = mountShot()
        capture = shot.capture
        const p = shot.picture
        // A loop round x 38-62 %, y 78-96 % of the picture, 1.2 s while "these" is said.
        const cx = p.x + 0.5 * p.width, cy = p.y + 0.87 * p.height
        const rx = 0.12 * p.width, ry = 0.09 * p.height
        const loop = Array.from({ length: 25 }, (_, i) => ({ x: cx + rx * Math.cos(i * Math.PI / 12), y: cy + ry * Math.sin(i * Math.PI / 12) }))
        clock = 1100
        capture.pointerDown({ ...at(loop[0].x, loop[0].y), button: 0 })
        for (const q of loop.slice(1)) {
            clock += 50
            capture.pointerMove({ ...at(q.x, q.y), buttons: 1 })
        }
        clock += 20
        capture.pointerMove({ ...at(loop[24].x, loop[24].y), buttons: 0 })

        const said = words(SAID, 0)
        const marks = findMarks(said, capture.snapshot(), Infinity)
        expect(marks.map((m) => m.phrase)).toEqual(["these"])
        const act = marks[0].act!
        expect(act.kind).toBe("circle")
        expect(act.path!.length).toBeGreaterThan(8)
        const spot = act.spots![0]
        expect(spot.node.label).toBe("Game screenshot")
        expect(spot.box.x0).toBeGreaterThan(0.35)
        expect(spot.box.x1).toBeLessThan(0.65)
        expect(spot.box.y0).toBeGreaterThan(0.75)
        expect(spot.box.y1).toBeLessThan(0.99)
        expect(act.spots!.length).toBe(1)

        const text = markedText([{ text: SAID, words: said }], marks)
        const note = noteSections(text, marks, []).join("\n\n")
        console.log(`[voice-intent] the note now:\n${note}`)
        expect(note).toContain("So I still want these[1] 2 unitframes")
        expect(note).toContain('circled with the laser on image node "Game screenshot"')
        expect(note).toContain('circled with the laser on image node "Game screenshot" `shot-1`, while saying it. The loop covers its bottom centre')
        expect(note).toContain(`file ${SOURCE}`)
        // The part as 0 to 1 of the picture.
        const share = /x (0\.\d\d)-(0\.\d\d), y (0\.\d\d)-(0\.\d\d) of the picture/.exec(note)
        expect(share).not.toBe(null)
        expect(Number(share![1])).toBeGreaterThan(0.35)
        expect(Number(share![4])).toBeLessThan(0.99)
        expect(note).toContain("1920x1080 px")
        expect(note).not.toContain("clicked")
        // The enclosed box in the picture's own pixels: x 730-1190, y 842-1037 or so.
        const px = /x (\d+)-(\d+), y (\d+)-(\d+) px/.exec(note)
        expect(px).not.toBe(null)
        expect(Number(px![1])).toBeGreaterThan(680)
        expect(Number(px![2])).toBeLessThan(1240)
        expect(Number(px![3])).toBeGreaterThan(800)

        // Text only: no picture of the board is taken or linked.
        expect("shot" in capture).toBe(false)
        expect(note).not.toContain("![](")
        expect(note).not.toContain("crop")
    })

    test("a cursor resting on a picture while saying \"this\", with no press: \"cursor on\", where on it", () => {
        const shot = mountShot()
        capture = shot.capture
        tool = "pointer"
        const p = shot.picture
        for (let i = 0; i < 6; i++) {
            clock = 500 + i * 150
            capture.pointerMove({ ...at(p.x + 0.2 * p.width, p.y + 0.3 * p.height), buttons: 0 })
        }
        const said = words("Make this darker", 600)
        const marks = findMarks(said, capture.snapshot(), Infinity)
        expect(marks[0].act?.kind).toBe("hover")
        const note = noteSections(markedText([{ text: "Make this darker", words: said }], marks), marks, []).join("\n")
        expect(note).toContain('cursor on image node "Game screenshot"')
        expect(note).toContain("At its top left")
    })

    test("a press counts over a cursor resting nearby; the laser on empty board names the nearest node", () => {
        const shot = mountShot()
        capture = shot.capture
        const p = shot.picture
        tool = "pointer"
        clock = 100
        capture.pointerMove({ ...at(p.x + 10, p.y + 10), buttons: 0 })
        tool = "laser"
        // Left of the screenshot, on nothing.
        clock = 900
        capture.pointerDown({ ...at(p.x - 60, p.y + 0.5 * p.height), button: 0 })
        clock = 950
        capture.pointerMove({ ...at(p.x - 60, p.y + 0.5 * p.height), buttons: 0 })
        const said = words("put it there", 600)
        const marks = findMarks(said, capture.snapshot(), Infinity)
        expect(marks[0].act?.kind).toBe("point")
        const note = noteSections(markedText([{ text: "put it there", words: said }], marks), marks, []).join("\n")
        expect(note).toContain('pointed the laser at the empty board')
        expect(note).toContain('Nothing under it; the nearest node is image node "Game screenshot"')
        expect(note).toContain("to its left.")
    })

    test("a laser loop over the empty board gives its board coordinates", () => {
        const shot = mountShot()
        capture = shot.capture
        const p = shot.picture
        // Below the screenshot, on nothing: a loop 80 x 40 points.
        const cx = p.x + 100, cy = p.y + p.height + 160
        const loop = Array.from({ length: 25 }, (_, i) => ({ x: cx + 40 * Math.cos(i * Math.PI / 12), y: cy + 20 * Math.sin(i * Math.PI / 12) }))
        clock = 1000
        capture.pointerDown({ ...at(loop[0].x, loop[0].y), button: 0 })
        for (const q of loop.slice(1)) {
            clock += 40
            capture.pointerMove({ ...at(q.x, q.y), buttons: 1 })
        }
        clock += 20
        capture.pointerMove({ ...at(loop[24].x, loop[24].y), buttons: 0 })
        const said = words("put it here", 1100)
        const marks = findMarks(said, capture.snapshot(), Infinity)
        expect(marks[0].act?.kind).toBe("circle")
        const note = noteSections(markedText([{ text: "put it here", words: said }], marks), marks, []).join("\n")
        console.log(`[voice-intent] empty-board loop:\n${note}`)
        expect(note).toContain("circled with the laser on the empty board")
        // No viewport in this host: board points are the board's own points.
        expect(note).toContain(`The loop on the board: x ${Math.round(cx - 40)}-${Math.round(cx + 40)}, y ${Math.round(cy - 20)}-${Math.round(cy + 20)} (board points).`)
        expect(note).not.toContain("Board point (")
    })

    test("a playing video: the frame shown at the act, its time and number; a still poster says so", () => {
        const shot = mountShot()
        capture = shot.capture
        tool = "pointer"
        const r = getRect(elementExists("node-preview-levels-1") ? "node-preview-levels-1" : "node-levels-1")
        video = { time: 12.48, frame: 299, fps: 24, playing: true }
        clock = 1000
        capture.pointerDown({ ...at(r.x + 0.7 * r.width, r.y + 0.6 * r.height), button: 0 })
        clock = 1080
        capture.pointerMove({ ...at(r.x + 0.7 * r.width, r.y + 0.6 * r.height), buttons: 0 })
        const said = words("this moment here", 900)
        const marks = findMarks(said, capture.snapshot(), Infinity)
        const note = noteSections(markedText([{ text: "this moment here", words: said }], marks), marks, []).join("\n")
        console.log(`[voice-intent] video note:\n${note}`)
        expect(note).toContain('clicked videoProxy node "Trailer"')
        expect(note).toContain('clicked videoProxy node "Trailer" `levels-1`')
        expect(note).toContain("The video showed 12.48 s, frame 299 at 24 fps, playing.")
        expect(note).toContain("file /Users/artist/Movies/trailer.mov")
        expect(note).not.toContain("crop")

        video = null
        clock = 5000
        capture.pointerDown({ ...at(r.x + 0.3 * r.width, r.y + 0.6 * r.height), button: 0 })
        clock = 5050
        capture.pointerMove({ ...at(r.x + 0.3 * r.width, r.y + 0.6 * r.height), buttons: 0 })
        const later = findMarks(words("and this", 4900), capture.snapshot(), Infinity)
        const posterNote = noteSections(markedText([{ text: "and this", words: words("and this", 4900) }], later), later, []).join("\n")
        expect(posterNote).toContain("It showed its still poster, not playing.")
    })

    test("the pointing words: those, that one, over here", () => {
        const marks = findMarks(words("move those and that one over here", 0), [], Infinity)
        expect(marks.map((m) => m.phrase)).toEqual(["those", "that one", "here"])
    })
})
