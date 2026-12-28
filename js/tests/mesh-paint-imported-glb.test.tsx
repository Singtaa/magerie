// Paint on an imported model: stroking the Paint tool (B) over a character
// glb dropped on the board did nothing, while a Mesh made from scratch painted
// fine. Our own stand-in, never a private file: a rigged two-part body
// with clips, each part on its own material with its own embedded picture,
// dropped on the board through the app's drop entry. The import wires each
// slot's picture as an Image node into a Material on that slot's input; a
// stroke on a part paints the picture of the slot under the pen, one undo
// step, and a stroke that cannot paint says why.

import { describeIf, test, expect, afterEach, pressKey, gesture, readTexture, fileDrop, settle as settleUntil, getText, elementExists, getRect, diffPixels } from "./framework"
import type { Pixels } from "./framework"
import { releaseAllMeshes, peekMeshForNode } from "../src/mesh"
import { releaseMeshPaintCache } from "../src/mesh-paint"
import type { GraphNode } from "../src/graph-model"
import type { MeshPaintCamera } from "../src/magerie-mesh"
import { MESH_VIEW, host, mountBoard, openEditor, settle, view, centre } from "./mesh-editor-harness"
import { standinGlb, STANDIN_PARTS } from "./glb-standin"
import { createDocument } from "../src/document"

const HAS_DROP = MESH_VIEW && typeof magerie.injectFileDrop === "function" && magerie.gpu !== undefined

/** Each picture: one colour, this size. */
const SIDE = 64
/** The torso's picture, the head's. */
const COLOURS: Array<[number, number, number]> = [[220, 40, 40], [40, 40, 220]]

/** Texels of a picture off its imported colour (0 for none yet). */
function offColour(p: Pixels | null, colour: number[]): number {
    if (!p) return 0
    let n = 0
    for (let y = 0; y < p.height; y++) {
        for (let x = 0; x < p.width; x++) {
            const q = p.at(x, y)
            if (Math.abs(q.r - colour[0]) + Math.abs(q.g - colour[1]) + Math.abs(q.b - colour[2]) > 30) n++
        }
    }
    return n
}

/** A PNG of one colour the GPU decodes. */
function solidPng([r, g, b]: number[]): Uint8Array {
    const rgba = new Uint8Array(SIDE * SIDE * 4)
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255 }
    const tex = magerie.gpu!.createTextureFromRGBA(rgba, SIDE, SIDE)
    const png = magerie.gpu!.encodeTextureToPng(tex)
    magerie.gpu!.releaseTexture(tex)
    if (!png) throw new Error("no PNG encoder")
    return png
}

/** The torso on "skin" (a red picture), the head on "face" (a blue one);
 *  each part's corners fill its picture's middle. */
function twoSlotGlb(shift?: [number, number, number], uvs = true): ArrayBuffer {
    const parts = STANDIN_PARTS.filter(p => p.name === "body_torso" || p.name === "body_head")
        .map((p, i) => ({ ...p, material: i }))
    const box = parts.map(p => {
        const xs = p.quads.flatMap(q => q.at.map(a => a[0])), ys = p.quads.flatMap(q => q.at.map(a => a[1]))
        return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
    })
    return standinGlb(parts, {
        uvs,
        ...(shift ? { shift } : {}),
        uv: (at, part) => {
            const b = box[part]
            return [0.1 + 0.8 * (at[0] - b.x0) / (b.x1 - b.x0), 0.1 + 0.8 * (at[1] - b.y0) / (b.y1 - b.y0)]
        },
        materials: [{ name: "skin", picture: solidPng(COLOURS[0]) }, { name: "face", picture: solidPng(COLOURS[1]) }],
    })
}

/** A document for the drop to embed the pictures in, as App's board has. */
function withDocument(): void {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-paint-imported-glb")
    magerie.fs.mkdir(dir, true)
    const created = createDocument(magerie.fs.join(dir, `board-${Date.now()}.mage`), "Board")
    if (!created.ok) throw new Error(created.error.message)
    host.document = created.value
}

function writeGlb(bytes: ArrayBuffer): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `paint imported ${Date.now()}`)
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, "stand-in body.glb")
    const w = magerie.fs.writeFileBuffer(path, bytes)
    if (!w.ok) throw new Error(w.error.message)
    return path
}

