// A model's parts, as the Parts panel manages them (src/core/mesh/MeshParts.h;
// a body in about 51 parts). The table's order, counts and selection in
// info(); select by part; new, rename, reorder, merge, delete, lock, reset to
// the file's; groups from the glb's tree; and the one rule: an edit changes
// only shown, unlocked parts. Every mesh here is made by the test, the .glb
// by glb-standin.ts.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshPartInfo } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { standinGlb, STANDIN_PARTS, type StandinPart } from "./glb-standin"

const made: string[] = []

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function parts(id: string): MeshPartInfo[] {
    return magerie.mesh!.info(id)!.parts ?? []
}

function part(id: string, name: string): MeshPartInfo {
    const p = parts(id).find(q => q.name === name)
    if (!p) throw new Error(`no part ${name} in ${parts(id).map(q => q.name).join(", ")}`)
    return p
}

function imported(list: StandinPart[] = STANDIN_PARTS): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    if (magerie.mesh!.apply(id, { op: "import", data: magerie.crypto.base64Encode(standinGlb(list)) }) === null) throw new Error(magerie.mesh!.lastError())
    return id
}

/** A cube body (part 1) with two pieces built on the -X side only: a glove
 *  (part 2) and a boot (part 3), each its own shell. */
function bodyWithPieces(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    expect(run(id, { op: "primitive", shape: "cube", settings: { subdivisions: 2, size: 1 } })).not.toContain("error")
    centreOnOrigin(id)
    run(id, { op: "part", part: 1, faces: els(id).faces.map(f => f.id) })
    const glove = magerie.mesh!.apply(id, { op: "build", verts: [[-0.8, 0, 0], [-0.9, 0, 0], [-0.9, 0.1, 0], [-0.8, 0.1, 0]], faces: [[0, 1, 2, 3]] })!
    const boot = magerie.mesh!.apply(id, { op: "build", verts: [[-0.8, -0.6, 0], [-0.9, -0.6, 0], [-0.9, -0.5, 0], [-0.8, -0.5, 0]], faces: [[0, 1, 2, 3]] })!
    run(id, { op: "part", part: 2, faces: glove.made.faces })
    run(id, { op: "part", part: 3, faces: boot.made.faces })
    run(id, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Glove_R" }, { part: 3, name: "Boot_R" }] })
    return id
}

const facesOf = (id: string, p: number) => els(id).faces.filter(f => (f.part ?? 0) === p)

describe("parts: what info() says of each", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("each part its triangles, selected faces, lock and the file's shown state, in the table's order", () => {
        const id = imported()
        const list = parts(id)
        expect(list.map(p => p.name)).toEqual(STANDIN_PARTS.map(p => p.name))
        // Each stand-in part is 2 quads of 2 triangles: 4 faces, 4 triangles.
        expect(list.map(p => `${p.faces}/${p.triangles}`)).toEqual(STANDIN_PARTS.map(() => "4/4"))
        expect(list.map(p => p.shownByDefault)).toEqual(STANDIN_PARTS.map(p => p.visible))
        expect(list.every(p => !p.locked && p.selected === 0)).toBe(true)
        const head = part(id, "body_head")
        run(id, { op: "select", parts: [head.part] })
        expect(parts(id).map(p => p.selected)).toEqual(list.map(p => p.part === head.part ? 4 : 0))
    })

    test("a group from the glb's tree: a mesh-less node over the styles; a group extra wins; one node over all groups nothing", () => {
        const styles: StandinPart[] = [
            STANDIN_PARTS[0],
            { ...STANDIN_PARTS[5], name: "hair_1", visible: true, folder: "Hair" },
            { ...STANDIN_PARTS[5], name: "hair_2", visible: false, folder: "Hair" },
        ]
        const id = imported(styles)
        expect(parts(id).map(p => `${p.name} ${p.group}`)).toEqual(["body_torso body", "hair_1 Hair", "hair_2 Hair"])
        // Every part under one node (the model's own): no group from it.
        const id2 = imported(styles.map(p => ({ ...p, folder: "Armature" })))
        expect(parts(id2).map(p => p.group)).toEqual(["", "", ""])
    })

    test("folders in folders: read from the glb's nested nodes, kept as a path, written back as nodes and read again", () => {
        const pieces: StandinPart[] = [
            { ...STANDIN_PARTS[0], folder: "Armature/Body" },
            { ...STANDIN_PARTS[3], folder: "Armature/Gear/Hands" },
            { ...STANDIN_PARTS[5], name: "hair_1", visible: true, folder: "Armature/Gear/Hair" },
            { ...STANDIN_PARTS[5], name: "hair_2", visible: true, folder: "Armature/Gear" },
        ]
        // The node over them all (Armature) is no folder; the rest nest.
        const tree = (of: string) => parts(of).map(p => `${p.name} ${p.group}`).sort()
        const id = imported(pieces)
        expect(tree(id)).toEqual(["body_torso Body", "glove_cuff_L Gear/Hands", "hair_1 Gear/Hair", "hair_2 Gear"])
        // A path is kept tidy: spaces and empty names go.
        const torso = part(id, "body_torso").part
        expect(run(id, { op: "parts", set: [{ part: torso, group: " Body / Skin/ " }] })).not.toContain("error")
        expect(part(id, "body_torso").group).toBe("Body/Skin")
        // Export: a mesh-less node per folder, over its parts and folders,
        // all under one root named for the mesh.
        const bytes = magerie.mesh!.toGlb(id, "Doll")!.bytes
        expect(glbNames(bytes).map((n, i) => `${n} ${glbFolders(bytes)[i]}`).sort())
            .toEqual(["body_torso Doll/Body/Skin", "glove_cuff_L Doll/Gear/Hands", "hair_1 Doll/Gear/Hair", "hair_2 Doll/Gear"])
        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.apply(back, { op: "import", data: magerie.crypto.base64Encode(bytes) })).not.toBeNull()
        expect(tree(back)).toEqual(tree(id))
        // A file whose folders come only from its nodes reads the same tree.
        const bare = imported([{ ...STANDIN_PARTS[0], folder: "Body/Skin" }, { ...STANDIN_PARTS[3], folder: "Gear/Hands" }])
        expect(tree(bare)).toEqual(["body_torso Body/Skin", "glove_cuff_L Gear/Hands"])
    })
})

