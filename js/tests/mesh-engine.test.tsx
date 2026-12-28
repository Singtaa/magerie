// The mesh engine (docs/design/3d-mesh.md, phase 1) through magerie.mesh:
// the six primitives build closed, outward-facing meshes with stable ids; ops
// undo and redo to the same ids; .mmesh bytes round-trip byte-equal with the
// same content hash; and the mesh view (Metal and D3D11) shades a cube's three visible
// faces at the spec's shades and draws overlay lines that never run past a
// corner. Every mesh and texture a test makes is freed.

import { describe, describeIf, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshShape } from "../src/magerie"

const made: string[] = []
const textures: string[] = []

function newMesh(): string {
    const id = magerie.mesh!.create()
    expect(id === null ? "no mesh" : "made").toBe("made")
    made.push(id!)
    return id!
}

function withPrimitive(shape: MeshShape, settings?: Record<string, number>): string {
    const id = newMesh()
    const out = magerie.mesh!.apply(id, { op: "primitive", shape, settings })
    expect(out === null ? magerie.mesh!.lastError() : out.op).toBe("primitive")
    return id
}

const bytesOf = (id: string) => Array.from(new Uint8Array(magerie.mesh!.toBytes(id)!))

/** Signed volume from the faces as fans: positive when every face's front
 *  faces out of the solid. */
function signedVolume(el: MeshElements): number {
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    let vol = 0
    for (const f of el.faces) {
        const p0 = co.get(f.verts[0])!
        for (let i = 1; i + 1 < f.verts.length; i++) {
            const p1 = co.get(f.verts[i])!, p2 = co.get(f.verts[i + 1])!
            vol += (p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0]) + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0])) / 6
        }
    }
    return vol
}

