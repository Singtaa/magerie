// The laser inside the Mesh, UV and Skeleton editors, as a Voice Note tells it
// (docs/design/voice-notes.md 10.2i: circle parts of the mesh, and of the UV
// Editor, while talking). A loop names the faces the view shows inside it,
// their part and material, with a picture of the view and the stroke on it.
// Real editor, real viewport, recorded speech through the Mac's transcriber
// in the last tests.

import {
    describeIf, test, expect, afterEach, getRect, pressKey, pointerSequence, flushAll, mountTestHarness, doubleClick, repoPath, advanceFrames,
    settle as settleUntil,
} from "./framework"
import React from "react"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { releaseAllMeshes } from "../src/mesh"
import {
    setVoiceHost, voiceSurface, startVoiceNote, beginHold, endHold, getVoiceState, openVoicePanel, closeVoicePanel, resetVoiceDelivery, readVoiceNote, voiceNoteTrack,
} from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import type { MeshElements, MeshViewElement } from "../src/magerie"
import { REAL_SPEECH, useRealSpeech } from "./test-helpers/realSpeech"
import { MESH_VIEW, Host, host, mountBoard, openEditor, settle, finishMotion, view, centre, flyoutRow, openMenu, pickRow } from "./mesh-editor-harness"

type Point = { x: number; y: number }

const WAV = repoPath("js/tests/fixtures/voice/this-one-brighter.wav")
/** "this" is said 1.02 s in, and the file ends at 2.6 s. */
const THIS_MS = 1020
const END_MS = 2700

const uvView = () => magerie.findElementByTestId("mesh-editor-uv-view") as unknown as MeshViewElement
const flat = (points: Point[]) => points.flatMap(p => [p.x, p.y])
const apply = (meshId: string, op: Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1]) => {
    if (magerie.mesh!.apply(meshId, op) === null) throw new Error(magerie.mesh!.lastError())
}
const facesOf = (meshId: string, part?: number): MeshElements["faces"] => magerie.mesh!.elements(meshId)!.faces.filter(f => part === undefined || (f.part ?? 0) === part)

function ring(c: Point, r: number, n = 32): Point[] {
    return Array.from({ length: n + 1 }, (_, i) => ({ x: c.x + r * Math.cos(i * 2 * Math.PI / n), y: c.y + r * Math.sin(i * 2 * Math.PI / n) }))
}

/** A ball of the video's size of model, 24 x 14 (624 triangles), and its cap: a part and a material of its own. */
function ballWithCap(meshId: string, segments = 24, rings = 14): void {
    apply(meshId, { op: "primitive", shape: "sphere", settings: { radius: 0.5, segments, rings } })
    apply(meshId, { op: "primitive", shape: "cube", settings: { size: 0.3 }, add: true, beside: true, part: "new" })
    apply(meshId, { op: "slots", set: [{ slot: 0, name: "Oak" }, { slot: 1, name: "Iron" }] })
    apply(meshId, { op: "parts", set: [{ part: 0, name: "Barrel", slot: 0 }, { part: 1, name: "Lid", slot: 1 }] })
}

/** The faces a ray finds at each point of a fine grid inside the loop, by index: the pick's own judge. */
function seenIn(c: Point, r: number, step = 2): Map<number, number> {
    const v = view(), seen = new Map<number, number>()
    for (let y = c.y - r; y <= c.y + r; y += step) for (let x = c.x - r; x <= c.x + r; x += step) {
        if (Math.hypot(x - c.x, y - c.y) > r) continue
        const at = v.localPoint(x, y)!
        const hit = v.surfaceAt(at.x, at.y)
        if (hit) seen.set(hit.face, (seen.get(hit.face) ?? 0) + 1)
    }
    return seen
}

/** The node's mesh made, the editor opened on it, the whole of it framed. */
function open(make: (meshId: string) => void = ballWithCap, uv = false): string {
    const meshId = mountBoard()
    make(meshId)
    apply(meshId, { op: "select", faces: [] })
    openEditor()
    view().frame(true)
    settle()
    magerie.advanceTime(400)
    settle()
    if (uv) {
        flyoutRow("mesh-editor-uv")
        settle()
    }
    return meshId
}

const indexOf = (meshId: string) => new Map(facesOf(meshId).map((f, i) => [f.id, i]))