/** The imported Mesh node and each slot's Image node, by the slot input it feeds. */
async function dropped(bytes = twoSlotGlb()): Promise<{ mesh: GraphNode; pictures: string[] }> {
    expect(fileDrop("node-graph", [writeGlb(bytes)])).toBe(true)
    await settleUntil("the imported Mesh node", () => (host.graph?.nodes.filter(n => n.type === "mesh").length ?? 0) > 1)
    const graph = host.graph!
    const mesh = graph.nodes.find(n => n.type === "mesh" && n.id !== "m1")!
    const pictures = [0, 1].map(slot => {
        const port = slot === 0 ? "in-material" : `in-material-${slot + 1}`
        const into = graph.connections.find(c => c.toNodeId === mesh.id && (c.toPortId === port || c.toPortId === `${mesh.id}-${port}`))
        const image = into && graph.connections.find(c => c.toNodeId === into.fromNodeId && c.toPortId.endsWith("in-albedo"))
        return image?.fromNodeId ?? ""
    })
    const wiring = `${graph.nodes.map(n => `${n.type}:${n.id}`).join(" ")} | ${graph.connections.map(c => `${c.fromNodeId}.${c.fromPortId}>${c.toNodeId}.${c.toPortId}`).join(" ")}`
    expect(pictures.every(p => graph.nodes.some(n => n.id === p && n.type === "image")) ? "wired" : wiring).toBe("wired")
    return { mesh, pictures }
}

/** A window point over each slot's part, near its middle. */
function pointsOnSlots(meshId: string): Array<{ x: number; y: number; u: number; v: number } | undefined> {
    const v = view()
    const r = (magerie.findElementByTestId("mesh-editor-viewport") as unknown as { getScreenRect(): { x: number; y: number; width: number; height: number } }).getScreenRect()
    const slots = magerie.mesh!.info(meshId)!.parts!
    const found: Array<Array<{ x: number; y: number; u: number; v: number }>> = [[], []]
    for (let y = r.y + 10; y < r.y + r.height - 10; y += 6) {
        for (let x = r.x + 10; x < r.x + r.width - 10; x += 6) {
            const local = v.localPoint(x, y)
            const hit = local ? v.surfaceAt(local.x, local.y) : null
            if (!hit) continue
            const slot = slots.find(p => p.part === hit.part)?.slot ?? 0
            found[slot]?.push({ x, y, u: hit.u, v: hit.v })
        }
    }
    // The middle of each part's hits: away from its edges.
    return found.map(list => list.length ? list[Math.floor(list.length / 2)] : undefined)
}

/** The picture the Image node shows now (its paint canvas once painted). */
function picture(imageId: string): Pixels | null {
    const id = host.bridge!.getPaintTarget(imageId)?.texId
    return id ? readTexture(id) : null
}

function texel(p: Pixels, at: { u: number; v: number }): [number, number, number] {
    const c = p.at(Math.min(p.width - 1, Math.floor(at.u * p.width)), Math.min(p.height - 1, Math.floor((1 - at.v) * p.height)))
    return [c.r, c.g, c.b]
}

/** A short stroke at a point, then time for it to settle and commit. */
function dab(at: { x: number; y: number }): void {
    gesture({ frameMs: 16 }).down(at.x - 6, at.y).moveTo(at.x + 6, at.y, { steps: 8 }).up().run()
    const t0 = Date.now()
    for (let i = 0; i < 20; i++) {
        magerie.advanceTime(50)
        settle()
    }
    while (Date.now() - t0 < 300) magerie.forceRender()
    settle()
    host.bridge!.finishPendingSettle?.()
    settle()
}

