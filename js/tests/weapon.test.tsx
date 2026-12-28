// The Weapon (docs/design/3d-body-parts.md, the Weapon section): the
// bodyPart op's weapon built alone in its held frame, every kind; its dials;
// its .glb as the game's prop; the node over it, and the weapons board. In a
// hand: body-parts/body-weapon.test.tsx, in a build that has the parts.

import { describe, describeIf, test, expect, afterEach } from "./framework"
import type { MeshWeaponSettings } from "../src/magerie"
import { bodyWeaponNode, weaponSettings, WEAPON_KINDS } from "../src/nodes/3d/weapon"
import { documentNodeToGraphNode } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { NativePipelineEngine, toExecutableNodes } from "../src/pipeline"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { build, dist, els, info, releaseBuilt, weapon } from "./weapon-checks"
import type { V } from "./weapon-checks"
import { buildWeaponsBoard } from "../src/fixtures/weapons-board"

/** The JSON chunk of a .glb. */
function glbJson(bytes: ArrayBuffer): {
    meshes: Array<{ primitives: Array<{ indices: number; material?: number }> }>
    accessors: Array<{ componentType: number }>
    materials?: unknown[]
    images?: unknown[]
    skins?: unknown[]
} {
    const view = new DataView(bytes)
    const length = view.getUint32(12, true)
    let text = ""
    const u8 = new Uint8Array(bytes, 20, length)
    for (let i = 0; i < u8.length; i++) text += String.fromCharCode(u8[i])
    return JSON.parse(text)
}