describeIf(MESH_VIEW, "a stroke over the 3D view: the faces it holds", () => {
    afterEach(() => releaseAllMeshes())

    test("a loop holds the faces a ray finds inside it, none from behind, none from outside", () => {
        const meshId = open()
        const c = centre()
        const hit = view().strokeFaces(flat(ring(c, 70)), true)!
        const index = indexOf(meshId)
        const held = new Set(hit.faces.map(id => index.get(id)!))
        const inside = seenIn(c, 70), wide = seenIn(c, 110)
        expect(held.size).toBeGreaterThan(4)
        // What it names is there to be seen, in the loop.
        expect([...held].filter(f => !inside.has(f))).toEqual([])
        // What shows whole inside it is named.
        const whole = [...inside].filter(([f, n]) => n >= 12 && wide.get(f) === n).map(([f]) => f)
        expect(whole.length).toBeGreaterThan(2)
        expect(whole.filter(f => !held.has(f))).toEqual([])
        expect(held.size).toBeLessThan(facesOf(meshId).length / 2)
        expect(hit.uv).toBe(null)
    })

    test("round the whole mesh: about the half that faces the eye, each part's", () => {
        const meshId = open()
        const r = getRect("mesh-editor-viewport")
        const all = view().strokeFaces([r.x + 2, r.y + 2, r.x + r.width - 2, r.y + 2, r.x + r.width - 2, r.y + r.height - 2, r.x + 2, r.y + r.height - 2], true)!
        const total = facesOf(meshId).length
        expect(all.faces.length).toBeGreaterThan(total * 0.35)
        expect(all.faces.length).toBeLessThan(total * 0.6)
        // A box shows three sides at most.
        const lid = all.parts.filter(p => p === 1).length
        expect(lid >= 1 && lid <= 3).toBe(true)
    })

    test("a loop inside one big face names it; one point the face under it; empty space none", () => {
        const meshId = open(id => apply(id, { op: "primitive", shape: "cube" }))
        const c = centre()
        const v = view()
        const at = v.localPoint(c.x + 30, c.y + 30)!
        const under = facesOf(meshId)[v.surfaceAt(at.x, at.y)!.face].id
        expect(v.strokeFaces(flat(ring({ x: c.x + 30, y: c.y + 30 }, 12)), true)!.faces).toEqual([under])
        expect(v.strokeFaces([c.x + 30, c.y + 30], false)!.faces).toEqual([under])
        const r = getRect("mesh-editor-viewport")
        expect(v.strokeFaces([r.x + 3, r.y + r.height / 2], false)!.faces).toEqual([])
    })

    test("a big mesh, 90,000 triangles: the tiny faces in the loop, and the far side still hidden", () => {
        const meshId = open(id => apply(id, { op: "primitive", shape: "sphere", settings: { radius: 0.5, segments: 300, rings: 151 } }))
        const c = centre()
        const from = Date.now()
        const hit = view().strokeFaces(flat(ring(c, 60)), true)!
        console.log(`[mesh-voice] ${magerie.mesh!.info(meshId)!.triangles} triangles, ${hit.faces.length} held, ${Date.now() - from} ms`)
        const index = indexOf(meshId)
        const inside = seenIn(c, 62, 4)
        const held = new Set(hit.faces.map(id => index.get(id)!))
        expect(held.size).toBeGreaterThan(200)
        const seen = [...seenIn(c, 56, 4).keys()]
        expect(seen.filter(f => !held.has(f)).length).toBeLessThan(seen.length * 0.02)
        // A face held near the middle of a sphere faces the eye: its centre is on the near half.
        const { eye } = view().paintCamera()! as unknown as { eye: [number, number, number] }
        const mesh = magerie.mesh!.elements(meshId)!
        const place = new Map(mesh.verts.map(p => [p.id, p.co]))
        const far = mesh.faces.filter(f => hit.faces.includes(f.id)).filter(f => {
            const mid = [0, 1, 2].map(k => f.verts.reduce((s, id) => s + place.get(id)![k], 0) / f.verts.length)
            return mid[0] * eye[0] + mid[1] * eye[1] + mid[2] * eye[2] < 0
        })
        expect(far.length).toBe(0)
        expect(inside.size).toBeGreaterThan(0)
    })

    test("in the UV Editor: the faces whose place in the layout is in the loop", () => {
        const meshId = open(id => {
            ballWithCap(id)
            apply(id, { op: "uv", projection: "box", faces: facesOf(id, 0).map(f => f.id), rect: [0.05, 0.05, 0.45, 0.95] })
            apply(id, { op: "uv", projection: "box", faces: facesOf(id, 1).map(f => f.id), rect: [0.55, 0.3, 0.95, 0.7] })
        }, true)
        const r = getRect("mesh-editor-uv-view")
        const s = uvView().viewState()!.uv!
        const k = Math.min(r.width, r.height) / (2 * s.reach)
        const on = (u: number, w: number): Point => ({ x: r.x + r.width / 2 + (u - s.centre[0]) * k, y: r.y + r.height / 2 - (w - s.centre[1]) * k })
        const a = on(0.52, 0.27), b = on(0.98, 0.73)
        const hit = uvView().strokeFaces([a.x, a.y, b.x, a.y, b.x, b.y, a.x, b.y], true)!
        expect([...hit.faces].sort((x, y) => x - y)).toEqual(facesOf(meshId, 1).map(f => f.id).sort((x, y) => x - y))
        expect(hit.uv!.map(n => Math.round(n * 100) / 100)).toEqual([0.52, 0.27, 0.98, 0.73])
    })
})

