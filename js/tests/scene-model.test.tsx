// Scenes (docs/design/3d-scene-node.md, 4, 6 and 10; src/core/scene/Scene.h):
// a .glb's node tree imported as objects over held meshes, by the import
// rule of 6.1; the .mscene bytes round trip to the same hash; the eye hides
// a subtree from the bounds, the triangles and the picture; a click picks
// the object under it. Every file here is the made tile
// (test-helpers/madeTileGlb.ts): the real tile is never a fixture.

import { describe, test, expect, afterEach, readTexture } from "./framework"
import { madeTileGlb } from "./test-helpers/madeTileGlb"
import { treeTriangles, TREE_MODELS } from "./test-helpers/madeTile"

const scenes: string[] = []
const meshes: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

function scene(): string {
    const s = magerie.scene!.create()!
    scenes.push(s)
    return s
}

let lightCache: ReturnType<typeof madeTileGlb> | null = null
const light = () => (lightCache ??= madeTileGlb({ pictureSize: 16 }))

function imported(file = light()): string {
    const s = scene()
    const facts = magerie.scene!.importGlb(s, file.bytes)
    expect(facts === null ? magerie.scene!.lastError() : "imported").toBe("imported")
    return s
}

function rows(s: string) {
    return magerie.scene!.objects(s)!
}

describe("scene import (6.1, 6.2)", () => {
    afterEach(cleanup)

    test("the probe opens a tile as a Scene and one mesh as a Mesh", () => {
        const probe = magerie.scene!.probeGlb(light().bytes)!
        expect(probe.opensAsScene).toBe(true)
        expect(probe.meshNodes).toBe(87)
        expect(probe.meshes).toBe(9)
        expect(probe.roots).toBe(1)
        expect(probe.skinned).toBe(0)

        const cube = magerie.mesh!.create()!
        meshes.push(cube)
        magerie.mesh!.apply(cube, { op: "primitive", shape: "cube" })
        const glb = magerie.mesh!.toGlb(cube)!
        expect(magerie.scene!.probeGlb(glb.bytes)!.opensAsScene).toBe(false)
    })

    test("a tile's nodes become objects over one held mesh a model", () => {
        const file = light()
        const s = scene()
        const facts = magerie.scene!.importGlb(s, file.bytes)!
        expect(facts.sources).toBe(9)
        // Only the pictures a mesh uses: nine of the file's 13.
        expect(facts.pictures).toBe(file.usedPictures)
        expect(facts.pictures).toBe(9)
        expect(facts.sourceTriangles).toBe(file.sourceTriangles)
        expect(facts.placedTriangles).toBe(file.placedTriangles)
        // Tile, Ground, Trees, and the 86 trees: no model is placed more
        // than 32 times among one parent's nodes, so no set.
        expect(facts.sets).toBe(0)
        expect(facts.objects).toBe(89)
        expect(facts.meshObjects).toBe(87)
        const tree = rows(s)
        expect(tree[0].name).toBe("Tile")
        expect(tree[0].parent).toBe(null)
        const trees = tree.find(r => r.name === "Trees")!
        expect(tree.filter(r => r.parent === trees.id).length).toBe(86)
        // Every tree object names one of the eight tree sources.
        const sources = magerie.scene!.sources(s)!
        const treeSources = new Set(sources.filter(r => r.name.startsWith("Tree ")).map(r => r.id))
        expect(treeSources.size).toBe(8)
        expect(tree.filter(r => r.parent === trees.id).every(r => r.kind === "mesh" && treeSources.has(r.sources[0]))).toBe(true)
        for (let i = 0; i < TREE_MODELS.length; i++) {
            const t = TREE_MODELS[i]
            expect(sources.find(r => r.name === `Tree ${i + 1}`)!.triangles).toBe(treeTriangles(t.sides, t.tiers))
        }
        expect(magerie.scene!.info(s)!.shownTriangles).toBe(file.placedTriangles)
    })

    test("EXT_mesh_gpu_instancing nodes become instance sets", () => {
        const file = madeTileGlb({ instanced: true, pictureSize: 0 })
        expect(magerie.scene!.probeGlb(file.bytes)!.instanced).toBe(8)
        const s = scene()
        const facts = magerie.scene!.importGlb(s, file.bytes)!
        expect(facts.sets).toBe(8)
        expect(facts.placements).toBe(86)
        expect(facts.placedTriangles).toBe(file.placedTriangles)
        const sets = rows(s).filter(r => r.kind === "set")
        expect(sets.reduce((n, r) => n + r.placements, 0)).toBe(86)
        // Named by their node (the count is the row's own column).
        expect(sets.every(r => r.name.startsWith("Tree "))).toBe(true)
    })

    test("more than 32 placements of one model among siblings fold into a set", () => {
        const file = madeTileGlb({ full: true, pictureSize: 0 })
        const s = scene()
        const facts = magerie.scene!.importGlb(s, file.bytes)!
        expect(facts.placedTriangles).toBe(file.placedTriangles)
        expect(facts.sourceTriangles).toBe(file.sourceTriangles)
        expect(facts.sources).toBe(file.models)
        // 1,290 clutter of eight models: every one over 32, so eight sets.
        const clutter = rows(s).find(r => r.name === "Clutter")!
        const under = rows(s).filter(r => r.parent === clutter.id)
        expect(under.length).toBe(8)
        expect(under.every(r => r.kind === "set")).toBe(true)
        expect(under.reduce((n, r) => n + r.placements, 0)).toBe(1290)
        // Over a million triangles placed (the full tile's 1.05 M shape).
        expect(file.placedTriangles > 1_000_000).toBe(true)
    })

    test("a file that is not a glb imports nothing and says why", () => {
        const s = scene()
        expect(magerie.scene!.importGlb(s, new Uint8Array([1, 2, 3, 4]))).toBe(null)
        expect(magerie.scene!.lastError().length > 0).toBe(true)
        expect(magerie.scene!.info(s)!.objects).toBe(0)
        expect(magerie.scene!.probeGlb(new Uint8Array(8))).toBe(null)
    })
})