describeIf(HAS_DROP, "3D editor - paint on an imported glb", () => {
    afterEach(() => {
        host.brush = undefined
        host.document?.close()
        host.document = null
        releaseMeshPaintCache()
        releaseAllMeshes()
    })

    test("a stroke on each slot's part paints that slot's picture, under the pen, one undo step each", async () => {
        host.brush = { size: 24, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.15, blendMode: "normal", smoothing: 0 }
        withDocument()
        mountBoard("m1", [], [], true)
        const { mesh, pictures } = await dropped()
        const meshId = peekMeshForNode(mesh.id)!
        expect(magerie.mesh!.info(meshId)!.slots!.length).toBe(2)
        openEditor(mesh.id)
        pressKey("b", "KeyB")
        settle()
        expect(host.editor!.tool).toBe("paint")
        const at = pointsOnSlots(meshId)
        expect(at.map(p => p ? "on it" : "not in view")).toEqual(["on it", "on it"])

        for (const slot of [0, 1]) {
            const other = 1 - slot
            const otherBefore = picture(pictures[other])
            const steps = host.log!.getCursor()
            dab(at[slot]!)
            const notice = elementExists("mesh-editor-notice-text") ? getText("mesh-editor-notice-text") : "no notice"
            const now = picture(pictures[slot])
            expect(now ? "painted" : `no paint canvas (${notice})`).toBe("painted")
            // Under the pen: the brush's black over the picture's colour.
            const c = texel(now!, at[slot]!)
            const why = `steps ${host.log!.getCursor() - steps}, texels changed here ${offColour(now, COLOURS[slot])}, on the other ${offColour(picture(pictures[other]), COLOURS[other])}`
            expect(c[0] + c[1] + c[2] < 60 ? "black" : `${c.join(",")} (was ${COLOURS[slot].join(",")}; ${notice}; ${why})`).toBe("black")
            // Away from the pen: still the imported picture.
            expect(texel(now!, { u: 0.12, v: 0.12 })).toEqual(COLOURS[slot])
            expect(host.log!.getCursor() - steps).toBe(1)
            const otherAfter = picture(pictures[other])
            expect(otherAfter && otherBefore ? texel(otherAfter, at[slot]!).join(",") : "unpainted").toBe(otherBefore ? texel(otherBefore, at[slot]!).join(",") : "unpainted")
        }
    })

    test("with a clip posing the body, a stroke paints where the eye sees the part, not where it lies at rest", async () => {
        host.brush = { size: 24, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.15, blendMode: "normal", smoothing: 0 }
        withDocument()
        mountBoard("m1", [], [], true)
        // The clip carries the body 0.35 m to the side: the head (0.2 m wide) clears its rest place.
        const { mesh, pictures } = await dropped(twoSlotGlb([0.35, 0, 0]))
        const meshId = peekMeshForNode(mesh.id)!
        openEditor(mesh.id)
        pressKey("b", "KeyB")
        settle()
        const headRest: [number, number, number] = [0, 1.65, 0.1]
        const restAt = onScreen(view().paintCamera()!, headRest)
        // The projection is the view's own: at rest, the head is under it.
        const local = view().localPoint(restAt.x, restAt.y)!
        const restHit = view().surfaceAt(local.x, local.y)
        expect(restHit ? `slot ${magerie.mesh!.info(meshId)!.parts!.find(p => p.part === restHit.part)?.slot ?? 0}` : "nothing").toBe("slot 1")

        view().setPlayback({ clip: "Stand", playing: false, loop: true, speed: 1, time: 0 })
        settle()
        const posedAt = onScreen(view().paintCamera()!, [headRest[0] + 0.35, headRest[1], headRest[2]])
        const torsoBefore = picture(pictures[0])
        const steps = host.log!.getCursor()
        dab(posedAt)
        const notice = elementExists("mesh-editor-notice-text") ? getText("mesh-editor-notice-text") : "no notice"
        const head = picture(pictures[1])
        const c = head ? texel(head, { u: 0.5, v: 0.5 }) : null
        expect(c ? (c[0] + c[1] + c[2] < 60 ? "black" : c.join(",")) : `no paint (${notice})`).toBe("black")
        expect(host.log!.getCursor() - steps).toBe(1)
        const torso = picture(pictures[0])
        expect(torso && torsoBefore ? diffPixels(torso, torsoBefore, 8).count : 0).toBe(0)
    })
})

describeIf(HAS_DROP, "3D editor - an imported glb that cannot be painted", () => {
    afterEach(() => {
        host.brush = undefined
        host.document?.close()
        host.document = null
        releaseMeshPaintCache()
        releaseAllMeshes()
    })

    test("a model with no UVs: the press says so, and nothing is painted", async () => {
        host.brush = { size: 24, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.15, blendMode: "normal", smoothing: 0 }
        withDocument()
        mountBoard("m1", [], [], true)
        const { mesh, pictures } = await dropped(twoSlotGlb(undefined, false))
        openEditor(mesh.id)
        pressKey("b", "KeyB")
        settle()
        const c = centre()
        // The trigger: the press is over the model.
        const local = view().localPoint(c.x, c.y)!
        expect(view().surfaceAt(local.x, local.y)?.mapped).toBe(false)
        const steps = host.log!.getCursor()
        dab(c)
        // In plain words, with the way out; not the engine's own message.
        expect(getText("mesh-editor-notice-text")).toBe("Nothing to paint: this model has no UVs. Unwrap it in the UV menu first.")
        expect(host.log!.getCursor()).toBe(steps)
        expect(pictures.map((p, slot) => offColour(picture(p), COLOURS[slot]))).toEqual([0, 0])
    })
})

/** A world point's window point in the view (perspective or ortho). */
function onScreen(cam: MeshPaintCamera, at: [number, number, number]): { x: number; y: number } {
    const d = [at[0] - cam.eye[0], at[1] - cam.eye[1], at[2] - cam.eye[2]]
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const depth = dot(d, cam.forward)
    const half = (cam.ortho ? cam.distance : depth) * cam.tanHalfY
    const lx = cam.width / 2 + dot(d, cam.right) / half * cam.height / 2
    const ly = cam.height / 2 - dot(d, cam.up) / half * cam.height / 2
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + lx, y: r.y + ly }
}