describe("parts: managing them", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a new part from the selection, named, one undo step", () => {
        const id = bodyWithPieces()
        const top = els(id).faces.filter(f => (f.part ?? 0) === 1).slice(0, 3).map(f => f.id)
        expect(run(id, { op: "part", part: "new", faces: top, name: "Collar" })).toBe("New submesh Collar: 3 faces")
        const collar = part(id, "Collar")
        expect(collar.part).toBe(4)
        expect(collar.faces).toBe(3)
        expect(parts(id).map(p => p.name)).toEqual(["Body", "Glove_R", "Boot_R", "Collar"])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id).map(p => p.name)).toEqual(["Body", "Glove_R", "Boot_R"])
        // Unnamed: "Part n".
        expect(run(id, { op: "part", part: "new", faces: top })).toBe("New submesh Submesh 4: 3 faces")
    })

    test("rename, reorder, merge and delete; each one undo step", () => {
        const id = bodyWithPieces()
        expect(run(id, { op: "parts", set: [{ part: 2, name: "Hand_R" }] })).toBe("Rename submesh to Hand_R")
        expect(run(id, { op: "parts", order: [3, 1] })).toBe("Reorder submeshes")
        expect(parts(id).map(p => p.name)).toEqual(["Boot_R", "Body", "Hand_R"])
        // Export follows the order.
        const file = glbNames(magerie.mesh!.toGlb(id, "Doll")!.bytes)
        expect(file).toEqual(["Boot_R", "Body", "Hand_R"])
        expect(run(id, { op: "parts", merge: { into: 1, parts: [2, 3] } })).toBe("Merge 3 submeshes into Body (2 faces)")
        expect(parts(id).map(p => `${p.name} ${p.faces}`)).toEqual([`Body ${24 + 2}`])
        expect(magerie.mesh!.undo(id)).toBe(true)
        const facesBefore = els(id).faces.length
        expect(run(id, { op: "parts", remove: [2] })).toBe("Delete submesh Hand_R (1 face)")
        expect(els(id).faces.length).toBe(facesBefore - 1)
        expect(parts(id).map(p => p.name)).toEqual(["Boot_R", "Body"])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id).map(p => p.name)).toEqual(["Boot_R", "Body", "Hand_R"])
    })

    test("show all, hide all and reset to the file's: one undo step each", () => {
        const id = imported()
        const all = parts(id).map(p => p.part)
        expect(run(id, { op: "parts", set: all.map(p => ({ part: p, visible: true })) })).toBe(`Show ${all.length} submeshes`)
        expect(parts(id).every(p => p.visible)).toBe(true)
        expect(run(id, { op: "parts", reset: true })).toBe("Submeshes as their default")
        expect(parts(id).map(p => p.visible)).toEqual(STANDIN_PARTS.map(p => p.visible))
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id).every(p => p.visible)).toBe(true)
    })

    test("a locked part is never selected, moved into another part, merged or deleted", () => {
        const id = bodyWithPieces()
        expect(run(id, { op: "parts", set: [{ part: 2, locked: true }] })).toBe("Lock Glove_R")
        expect(part(id, "Glove_R").locked).toBe(true)
        run(id, { op: "select", faces: "all" })
        expect(part(id, "Glove_R").selected).toBe(0)
        expect(part(id, "Body").selected).toBe(24)
        run(id, { op: "select", parts: [2], mode: "set" })
        expect(magerie.mesh!.info(id)!.selected.faces).toEqual([])
        const glove = facesOf(id, 2).map(f => f.id)
        expect(run(id, { op: "part", part: 1, faces: glove })).toBe(`error: part: face ${glove[0]} is in a hidden or locked submesh`)
        expect(run(id, { op: "parts", merge: { into: 1, parts: [2] } })).toBe("error: parts: Glove_R is locked; unlock it first")
        expect(run(id, { op: "parts", remove: [2] })).toBe("error: parts: Glove_R is locked; unlock it first")
        // Its vertices and edges are locked too.
        const gloveVerts = new Set(facesOf(id, 2).flatMap(f => f.verts))
        run(id, { op: "select", verts: "all" })
        expect(magerie.mesh!.info(id)!.selected.verts.filter(v => gloveVerts.has(v))).toEqual([])
    })

    test("lock, the file's shown state and the order survive a save, a load and a glb round trip", () => {
        const id = imported()
        const cape = part(id, "cape_long"), head = part(id, "body_head")
        run(id, { op: "parts", set: [{ part: cape.part, visible: true }, { part: head.part, locked: true }] })
        run(id, { op: "parts", order: [cape.part] })
        const copy = magerie.mesh!.create()!
        made.push(copy)
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(parts(copy)).toEqual(parts(id))
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect(part(copy, "cape_long").shownByDefault).toBe(false)
        // A glb carries the lock as an extra, and each part's default as its
        // visibility: the cape, shown in the editor, is still hidden by default.
        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.apply(back, { op: "import", data: magerie.crypto.base64Encode(magerie.mesh!.toGlb(id, "Villager")!.bytes) })).not.toBeNull()
        expect(parts(back).map(p => `${p.name} ${p.visible} ${p.locked}`)).toEqual(parts(id).map(p => `${p.name} ${p.shownByDefault} ${p.locked}`))
        expect(part(back, "cape_long").visible).toBe(false)
        // Set as Default, then export: the cape goes out shown.
        run(id, { op: "parts", setDefault: true })
        const again = magerie.mesh!.create()!
        made.push(again)
        expect(magerie.mesh!.apply(again, { op: "import", data: magerie.crypto.base64Encode(magerie.mesh!.toGlb(id, "Villager")!.bytes) })).not.toBeNull()
        expect(part(again, "cape_long").visible).toBe(true)
    })

    test("bad parts ops say how to write them", () => {
        const id = bodyWithPieces()
        expect(run(id, { op: "parts", order: [9] })).toBe("error: parts: no part 9")
        expect(run(id, { op: "parts", merge: { into: 1, parts: [1] } })).toBe("error: parts: merge names no part besides the one it merges into")
        expect(run(id, { op: "select", parts: ["x"] } as never)).toBe("error: select: parts is an array of part numbers")
        expect(run(id, { op: "part", part: "next" } as never)).toContain("error: part: part is a whole number, 0 to 65535, or \"new\"")
    })
})