function hostVoice(id = "m1", type = "mesh", label = "Tower"): void {
    useRealSpeech()
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "pointer",
        getGraph: () => ({ nodes: [{ id, type, label, x: 80, y: 80 }], connections: [] }),
        getParams: () => ({ [id]: {} }),
        subscribeEdits: () => () => {},
    })
    openVoicePanel()
}

/** A stroke as a hand draws it, through the window's own events. */
function draw(points: Point[]): void {
    pointerSequence([
        { type: "down", ...points[0], button: 0, buttons: 1 },
        ...points.slice(1).map(p => ({ type: "move" as const, ...p, button: 0, buttons: 1 })),
        { type: "up", ...points[points.length - 1], button: 0, buttons: 0 },
    ])
}

const noteNumber = () => getVoiceState().pieces[0].n

/** Records the spoken line, `act` as "this" is said; the note as the agent reads it. */
async function say(act: () => void): Promise<string> {
    expect(startVoiceNote({ wavPath: WAV, realtime: true, listening: true })).toBe(true)
    expect(beginHold(0)).toBe(true)
    await settleUntil("the word's time", () => magerie.voice.nowMs() >= THIS_MS - 50, { budgetMs: 4000 })
    act()
    await settleUntil("the file played", () => magerie.voice.nowMs() >= END_MS, { budgetMs: 6000 })
    endHold()
    await settleUntil("the note", () => getVoiceState().pieces.length === 1, { budgetMs: 8000 })
    advanceFrames(2)
    return readVoiceNote(noteNumber())!
}

/** The stroke's picture: its size, how much is the ring's colour, and how many colours are under it. */
function picture(path: string): { width: number; height: number; ring: number; shades: number } {
    const read = magerie.imaging!.decodeFileStraightRGBA8(path, 4096)
    if ("error" in read) throw new Error(read.error)
    const px = new Uint8Array(read.data)
    let ringed = 0
    const shades = new Set<number>()
    for (let i = 0; i < px.length; i += 4) {
        if (px[i] === 0 && px[i + 1] === 229 && px[i + 2] === 255) ringed++
        else shades.add((px[i] >> 3) << 10 | (px[i + 1] >> 3) << 5 | px[i + 2] >> 3)
    }
    return { width: read.width, height: read.height, ring: ringed, shades: shades.size }
}