describe("mesh engine (3D phase 1)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("each primitive is a valid closed mesh with its counts, faces out", () => {
        const expected: Record<MeshShape, [number, number, number]> = {
            cube: [8, 12, 6], sphere: [266, 552, 288], cylinder: [48, 72, 26],
            cone: [25, 48, 25], torus: [288, 576, 288], plane: [4, 4, 1],
        }
        const got: string[] = []
        const want: string[] = []
        for (const shape of Object.keys(expected) as MeshShape[]) {
            const id = withPrimitive(shape)
            const info = magerie.mesh!.info(id)!
            const vol = signedVolume(magerie.mesh!.elements(id)!)
            got.push(`${shape} ${info.vertices}/${info.edges}/${info.faces} valid=${info.valid} out=${shape === "plane" ? "n/a" : vol > 0}`)
            want.push(`${shape} ${expected[shape].join("/")} valid=true out=${shape === "plane" ? "n/a" : true}`)
        }
        expect(got.join("\n")).toBe(want.join("\n"))
    })

    test("the same op on two fresh meshes makes the same bytes and the same ids", () => {
        const a = withPrimitive("torus", { segments: 16, rings: 8 })
        const b = withPrimitive("torus", { segments: 16, rings: 8 })
        expect(bytesOf(a).join(",") === bytesOf(b).join(",")).toBe(true)
        expect(magerie.mesh!.info(a)!.hash).toBe(magerie.mesh!.info(b)!.hash)
    })

    test("a replace mints new ids; undo restores the old ids, redo the same new ones", () => {
        const id = withPrimitive("cube")
        const cubeIds = JSON.stringify(magerie.mesh!.elements(id))
        const maxCubeVertex = Math.max(...magerie.mesh!.elements(id)!.verts.map(v => v.id))
        magerie.mesh!.apply(id, { op: "primitive", shape: "sphere" })
        const sphere = magerie.mesh!.elements(id)!
        const sphereIds = JSON.stringify(sphere)
        expect(Math.min(...sphere.verts.map(v => v.id)) > maxCubeVertex).toBe(true)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(JSON.stringify(magerie.mesh!.elements(id)) === cubeIds).toBe(true)
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(JSON.stringify(magerie.mesh!.elements(id)) === sphereIds).toBe(true)
    })

    test("a transform moves the named vertices, and undo puts them back exactly", () => {
        const id = withPrimitive("cube")
        const before = magerie.mesh!.elements(id)!
        const hash = magerie.mesh!.info(id)!.hash
        const out = magerie.mesh!.apply(id, { op: "transform", verts: [before.verts[0].id], translate: [0, 0.25, 0] })
        expect(`${out?.label} edit=${out?.edit}`).toBe("Move 1 vertex edit=true")
        const moved = magerie.mesh!.elements(id)!.verts[0].co[1] - before.verts[0].co[1]
        expect(Math.abs(moved - 0.25) < 1e-6).toBe(true)
        expect(magerie.mesh!.info(id)!.hash === hash).toBe(false)
        magerie.mesh!.undo(id)
        expect(JSON.stringify(magerie.mesh!.elements(id)) === JSON.stringify(before)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })

    test("a selection is not an edit: no undo step, the content hash stays", () => {
        const id = withPrimitive("cube")
        const hash = magerie.mesh!.info(id)!.hash
        const depth = magerie.mesh!.history(id)!.undo
        const face = magerie.mesh!.elements(id)!.faces[2].id
        const out = magerie.mesh!.apply(id, { op: "select", faces: [face] })
        const info = magerie.mesh!.info(id)!
        expect(`${out?.edit} ${magerie.mesh!.history(id)!.undo - depth} ${info.hash === hash} ${info.selected.faces.join(",")}`)
            .toBe(`false 0 true ${face}`)
    })

    test(".mmesh bytes load back byte-equal, with the same hash and ids", () => {
        const a = withPrimitive("cylinder", { segments: 12 })
        magerie.mesh!.apply(a, { op: "transform", translate: [1, 2, 3] })
        const b = newMesh()
        expect(magerie.mesh!.load(b, magerie.mesh!.toBytes(a)!) ? "loaded" : magerie.mesh!.lastError()).toBe("loaded")
        expect(bytesOf(b).join(",") === bytesOf(a).join(",")).toBe(true)
        expect(magerie.mesh!.info(b)!.hash).toBe(magerie.mesh!.info(a)!.hash)
        expect(JSON.stringify(magerie.mesh!.elements(b)) === JSON.stringify(magerie.mesh!.elements(a))).toBe(true)
        // The counters came along: the next primitive mints past every saved id.
        const maxSaved = Math.max(...magerie.mesh!.elements(b)!.faces.map(f => f.id))
        magerie.mesh!.apply(b, { op: "primitive", shape: "plane" })
        expect(magerie.mesh!.elements(b)!.faces[0].id > maxSaved).toBe(true)
    })

    test("damaged bytes are refused with a reason and leave the mesh as it was", () => {
        const id = withPrimitive("cube")
        const bytes = new Uint8Array(magerie.mesh!.toBytes(id)!)
        const hash = magerie.mesh!.info(id)!.hash
        const cut = bytes.slice(0, bytes.length - 6)
        const notMesh = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
        const results = [magerie.mesh!.load(id, cut), magerie.mesh!.load(id, notMesh)]
        expect(`${results.join(" ")} ${magerie.mesh!.lastError()} ${magerie.mesh!.info(id)!.hash === hash}`)
            .toBe("false false not a .mmesh file true")
    })

    test("an unknown op or a bad argument fails in words", () => {
        const id = withPrimitive("cube")
        const errors = [
            [{ op: "twist" }, "no op \"twist\" (the ops: primitive, bodyPart, transform, clear, select, uv, pack, seam, unwrap, uvTransform, shade, normals, part, import, build, loft, weights, paintWeights, attribute, skeleton, clip, join, shell, extrude, inset, bevel, loopCut, merge, bridge, dissolve, delete, mirror, symmetrize, snapSymmetry, checkBody, shrinkFatten, smooth, relax, vertexSlide)"],
            [{ op: "primitive", shape: "teapot" }, "primitive: shape is one of cube, sphere, cylinder, cone, torus, plane"],
            [{ op: "transform", verts: [99999], translate: [0, 0, 0] }, "transform: no vertex 99999"],
        ] as const
        const got = errors.map(([op]) => (magerie.mesh!.apply(id, op as never) === null ? magerie.mesh!.lastError() : "ran"))
        expect(got.join("\n")).toBe(errors.map(e => e[1]).join("\n"))
    })

    test("clear empties the mesh as one undo step", () => {
        const id = withPrimitive("cube")
        magerie.mesh!.apply(id, { op: "clear" })
        const empty = magerie.mesh!.info(id)!
        magerie.mesh!.undo(id)
        expect(`${empty.vertices} ${empty.faces} ${empty.bounds} | ${magerie.mesh!.info(id)!.faces}`).toBe("0 0 null | 6")
    })

    test("the mesh keeps its origin: a primitive until part of it moves; undo, clear and a reload carry it", () => {
        const id = newMesh()
        const kind = () => magerie.mesh!.info(id)!.origin.kind
        expect(kind()).toBe("empty")
        magerie.mesh!.apply(id, { op: "primitive", shape: "cone", settings: { segments: 12 } })
        expect(magerie.mesh!.info(id)!.origin).toMatchObject({ kind: "primitive", shape: "cone" })
        expect((magerie.mesh!.info(id)!.origin as { settings: { segments: number } }).settings.segments).toBe(12)
        // The whole object moved: still a primitive.
        magerie.mesh!.apply(id, { op: "transform", translate: [0, 1, 0] })
        expect(kind()).toBe("primitive")
        // One vertex moved: edited work; undo makes it a primitive again.
        magerie.mesh!.apply(id, { op: "transform", verts: [magerie.mesh!.elements(id)!.verts[0].id], translate: [0, 0.2, 0] })
        expect(kind()).toBe("edited")
        const bytes = magerie.mesh!.toBytes(id)!
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(kind()).toBe("primitive")
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(kind()).toBe("edited")
        // Saved with the mesh.
        const back = newMesh()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(magerie.mesh!.info(back)!.origin).toEqual({ kind: "edited" })
        magerie.mesh!.apply(id, { op: "clear" })
        expect(kind()).toBe("empty")
        magerie.mesh!.undo(id)
        expect(kind()).toBe("edited")
    })

    test("a snapshot is counted and freed", () => {
        const id = withPrimitive("cube")
        const before = magerie.mesh!.snapshotCount()
        const snap = magerie.mesh!.snapshot(id)!
        const during = magerie.mesh!.snapshotCount()
        magerie.mesh!.releaseSnapshot(snap)
        expect(`${snap.startsWith("mesh_")} ${during - before} ${magerie.mesh!.snapshotCount() - before}`).toBe("true 1 0")
    })
})

