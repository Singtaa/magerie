// The cast-scene fixture (js/src/fixtures/cast-scene.ts): a caster's cast at
// a dummy, built from two body files into a document, reopened as the app
// opens one, with its clips, events, keys, effects and light all there. The
// bodies here are the made cast stand-in (cast-stand-in.ts) written out as
// .glb files: no one's own body is ever a fixture.

import { describeIf, test, expect, afterEach, readTexture, skip, missing } from "./framework"
import { buildCast, castSceneSpec, filmCast, withCastPictures, CAST_DEFAULTS, CAST_TIMING } from "../src/fixtures/cast-scene"
import { standinGlb, realPng, STANDIN_PARTS, type StandinMaterial } from "./glb-standin"
import { isGPUAvailable } from "../src/pipeline"
import { restoreMeshes, restoreScenes } from "../src/app"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { meshForNode, releaseAllMeshes } from "../src/mesh"
import { sceneForNode, releaseAllScenes, sceneObjectPort } from "../src/scene"
import { makeCastStandIn, CAST, type CastNames } from "./cast-stand-in"

const HAS = typeof magerie !== "undefined" && magerie.mesh !== undefined && magerie.scene !== undefined

const handles: DocumentHandle[] = []
let dir = ""

function folder(): string {
    dir = magerie.fs.join(magerie.fs.tempDir, `cast scene ${Date.now()}-${Math.floor(Math.random() * 1e4)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

/** The cast stand-in as a .glb at `path` (its socket on it as a joint). */
function writeStandIn(path: string, names?: CastNames): void {
    const id = magerie.mesh!.create()!
    try {
        makeCastStandIn(id, names)
        const glb = magerie.mesh!.toGlb(id, "Stand-in")
        if (!glb) throw new Error(magerie.mesh!.lastError())
        const w = magerie.fs.writeFileBuffer(path, glb.bytes)
        if (!w.ok) throw new Error(w.error.message)
    } finally {
        magerie.mesh!.release(id)
    }
}

/** A picture of one colour as PNG bytes. */
function flat(r: number, g: number, b: number): Uint8Array {
    const t = magerie.gpu!.createBlankTexture(8, 8, r, g, b, 1)
    const png = magerie.gpu!.encodeTextureToPng(t)!
    magerie.gpu!.releaseTexture(t)
    return png
}

const nodeOf = (label: string) => castSceneSpec.build().nodes.find(n => n.label === label)!.id

describeIf(HAS, "the cast-scene fixture", () => {
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        releaseAllScenes()
        releaseAllMeshes()
    })

    test("two body files become a document whose Scene casts: reopened, its cast is all there and plays the same", () => {
        const at = folder()
        const body = magerie.fs.join(at, "caster.glb"), dummy = magerie.fs.join(at, "dummy.glb")
        writeStandIn(body)
        writeStandIn(dummy)
        const docPath = magerie.fs.join(at, "cast.mage")
        const made = createDocument(docPath, castSceneSpec.name)
        if (!made.ok) throw new Error(made.error.message)
        const report = buildCast(made.value, { body, dummy })
        made.value.updateGraph(report.graph)
        expect(made.value.save().ok).toBe(true)
        made.value.close()
        // The stand-in has no Hit, no picture: named, not fatal.
        console.log(`notes: ${report.notes.join("; ")}`)
        expect(report.notes).toContain("the dummy has no hit clip: it rocks back on the hit, made by turn keys (CAST_DUMMY_HIT names a clip)")
        expect(report.notes.some(n => n.includes("no picture"))).toBe(true)
        const dump = report.dump
        console.log(dump)
        // A beat of the wind-up, then Cast: released at the stand-in's frame 4 after the Cast block's start.
        const castAt = (CAST_TIMING.readyAt + CAST_TIMING.ready) * 30
        expect(dump).toContain(`events: release f ${castAt + CAST.release * 30 / CAST.fps}`)
        expect(dump).toContain("light dusk")
        expect(dump).toContain(`plays Idle f 0-12 | ReadySpell f 12-${castAt} (blend 4 f) | Cast f ${castAt}-${castAt + 30} (blend 3 f)`)
        // The hand glow shows through the wind-up.
        expect(dump).toContain("shown keys f 0 off | f 12 on |")
        expect(dump).toContain(`Hand glow  Effect glow  on Caster:${CAST_DEFAULTS.socket}`)
        releaseAllScenes()
        releaseAllMeshes()

        // Opened as the app opens it: the meshes and the scene parked, wired again from the Mesh nodes.
        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        if (!opened.ok) throw new Error(opened.error.message)
        handles.push(opened.value)
        restoreMeshes(opened.value.document, opened.value)
        restoreScenes(opened.value.document, opened.value)
        const scene = sceneForNode(nodeOf("Cast"))!
        const wired = (["Caster", "Dummy", "Ground"] as const).map((label, i) => {
            const mesh = meshForNode(nodeOf(label))!
            // The ground is its grid alone: a Mesh node starts as a cube, which the build must not keep.
            if (label === "Ground") expect(magerie.mesh!.info(mesh)!.faces).toBe(120 * 120)
            else expect(magerie.mesh!.info(mesh)!.faces).toBeGreaterThan(100)
            // Named as the Scene node names them: for the Mesh node wired in.
            return { port: sceneObjectPort(i + 1), name: label, mesh: magerie.mesh!.snapshot(mesh)!, albedos: [] }
        })
        expect(magerie.scene!.setWired(scene, wired)).toBe(true)
        for (const w of wired) magerie.mesh!.release(w.mesh)
        // The cast is as it was made (a known port keeps its object).
        expect(magerie.scene!.dump(scene)).toBe(dump)
        // In tree order: the glow hangs under the caster.
        const names = magerie.scene!.objects(scene)!.map(o => o.name)
        expect([...names].sort()).toEqual(["Caster", "Dummy", "Fireball", "Ground", "Hand glow", "Hit burst"])
        // At the hit, the burst is shown and lights the dummy.
        magerie.scene!.apply(scene, { op: "time", at: "hit" })
        const burst = magerie.scene!.objects(scene)!.find(o => o.name === "Hit burst")!
        expect(burst.shown).toBe(true)
    })

    test("a textured game body films in its pictures: each slot's picture, a plain slot its colour, a cutout cut", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const at = folder()
        const body = magerie.fs.join(at, "caster.glb"), dummy = magerie.fs.join(at, "dummy.glb")
        writeStandIn(body)
        // The dummy as a game exports one: rigged, four materials. The torso a red
        // picture, the head a blue one, the arm no picture (a white factor), the
        // cuff a cutout whose picture is clear (with a magenta factor that must not show).
        const materials: StandinMaterial[] = [
            { name: "skin", picture: flat(0.85, 0.1, 0.1) },
            { name: "face", picture: flat(0.1, 0.15, 0.85) },
            { name: "band", color: [1, 1, 1, 1] },
            { name: "lace", alphaMode: "MASK", alphaCutoff: 0.5, color: [1, 0, 1, 1], picture: realPng(0) },
        ]
        const onto: Record<string, number> = { body_torso: 0, body_head: 1, arm_L: 2, glove_cuff_L: 3 }
        const bytes = standinGlb(STANDIN_PARTS.map(p => ({ ...p, material: onto[p.name] ?? 0 })), { materials, uvs: true })
        expect(magerie.fs.writeFileBuffer(dummy, bytes).ok).toBe(true)
        const made = createDocument(magerie.fs.join(at, "textured.mage"), "t")
        if (!made.ok) throw new Error(made.error.message)
        handles.push(made.value)
        const report = buildCast(made.value, { body, dummy })
        // The slots named in the notes, for a person to share without the file.
        expect(report.notes.some(n => n.startsWith("the dummy's slots: skin (opaque, picture), face (opaque, picture), band (opaque, colour 1 1 1 1)"))).toBe(true)
        // The dummy from the front, filling the frame.
        const camera = { yaw: 180, pitch: 0, distance: 2.6, target: [0, 1.3, 4] as [number, number, number], fovY: 40 }
        const W = 200, H = 200
        type Px = { r: number; g: number; b: number; a: number }
        const count = (img: { at(x: number, y: number): Px }, is: (p: Px) => boolean) => {
            let n = 0
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (is(img.at(x, y))) n++
            return n
        }
        const shot = () => {
            const r = magerie.scene!.render(report.sceneId, { width: W, height: H, supersample: 1, camera })
            if (!r) throw new Error(magerie.scene!.lastError())
            const img = readTexture(r.textureId)!
            magerie.gpu!.releaseTexture(r.textureId)
            return {
                // Deep red (not the orange sky: its green is over half its red), blue, magenta.
                red: count(img, p => p.r > 50 && p.r > 2.5 * p.g && p.r > 2.5 * p.b),
                blue: count(img, p => p.b > 50 && p.b > 2 * p.r && p.b > 2 * p.g),
                magenta: count(img, p => p.r > 50 && p.b > 50 && p.r > 2.5 * p.g && p.b > 2.5 * p.g),
            }
        }
        const plain = shot()
        const shown = await withCastPictures(made.value, report.graph, shot)
        console.log(`textured: plain ${JSON.stringify(plain)}  with pictures ${JSON.stringify(shown)}`)
        expect(plain.red + plain.blue).toBe(0)
        expect(shown.red).toBeGreaterThan(1000)
        expect(shown.blue).toBeGreaterThan(200)
        expect(shown.magenta).toBe(0)
    })

    test("a missing file, a body with no Cast clip, or no such socket says what to set", () => {
        const at = folder()
        const body = magerie.fs.join(at, "caster.glb")
        writeStandIn(body)
        const run = (files: Parameters<typeof buildCast>[1]) => {
            const made = createDocument(magerie.fs.join(at, `t${Math.random()}.mage`), "t")
            if (!made.ok) throw new Error(made.error.message)
            handles.push(made.value)
            try { buildCast(made.value, files); return "" } catch (e) { return String(e) } finally { releaseAllScenes(); releaseAllMeshes() }
        }
        expect(run({ body, dummy: magerie.fs.join(at, "nobody.glb") })).toContain("the dummy: cannot read")
        expect(run({ body, dummy: body, socket: "socket.nowhere" })).toContain("set CAST_SOCKET to one of")
        // A cube has no Cast clip.
        const cube = magerie.mesh!.create()!
        magerie.mesh!.apply(cube, { op: "primitive", shape: "cube" })
        const glb = magerie.mesh!.toGlb(cube, "Cube")!
        magerie.mesh!.release(cube)
        const cubePath = magerie.fs.join(at, "cube.glb")
        magerie.fs.writeFileBuffer(cubePath, glb.bytes)
        expect(run({ body: cubePath, dummy: body })).toContain("the caster has no cast clip: set CAST_CLIP to one of")
        // A setting that names no clip says what there is.
        expect(run({ body, dummy: body, cast: "Throw" })).toContain("CAST_CLIP=Throw: the caster has no such clip (it has")
    })

    test("a body named the way game exports name it casts with no settings, the run saying what it took", async () => {
        const at = folder()
        const body = magerie.fs.join(at, "caster.glb")
        writeStandIn(body, { cast: "SpellCastDirected", idle: "Stand", ready: "ReadySpellDirected", socket: "socket_spell_hand_directed" })
        const dummy = magerie.fs.join(at, "dummy.glb")
        writeStandIn(dummy, { cast: "SpellCastOmni", idle: "Stand", ready: "ReadyUnarmed", socket: "hand_socket" })
        const made = createDocument(magerie.fs.join(at, "game.mage"), "game")
        if (!made.ok) throw new Error(made.error.message)
        handles.push(made.value)
        const report = buildCast(made.value, { body, dummy })
        const castAt = (CAST_TIMING.readyAt + CAST_TIMING.ready) * 30
        expect(report.dump).toContain(`plays Stand f 0-12 | ReadySpellDirected f 12-${castAt} (blend 4 f) | SpellCastDirected f ${castAt}-${castAt + 30} (blend 3 f)`)
        expect(report.dump).toContain("Hand glow  Effect glow  on Caster:socket_spell_hand_directed")
        expect(report.notes).toContain("the caster's cast: SpellCastDirected (by name; CAST_CLIP names another)")
        expect(report.notes).toContain("the caster's idle: Stand (by name; CAST_IDLE names another)")
        expect(report.notes).toContain("the caster's hand socket: socket_spell_hand_directed (by name; CAST_SOCKET names another)")
        // No hit clip: rocked back about its feet on the hit and settled, by turn keys.
        expect(report.dump).toMatch(/turn keys f [\d.]+ 0 180 0 \| f [\d.]+ -18 180 0 smooth \| f [\d.]+ 6 180 0 smooth/)
        // The slots' geometry as counts, for a person to share.
        expect(report.notes.some(n => /^the caster's slot geometry: Material \d+ triangles, 0 without area, 0 back to back, \d+ vertices, 0 unweighted, 0 whose faces cancel$/.test(n))).toBe(true)
        expect(report.notes).toContain("the dummy has no hit clip: it rocks back on the hit, made by turn keys (CAST_DUMMY_HIT names a clip)")
        // A setting outranks the list; CAST_FILM writes every frame.
        releaseAllScenes(); releaseAllMeshes()
        const again = createDocument(magerie.fs.join(at, "set.mage"), "set")
        if (!again.ok) throw new Error(again.error.message)
        handles.push(again.value)
        const film = magerie.fs.join(at, "film")
        const set = buildCast(again.value, { body, dummy, idle: "ReadySpellDirected", ready: "Stand" })
        await filmCast(again.value, set, film)
        const pngs = magerie.fs.readDir(film)
        expect(pngs.ok && pngs.value.filter(e => /^frame_\d{3}\.png$/.test(e.name)).length).toBe(Math.round(Math.max(2.4, CAST_TIMING.readyAt + CAST_TIMING.ready + 1 + 0.6) * 30) + 1)
        expect(set.dump).toContain("plays ReadySpellDirected f 0-12 | Stand f 12-")
        expect(set.notes.some(n => n.startsWith("the caster's idle"))).toBe(false)
    })
})