describeIf(MESH_VIEW && REAL_SPEECH, "voice notes in the editors: talk and circle", () => {
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        host.left = null
        releaseAllMeshes()
    })

    for (const [name, segments, rings] of [["a video's model", 24, 14], ["a big one", 300, 151]] as const) {
        test(`the 3D view, ${name}: the note names the faces in the circle, the part and material, and its picture shows them`, async () => {
            const meshId = open(id => ballWithCap(id, segments, rings))
            hostVoice()
            const c = centre()
            const expected = view().strokeFaces(flat(ring(c, 60)), true)!
            pressKey("g", "KeyG")
            settle()
            const text = await say(() => draw(ring(c, 60)))
            expect(text).toContain("Make this one[1] brighter.")
            expect(text).toContain('circled with the laser on the 3D view of mesh node "Tower" `m1`')
            const total = magerie.mesh!.info(meshId)!.faces
            expect(text).toContain(`${expected.faces.length} of ${total} faces`)
            expect(text).toContain('in part "Barrel", material "Oak"')
            expect(text).not.toContain("board points")
            const stroke = voiceNoteTrack(noteNumber())!.laser[0]
            expect((stroke.data as { faces: number[] }).faces).toEqual(expected.faces)
            expect(text.length).toBeLessThan(6000)
            const shot = picture(stroke.picture!)
            expect(shot.ring).toBeGreaterThan(200)
            expect(shot.shades).toBeGreaterThan(20)
            expect(shot.width).toBeGreaterThan(200)
        })
    }

    test("the UV Editor: the same faces by their places in the layout, where on the picture, and that piece of it", async () => {
        const meshId = open(id => {
            ballWithCap(id)
            apply(id, { op: "uv", projection: "box", faces: facesOf(id, 0).map(f => f.id), rect: [0.05, 0.05, 0.45, 0.95] })
            apply(id, { op: "uv", projection: "box", faces: facesOf(id, 1).map(f => f.id), rect: [0.55, 0.3, 0.95, 0.7] })
        }, true)
        hostVoice()
        const r = getRect("mesh-editor-uv-view")
        const s = uvView().viewState()!.uv!
        const k = Math.min(r.width, r.height) / (2 * s.reach)
        const c = { x: r.x + r.width / 2 + (0.75 - s.centre[0]) * k, y: r.y + r.height / 2 - (0.5 - s.centre[1]) * k }
        pressKey("g", "KeyG")
        settle()
        const text = await say(() => draw(ring(c, 0.28 * k)))
        expect(text).toContain('circled with the laser on the UV Editor of mesh node "Tower" `m1`')
        expect(text).toContain('in part "Lid", material "Iron", at x 0.47-1.03, y 0.22-0.78 of its picture')
        const stroke = voiceNoteTrack(noteNumber())!.laser[0]
        const lid = new Set(facesOf(meshId, 1).map(f => f.id))
        const faces = (stroke.data as { faces: number[] }).faces
        expect(faces.length).toBe(lid.size)
        expect(faces.every(f => lid.has(f))).toBe(true)
        expect(picture(stroke.picture!).ring).toBeGreaterThan(200)
    })

    test("a dot names the one face; the pointer's click too; a note goes on as the UV Editor opens and the editor closes", async () => {
        open()
        hostVoice()
        const c = centre()
        const one = view().strokeFaces([c.x, c.y], false)!.faces[0]
        const text = await say(() => {
            pressKey("g", "KeyG")
            settle()
            draw([c, { x: c.x + 1, y: c.y }])
            flyoutRow("mesh-editor-uv")
            pressKey("v", "KeyV")
            settle()
            host.editor!.leave()
            settle()
            finishMotion()
            expect(voiceSurface()).toBe(null)
        })
        expect(text).toContain("Make this one[1] brighter.")
        expect(text).toContain(`Face ${one} in part "Barrel", material "Oak"`)
        expect(text).toContain("went back out to the board")
    })
}, { platformGated: magerie.platform === "windows" && !REAL_SPEECH })

describeIf(MESH_VIEW, "voice notes in the editors: what each says it is", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("the Mesh editor: its name, its panes, its tool, gone on leaving", () => {
        open(ballWithCap, true)
        const s = voiceSurface()!
        expect(s.name).toBe('the Mesh editor on "Tower"')
        expect(s.node).toEqual({ id: "m1", type: "mesh", label: "Tower" })
        const three = getRect("mesh-editor-viewport"), uv = getRect("mesh-editor-uv-view")
        expect(s.placeAt(three.x + 20, three.y + 200)).toBe("the 3D view")
        expect(s.placeAt(uv.x + uv.width / 2, uv.y + 200)).toBe("the UV Editor")
        pressKey("v", "KeyV")
        settle()
        expect(s.tool()).toBe("select")
        pressKey("g", "KeyG")
        settle()
        expect(s.tool()).toBe("laser")
        // The picture's piece stays in the pane the stroke is on.
        const at = s.rect(ring({ x: uv.x + 30, y: uv.y + 100 }, 20))
        expect(at.x).toBeGreaterThanOrEqual(uv.x)
        expect(at.y).toBeGreaterThanOrEqual(uv.y)
        host.editor!.leave()
        settle()
        finishMotion()
        expect(voiceSurface()).toBe(null)
    })

    test("the Skeleton editor: a loop names the joints in it", () => {
        const node = createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Bones" })
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} withBoard />)
        flushAll()
        doubleClick("node-s1")
        settle()
        finishMotion()
        const s = voiceSurface()!
        expect(s.name).toBe('the Skeleton editor on "Bones"')
        const pane = getRect("mesh-editor-viewport")
        openMenu({ x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 })
        pickRow("Add Skeleton", "Humanoid")
        settle()
        const at = Object.entries(view().viewState()!.joints!.at)
        expect(at.length).toBeGreaterThan(3)
        const r = getRect("mesh-editor-viewport")
        const [id, p] = at[0]
        const spot = { x: r.x + p.x, y: r.y + p.y }
        const point = s.pick("point", [spot])!
        expect((point.data as { joints: Array<{ id: number }> }).joints.map(j => String(j.id))).toEqual([id])
        const all = s.pick("circle", [{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y }, { x: r.x + r.width, y: r.y + r.height }, { x: r.x, y: r.y + r.height }])!
        expect((all.data as { joints: unknown[] }).joints.length).toBe(at.filter(([, q]) => q.x > 0 && q.y > 0 && q.x < r.width && q.y < r.height).length)
        expect(all.text.length).toBeLessThan(300)
    })
})
