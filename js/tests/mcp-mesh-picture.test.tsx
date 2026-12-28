// picture of a Mesh node (docs/design/3d-mesh.md section 15): the tool draws
// the node's mesh from a named view or a camera and returns a PNG, through
// the real server, the real mesh pass and the real encoder. A read: the mesh
// and its textures are as they were after it.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import type { NativePipelineEngine } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { meshForNode, meshLightNamed, releaseAllMeshes } from "../src/mesh"
import type { MeshCamera } from "../src/magerie"
import { base64Decode } from "../src/document"

interface Reply {
    isError?: boolean
    text: string
    image?: string
    facts: Record<string, unknown>
}

function world(realEncoder: boolean, pipeline?: MCPAppRefs["pipeline"], connections: Graph["connections"] = [], extra: Graph["nodes"] = []): (name: string, args: Record<string, unknown>) => Reply {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", x: 0, y: 0, id: "slab", label: "Slab" }),
            createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" }),
            ...extra,
        ],
        connections,
    }
    const log = new ActionLog()
    const engine = {
        on: () => () => {},
        getState: () => ({ executingNodes: new Set<string>(), errors: new Map<string, string>() }),
        getRetryingNodes: () => [],
        setBlockingAssetLoads: () => {},
    } as unknown as NativePipelineEngine
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: pipeline ?? (realEncoder ? createMCPPipelineRefs(engine, () => null, () => {}) : { getNodeOutput: () => null, execute: () => {} }),
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return (name, args) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse).result as {
            isError?: boolean; content: Array<{ type: string; text?: string; data?: string }>; structuredContent?: Record<string, unknown>
        }
        return {
            isError: r.isError,
            text: r.content.find(c => c.type === "text")?.text ?? "",
            image: r.content.find(c => c.type === "image")?.data,
            facts: r.structuredContent ?? {},
        }
    }
}

