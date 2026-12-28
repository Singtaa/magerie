// A note goes on while an editor opens over the board (docs/design/voice-notes.md
// section 10.2i): what is pointed at in there is the editor's to name, asked
// once a press, and the note says where the person was. The editor here is a
// made one; the Mesh editor's own is mesh-voice.test.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import {
    setVoiceHost, setVoiceSurface, startVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    voiceNoteTrack, voicePointerDown, voicePointerMove, readVoiceNote, voiceTrackAt, voiceTrackOver,
} from "../src/voice"
import type { VoiceSurface } from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import { describe, test, expect, afterEach, mountTestHarness, advanceFrames } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

let tool = "laser"
let asked: string[] = []

function surface(): VoiceSurface {
    return {
        node: { id: "barrel-1", type: "mesh", label: "Barrel" },
        name: 'the Mesh editor on "Barrel"',
        tool: () => tool,
        placeAt: (x) => x < 400 ? "the 3D view" : "the UV Editor",
        pick: (kind, win) => {
            asked.push(`${kind} ${win.length}`)
            return { text: `12 faces in part "Lid" (${kind}).`, data: { faces: [1, 2, 3] } }
        },
        rect: () => ({ x: 0, y: 0, width: 200, height: 100 }),
    }
}


function begin() {
    tool = "laser"
    asked = []
    const mic = voiceEngine()
    const node = createGraphNode({ type: "mesh", id: "barrel-1", x: 500, y: 80 })
    node.label = "Barrel"
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
    advanceFrames(2)
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "pointer",
        getGraph: () => ({ nodes: [{ id: node.id, type: node.type, label: node.label, x: node.x, y: node.y }], connections: [] }),
        getParams: () => ({ [node.id]: {} }),
        subscribeEdits: () => () => {},
    })
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
    return mic
}

const at = (x: number, y: number) => ({ x, y, containerX: x, containerY: y })

/** A loop round (cx, cy), let go unless `held`. */
function loop(cx: number, cy: number, held = false): void {
    const ring = Array.from({ length: 17 }, (_, i) => at(cx + 40 * Math.cos(i * Math.PI / 8), cy + 40 * Math.sin(i * Math.PI / 8)))
    voicePointerDown({ ...ring[0], button: 0 })
    for (const p of ring.slice(1)) voicePointerMove({ ...p, buttons: 1 })
    if (!held) voicePointerMove({ ...ring[16], buttons: 0 })
}


describe("voice notes: an editor over the board", () => {
    afterEach(() => {
        setVoiceSurface(null)
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    test("opened and closed mid-sentence: one note, that says so, with nothing added or removed", () => {
        const mic = begin()
        mic.down()
        mic.speak("look at")
        setVoiceSurface(surface())
        loop(100, 100)
        mic.speak("this lid")
        loop(600, 100)
        mic.speak("and here")
        setVoiceSurface(null)
        mic.speak("then the next pair")
        mic.up()
        const text = readVoiceNote(1)!
        expect(text).toContain("look at this[1] lid and here[2] then the next pair")
        expect(text.indexOf('went into the Mesh editor on "Barrel"')).toBeGreaterThan(0)
        expect(text.indexOf("went back out to the board")).toBeGreaterThan(text.indexOf("went into"))
        expect(text).toContain('circled with the laser on the 3D view of mesh node "Barrel" `barrel-1`')
        expect(text).toContain('circled with the laser on the UV Editor of mesh node "Barrel" `barrel-1`')
        expect(text).toContain('12 faces in part "Lid" (circle). Stroke 1.')
        expect(text).toContain('on the UV Editor of mesh "Barrel" `barrel-1`. 12 faces in part "Lid" (circle).')
        expect(text).not.toContain("board points")
        expect(text).not.toContain("off its picture")
        // Once a stroke, though the acts and the track both want it.
        expect(asked).toEqual(["circle 17", "circle 17"])
        const track = voiceNoteTrack(1)!
        expect(track.laser.map((l) => [l.place, l.data])).toEqual([["the 3D view", { faces: [1, 2, 3] }], ["the UV Editor", { faces: [1, 2, 3] }]])
        // The cursor says its place when it changes, and only then.
        expect(track.cursor.filter((p) => p.place !== undefined).map((p) => p.place)).toEqual(["the 3D view", "the UV Editor"])
        expect(voiceTrackAt(track, track.laser[1].t)).toContain('cursor on the UV Editor of mesh "Barrel"')
        expect(voiceTrackOver(track, "barrel-1")).toContain('laser circle 1, on the 3D view: 12 faces in part "Lid" (circle).')
    })

    test("closing the editor mid-stroke keeps the stroke, as the editor named it", () => {
        const mic = begin()
        setVoiceSurface(surface())
        mic.down()
        loop(100, 100, true)
        setVoiceSurface(null)
        mic.speak("this lid")
        mic.up()
        const text = readVoiceNote(1)!
        expect(asked.length).toBe(1)
        expect(text).toContain("circled with the laser on the 3D view of mesh node")
        expect(voiceNoteTrack(1)!.laser.length).toBe(1)
    })

    test("a talk's second note: its own stroke, with what it was on, and where the cursor stood", () => {
        const mic = begin()
        setVoiceSurface(surface())
        voicePointerMove({ ...at(100, 100), buttons: 0 })
        mic.say("the first pair", 2500)
        mic.down()
        loop(100, 100)
        mic.speak("make this rounder")
        mic.up()
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["the first pair", "make this rounder"])
        const two = readVoiceNote(2)!
        expect(two).toContain('12 faces in part "Lid" (circle). Stroke 1.')
        expect(voiceNoteTrack(2)!.cursor[0].place).toBe("the 3D view")
        expect(readVoiceNote(1)!).not.toContain("circled")
    })

    test("a click with the pointer says what it was on; an orbit's drag does not ask", () => {
        const mic = begin()
        setVoiceSurface(surface())
        tool = "select"
        mic.down()
        voicePointerDown({ ...at(100, 100), button: 0 })
        voicePointerMove({ ...at(101, 100), buttons: 0 })
        mic.speak("this lid")
        voicePointerDown({ ...at(100, 100), button: 0 })
        voicePointerMove({ ...at(200, 160), buttons: 1 })
        voicePointerMove({ ...at(200, 160), buttons: 0 })
        mic.up()
        const text = readVoiceNote(1)!
        expect(text).toContain('clicked the 3D view of mesh node "Barrel" `barrel-1`')
        expect(text).toContain('12 faces in part "Lid" (point).')
        expect(asked).toEqual(["point 1"])
    })
})
