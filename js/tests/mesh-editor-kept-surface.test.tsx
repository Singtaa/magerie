// The 3D editor keeps its mesh's surface on the GPU across camera moves
// (src/core/elements/MeshViewElement.cpp, IRenderer::CreateMeshSurface): an
// orbit redraws only the overlay, a scene of one. The picture is what it
// was, and an edit, a selection, a mode or a part's material slot still
// reaches the surface.

import { describeIf, test, expect, afterEach, readRegion, getRect } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, view, openEditor, settle, pickMode } from "./mesh-editor-harness"

/** The middle of the viewport, where the mesh is: its central half across
 *  and three fifths down, which holds about 90% of the cube's pixels at the
 *  default camera. Read at device scale. The whole viewport was 16 MB a read
 *  and three quarters of a second a compare in QuickJS, about twenty
 *  compares a run: the suite's cost (#1272). */
function middle(): { x: number; y: number; width: number; height: number } {
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + r.width / 4, y: r.y + r.height / 5, width: r.width / 2, height: r.height * 3 / 5 }
}

function picture(): Uint8Array {
    settle()
    return readRegion(middle(), { device: true }).data
}

/** Pixels clearly red: the slot colour test's ink. */
function reds(a: Uint8Array): number {
    let n = 0
    for (let i = 0; i < a.length; i += 4) if (a[i] > 60 && a[i + 1] < a[i] / 3 && a[i + 2] < a[i] / 3) n++
    return n
}

/** The picture once two reads in a row agree: what the board under the
 *  editor shows (a node's ports, its preview) follows a mesh change a frame
 *  later. */
function steady(): Uint8Array {
    let last = picture()
    for (let i = 0; i < 4; i++) {
        const next = picture()
        if (differing(last, next) === 0) return next
        last = next
    }
    return last
}

/** Channels that differ by more than `by`. */
function farther(a: Uint8Array, b: Uint8Array, by: number): number {
    expect(a.length).toBe(b.length)
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > by) n++
    return n
}

/** Pixels that differ in any channel, compared a whole pixel (four bytes) at
 *  a time. */
function differing(a: Uint8Array, b: Uint8Array): number {
    expect(a.length).toBe(b.length)
    let n = 0
    if (a.byteOffset % 4 !== 0 || b.byteOffset % 4 !== 0) {
        for (let i = 0; i < a.length; i += 4) {
            if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++
        }
        return n
    }
    const wa = new Uint32Array(a.buffer, a.byteOffset, a.length >> 2)
    const wb = new Uint32Array(b.buffer, b.byteOffset, b.length >> 2)
    for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) n++
    return n
}

describeIf(MESH_VIEW, "3D editor - kept surface", () => {
    afterEach(() => { releaseAllMeshes(); host.left = null })

    test("orbit away and back: the picture is the first one, byte for byte; away it is not", () => {
        mountBoard()
        openEditor()
        const camera = view().getCamera()!
        const first = picture()
        view().setCamera({ yaw: camera.yaw + 50, pitch: camera.pitch - 10 })
        const away = picture()
        expect(differing(first, away)).toBeGreaterThan(1000)
        view().setCamera({ yaw: camera.yaw, pitch: camera.pitch })
        expect(differing(first, picture())).toBe(0)
    })

    test("after an orbit, a face selection and an edit still reach the surface", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        const camera = view().getCamera()!
        view().setCamera({ yaw: camera.yaw + 30 })
        const plain = steady()
        // Selected faces tint the surface (not only the wire).
        magerie.mesh!.apply(meshId, { op: "select", faces: "all" })
        const selected = steady()
        expect(differing(plain, selected)).toBeGreaterThan(1000)
        magerie.mesh!.apply(meshId, { op: "select", faces: [] })
        expect(differing(plain, steady())).toBe(0)
        // An edit moves the surface.
        magerie.mesh!.apply(meshId, { op: "transform", translate: [0.3, 0, 0] })
        expect(differing(plain, picture())).toBeGreaterThan(1000)
    })

    test("each part draws with its material slot from the kept surface, after an orbit too", () => {
        const meshId = mountBoard()
        openEditor()
        const plain = picture()
        const part = magerie.mesh!.info(meshId)!.parts?.[0]?.part ?? 0
        // A second slot no part uses changes no pixel of the mesh. Within 1 a
        // channel: the board under the editor gains the node's Material 2
        // input a frame later, which the editor's backdrop shows faintly.
        magerie.mesh!.apply(meshId, { op: "slots", set: [{ slot: 1, color: [1, 0, 0, 1] }] })
        expect(farther(plain, steady(), 1)).toBe(0)
        magerie.mesh!.apply(meshId, { op: "parts", set: [{ part, slot: 1 }] })
        const red = steady()
        expect(reds(red)).toBeGreaterThan(reds(plain) + 1000)
        const camera = view().getCamera()!
        view().setCamera({ yaw: camera.yaw + 40 })
        expect(reds(picture())).toBeGreaterThan(1000)
        view().setCamera({ yaw: camera.yaw })
        expect(differing(red, steady())).toBe(0)
    })
})
