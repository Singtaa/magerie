// The editor shows the mesh's material (docs/design/3d-character-workflow.md,
// Set A 4): the albedo the Mesh node's preview draws, painted on the board in
// 2D, lies on the model in the 3D editor too, wherever the mesh has UVs.

import { describeIf, test, expect, afterEach, pixelAt } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, state, openEditor, centre, pickMode, settle } from "./mesh-editor-harness"

/** A solid red picture, as a material's albedo. */
function redPicture(): string {
    const side = 16
    const px = new Uint8Array(side * side * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = 255; px[i + 3] = 255 }
    return magerie.gpu!.createTextureFromRGBA(px, side, side)
}

describeIf(MESH_VIEW, "3D editor - the material on the model", () => {
    afterEach(() => {
        for (const id of host.textures.values()) magerie.gpu!.releaseTexture(id)
        host.textures = new Map()
        host.revisions = new Map()
        releaseAllMeshes()
    })

    test("the node's albedo lies on the cube in the editor; with none it is grey", () => {
        host.textures = new Map([["m1", redPicture()]])
        mountBoard()
        openEditor()
        expect(state().textured).toBe(true)
        const c = centre()
        // Beside the middle: the pivot's mark sits on it.
        const red = pixelAt(c.x - 40, c.y + 30)
        expect(red.r).toBeGreaterThan(red.g * 2)
        expect(red.r).toBeGreaterThan(80)
        // Face mode: the picture stays under the selection's tint.
        pickMode("face")
        settle()
        expect(state().textured).toBe(true)
    })

    test("a stroke repaints the albedo in place, same id: the node settling again redraws it", () => {
        const picture = redPicture()
        host.textures = new Map([["m1", picture]])
        mountBoard()
        openEditor()
        const c = centre()
        const at = () => pixelAt(c.x - 40, c.y + 30)
        expect(at().r).toBeGreaterThan(at().b * 2)
        // The stroke's pixels, under the id the view already holds.
        magerie.gpu!.clearTexture(picture, 0, 0, 1, 1)
        host.revisions = new Map([["m1", 1]])
        host.notify()
        settle()
        const blue = at()
        expect(`${blue.b > blue.r * 2 ? "blue" : JSON.stringify(blue)}`).toBe("blue")
    })

    test("with no material the surface is the plain grey", () => {
        mountBoard()
        openEditor()
        expect(state().textured).toBe(false)
        const c = centre()
        const grey = pixelAt(c.x - 40, c.y + 30)
        expect(Math.abs(grey.r - grey.g)).toBeLessThan(12)
        expect(grey.r).toBeGreaterThan(60)
    })
}, { platformGated: !MESH_VIEW })