describe("parts: the one rule, an edit changes only shown, unlocked parts", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    for (const how of ["hidden", "locked"] as const) {
        test(`Symmetrize and Mirror of the whole mesh keep a ${how} piece on the dropped side as it was`, () => {
            const id = bodyWithPieces()
            run(id, { op: "parts", set: [{ part: 2, ...(how === "hidden" ? { visible: false } : { locked: true }) }] })
            const glove = JSON.stringify(facesOf(id, 2).map(f => f.verts))
            const coBefore = new Map(els(id).verts.map(v => [v.id, v.co]))
            expect(run(id, { op: "symmetrize", axis: "x", side: "+" })).toBe("Symmetrize +X (shown parts)")
            // The glove is all on -X: still there, untouched; the shown boot went with the -X side.
            expect(JSON.stringify(facesOf(id, 2).map(f => f.verts))).toBe(glove)
            for (const v of facesOf(id, 2).flatMap(f => f.verts)) expect(els(id).verts.find(x => x.id === v)!.co).toEqual(coBefore.get(v)!)
            expect(facesOf(id, 3).length).toBe(0)
            expect(magerie.mesh!.undo(id)).toBe(true)
            expect(run(id, { op: "mirror", axis: "x", side: "+" })).toBe("Mirror X (shown parts)")
            expect(JSON.stringify(facesOf(id, 2).map(f => f.verts))).toBe(glove)
        })
    }

    test("Snap to Symmetry never moves a locked vertex; Tris to Quads leaves a locked part's triangles", () => {
        const id = imported()
        const arm = part(id, "arm_L")
        run(id, { op: "parts", set: [{ part: arm.part, locked: true }] })
        const armVerts = new Set(facesOf(id, arm.part).flatMap(f => f.verts))
        const before = new Map(els(id).verts.map(v => [v.id, v.co]))
        magerie.mesh!.apply(id, { op: "snapSymmetry", axis: "x" })
        for (const v of els(id).verts) if (armVerts.has(v.id)) expect(v.co).toEqual(before.get(v.id)!)
        expect(run(id, { op: "trisToQuads", keep: { weights: false } })).toBe("Tris to Quads (6 quads, 0 triangles left)")
        expect(part(id, "arm_L").faces).toBe(4)
        expect(facesOf(id, arm.part).every(f => f.verts.length === 3)).toBe(true)
    })

    test("an op given no faces changes the editable ones only, and says so when there are none", () => {
        const id = bodyWithPieces()
        run(id, { op: "parts", set: [{ part: 2, visible: false }, { part: 3, locked: true }] })
        expect(run(id, { op: "part", part: 7 })).toBe("Submesh 7: 24 faces")
        expect(facesOf(id, 2).length).toBe(1)
        expect(facesOf(id, 3).length).toBe(1)
        run(id, { op: "parts", set: [{ part: 7, visible: false }] })
        expect(run(id, { op: "part", part: 8 })).toBe("error: part: every part is hidden or locked")
    })

    test("a made mesh's default: Set as Default keeps what shows, Reset returns to it, the .mmesh keeps it and the .glb writes it", () => {
        const id = bodyWithPieces()
        // Made here: every part shown by default, so Reset shows them all.
        expect(parts(id).every(p => p.shownByDefault)).toBe(true)
        run(id, { op: "parts", set: [{ part: 3, visible: false }] })
        expect(run(id, { op: "parts", setDefault: true })).toBe("Set submeshes' default to what shows")
        expect(parts(id).map(p => [p.name, p.shownByDefault])).toEqual([["Body", true], ["Glove_R", true], ["Boot_R", false]])
        // Working view apart from the default: Reset returns to the default.
        run(id, { op: "parts", set: [{ part: 2, visible: false }, { part: 3, visible: true }] })
        expect(run(id, { op: "parts", reset: true })).toBe("Submeshes as their default")
        expect(parts(id).map(p => p.visible)).toEqual([true, true, false])
        // One undo step each.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id).map(p => p.visible)).toEqual([true, false, true])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id).every(p => p.shownByDefault)).toBe(true)
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(magerie.mesh!.redo(id)).toBe(true)
        // The working view differs from the default; the .mmesh keeps both.
        const copy = magerie.mesh!.create()!
        made.push(copy)
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(parts(copy).map(p => [p.visible, p.shownByDefault])).toEqual([[true, true], [false, true], [true, false]])
        // The .glb writes the default, whatever the editor shows now: the
        // game starts as the person set it.
        const nodes = glbNodes(magerie.mesh!.toGlb(id, "Doll")!.bytes)
        expect(nodes.map(n => [n.name, n.extras?.visible_by_default, n.extensions?.KHR_node_visibility?.visible ?? true]))
            .toEqual([["Body", true, true], ["Glove_R", true, true], ["Boot_R", false, false]])
        expect(run(id, { op: "parts", reset: true, setDefault: true })).toContain("error: parts: set [{ part, name?")
    })
})