describe("mcp picture of a Mesh node: the view", () => {
    afterEach(() => releaseAllMeshes())

    test("an unknown view is refused with the views there are", () => {
        const r = world(false)("picture", { nodeId: "slab", view: "sideways" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Unknown view \"sideways\"")
        expect(r.text).toContain("iso, front, back, left, right, top, bottom")
    })

    test("a camera with a member it does not have is refused by name", () => {
        const r = world(false)("picture", { nodeId: "slab", view: { yaw: 10, roll: 5 } })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Unknown camera member \"roll\"")
    })

    test("view on a node that is no Mesh node says so", () => {
        const r = world(false)("picture", { nodeId: "noise-1", view: "front" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("view is for a Mesh node")
    })

    test("a light that names none is refused with the lights there are; a light on a node that is no Mesh node says so", () => {
        const r = world(false)("picture", { nodeId: "slab", light: "noon" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("light is one of \"studio\", \"warm-noon\"")
        const n = world(false)("picture", { nodeId: "noise-1", light: "warm-noon" })
        expect(n.isError).toBe(true)
        expect(n.text).toContain("light is for a Mesh node")
    })
})

describe("a call that reads a node's output brings the node up to date first", () => {
    afterEach(() => releaseAllMeshes())

    const wire = [{ id: "c1", fromNodeId: "noise-1", fromPortId: "out-image", toNodeId: "slab", toPortId: "in-material" }] as Graph["connections"]

    function recording(executing: string[]): { pipeline: MCPAppRefs["pipeline"]; calls: string[] } {
        const calls: string[] = []
        const pipeline = {
            execute: () => { calls.push("execute") },
            getNodeOutput: () => { calls.push("read"); return null },
            getState: () => ({ executingNodes: new Set(executing), errors: new Map() }),
            exportTexture: () => true,
        } as unknown as MCPAppRefs["pipeline"]
        return { pipeline, calls }
    }

    test("picture, the mesh export and export_image each run the board before they read", () => {
        for (const [tool, args] of [
            ["picture", { nodeId: "slab", size: 32 }],
            ["mesh", { nodeId: "slab", op: { op: "export", filePath: "/tmp/_scratch-never-written.glb" } }],
            ["export_image", { nodeId: "noise-1", filePath: "/tmp/_scratch-never-written.png" }],
        ] as Array<[string, Record<string, unknown>]>) {
            const { pipeline, calls } = recording([])
            world(false, pipeline)(tool, args)
            // The liveness gate: the call got as far as reading.
            expect(`${tool}: ${calls.includes("read")}`).toBe(`${tool}: true`)
            expect(`${tool}: ${calls.indexOf("execute")} before ${calls.indexOf("read") > 0}`).toBe(`${tool}: 0 before true`)
        }
    })

    test("a node upstream that answers later is named, and nothing is read", () => {
        const { pipeline, calls } = recording(["noise-1"])
        const r = world(false, pipeline, wire)("picture", { nodeId: "slab", size: 32 })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Node slab is not up to date: it is waiting on node")
        expect(r.text).toContain("(noise, noise-1)")
        expect(calls.join(" ")).toBe("execute")
    })

    // #1364: a read waiting on a node whose read failed for now (an Image node
    // with no file at its path) says why, not just "still working".
    test("a node upstream whose read is being retried is named with the reason its stand-in carries", () => {
        const { pipeline, calls } = recording([])
        const retrying = {
            ...pipeline,
            getRetryingNodes: () => ["noise-1"],
            getNodeOutput: (id: string) => { calls.push("read"); return id === "noise-1" ? { type: "error", message: "No file at /nowhere/map.png" } : null },
        } as unknown as MCPAppRefs["pipeline"]
        const r = world(false, retrying, wire)("picture", { nodeId: "slab", size: 32 })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("which could not read yet (No file at /nowhere/map.png) and tries again in a few seconds. Call wait, then ask again.")
        const self = world(false, retrying)("export_image", { nodeId: "noise-1", filePath: "/tmp/_scratch-never-written.png" })
        expect(self.text).toContain("Node \"Noise\" (noise, noise-1) could not read yet (No file at /nowhere/map.png)")
    })

    test("a node still working elsewhere on the board does not hold the read up", () => {
        const { pipeline, calls } = recording(["noise-1"])
        world(false, pipeline)("picture", { nodeId: "slab", size: 32 })
        expect(calls.join(" ")).toBe("execute read")
    })
})

describeIf(isGPUAvailable(), "mcp picture of a Mesh node (GPU)", () => {
    afterEach(() => releaseAllMeshes())

    /** The opaque pixels' extent, in pixels, of a picture's PNG. */
    function extent(base64: string): { size: number; width: number; height: number; corner: number; centre: number } {
        const bytes = new Uint8Array(base64Decode(base64)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        let x0 = loaded.width, x1 = -1, y0 = loaded.height, y1 = -1
        for (let y = 0; y < loaded.height; y++) for (let x = 0; x < loaded.width; x++) {
            if (px.at(x, y).a < 128) continue
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
        const out = { size: loaded.width, width: x1 - x0 + 1, height: y1 - y0 + 1, corner: px.at(1, 1).a, centre: px.at(loaded.width >> 1, loaded.height >> 1).a }
        magerie.gpu!.releaseTexture(loaded.textureId)
        return out
    }

    /** The cube made a slab: 3 m along X, 1 m along Y and Z. */
    function slab(call: ReturnType<typeof world>): void {
        const r = call("mesh", { nodeId: "slab", op: { op: "transform", matrix: [3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
    }

    test("front shows the slab's long side and right its end, each a square PNG of the size asked", () => {
        const call = world(true)
        slab(call)
        const hash = magerie.mesh!.info(meshForNode("slab")!)!.hash
        const before = getGPUTextureCount()

        const front = call("picture", { nodeId: "slab", view: "front", size: 128 })
        expect(front.isError === true ? front.text : "ok").toBe("ok")
        expect(front.facts.portId).toBe("out-mesh")
        expect(front.facts.camera).toMatchObject({ yaw: 0, pitch: 0, ortho: true })
        const f = extent(front.image!)
        expect(f.size).toBe(128)
        // Transparent behind, the mesh in the middle, three times as wide as tall.
        expect(`${f.corner} ${f.centre}`).toBe("0 255")
        expect(f.width / f.height).toBeGreaterThan(2.6)
        expect(f.width / f.height).toBeLessThan(3.4)

        const right = call("picture", { nodeId: "slab", view: "right", size: 128 })
        const r = extent(right.image!)
        // The end is 1 m by 1 m.
        expect(r.width / r.height).toBeGreaterThan(0.85)
        expect(r.width / r.height).toBeLessThan(1.15)

        // A read: no texture left behind, the mesh untouched.
        expect(getGPUTextureCount()).toBe(before)
        expect(magerie.mesh!.info(meshForNode("slab")!)!.hash).toBe(hash)
    })

    test("light warm-noon draws the picture as the views draw it under Warm Noon: the same pass, the same pixels", () => {
        const call = world(true)
        const centre = (base64: string): number[] => {
            const loaded = magerie.gpu!.loadImageFromBytes(new Uint8Array(base64Decode(base64)!).buffer as ArrayBuffer)!
            const p = readTexture(loaded.textureId)!.at(loaded.width >> 1, loaded.height >> 1)
            magerie.gpu!.releaseTexture(loaded.textureId)
            return [p.r, p.g, p.b, p.a]
        }
        const studio = call("picture", { nodeId: "slab", view: "top", size: 64 })
        const warm = call("picture", { nodeId: "slab", view: "top", size: 64, light: "warm-noon" })
        expect(warm.isError === true ? warm.text : "ok").toBe("ok")
        const s = centre(studio.image!), w = centre(warm.image!)
        // The premise: the editor's light is grey; under the warm sun red stands well over blue.
        expect(Math.abs(s[0] - s[2])).toBeLessThan(4)
        expect(w[0] - w[2]).toBeGreaterThan(30)
        // The view's pass with the view's light, on the camera the picture was drawn from.
        const own = magerie.mesh!.render(meshForNode("slab")!, { width: 64, height: 64, supersample: 2, camera: warm.facts.camera as MeshCamera, selection: false, light: meshLightNamed("warm-noon")! })!
        const p = readTexture(own.textureId)!.at(32, 32)
        magerie.gpu!.releaseTexture(own.textureId)
        expect([p.r, p.g, p.b, p.a].map((v, i) => Math.abs(v - w[i]) <= 1 ? "same" : `${v} vs ${w[i]}`)).toEqual(["same", "same", "same", "same"])
    })

    test("a picture is of the mesh as the last op left it, op after op", () => {
        const call = world(true)
        const shape = (): number => {
            const p = call("picture", { nodeId: "slab", view: "front", size: 128 })
            expect(p.isError === true ? p.text : "ok").toBe("ok")
            const e = extent(p.image!)
            return Math.round(e.width / e.height * 2) / 2
        }
        // A cube, then 3 m wide, then 2 m tall as well: each picture is of
        // the mesh the op before it left, never of the one before that.
        expect(shape()).toBe(1)
        slab(call)
        expect(shape()).toBe(3)
        const tall = call("mesh", { nodeId: "slab", op: { op: "transform", matrix: [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } })
        expect(tall.isError === true ? tall.text : "ok").toBe("ok")
        expect(shape()).toBe(1.5)
    })

    test("a picture is of the mesh, not of the editor's selection", () => {
        const call = world(true)
        const plain = call("picture", { nodeId: "slab", size: 64 })
        expect(plain.isError === true ? plain.text : "ok").toBe("ok")
        const r = call("mesh", { nodeId: "slab", op: { op: "select", faces: "all" } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        // The selection is real: the preview's own render marks it.
        const m = meshForNode("slab")!
        const marked = magerie.mesh!.render(m, { width: 64, height: 64 })!.textureId
        const unmarked = magerie.mesh!.render(m, { width: 64, height: 64, selection: false })!.textureId
        const a = readTexture(marked)!.at(32, 32)
        const b = readTexture(unmarked)!.at(32, 32)
        magerie.gpu!.releaseTexture(marked)
        magerie.gpu!.releaseTexture(unmarked)
        expect(`${a.r} ${a.g} ${a.b}`).not.toBe(`${b.r} ${b.g} ${b.b}`)
        // The picture is the same one as before anything was selected.
        const selected = call("picture", { nodeId: "slab", size: 64 })
        expect(selected.image === plain.image).toBe(true)
    })

    test("no view is the framed three-quarter view, and a camera sets only what it names", () => {
        const call = world(true)
        const iso = call("picture", { nodeId: "slab", size: 64 })
        expect(iso.facts.camera).toMatchObject({ yaw: 45, pitch: 30, ortho: false })
        const cam = call("picture", { nodeId: "slab", size: 64, view: { yaw: 120 } })
        expect(cam.facts.camera).toMatchObject({ yaw: 120, pitch: 30, ortho: false })
        expect(extent(cam.image!).centre).toBe(255)
    })

    test("a camera's frame holds a box of the mesh, straight on, and says what is wrong with a bad one", () => {
        const call = world(true)
        slab(call)
        // The slab is 3 by 1 by 1 on the ground about the Y axis; the box is its right third.
        const frame = { min: [0.5, 0, -0.5], max: [1.5, 1, 0.5] }
        const r = call("picture", { nodeId: "slab", size: 128, view: { yaw: 0, pitch: 0, frame } })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        const camera = r.facts.camera as { ortho: boolean; target: number[]; distance: number }
        expect(camera.ortho).toBe(true)
        expect(camera.target).toEqual([1, 0.5, 0])
        // The view is the box's outline as seen, a 1 m square, and a
        // twentieth more (#1242; the box's 1.73 m diagonal held it at 70 px):
        // the slab's 1 m height is 122 px of 128, and it runs off the left
        // edge and ends 125 px in.
        const e = extent(r.image!)
        expect(e.size).toBe(128)
        expect(Math.abs(e.height - 122)).toBeLessThan(3)
        expect(Math.abs(e.width - 125)).toBeLessThan(3)
        expect(e.centre).toBe(255)
        // From the side the same box is the slab's square end, whole.
        const side = extent(call("picture", { nodeId: "slab", size: 128, view: { yaw: 90, pitch: 0, frame } }).image!)
        expect(Math.abs(side.width - 122)).toBeLessThan(3)
        expect(Math.abs(side.height - 122)).toBeLessThan(3)
        // ortho: false keeps the perspective camera, still aimed at the box.
        const persp = call("picture", { nodeId: "slab", size: 64, view: { frame, ortho: false } })
        expect((persp.facts.camera as { ortho: boolean }).ortho).toBe(false)
        expect((persp.facts.camera as { target: number[] }).target).toEqual([1, 0.5, 0])

        const bad = (view: unknown): string => call("picture", { nodeId: "slab", size: 64, view }).text
        expect(bad({ frame: { min: [0, 0, 0] } })).toContain("camera.frame is a box { min: [x, y, z], max: [x, y, z] }")
        expect(bad({ frame: { min: [1, 0, 0], max: [0, 1, 1] } })).toContain("max is past its min")
        expect(bad({ frame, distance: 2 })).toContain("frame sets target and distance")
    })

    test("a frame holds the box as seen from its yaw and pitch: a thin box by its height, a cube at 45 by its corners, a perspective by its near face", () => {
        // #1242: the camera stood off by the box's diagonal, so a thin upright
        // box (a head's height) held its subject at half the picture.
        const call = world(true)
        const at = (view: Record<string, unknown>): { width: number; height: number; centre: number } => {
            const r = call("picture", { nodeId: "slab", size: 128, view })
            expect(r.isError === true ? r.text : "ok").toBe("ok")
            return extent(r.image!)
        }
        // A 1 m cube. A box 0.1 m wide and 1 m tall in it, from the front,
        // ortho: the cube's 1 m height fills the box's height, 122 px of 128
        // (by the diagonal it was 86).
        const thin = at({ yaw: 0, pitch: 0, frame: { min: [-0.05, 0, -0.5], max: [0.05, 1, 0.5] } })
        expect(Math.abs(thin.height - 122)).toBeLessThan(3)
        // The cube by its own box from yaw 45: its outline is 1.41 m wide and
        // 1 m tall, so the width fills the picture and the height is 1 / 1.41 of it.
        const turned = at({ yaw: 45, pitch: 0, frame: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] } })
        expect(Math.abs(turned.width - 122)).toBeLessThan(3)
        expect(Math.abs(turned.height - 86)).toBeLessThan(3)
        // Perspective, from the front: the near face holds the edges, so the
        // cube is 122 px tall (by the diagonal's sphere it was 81).
        const persp = at({ yaw: 0, pitch: 0, ortho: false, frame: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] } })
        expect(Math.abs(persp.height - 122)).toBeLessThan(3)
        expect(persp.centre).toBe(255)
        // The framed default's yaw 45 and pitch 30 are the ones fitted to.
        const iso = at({ frame: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] } })
        expect(Math.max(iso.width, iso.height)).toBeGreaterThan(117)
        expect(Math.max(iso.width, iso.height)).toBeLessThan(126)
    })

    test("oversample draws the picture larger and averages it down to the size asked", () => {
        const call = world(true)
        const small = (oversample?: number) => call("picture", { nodeId: "slab", size: 32, view: { yaw: 30, pitch: 20 }, ...(oversample ? { oversample } : {}) })
        const before = getGPUTextureCount()
        const plain = small()
        const fine = small(8)
        expect(fine.isError === true ? fine.text : "ok").toBe("ok")
        expect(getGPUTextureCount()).toBe(before)
        expect(`${fine.facts.width} ${fine.facts.height}`).toBe("32 32")
        const a = extent(plain.image!), b = extent(fine.image!)
        expect(b.size).toBe(32)
        // The same mesh in the same place, to a pixel either way.
        expect(Math.abs(a.width - b.width)).toBeLessThan(2)
        expect(Math.abs(a.height - b.height)).toBeLessThan(2)
        expect(b.centre).toBe(255)
        // And not the same picture: the edges are averaged from more.
        expect(fine.image === plain.image).toBe(false)
        expect(small(2).image === plain.image).toBe(true)

        expect(small(3).text).toContain("oversample is one of 2, 4, 8, 16")
        expect(call("picture", { nodeId: "slab", size: 1024, oversample: 16 }).text).toContain("the most is 4096")
        expect(call("picture", { nodeId: "noise-1", oversample: 4 }).text).toContain("oversample is for a Mesh node")
    })

    test("an empty mesh has no picture, and the error says how to give it one", () => {
        const call = world(true)
        call("mesh", { nodeId: "slab", op: { op: "clear" } })
        const r = call("picture", { nodeId: "slab" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("mesh is empty")
    })
})

// docs/design/3d-character-gap.md row 5, the half that needs no rig: the
// pictures a mesh and its UVs are judged by.
describe("mcp picture of a Mesh node: wire and checker are refused where they mean nothing", () => {
    afterEach(() => releaseAllMeshes())

    test("wire and checker are true or false, and for a Mesh node", () => {
        const call = world(false)
        const typed = call("picture", { nodeId: "slab", wire: "yes" })
        expect(typed.isError).toBe(true)
        expect(typed.text).toContain("wire is true or false")
        const other = call("picture", { nodeId: "noise-1", checker: true })
        expect(other.isError).toBe(true)
        expect(other.text).toContain("checker is for a Mesh node")
    })
})

describeIf(isGPUAvailable(), "mcp picture of a Mesh node: wire, checker and the UV view (GPU)", () => {
    afterEach(() => releaseAllMeshes())

    const SIZE = 128

    interface Shot { at(x: number, y: number): { r: number; g: number; b: number; a: number }; base64: string }

    function shot(call: ReturnType<typeof world>, args: Record<string, unknown>): Shot {
        const r = call("picture", { nodeId: "slab", size: SIZE, ...args })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        const bytes = new Uint8Array(base64Decode(r.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        const copy: Array<{ r: number; g: number; b: number; a: number }> = []
        for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) copy.push(px.at(x, y))
        magerie.gpu!.releaseTexture(loaded.textureId)
        return { at: (x, y) => copy[y * SIZE + x], base64: r.image! }
    }

    const lum = (p: { r: number; g: number; b: number }): number => (p.r + p.g + p.b) / 3

    /** The pixel of a UV in the UV view: the square 0..1 framed with a 4% margin, v up. */
    const uvPixel = (u: number, v: number): [number, number] => [
        Math.floor(SIZE * (0.5 + (u - 0.5) / 1.04)),
        Math.floor(SIZE * (0.5 - (v - 0.5) / 1.04)),
    ]

    function run(call: ReturnType<typeof world>, op: Record<string, unknown>): void {
        const r = call("mesh", { nodeId: "slab", op })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
    }

    test("wire draws every edge over the surface, and marks no selection", () => {
        const call = world(true)
        run(call, { op: "clear" })
        run(call, { op: "primitive", shape: "plane", size: 2 })
        const before = getGPUTextureCount()
        const view = { yaw: 0, pitch: 90, ortho: true }
        const plain = shot(call, { view })
        const wired = shot(call, { view, wire: true })
        // The plane's border: darker with wire along its edge, the same in the middle.
        let x0 = SIZE, x1 = -1
        const mid = SIZE >> 1
        for (let x = 0; x < SIZE; x++) if (plain.at(x, mid).a > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x) }
        expect(x1 - x0).toBeGreaterThan(40)
        expect(lum(wired.at(mid, mid))).toBe(lum(plain.at(mid, mid)))
        let darkest = 255
        for (let x = x0 - 2; x <= x0 + 3; x++) if (wired.at(x, mid).a > 200) darkest = Math.min(darkest, lum(wired.at(x, mid)))
        expect(darkest).toBeLessThan(lum(plain.at(mid, mid)) - 30)
        // Selecting changes neither picture: the wire is one ink.
        run(call, { op: "select", faces: "all" })
        expect(shot(call, { view, wire: true }).base64 === wired.base64).toBe(true)
        expect(getGPUTextureCount()).toBe(before)
    })

    test("checker puts the UV checker on the surface: a hue a column, brighter up the picture, a notch at each cell's low corner", () => {
        const call = world(true)
        run(call, { op: "clear" })
        // A quad holding the whole picture, facing +Z, u right and v up.
        run(call, { op: "build", verts: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0, 0], [1, 0], [1, 1], [0, 1]]] })
        const plain = shot(call, { view: "front" })
        const s = shot(call, { view: "front", checker: true })
        let x0 = SIZE, x1 = -1, y0 = SIZE, y1 = -1
        for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
            if (s.at(x, y).a < 128) continue
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
        /** The picture's pixel at a place in the quad's UVs. */
        const at = (u: number, v: number) => s.at(Math.round(x0 + u * (x1 - x0)), Math.round(y1 - v * (y1 - y0)))
        const cell = (col: number, row: number) => at((col + 0.6) / 8, (row + 0.6) / 8)
        // Not the plain surface.
        const p = plain.at(SIZE >> 1, SIZE >> 1)
        expect(`${p.r === p.g} ${p.g === p.b}`).toBe("true true")
        // Column 0 is red, column 5 blue.
        expect(cell(0, 0).r - cell(0, 0).b).toBeGreaterThan(15)
        expect(cell(5, 0).b - cell(5, 0).r).toBeGreaterThan(15)
        // Light and dark in turn.
        expect(lum(cell(0, 0)) - lum(cell(1, 0))).toBeGreaterThan(30)
        // Brighter up the picture: rows 1 and 7 of column 1 are both light.
        expect(lum(cell(1, 7)) - lum(cell(1, 1))).toBeGreaterThan(15)
        // The notch sits at the cell's corner nearest UV (0, 0), not at the others.
        const notch = at((2 + 0.12) / 8, (2 + 0.12) / 8), far = at((2 + 0.88) / 8, (2 + 0.88) / 8), side = at((2 + 0.88) / 8, (2 + 0.12) / 8)
        expect(lum(far) - lum(notch)).toBeGreaterThan(40)
        expect(Math.abs(lum(far) - lum(side))).toBeLessThan(8)
    })

    test("the UV view lays the faces out over the picture's square: used bright, unused dim, outlines over, a mirrored face tinted", () => {
        const call = world(true)
        run(call, { op: "clear" })
        // One face in the lower left quarter, one mirrored (clockwise in the picture) in the upper right.
        run(call, { op: "build", verts: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]] })
        run(call, { op: "build", verts: [[2, -1, 0], [4, -1, 0], [4, 1, 0], [2, 1, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0.6, 0.6], [0.6, 0.9], [0.9, 0.9], [0.9, 0.6]]] })
        const hash = magerie.mesh!.info(meshForNode("slab")!)!.hash
        const before = getGPUTextureCount()
        const r = call("picture", { nodeId: "slab", size: SIZE, view: "uv" })
        expect(r.facts.camera).toMatchObject({ ortho: true, target: [0.5, 0.5, 0] })
        const s = shot(call, { view: "uv" })
        const px = (u: number, v: number) => s.at(...uvPixel(u, v))
        // Outside the square: nothing.
        expect(s.at(0, 0).a).toBe(0)
        // The surface's grey (0.72): whole where a face is, about 0.39 of it where none is.
        const used = px(0.25, 0.25), unused = px(0.75, 0.25)
        expect(`${used.a} ${unused.a}`).toBe("255 255")
        expect(Math.abs(lum(used) - 184)).toBeLessThan(4)
        expect(Math.abs(lum(unused) - 184 * 0.39)).toBeLessThan(5)
        // The outline: the face's edge at u 0.1 is darker than its inside.
        let darkest = 255
        const [ex, ey] = uvPixel(0.1, 0.25)
        for (let x = ex - 2; x <= ex + 2; x++) darkest = Math.min(darkest, lum(s.at(x, ey)))
        expect(darkest).toBeLessThan(140)
        // The mirrored face is drawn, in the selected tint (a gold).
        const mirrored = px(0.75, 0.75)
        expect(lum(mirrored)).toBeGreaterThan(120)
        expect(mirrored.r - mirrored.b).toBeGreaterThan(30)
        expect(used.r - used.b).toBe(0)

        // With the checker, the sheet is the checker: column 5 is blue, used or not.
        const c = shot(call, { view: "uv", checker: true })
        const blue = c.at(...uvPixel(5.6 / 8, 2.6 / 8))
        expect(blue.b - blue.r).toBeGreaterThan(5)

        // A read.
        expect(getGPUTextureCount()).toBe(before)
        expect(magerie.mesh!.info(meshForNode("slab")!)!.hash).toBe(hash)
    })

    test("a mesh with no UVs has no UV view and no checker, and the error says how to get them", () => {
        const call = world(true)
        run(call, { op: "clear" })
        run(call, { op: "build", verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faces: [[0, 1, 2]] })
        for (const args of [{ view: "uv" }, { checker: true }]) {
            const r = call("picture", { nodeId: "slab", ...args })
            expect(r.isError).toBe(true)
            expect(r.text).toContain("the mesh has no UVs")
        }
    })
})

describe("mcp picture of a Mesh node: clip is refused where it means nothing", () => {
    afterEach(() => releaseAllMeshes())

    test("clip is a name, for a Mesh node, of a clip the mesh has", () => {
        const call = world(false)
        expect(call("picture", { nodeId: "slab", clip: 3 }).text).toContain("clip is a clip's name")
        expect(call("picture", { nodeId: "noise-1", clip: "walk" }).text).toContain("clip is for a Mesh node")
    })
})

describeIf(isGPUAvailable(), "mcp picture of a Mesh node: a pose (GPU)", () => {
    afterEach(() => releaseAllMeshes())

    const SIZE = 128

    /** The opaque pixels' box in a picture, and the picture itself. */
    function shot(call: ReturnType<typeof world>, args: Record<string, unknown>): { width: number; height: number; base64: string } {
        const r = call("picture", { nodeId: "slab", size: SIZE, view: "front", ...args })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        const bytes = new Uint8Array(base64Decode(r.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        let x0 = SIZE, x1 = -1, y0 = SIZE, y1 = -1
        for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
            if (px.at(x, y).a < 128) continue
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
        magerie.gpu!.releaseTexture(loaded.textureId)
        return { width: x1 - x0 + 1, height: y1 - y0 + 1, base64: r.image! }
    }

    function run(call: ReturnType<typeof world>, op: Record<string, unknown>): void {
        const r = call("mesh", { nodeId: "slab", op })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
    }

    /** A post 0.2 m square and 1 m tall, its top ring on a joint a clip slides 1 m along X. */
    function post(call: ReturnType<typeof world>): void {
        const ring = (y: number) => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]
        run(call, { op: "clear" })
        run(call, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "tip", parent: "root", at: [0, 1, 0] }] })
        run(call, { op: "loft", rings: [ring(0), ring(1)], caps: "both", weights: [[["root", 1]], [["tip", 1]]] })
        run(call, { op: "clip", name: "lean", fps: 1, translations: { tip: [[0, 1, 0], [1, 1, 0]] } })
    }

    test("clip and time draw the mesh where the clip puts it, framed, and leave the mesh as it was", () => {
        const call = world(true)
        post(call)
        const hash = magerie.mesh!.info(meshForNode("slab")!)!.hash
        const before = getGPUTextureCount()
        const rest = shot(call, {})
        // At rest the post is five times as tall as wide.
        expect(rest.height / rest.width).toBeGreaterThan(4)
        // The clip's first frame is the rest pose: the same picture.
        expect(shot(call, { clip: "lean", time: 0 }).base64 === rest.base64).toBe(true)
        expect(shot(call, { clip: "lean" }).base64 === rest.base64).toBe(true)
        // At its end the top has slid 1 m: 1.2 m wide, 1 m tall, all of it in frame.
        const end = shot(call, { clip: "lean", time: 1 })
        expect(end.width / end.height).toBeGreaterThan(1.05)
        expect(end.width / end.height).toBeLessThan(1.35)
        expect(end.width).toBeLessThan(SIZE)
        // Half way it is half as far.
        const half = shot(call, { clip: "lean", time: 0.5 })
        expect(half.width / half.height).toBeGreaterThan(0.6)
        expect(half.width / half.height).toBeLessThan(0.8)
        // A read.
        expect(getGPUTextureCount()).toBe(before)
        expect(magerie.mesh!.info(meshForNode("slab")!)!.hash).toBe(hash)
    })

    test("a pose takes wire and the checker like the rest pose, and a clip the mesh has not is named", () => {
        const call = world(true)
        post(call)
        const plain = shot(call, { clip: "lean", time: 1 })
        const wired = shot(call, { clip: "lean", time: 1, wire: true })
        expect(wired.base64 === plain.base64).toBe(false)
        expect(Math.abs(wired.width - plain.width)).toBeLessThan(4)
        const checked = shot(call, { clip: "lean", time: 1, checker: true })
        expect(checked.base64 === plain.base64).toBe(false)
        expect(checked.width).toBe(plain.width)
        const r = call("picture", { nodeId: "slab", clip: "wave", time: 0 })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("no clip named wave")
    })
})

describeIf(isGPUAvailable(), "mcp picture of a Modifier: its output's mesh (GPU)", () => {
    const made: string[] = []
    afterEach(() => {
        for (const s of made.splice(0)) magerie.mesh!.releaseSnapshot(s)
        releaseAllMeshes()
    })

    /** The pipeline refs with a Bevel node's output: a slab 3 m along X, or nothing yet. */
    function withOutput(snapshot: string | null): MCPAppRefs["pipeline"] {
        const engine = {
            on: () => () => {},
            getState: () => ({ executingNodes: new Set<string>(), errors: new Map<string, string>() }),
            getRetryingNodes: () => [],
            setBlockingAssetLoads: () => {},
        } as unknown as NativePipelineEngine
        const real = createMCPPipelineRefs(engine, () => null, () => {})
        return { ...real, getNodeOutput: (id: string, port?: string) => (id === "bev" && port === "out-mesh" && snapshot ? { type: "mesh", handle: snapshot } : null) }
    }

    test("a Bevel node is drawn from its output, as a Mesh node is; before it runs, the picture says so", () => {
        const id = magerie.mesh!.create()!
        magerie.mesh!.apply(id, { op: "primitive", shape: "cube", settings: { size: 1 } })
        magerie.mesh!.apply(id, { op: "transform", matrix: [3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
        const cube = magerie.mesh!.snapshot(id)!
        made.push(cube)
        magerie.mesh!.release(id)
        const bevelled = magerie.mesh!.modify(cube, [{ op: "bevel", angle: 30, width: 0.1 }])!
        made.push(bevelled.snapshot)
        const bev = createGraphNode({ type: "meshBevel", x: 0, y: 800, id: "bev", label: "Bevel" })
        const call = world(true, withOutput(bevelled.snapshot), [], [bev])
        const front = call("picture", { nodeId: "bev", view: "front", size: 96 })
        expect(front.isError === true ? front.text : "ok").toBe("ok")
        expect(front.facts.portId).toBe("out-mesh")
        const bytes = new Uint8Array(base64Decode(front.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        let x0 = 96, x1 = -1, y0 = 96, y1 = -1
        for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
            if (px.at(x, y).a < 128) continue
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
        magerie.gpu!.releaseTexture(loaded.textureId)
        // The slab from the front: about three times as wide as tall.
        expect(Math.abs((x1 - x0 + 1) / (y1 - y0 + 1) - 3)).toBeLessThan(0.25)
        const sheet = call("picture_sheet", { cells: [[{ nodeId: "bev", view: "front" }, { nodeId: "slab" }]], size: 64 })
        expect(sheet.isError === true ? sheet.text : "ok").toBe("ok")
        const early = world(true, withOutput(null), [], [bev])("picture", { nodeId: "bev" })
        expect(early.isError === true ? early.text : "drawn").toContain("gives no mesh yet")
    })
})
