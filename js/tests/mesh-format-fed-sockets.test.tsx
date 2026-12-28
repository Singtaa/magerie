// Two .mmesh layers that met in one merge: the fed record (#1449, layer 20,
// written from version 5) and the sockets table (the body parts, layer 21,
// written from version 7). Each has its own number and both writers and
// readers stay. The fixtures are files as each was saved
// (js/tests/fixtures/README.md): one with the record alone, one with the
// sockets alone, one with both. Each opens whole and saves back byte for
// byte, and today's writer writes the same bytes from the same source, so a
// layer that changed its number, or a writer that dropped one, fails here.
// The try builds of 3 Dec (try 11) wrote the sockets under 20 before the
// record took it, and boards were saved on them: a real one opens with its
// sockets, and saved again it writes them under 21.

import { describe, test, expect, afterEach, repoPath } from "./framework"
import type { MeshOp } from "../src/magerie"

const made: string[] = []
const snapshots: string[] = []

function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function run(id: string, op: MeshOp): void {
    if (magerie.mesh!.apply(id, op) === null) throw new Error(`${op.op}: ${magerie.mesh!.lastError()}`)
}

/** `node` fed from `source` (one reference held until the test ends). */
function fed(node: string, source: string): void {
    const s = magerie.mesh!.snapshot(source)!
    snapshots.push(s)
    if (!magerie.mesh!.feed(node, s)) throw new Error(`feed: ${magerie.mesh!.lastError()}`)
}

/** A plane whose open rim is the socket hip.R on the joint stub. */
function socketed(): string {
    const id = engine()
    run(id, { op: "primitive", shape: "plane" })
    const rim = [...magerie.mesh!.elements(id)!.faces[0].verts]
    run(id, { op: "addJoint", at: [0, 1, 0], name: "stub" })
    run(id, { op: "markSocket", name: "hip.R", verts: rim, joint: "stub", takes: "leg" })
    return id
}

/** Each fixture's source: the same build every time. */
const FED_SOCKETS_SOURCES: Record<string, () => string> = {
    // A Mesh node fed a cube, then edited: the record alone (version 5). Exact
    // coordinates, so every platform writes the same bytes.
    "fed-v5": () => {
        const node = engine()
        const source = engine()
        run(source, { op: "primitive", shape: "cube" })
        fed(node, source)
        const v = magerie.mesh!.elements(node)!.verts[0]
        run(node, { op: "transform", verts: [v.id], translate: [0, 0.25, 0] })
        return node
    },
    // A plane with one socket on its own joint: the sockets alone (version 7).
    "sockets-v7": () => socketed(),
    // A Mesh node fed the socketed plane, unedited: both layers (version 7).
    "fed-sockets-v7": () => {
        const node = engine()
        fed(node, socketed())
        return node
    },
}

/** What a fixture's mesh says of the two layers, in words. */
function layersOf(id: string): string {
    const info = magerie.mesh!.info(id)!
    const rows = (info.sockets ?? []).map(s => `${s.name} ${s.joint} ${s.takes} ${s.rim.length}`).join(", ")
    return `fed ${info.fed ? `${info.fed.hash} ${info.fed.edited ? "edited" : "unedited"}` : "none"}; sockets ${rows || "none"}`
}

type Want = { version: number; layers: string; hash: string }

function fixture(name: string): { bytes: ArrayBuffer; want: Want } {
    const bytes = magerie.fs.readFileBuffer(repoPath(`js/tests/fixtures/mmesh/${name}.mmesh`))
    const json = magerie.fs.readFile(repoPath(`js/tests/fixtures/mmesh/${name}.json`))
    if (!bytes.ok || !json.ok) throw new Error(`cannot read the ${name} fixture`)
    return { bytes: bytes.value, want: JSON.parse(json.value) as Want }
}

const version = (bytes: ArrayBuffer) => new DataView(bytes).getUint16(6, true)

function same(a: ArrayBuffer, b: ArrayBuffer): boolean {
    const x = new Uint8Array(a), y = new Uint8Array(b)
    return x.length === y.length && x.every((v, i) => v === y[i])
}

describe(".mmesh: the fed record (layer 20) and the sockets table (layer 21)", () => {
    afterEach(() => {
        for (const s of snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    for (const [name, wantVersion, wantLayers] of [
        ["fed-v5", 5, /^fed [0-9a-f]{16} edited; sockets none$/],
        ["sockets-v7", 7, /^fed none; sockets hip\.R stub leg 4$/],
        ["fed-sockets-v7", 7, /^fed [0-9a-f]{16} unedited; sockets hip\.R stub leg 4$/],
    ] as const) {
        test(`${name}: the saved file opens whole, says it, and saves back byte for byte`, () => {
            const { bytes, want } = fixture(name)
            expect(version(bytes)).toBe(wantVersion)
            expect(want.version).toBe(wantVersion)
            const id = engine()
            expect(magerie.mesh!.load(id, bytes)).toBe(true)
            const layers = layersOf(id)
            expect(wantLayers.test(layers)).toBe(true)
            expect(layers).toBe(want.layers)
            expect(magerie.mesh!.info(id)!.hash).toBe(want.hash)
            expect(same(magerie.mesh!.toBytes(id)!, bytes)).toBe(true)
        })

        test(`${name}: today's writer writes the file's bytes from its source`, () => {
            const id = FED_SOCKETS_SOURCES[name]()
            expect(layersOf(id)).toBe(fixture(name).want.layers)
            expect(same(magerie.mesh!.toBytes(id)!, fixture(name).bytes)).toBe(true)
        })
    }

    test("a fed record in a version 7 file with no sockets (a joint name only version 7 holds) opens as the fed record, not as try 11's sockets", () => {
        const source = engine()
        run(source, { op: "primitive", shape: "plane" })
        run(source, { op: "addJoint", at: [0, 1, 0], name: "upper arm" })
        const node = engine()
        fed(node, source)
        const want = layersOf(node)
        expect(/^fed [0-9a-f]{16} unedited; sockets none$/.test(want)).toBe(true)
        const bytes = magerie.mesh!.toBytes(node)!
        expect(version(bytes)).toBe(7)
        const id = engine()
        expect(magerie.mesh!.load(id, bytes)).toBe(true)
        expect(layersOf(id)).toBe(want)
        expect(same(magerie.mesh!.toBytes(id)!, bytes)).toBe(true)
    })

    test("try 11's file (the sockets under 20, as older boards hold them) opens with its socket and no record; saved again, the table is at 21 and opens the same", () => {
        const bytes = magerie.fs.readFileBuffer(repoPath("js/tests/fixtures/mmesh/try11-sockets-v7.mmesh"))
        if (!bytes.ok) throw new Error("cannot read the try 11 fixture")
        expect(version(bytes.value)).toBe(7)
        const id = engine()
        expect(magerie.mesh!.load(id, bytes.value)).toBe(true)
        expect(layersOf(id)).toBe("fed none; sockets hip.R stub leg 4")
        expect(magerie.mesh!.info(id)!.hash).toBe("225e3def70417e5c")
        // Saved again the table moves to 21: other bytes, the same socket and mesh.
        const again = magerie.mesh!.toBytes(id)!
        expect(version(again)).toBe(7)
        expect(same(again, bytes.value)).toBe(false)
        const back = engine()
        expect(magerie.mesh!.load(back, again)).toBe(true)
        expect(layersOf(back)).toBe("fed none; sockets hip.R stub leg 4")
        expect(magerie.mesh!.info(back)!.hash).toBe("225e3def70417e5c")
        expect(same(magerie.mesh!.toBytes(back)!, again)).toBe(true)
    })
})