// The renderers with the view pass: Metal (MetalRenderer+Mesh.mm) and D3D11
// (D2DRenderer+Mesh.cpp). Any other renderer's RenderMeshView returns null.
const MESH_VIEW = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

describeIf(MESH_VIEW, "mesh view (3D phase 1)", () => {
    afterEach(() => {
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    function render(id: string, options: Parameters<NonNullable<typeof magerie.mesh>["render"]>[1]) {
        const r = magerie.mesh!.render(id, options)
        expect(r === null ? magerie.mesh!.lastError() : "rendered").toBe("rendered")
        textures.push(r!.textureId)
        const px = magerie.gpu!.readbackTexture(r!.textureId)!
        return { ...r!, px }
    }

    /** The spec's shade (core/MeshView.h) of a world normal from the
     *  framed camera's yaw and pitch, as an 8-bit grey. */
    function expectedShade(n: [number, number, number], yawDeg: number, pitchDeg: number): number {
        const yaw = yawDeg * Math.PI / 180, pitch = pitchDeg * Math.PI / 180
        const e = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)]
        const f = e.map(v => -v)
        const sRaw = [f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0]
        const sl = Math.hypot(...sRaw)
        const s = sRaw.map(v => v / sl)
        const u = [s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]]
        const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
        const vn = [dot(s, n), dot(u, n), dot(e, n)]
        const L = [-0.45, 0.6, 0.66]
        const ll = Math.hypot(...L)
        const rim = 1 - Math.min(1, Math.max(0, vn[2]))
        const k = 0.38 + 0.62 * Math.max(0, dot(vn, L.map(v => v / ll))) + 0.1 * rim * rim
        return Math.round(Math.min(1, 0.72 * k) * 255)
    }

    test("a cube shows its three visible faces at the spec's three shades", () => {
        const id = withPrimitive("cube")
        const { px, camera } = render(id, { width: 160, height: 160, supersample: 1 })
        const counts = new Map<number, number>()
        let opaque = 0
        for (let i = 0; i < px.data.length; i += 4) {
            if (px.data[i + 3] !== 255) continue
            opaque++
            const g = px.data[i]
            counts.set(g, (counts.get(g) ?? 0) + 1)
        }
        const top3 = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]).sort((a, b) => a - b)
        const want = ([[0, 1, 0], [1, 0, 0], [0, 0, 1]] as [number, number, number][])
            .map(n => expectedShade(n, camera.yaw, camera.pitch)).sort((a, b) => a - b)
        const close = top3.length === 3 && top3.every((g, i) => Math.abs(g - want[i]) <= 2)
        expect(`${close ? "match" : `got ${top3}`} (want ${want}), opaque ${opaque > 160 * 160 * 0.2}`).toBe(`match (want ${want}), opaque true`)
    })

    test("an empty mesh renders a transparent texture", () => {
        const id = newMesh()
        const { px } = render(id, { width: 32, height: 32 })
        let any = 0
        for (let i = 3; i < px.data.length; i += 4) any = Math.max(any, px.data[i])
        expect(any).toBe(0)
    })

    test("a selected face's outline ends at its corners: round joins, nothing past the vertex", () => {
        // A plane from straight above: a square on screen with axis-aligned
        // edges, outlined by four 8 px lines, selected (one colour).
        const id = withPrimitive("plane")
        const face = magerie.mesh!.elements(id)!.faces[0].id
        magerie.mesh!.apply(id, { op: "select", faces: [face] })
        const W = 200, H = 200
        const { px } = render(id, {
            width: W, height: H, supersample: 1, lines: true, lineWidth: 8,
            camera: { yaw: 0, pitch: 90, distance: 3 }, selectedColor: [1, 0, 0, 1],
        })
        const at = (x: number, y: number) => {
            const i = (y * W + x) * 4
            return [px.data[i], px.data[i + 1], px.data[i + 2], px.data[i + 3]]
        }
        // The outline's outer box: every pixel any coverage reaches.
        let minX = W, minY = H, maxX = -1, maxY = -1
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                if (at(x, y)[3] > 0) {
                    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
                    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
                }
            }
        }
        // Each corner of that box is past the vertex along both edges (the
        // vertex sits half a line in): a square cap or a miter fills it, a
        // round join does not. One pixel further in is inside the join's disc,
        // which a butt end alone leaves empty (the notch).
        const corners = [[minX, minY, 1, 1], [maxX, minY, -1, 1], [minX, maxY, 1, -1], [maxX, maxY, -1, -1]]
        const report = corners.map(([x, y, dx, dy]) => {
            const outside = at(x, y)[3]
            const join = at(x + 2 * dx, y + 2 * dy)
            return `${outside === 0 ? "clear" : `overhang a=${outside}`} ${join[0] > 200 && join[3] === 255 ? "joined" : `notch ${join}`}`
        })
        // The middle of each side is the selected line, solid.
        const mid = at((minX + maxX) >> 1, minY + 4)
        expect(`${report.join(" | ")} | side ${mid[0]},${mid[3]}`)
            .toBe("clear joined | clear joined | clear joined | clear joined | side 255,255")
    })
}, { platformGated: !MESH_VIEW })