describe("scene bytes (10.1)", () => {
    afterEach(cleanup)

    test("the .mscene, the held meshes and the pictures round trip to the same hash", () => {
        const s = imported()
        const before = magerie.scene!.info(s)!
        const bytes = magerie.scene!.toBytes(s)!
        const t = scene()
        expect(magerie.scene!.load(t, bytes)).toBe(true)
        // Tables only: nothing draws until the meshes come.
        expect(magerie.scene!.sources(t)!.every(r => !r.loaded)).toBe(true)
        expect(magerie.scene!.info(t)!.shownTriangles).toBe(0)
        for (const src of magerie.scene!.sources(s)!) {
            expect(magerie.scene!.loadSource(t, src.id, magerie.scene!.sourceBytes(s, src.id)!)).toBe(true)
        }
        for (let i = 0; i < before.pictures; i++) {
            expect(magerie.scene!.loadPicture(t, i, magerie.scene!.pictureBytes(s, i)!.bytes)).toBe(true)
        }
        const after = magerie.scene!.info(t)!
        expect(after.hash).toBe(before.hash)
        expect(after.shownTriangles).toBe(before.shownTriangles)
        expect(JSON.stringify(rows(t))).toBe(JSON.stringify(rows(s)))
    })

    test("damaged bytes load nothing", () => {
        const s = imported()
        const bytes = new Uint8Array(magerie.scene!.toBytes(s)!)
        const t = scene()
        expect(magerie.scene!.load(t, bytes.slice(0, bytes.length - 9))).toBe(false)
        expect(magerie.scene!.info(t)!.objects).toBe(0)
        const wrong = bytes.slice()
        wrong[0] = 0
        expect(magerie.scene!.load(t, wrong)).toBe(false)
    })
})

describe("the eye (show)", () => {
    afterEach(cleanup)

    test("a hidden folder hides its subtree from the triangles, the bounds and the tree", () => {
        const file = light()
        const s = imported(file)
        const trees = rows(s).find(r => r.name === "Trees")!
        const ground = magerie.scene!.sources(s)!.find(r => r.name === "Ground")!
        const hashBefore = magerie.scene!.info(s)!.hash
        expect(magerie.scene!.show(s, trees.id, false)).toBe(true)
        expect(magerie.scene!.show(s, trees.id, false)).toBe(false)
        const info = magerie.scene!.info(s)!
        expect(info.shownTriangles).toBe(ground.triangles)
        expect(info.hash === hashBefore).toBe(false)
        const under = rows(s).filter(r => r.parent === trees.id)
        expect(under.every(r => !r.shown && !r.hidden)).toBe(true)
        // The trees stand above the ground: hidden, the box is lower.
        const hiddenTop = info.bounds!.max[1]
        expect(magerie.scene!.show(s, trees.id, true)).toBe(true)
        expect(magerie.scene!.info(s)!.bounds!.max[1] > hiddenTop).toBe(true)
        expect(magerie.scene!.info(s)!.hash).toBe(hashBefore)
        expect(magerie.scene!.show(s, 999999, false)).toBe(false)
    })
})