describe("the Weapon alone, in its held frame", () => {
    afterEach(() => {
        releaseBuilt()
        releaseAllMeshes()
    })

    test("every kind builds alone in its held frame: no skeleton, one slot and submesh named as the kind, the fist at the origin", () => {
        // The held-prop sizes of a game: about 1.25 m, 0.5 m, 0.32 to 0.45 m, a book, a 0.55 m shield; a one-hand
        // sword about 0.9 m, a 0.4 m dagger, a staff above the head, the stock bow's 1.28 m and its nocks.
        const span: Record<string, [number, number]> = {
            greatsword: [1.2, 1.32], ladle: [0.47, 0.53], wand: [0.32, 0.46], book: [0.24, 0.3], shield: [0.52, 0.6],
            sword: [0.85, 0.97], dagger: [0.38, 0.46], staff: [1.35, 1.5], bow: [1.3, 1.4],
        }
        WEAPON_KINDS.forEach((label, kind) => {
            const w = weapon({ kind })
            const i = info(w.id)
            const name = w.facts.kind
            expect(`${label} ${name in span}`).toBe(`${label} true`)
            expect(`${name} ${i.skeleton?.length ?? 0}`).toBe(`${name} 0`)
            expect(`${name} ${JSON.stringify(i.slots.map(s => [s.name, s.mode]))}`).toBe(`${name} [["${label}","opaque"]]`)
            expect(`${name} ${JSON.stringify((i.parts ?? []).map(p => p.name))}`).toBe(`${name} ["${label}"]`)
            expect(`${name} ${w.facts.tris > 30 && w.facts.tris < 320}`).toBe(`${name} true`)
            // Its length along +Y, the origin inside its box (the fist holds it there).
            const { lo, hi } = w.facts.box
            const long = hi[1] - lo[1]
            expect(`${name} ${long > span[name][0] && long < span[name][1]}`).toBe(`${name} true`)
            const inside = [0, 1, 2].every(k => lo[k] <= 0 && hi[k] >= 0)
            expect(`${name} ${inside}`).toBe(`${name} true`)
            // Every corner has a UV in the picture.
            const uvs = els(w.id).faces.flatMap(f => (f.uvs ?? []).flatMap(uv => uv))
            expect(`${name} ${uvs.length > 0 && uvs.every(u => u >= 0 && u <= 1)}`).toBe(`${name} true`)
        })
    })

    test("each kind's working end along +Y and its striking side along +Z", () => {
        const sword = weapon({ kind: 0 }).facts.box
        // A two-hand hilt: 0.15 m and more below the fist, the blade above.
        expect(sword.lo[1]).toBeLessThan(-0.15)
        expect(sword.hi[1]).toBeGreaterThan(1)
        // The blade's edges along Z, its flat across X.
        expect(sword.hi[2] - sword.lo[2]).toBeGreaterThan(3 * (sword.hi[0] - sword.lo[0]))
        // The ladle's bowl at +Y, open toward +Z (its back toward -Z).
        const ladle = weapon({ kind: 1 }).facts.box
        expect(ladle.hi[1]).toBeGreaterThan(0.3)
        expect(ladle.lo[2]).toBeLessThan(-0.04)
        // The shield's face toward +Z, in front of the fist.
        const shield = weapon({ kind: 4 }).facts.box
        expect(shield.hi[2]).toBeGreaterThan(0.1)
        expect(Math.abs(shield.hi[0] + shield.lo[0])).toBeLessThan(0.001)
        // The book's pages out toward +X from the spine in the fist.
        const book = weapon({ kind: 3 }).facts.box
        expect(book.hi[0]).toBeGreaterThan(0.18)
        expect(book.lo[0]).toBeGreaterThan(-0.03)
        // The sword and the dagger: a one-hand hilt, the edges along Z.
        for (const kind of [5, 6]) {
            const b = weapon({ kind }).facts.box
            expect(b.lo[1]).toBeGreaterThan(-0.15)
            expect(b.hi[2] - b.lo[2]).toBeGreaterThan(3 * (b.hi[0] - b.lo[0]))
        }
        // The staff: held a third of the way up, a good length of shaft below the fist, its head well above.
        const staff = weapon({ kind: 7 }).facts.box
        expect(staff.hi[1]).toBeGreaterThan(0.9)
        expect(staff.lo[1]).toBeLessThan(-0.44)
        expect(staff.lo[1]).toBeGreaterThan(-0.52)
        // The bow: held at its middle, its limbs bending back to the string 0.17 m behind the grip (-Z).
        const bow = weapon({ kind: 8 }).facts.box
        expect(bow.hi[1] + bow.lo[1]).toBeCloseTo(0, 4)
        expect(bow.lo[2]).toBeLessThan(-0.165)
        expect(bow.hi[2]).toBeLessThan(0.03)
        const string = els(weapon({ kind: 8 }).id).verts.filter(v => Math.abs(v.co[1]) < 0.01 && v.co[2] < -0.15)
        expect(string.length).toBeGreaterThan(0)
    })

    test("Length stretches the working part and keeps the grip; Width widens it", () => {
        const plain = weapon({ kind: 0 }).facts.box
        const long = weapon({ kind: 0, length: 1.5 }).facts.box
        expect(long.lo[1]).toBeCloseTo(plain.lo[1], 5)
        expect(long.hi[1] - plain.hi[1]).toBeCloseTo((plain.hi[1] - 0.095) * 0.5, 3)
        const wide = weapon({ kind: 0, width: 1.5 }).facts.box
        expect(wide.hi[1]).toBeCloseTo(plain.hi[1], 5)
        // The guard keeps its size; the blade's edges grow past it only when wide enough.
        expect(wide.hi[2]).toBeGreaterThanOrEqual(plain.hi[2])
        const wideBlade = Math.max(...els(weapon({ kind: 0, width: 1.5 }).id).verts.filter(v => v.co[1] > 0.2).map(v => v.co[2]))
        const plainBlade = Math.max(...els(weapon({ kind: 0 }).id).verts.filter(v => v.co[1] > 0.2).map(v => v.co[2]))
        expect(wideBlade / plainBlade).toBeCloseTo(1.5, 3)
        // A ladle's bowl rides the handle's end.
        const ladle = weapon({ kind: 1 }).facts.box, ladleLong = weapon({ kind: 1, length: 1.5 }).facts.box
        expect(ladleLong.hi[1] - ladle.hi[1]).toBeCloseTo(0.206 * 0.5, 3)
        expect(ladleLong.lo[1]).toBeCloseTo(ladle.lo[1], 5)
        // A staff's head rides its shaft's end; a bow's limbs both stretch from the grip.
        const staff = weapon({ kind: 7 }).facts.box, staffLong = weapon({ kind: 7, length: 1.5 }).facts.box
        expect(staffLong.hi[1] - staff.hi[1]).toBeCloseTo(0.76 * 0.5, 3)
        expect(staffLong.lo[1]).toBeCloseTo(staff.lo[1], 5)
        const bow = weapon({ kind: 8 }).facts.box, bowLong = weapon({ kind: 8, length: 1.5 }).facts.box
        expect(bowLong.hi[1]).toBeCloseTo(bow.hi[1] * 1.5, 3)
        expect(bowLong.lo[1]).toBeCloseTo(bow.lo[1] * 1.5, 3)
        expect(bowLong.lo[2]).toBeCloseTo(bow.lo[2], 5)
    })

    test("Grip thickens the handle in the fist across, and nothing else: not the pommel's wheel, the guard or the blade", () => {
        const pts = (settings: MeshWeaponSettings) => els(weapon(settings).id).verts.map(v => v.co as V)
        const across = (p: V) => Math.hypot(p[0], p[2])
        for (const kind of [5, 6, 0, 1]) {
            const plain = pts({ kind }), thick = pts({ kind, grip: 1.5 })
            expect(thick.length).toBe(plain.length)
            let grew = 0
            plain.forEach((p, i) => {
                const q = thick[i]
                // Along the handle nothing moves.
                expect(q[1]).toBeCloseTo(p[1], 6)
                const r = across(p)
                if (r < 1e-6) return
                const k = across(q) / r
                // Either the handle's 1.5 or untouched; never between, except a taper (none on these kinds).
                expect(`${kind} ${Math.abs(k - 1.5) < 1e-4 || Math.abs(k - 1) < 1e-4}`).toBe(`${kind} true`)
                if (Math.abs(k - 1.5) < 1e-4) {
                    grew++
                    // Only within a fist's reach of the origin along the handle (the ladle's whole handle).
                    expect(`${kind} ${p[1] > -0.24 && p[1] < 0.21}`).toBe(`${kind} true`)
                }
            })
            expect(`${kind} ${grew > 12}`).toBe(`${kind} true`)
            // The blade or bowl, and the guard's tips: untouched.
            const far = plain.map((p, i) => [p, thick[i]] as const).filter(([p]) => p[1] > 0.25 || across(p) > 0.04)
            expect(far.length).toBeGreaterThan(0)
            for (const [p, q] of far) expect(dist(p, q)).toBeLessThan(1e-6)
        }
        // The wand's grip tapers back into its shaft: the fist's ring the full 1.5, the shaft's middle less, its tip none.
        const wand = pts({ kind: 2 }), wandThick = pts({ kind: 2, grip: 1.5 })
        const ratioAt = (y: number) => {
            const i = wand.findIndex(p => Math.abs(p[1] - y) < 1e-5 && across(p) > 1e-6)
            return across(wandThick[i]) / across(wand[i])
        }
        expect(ratioAt(0)).toBeCloseTo(1.5, 4)
        expect(ratioAt(-0.08)).toBeGreaterThan(1.1)
        expect(ratioAt(-0.08)).toBeLessThan(1.5)
        expect(ratioAt(0.12)).toBeCloseTo(1, 4)
        // A book keeps its own (a shield's Grip sizes its strap: the next test).
        const book = pts({ kind: 3 }), bookThick = pts({ kind: 3, grip: 2 })
        book.forEach((p, i) => expect(dist(p, bookThick[i])).toBeLessThan(1e-6))
        // The dial clamps to 0.5..2 and reports itself.
        expect(weapon({ kind: 5, grip: 3 }).facts.settings.grip).toBe(2)
        expect(weapon({ kind: 5 }).facts.settings.grip).toBe(1)
    })

    test("a shield's Grip sizes its strap round the forearm: a ring about +Y scaled across, its riser to the back plate, the rest untouched", () => {
        const pts = (settings: MeshWeaponSettings) => els(weapon(settings).id).verts.map(v => v.co as V)
        const plain = pts({ kind: 4 })
        // The strap's inside (weapon-kinds.py shield(): corners on an ellipse 48 mm across, 50 mm deep at Grip 1)
        // and the back plate.
        const A = 0.048, B = 0.05, plate = 0.084
        for (const g of [0.837, 1.333, 2]) {
            const sized = pts({ kind: 4, grip: g })
            expect(sized.length).toBe(plain.length)
            const moved: V[] = []
            plain.forEach((p, i) => {
                const q = sized[i]
                if (dist(p, q) < 1e-6) return
                // Only the strap, a band up the forearm from the fist; scaled about the Y axis by the dial, nothing along it.
                expect(`${g} ${p[1] >= 0.185 - 1e-6 && p[1] <= 0.215 + 1e-6}`).toBe(`${g} true`)
                expect(`${g} ${dist(q, [p[0] * g, p[1], p[2] * g]) < 1e-6}`).toBe(`${g} true`)
                moved.push(q)
            })
            // A closed ring: its inside's 12 corners, at both edges, on the ellipse the dial sized (the table keeps
            // 5 decimals: within 0.02 mm), all round the axis.
            const inside = moved.filter(q => Math.abs((q[0] / (A * g)) ** 2 + (q[2] / (B * g)) ** 2 - 1) < 1e-3)
            expect(`${g} ${inside.length}`).toBe(`${g} 24`)
            const round = new Set(inside.map(q => Math.round(Math.atan2(q[2], q[0]) * 6 / Math.PI * 2)))
            expect(`${g} ${round.size}`).toBe(`${g} 12`)
            // Its riser still meets the back plate: the strap's points there do not move.
            const atPlate = sized.filter(q => q[1] > 0.185 && q[1] < 0.215 && Math.abs(q[0]) < 0.02 && Math.abs(q[2] - plate) < 1e-6)
            expect(atPlate.length).toBeGreaterThan(3)
        }
        // The biggest strap's front stays inside the shield's body, behind its face (13 cm out from the axis there and more).
        const big = pts({ kind: 4, grip: 2 }).filter((q, i) => dist(q, plain[i]) > 1e-6)
        expect(Math.max(...big.map(q => q[2]))).toBeLessThan(0.13)
    })

    test("each kind's plug says how it is held: the shield strapped, the book clasped, the rest in the fist", () => {
        WEAPON_KINDS.forEach((label, kind) => {
            const plugs = (info(weapon({ kind }).id).sockets ?? []).map(s => `${s.kind} ${s.name}`)
            const want = label === "Shield" ? "plug strap" : label === "Spellbook" ? "plug clasp" : "plug grip"
            expect(`${label} ${JSON.stringify(plugs)}`).toBe(`${label} ${JSON.stringify([want])}`)
        })
    })

    test("alone, its .glb is the game's held prop: one mesh, one primitive, one material and picture, 16-bit indices, no skin", () => {
        // A 1 by 1 PNG, as a file's bytes.
        const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80, 15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
        for (let kind = 0; kind < WEAPON_KINDS.length; kind++) {
            const w = weapon({ kind })
            const out = magerie.mesh!.toGlb(w.id, w.facts.kind, png)!
            expect(out.textured).toBe(true)
            expect(out.joints).toBe(0)
            const file = glbJson(out.bytes)
            expect(`${w.facts.kind} ${file.meshes.length} ${file.meshes[0].primitives.length}`).toBe(`${w.facts.kind} 1 1`)
            expect(`${w.facts.kind} ${file.accessors[file.meshes[0].primitives[0].indices].componentType}`).toBe(`${w.facts.kind} 5123`)
            expect(`${w.facts.kind} ${(file.materials ?? []).length} ${(file.images ?? []).length} ${(file.skins ?? []).length}`).toBe(`${w.facts.kind} 1 1 0`)
        }
    })

    test("the node: no input, its Mesh out, its dials the op's", () => {
        expect(bodyWeaponNode.ports.inputs).toEqual([])
        expect(bodyWeaponNode.ports.outputs.map(p => p.id)).toEqual(["out-mesh"])
        const read = weapon(weaponSettings(bodyWeaponNode.getDefaultParams())).facts.settings as Record<string, number>
        expect(Object.keys(read).sort()).toEqual(Object.keys(bodyWeaponNode.parameters).sort())
        for (const [key, value] of Object.entries(weaponSettings(bodyWeaponNode.getDefaultParams()))) expect(read[key]).toBe(value)
    })

    test("the weapons board: each Weapon alone, its own mesh with one slot named as it", async () => {
        const graph = buildWeaponsBoard()
        const registry = getNodeRegistry()
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: type => registry.get(type) })
        // Its pictures are the document's assets (none here): run the rest.
        const run = graph.nodes.filter(n => n.type !== "image")
        const kept = new Set(run.map(n => n.id))
        engine.setGraph(toExecutableNodes(run.map(documentNodeToGraphNode)), graph.connections.filter(c => kept.has(c.fromNodeId) && kept.has(c.toNodeId)))
        await engine.execute()
        const weapons = graph.nodes.filter(n => n.type === "bodyWeapon")
        expect(weapons.map(n => n.label)).toEqual([...WEAPON_KINDS])
        for (const node of weapons) {
            const id = peekMeshForNode(node.id)
            expect(`${node.label} ${id === undefined ? "no mesh" : info(id).slots.map(s => s.name).join(", ")}`).toBe(`${node.label} ${node.label}`)
        }
        engine.dispose()
    })
})

describeIf(!getNodeRegistry().has("bodyTorso"), "a build without the Creature body parts", () => {
    afterEach(releaseBuilt)

    test("the bodyPart op refuses each of them by name, and says what it has", () => {
        for (const part of ["torso", "arm", "leg", "hand", "foot", "head"]) {
            let refusal = "built"
            try { build(part as "torso") } catch (e) { refusal = (e as Error).message }
            expect(refusal).toBe(`bodyPart: the ${part} is not available in this build (it has: weapon)`)
        }
    })
})