interface GlbNode {
    name: string
    mesh?: number
    children?: number[]
    extras?: { visible_by_default?: boolean }
    extensions?: { KHR_node_visibility?: { visible: boolean } }
}

/** The mesh nodes of a .glb, in order. */
function glbNodes(bytes: ArrayBuffer): GlbNode[] {
    return glbFile(bytes).nodes.filter(n => n.mesh !== undefined)
}

/** A .glb's JSON: its nodes and its scene's. */
function glbFile(bytes: ArrayBuffer): { nodes: GlbNode[]; scenes: Array<{ nodes: number[] }> } {
    const view = new DataView(bytes)
    const length = view.getUint32(12, true)
    let text = ""
    const u8 = new Uint8Array(bytes, 20, length)
    for (let i = 0; i < u8.length; i++) text += String.fromCharCode(u8[i])
    return JSON.parse(text) as { nodes: GlbNode[]; scenes: Array<{ nodes: number[] }> }
}

/** Each mesh node's folder path in a .glb's node tree, "" at the top. */
function glbFolders(bytes: ArrayBuffer): string[] {
    const file = glbFile(bytes)
    const above = new Map<number, string>()
    const walk = (i: number, path: string) => {
        const n = file.nodes[i]
        if (n.mesh !== undefined) above.set(i, path)
        const here = n.mesh === undefined && (n.children?.length ?? 0) > 0 ? (path ? `${path}/${n.name}` : n.name) : path
        for (const k of n.children ?? []) walk(k, here)
    }
    for (const r of file.scenes[0].nodes) walk(r, "")
    return file.nodes.flatMap((n, i) => n.mesh !== undefined ? [above.get(i) ?? "?"] : [])
}

function glbNames(bytes: ArrayBuffer): string[] {
    return glbNodes(bytes).map(n => n.name)
}