describe("pick", () => {
    afterEach(cleanup)

    test("the pixel over a tree picks that tree; over the ground, the ground", () => {
        const s = imported(madeTileGlb({ pictureSize: 0 }))
        const tree = rows(s).find(r => r.name === "Tree 3.1") ?? rows(s).find(r => r.kind === "mesh" && r.name.startsWith("Tree"))!
        const box = magerie.scene!.bounds(s, tree.id)!
        const top: [number, number, number] = [(box.min[0] + box.max[0]) / 2, box.max[1], (box.min[2] + box.max[2]) / 2]
        // From straight above the tree's crown, a few metres up.
        const camera = { yaw: 0, pitch: 89, distance: 12, target: top }
        const hit = magerie.scene!.pick(s, { width: 400, height: 300, x: 200, y: 150, camera })!
        expect(hit.object).toBe(tree.id)
        expect(hit.placement).toBe(-1)
        // Far beside every tree: the ground's object.
        const ground = rows(s).find(r => r.name === "Ground")!
        const corner = { yaw: 0, pitch: 89, distance: 12, target: [243, 0, 243] as [number, number, number] }
        const groundHit = magerie.scene!.pick(s, { width: 400, height: 300, x: 200, y: 150, camera: corner })
        expect(groundHit?.object).toBe(ground.id)
        // Hidden, it picks no more.
        magerie.scene!.show(s, ground.id, false)
        expect(magerie.scene!.pick(s, { width: 400, height: 300, x: 200, y: 150, camera: corner })).toBe(null)
    })

    test("a set's placement picks as the set, with its index", () => {
        const s = imported(madeTileGlb({ instanced: true, pictureSize: 0 }))
        const set = rows(s).find(r => r.kind === "set")!
        // Every placement's top, by the set's bounds is too coarse: pick
        // from above the whole tile and read what comes back.
        let found = false
        for (let gx = 0; gx < 40 && !found; gx++) {
            for (let gy = 0; gy < 30 && !found; gy++) {
                const hit = magerie.scene!.pick(s, { width: 800, height: 600, x: 10 + gx * 20, y: 10 + gy * 20, camera: { yaw: 0, pitch: 89 } })
                if (hit && hit.object === set.id) {
                    expect(hit.placement >= 0 && hit.placement < set.placements).toBe(true)
                    found = true
                }
            }
        }
        expect(found).toBe(true)
    })
})

describe("scene render", () => {
    afterEach(cleanup)

    test("the framed tile draws every shown triangle, the pictures on their pieces", () => {
        const s = imported()
        const r = magerie.scene!.render(s, { width: 640, height: 400, supersample: 1 })
        expect(r === null ? magerie.scene!.lastError() : "drawn").toBe("drawn")
        textures.push(r!.textureId)
        expect(r!.stats.triangles).toBe(magerie.scene!.info(s)!.shownTriangles)
        // A source a picture: nine pieces, nine draws.
        expect(r!.stats.draws).toBe(9)
    })

    test("hiding the trees changes the picture; showing them brings it back", () => {
        const s = imported()
        const trees = rows(s).find(r => r.name === "Trees")!
        const camera = { yaw: 30, pitch: 25 }
        const pic = () => {
            const r = magerie.scene!.render(s, { width: 320, height: 200, supersample: 1, camera })!
            textures.push(r.textureId)
            return readTexture(r.textureId).data
        }
        const shown = pic()
        magerie.scene!.show(s, trees.id, false)
        const hidden = pic()
        magerie.scene!.show(s, trees.id, true)
        const again = pic()
        let differ = 0
        for (let i = 0; i < shown.length; i++) if (shown[i] !== hidden[i]) differ++
        expect(differ > 100).toBe(true)
        let same = true
        for (let i = 0; i < shown.length && same; i++) same = shown[i] === again[i]
        expect(same).toBe(true)
    })
})
