// run_script (docs/design/3d-pipeline.md section 5): a whole build script
// through the real server, the real mesh engine and the real second JS
// context. Pinned: the script's calls are the tools' own (same mesh as the
// same ops by calls), the run is one labelled undo step across the graph's
// scope and the mesh's, a failure of any kind leaves the board and its
// history as they were and names the script's line, the limits hold even
// when the script catches, and the script's context holds nothing of the
// app's. A script with an import is an ES module: it imports files of its own
// folder and nothing else, and an error in an imported file names that file.

import { describe, test, expect, afterEach, skip, missing, readTexture } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { NativePipelineEngine } from "../src/pipeline"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { isModuleScript, scriptFrame, SCRIPT_MESH_OPS } from "../src/mcp/testing"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode, createInterfacesForOpenPorts, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { meshForNode, releaseAllMeshes } from "../src/mesh"

interface Reply {
    isError?: boolean
    text: string
    data: {
        success: boolean
        value?: unknown
        nodes: Array<{ id: string; type: string; name?: string }>
        meshes?: Array<{ nodeId: string; faces: number; hash: string }>
        files: string[]
        console: Array<{ level: string; text: string }>
        calls: number
        undoSteps: number
        error?: { message: string; where?: { file: string; line: number; column: number }; refused?: { tool: string; args: { ops?: Array<Record<string, unknown>> } } }
    }
}

interface World {
    log: ActionLog
    graph: () => Graph
    /** What the document holds under an asset ref. */
    asset: (ref: string) => ArrayBuffer | null
    /** Each board pass: how many nodes the board held, and whether assets were decoded in it. */
    passes: string[]
    /** Each graph edit the app took, and whether its passes answered in place. */
    edits: string[]
    run: (source: string, more?: Record<string, unknown>) => Reply
    call: (name: string, args: Record<string, unknown>) => { isError?: boolean; data: Record<string, unknown> }
}

function world(seed?: Graph): World {
    let graph: Graph = seed ?? { nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "noise-1" })], connections: [] }
    const log = new ActionLog()
    let nextId = 1
    const embedded = new Map<string, ArrayBuffer>()
    const passes: string[] = []
    const edits: string[] = []
    let blocking = false
    const set = (g: Graph) => { graph = g; syncGraphToNativeShadow(g) }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        // The app's side of a dispatch: the reducer, and one graph action in
        // the document's log (node-graph useGraphHistory).
        dispatchAction: (action) => {
            edits.push(`${action.type}, in place: ${blocking}`)
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({
                id: `g-test-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(),
                apply: () => set(after),
                revert: () => set(before),
            })
        },
        getBridge: () => null,
        // No board pass, the real encoder: a picture of a mesh needs only that.
        pipeline: { getNodeOutput: () => null, execute: () => { passes.push(`${graph.nodes.length} nodes, decoded now: ${blocking}`) }, setBlockingAssetLoads: on => { blocking = on }, encodeThumbnail: createMCPPipelineRefs({} as NativePipelineEngine, () => null, () => {}).encodeThumbnail },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
        // The document's side of an embed: the file's bytes kept under a ref.
        embedFile: (path) => {
            const file = magerie.fs.readFileBuffer(path)
            if (!file.ok) return null
            const ref = `assets/test-${embedded.size + 1}`
            embedded.set(ref, file.value)
            return ref
        },
        readAsset: (ref) => embedded.get(ref) ?? null,
    }
    syncGraphToNativeShadow(graph)
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const tool = (name: string, args: Record<string, unknown>) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> }
        return { isError: r.isError, text: r.content[0]?.text ?? "", data: r.structuredContent ?? {} }
    }
    return {
        log,
        graph: () => graph,
        asset: (ref) => embedded.get(ref) ?? null,
        passes,
        edits,
        run: (source, more = {}) => tool("run_script", { source, name: "crate.js", ...more }) as unknown as Reply,
        call: tool,
    }
}

const CRATE = `// A 1 m crate: six sunk panels, eased edges.
const crate = board.add("mesh", { name: "Crate" })
const m = crate.mesh

m.primitive({ shape: "cube", settings: { size: 1 } })

for (const face of m.elements().faces) {
    m.inset({ faces: [face.id], thickness: 0.12, depth: -0.04 })
}

// The cube rests on the ground: y runs 0 to 1, x and z -0.5 to 0.5.
const onCorner = v => Math.abs(v.co[0]) > 0.499 && Math.abs(v.co[1] - 0.5) > 0.499 && Math.abs(v.co[2]) > 0.499
const { verts, edges } = m.elements()
const corners = new Set(verts.filter(onCorner).map(v => v.id))
m.bevel({ edges: edges.filter(e => e.verts.every(v => corners.has(v))).map(e => e.id), width: 0.02 })

return m.info()
`

/** A fresh folder of files for a script to import, under the OS temp dir. */
let folders = 0
function folderWith(files: Record<string, string>): string {
    const fs = magerie.fs
    const root = fs.join(fs.tempDir, `magerie-run-imports-${Date.now()}-${folders++}`)
    for (const [name, text] of Object.entries(files)) {
        const path = fs.join(root, ...name.split("/"))
        expect(fs.mkdir(fs.dirname(path), true).ok).toBe(true)
        expect(fs.writeFile(path, text).ok).toBe(true)
    }
    return root
}

const KIT = `// The kit: a box of a given size, on whatever mesh it is handed.
export const HAND = { grip: 0.015 }
export function box(mesh, size) {
    return mesh.primitive({ shape: "cube", settings: { size }, add: mesh.info().faces > 0 }).made
}
export function namedMesh(name) {
    const node = board.add("mesh", { name })
    node.mesh.clear()
    return node
}
export function fails() {
    throw new RangeError("the kit says no")
}
`

const hashOf = (nodeId: string) => magerie.mesh!.info(meshForNode(nodeId)!)!.hash

describe("run_script", () => {
    afterEach(() => releaseAllMeshes())

    test("the crate: one call builds it, and the result names what was made", () => {
        const w = world()
        const r = w.run(CRATE)
        expect(r.isError).toBeFalsy()
        expect(r.data.success).toBe(true)
        expect(r.data.nodes.length).toBe(1)
        expect(r.data.nodes[0].type).toBe("mesh")
        expect(r.data.nodes[0].name).toBe("Crate")
        const made = r.data.nodes[0].id
        const node = w.graph().nodes.find(n => n.id === made)
        expect(node?.label).toBe("Crate")
        // Six panels (a face and four walls each) and twelve eased edges.
        const info = r.data.value as { faces: number; hash: string; nodeId: string }
        expect(info.nodeId).toBe(made)
        expect(info.faces).toBeGreaterThan(30)
        expect(r.data.meshes?.[0].hash).toBe(info.hash)
        expect(hashOf(made)).toBe(info.hash)
    })

    test("a script's ops are the mesh tool's: the same ops by calls make the same mesh", () => {
        const w = world()
        const byScript = (w.run(CRATE).data.value as { hash: string }).hash

        const add = w.call("graph_action", { actions: [{ action: "addNode", type: "mesh", position: { x: 900, y: 0 } }] })
        const nodeId = (add.data.results as Array<{ id: string }>)[0].id
        w.call("mesh", { nodeId, ops: [{ op: "primitive", shape: "cube", settings: { size: 1 } }] })
        const faces = magerie.mesh!.elements(meshForNode(nodeId)!)!.faces
        for (const f of faces) w.call("mesh", { nodeId, ops: [{ op: "inset", faces: [f.id], thickness: 0.12, depth: -0.04 }] })
        const el = magerie.mesh!.elements(meshForNode(nodeId)!)!
        const corners = new Set(el.verts.filter(v => Math.abs(v.co[0]) > 0.499 && Math.abs(v.co[1] - 0.5) > 0.499 && Math.abs(v.co[2]) > 0.499).map(v => v.id))
        const edges = el.edges.filter(e => e.verts.every(v => corners.has(v))).map(e => e.id)
        expect(edges.length).toBe(12)
        w.call("mesh", { nodeId, ops: [{ op: "bevel", edges, width: 0.02 }] })
        expect(hashOf(nodeId)).toBe(byScript)
    })

    test("a run is one undo step named for the script, across the graph and the mesh", () => {
        const w = world()
        const r = w.run(CRATE)
        const made = r.data.nodes[0].id
        const hash = hashOf(made)
        expect(r.data.undoSteps).toBe(1)
        expect(w.log.getState().undoLabel).toBe("Run crate.js")
        // Eight actions (the node, the cube, six panels, the bevel), one step.
        expect(w.log.getState().undoCount).toBeGreaterThan(7)

        w.log.undo()
        expect(w.graph().nodes.some(n => n.id === made)).toBe(false)
        expect(w.log.getState().canUndo).toBe(false)
        expect(w.log.getState().redoLabel).toBe("Run crate.js")

        w.log.redo()
        expect(w.graph().nodes.some(n => n.id === made)).toBe(true)
        expect(hashOf(made)).toBe(hash)
        expect(w.log.getState().canRedo).toBe(false)
    })

    test("a script reads the mesh's bake maps as numbers: position, the unit normal and the part, a texel a row of four", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Box\" })",
            "const m = n.mesh",
            "m.uv({ projection: \"box\" })",
            "m.pack({})",
            "m.part({ part: 300 })",
            "const b = m.bake({ maps: [\"position\", \"normal\", \"part\"], size: 32, bleed: 0 })",
            "let covered = 0, far = 0, unit = 0, parts = new Set()",
            "for (let i = 0; i < 32 * 32; i++) {",
            "    if (b.position[i * 4 + 3] === 0) continue",
            "    covered++",
            "    far = Math.max(far, Math.abs(b.position[i * 4]), Math.abs(b.position[i * 4 + 1] - 0.5), Math.abs(b.position[i * 4 + 2]))",
            "    unit = Math.max(unit, Math.abs(Math.hypot(b.normal[i * 4], b.normal[i * 4 + 1], b.normal[i * 4 + 2]) - 1))",
            "    parts.add(b.part[i * 4])",
            "}",
            "let caught = \"\"",
            "try { m.bake({ maps: [\"curvature\"] }) } catch (e) { caught = e.message }",
            "let big = \"\"",
            "try { m.bake({ size: 2048 }) } catch (e) { big = e.message }",
            "return { typed: b.position instanceof Float32Array, length: b.normal.length, size: b.size, triangles: b.triangles, islands: b.islands,",
            "    covered, far, unit, parts: [...parts], occlusion: b.occlusion === undefined, caught, big }",
        ].join("\n"), { name: "bake.js" })
        expect(r.text.startsWith("bake.js:") ? r.text : "ok").toBe("ok")
        const v = r.data.value as { typed: boolean; length: number; size: number; triangles: number; islands: number; covered: number; far: number; unit: number; parts: number[]; occlusion: boolean; caught: string; big: string }
        expect(v.typed).toBe(true)
        expect(`${v.size} ${v.length} ${v.triangles} ${v.islands}`).toBe("32 4096 12 6")
        // A cube's six faces packed: a good part of the sheet, on the cube's
        // surface (a new node's cube rests on the ground, its centre at y 0.5).
        expect(v.covered).toBeGreaterThan(300)
        expect(Math.abs(v.far - 0.5)).toBeLessThan(0.02)
        expect(v.unit).toBeLessThan(0.02)
        expect(v.parts).toEqual([300])
        expect(v.occlusion).toBe(true)
        expect(v.caught).toContain("no map named \"curvature\"")
        expect(v.big).toContain("size is a whole number of pixels, 16 to 1024")
    })

    test("a script's edits run their passes in place: it never sees a later frame", () => {
        // A node that answers a frame later on the board (the Terrain, Color
        // Palette) answers in the pass itself here, so a picture on the
        // script's next line gets it.
        const w = world()
        const r = w.run([
            "const n = board.add(\"noise\", { scale: 3 })",
            "const t = board.add(\"terrain\", { grid: 16 })",
            "board.connect(n, [t, \"in-height\"])",
        ].join("\n"), { name: "edits.js" })
        expect(r.text.startsWith("edits.js:") ? r.text : "ok").toBe("ok")
        expect(w.edits).toEqual(["addNode, in place: true", "addNode, in place: true", "addConnection, in place: true"])
        // Only for the edit: the board's own passes after the run take their frame.
        const after = w.call("graph_action", { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] })
        expect(after.isError ?? false).toBe(false)
        expect(w.edits[w.edits.length - 1]).toBe("addNode, in place: false")
    })

    test("a script puts a picture on the board from pixels, straight RGBA, row 0 the top", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Box\" })",
            "const rgba = new Uint8Array([255, 0, 0, 255,  0, 255, 0, 255,  40, 90, 200, 128,  0, 0, 0, 0])",
            "const p = board.addPicture({ size: 2, rgba, name: \"Paint\" })",
            "// Onto the mesh: a Material node's albedo, and the material into the mesh.",
            "const skin = board.add(\"material\", { name: \"Skin\" })",
            "board.connect(p, [skin, \"in-albedo\"])",
            "board.connect(skin, n)",
            "let short = \"\"",
            "try { board.addPicture({ size: 3, rgba }) } catch (e) { short = e.message }",
            "return { id: p.id, type: p.type, short }",
        ].join("\n"), { name: "paint.js" })
        expect(r.text.startsWith("paint.js:") ? r.text : "ok").toBe("ok")
        const v = r.data.value as { id: string; type: string; short: string }
        expect(v.type).toBe("image")
        expect(v.short).toContain("rgba holds 16 bytes; a 3 by 3 picture is 36")
        // The picture's node ran inside the call, its pixels decoded there:
        // the script's next lines may picture a mesh that wears it.
        expect(w.passes).toContain("3 nodes, decoded now: true")
        const node = w.graph().nodes.find(n => n.id === v.id)!
        expect(node.label).toBe("Paint")
        const params = node.params as { assetRef: string; canvasWidth: number; canvasHeight: number }
        expect(`${params.canvasWidth} ${params.canvasHeight}`).toBe("2 2")
        expect(w.graph().connections.map(c => c.toPortId.slice(c.toNodeId.length + 1))).toEqual(["in-albedo", "in-material"])
        // The document holds a PNG of the pixels as given: row 0 the top, alpha
        // straight, a half-alpha colour exactly (one no clamp or divide leaves as it was).
        if (magerie.imaging?.decodeFileStraightRGBA8) {
            const kept = magerie.fs.join(magerie.fs.tempDir, `run-script-kept-${Date.now()}.png`)
            expect(magerie.fs.writeFileBuffer(kept, w.asset(params.assetRef)!).ok).toBe(true)
            const stored = magerie.imaging.decodeFileStraightRGBA8(kept, 16)
            magerie.fs.delete(kept)
            expect("error" in stored ? stored.error : [...new Uint8Array(stored.data)].slice(8, 12)).toEqual([40, 90, 200, 128])
        }
        const loaded = magerie.gpu!.loadImageFromBytes(w.asset(params.assetRef)!)!
        const px = readTexture(loaded.textureId)!
        const at = (x: number, y: number) => { const p = px.at(x, y); return [p.r, p.g, p.b, p.a] }
        magerie.gpu!.releaseTexture(loaded.textureId)
        expect(at(0, 0)).toEqual([255, 0, 0, 255])
        expect(at(1, 0)).toEqual([0, 255, 0, 255])
        expect(at(1, 1)[3]).toBe(0)
        expect(at(0, 1)[3]).toBe(128)
        // One undo step takes the picture and the mesh back.
        w.log.undo()
        expect(w.graph().nodes.some(n => n.id === v.id)).toBe(false)
    })

    test("picture.sheet lays nodes by views into one sheet, a row a node, a column a view, labelled", () => {
        const w = world()
        const r = w.run([
            "const a = board.add(\"mesh\", { name: \"A\" }), b = board.add(\"mesh\", { name: \"B\" })",
            "const grid = picture.sheet({ nodes: [a, b], views: [\"front\", { yaw: 40, pitch: 0 }, \"left\"], labels: [\"A\", \"B\"], size: 32, oversample: 4 })",
            "const own = picture.sheet({ cells: [[{ node: a, view: \"top\", label: \"A top\" }, null]], size: 32, gap: 0 })",
            "let caught = \"\"",
            "try { picture.sheet({ nodes: [a], views: [\"sideways\"] }) } catch (e) { caught = e.message }",
            "return { grid, own, a: a.id, b: b.id, caught }",
        ].join("\n"), { name: "sheet.js" })
        expect(r.text.startsWith("sheet.js:") ? r.text : "ok").toBe("ok")
        const v = r.data.value as { grid: { width: number; height: number; cells: Array<Array<{ nodeId: string; camera: { yaw: number } } | null>> }; own: { width: number; height: number; cells: unknown[][] }; a: string; b: string; caught: string }
        // Three 32 px columns and two labelled rows, 8 px apart.
        expect(`${v.grid.width} ${v.grid.height}`).toBe(`${3 * 32 + 4 * 8} ${2 * (32 + 24) + 3 * 8}`)
        expect(v.grid.cells.map(row => row.map(c => `${c!.nodeId === v.a ? "a" : c!.nodeId === v.b ? "b" : "?"} ${Math.round(c!.camera.yaw)}`))).toEqual([
            ["a 0", "a 40", "a -90"],
            ["b 0", "b 40", "b -90"],
        ])
        expect(`${v.own.width} ${v.own.height} ${v.own.cells[0][1]}`).toBe(`64 ${32 + 24} null`)
        expect(v.caught).toContain("Row 1, cell 1: Unknown view \"sideways\"")
        // Both sheets came back with the run, and the board made no step for them.
        expect((r.data as unknown as { pictures: unknown[] }).pictures.length).toBe(2)
    })

    test("a shell by rule: its edge sits on the rule's line between the vertices, and liftRule scales the lift", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Strip\" })",
            "const m = n.mesh",
            "m.clear()",
            "m.build({ verts: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 0, 1], [1, 0, 1], [2, 0, 1]], faces: [[0, 3, 4, 1], [1, 4, 5, 2]] })",
            // A step at x = 1.25: the vertices only know 1, 1, 0.
            "const hair = m.shell({ rule: p => p[0] < 1.25 ? 1 : 0, liftRule: p => p[0] < 0.5 ? 2 : 1, lift: 0.1 })",
            "const made = new Set(hair.made.verts)",
            "const at = m.elements().verts.filter(v => made.has(v.id)).map(v => v.co)",
            "let caught = \"\"",
            "try { m.shell({ rule: 3, lift: 0.1 }) } catch (e) { caught = e.message }",
            "return { at, faces: hair.made.faces.length, attributes: Object.keys(m.elements().verts[0].attributes).sort(), caught }",
        ].join("\n"), { name: "rule.js" })
        expect(r.text.startsWith("rule.js:") ? r.text : "ok").toBe("ok")
        const v = r.data.value as { at: number[][]; faces: number; attributes: string[]; caught: string }
        expect(v.faces).toBe(3)
        // The rim is on the step, not at the straight read's 1.5.
        const rim = v.at.filter(p => p[0] > 1.01)
        expect(rim.length).toBe(3)
        for (const p of rim) expect(Math.abs(p[0] - 1.25)).toBeLessThan(0.001)
        // Twice the lift at x = 0, once elsewhere.
        expect(v.at.filter(p => p[0] < 0.01).every(p => Math.abs(p[1] - 0.2) < 1e-5)).toBe(true)
        expect(v.at.filter(p => p[0] > 0.99).every(p => Math.abs(p[1] - 0.1) < 1e-5)).toBe(true)
        expect(v.attributes).toEqual(["shell", "shell-lift"])
        expect(v.caught).toContain("rule and liftRule are functions of a place")
    })

    test("a script reads a mesh's pixels with pixels(), straight RGBA, row 0 the top; picture() gives none", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Box\" })",
            "const p = pixels(n, { view: \"front\", size: 32 })",
            "const at = (x, y) => [...p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)]",
            "let big = \"\"",
            "try { pixels(n, { size: 8192 }) } catch (e) { big = e.message }",
            "return { typed: p.rgba instanceof Uint8Array, length: p.rgba.length, corner: at(0, 0), centre: at(16, 16), plain: picture(n, { size: 32 }).rgba === undefined, big }",
        ].join("\n"), { name: "pixels.js" })
        expect(r.text.startsWith("pixels.js:") ? r.text : "ok").toBe("ok")
        const v = r.data.value as { typed: boolean; length: number; corner: number[]; centre: number[]; plain: boolean; big: string }
        expect(`${v.typed} ${v.length} ${v.plain}`).toBe("true 4096 true")
        // Nothing behind the cube, the cube's grey in the middle: opaque, its three channels alike.
        expect(v.corner).toEqual([0, 0, 0, 0])
        expect(v.centre[3]).toBe(255)
        expect(v.centre[0]).toBeGreaterThan(40)
        expect(Math.abs(v.centre[0] - v.centre[2])).toBeLessThan(30)
        expect(v.big).toContain("size is a whole number of pixels, 1 to 4096")
    })

    test("a script reads the mesh in bulk and posed, as typed arrays", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Arm\" })",
            "const m = n.mesh",
            "m.clear()",
            "m.skeleton({ joints: [{ name: \"root\", at: [0, 0, 0] }, { name: \"tip\", parent: \"root\", at: [0, 1, 0] }] })",
            "const ring = y => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]",
            "m.loft({ rings: [ring(0), ring(1)], caps: \"both\", weights: [[[\"root\", 1]], [[\"tip\", 1]]] })",
            "m.clip({ name: \"lift\", fps: 1, translations: { tip: [[0, 1, 0], [0, 1.5, 0]] } })",
            "m.part({ part: 2, faces: [m.elements().faces[0].id] })",
            "const a = m.arrays(), rest = m.posed(), up = m.posed({ clip: \"lift\", time: 1 })",
            "let caught = \"\"",
            "try { m.posed({ clip: \"wave\" }) } catch (e) { caught = e.message }",
            "return {",
            "    typed: a.positions instanceof Float32Array && a.ids instanceof Uint32Array && a.joints instanceof Uint16Array && up.positions instanceof Float32Array,",
            "    rows: a.ids.length, triangles: a.triangles.length / 3,",
            "    parts: a.triangleParts instanceof Uint16Array ? Array.from(a.triangleParts).filter(p => p === 2).length + \" of \" + a.triangleParts.length : \"untyped\",",
            "    same: rest.positions.every((v, i) => v === a.positions[i]),",
            "    rise: Array.from(a.ids, (_, i) => Math.round((up.positions[i * 3 + 1] - a.positions[i * 3 + 1]) * 100) / 100),",
            "    tipAt: Array.from(up.joints.subarray(28, 31)),",
            "    caught,",
            "}",
        ].join("\n"), { name: "arm.js" })
        expect(r.text.startsWith("arm.js:")).toBe(false)
        expect(r.data.success).toBe(true)
        const value = r.data.value as { typed: boolean; rows: number; triangles: number; parts: string; same: boolean; rise: number[]; tipAt: number[]; caught: string }
        expect(value.typed).toBe(true)
        expect(value.rows).toBe(8)
        expect(value.triangles).toBe(12)
        expect(value.parts).toBe("2 of 12")
        expect(value.same).toBe(true)
        expect(value.rise).toEqual([0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5])
        expect(value.tipAt).toEqual([0, 1.5, 0])
        expect(value.caught).toContain("no clip named wave")
    })

    test("a script joins one node's mesh onto another's joint, the piece given as the node", () => {
        const w = world()
        const r = w.run([
            "const stone = board.add(\"mesh\", { name: \"Stone\" })",
            "stone.mesh.primitive({ shape: \"cube\", settings: { size: 0.2 } })",
            "const body = board.add(\"mesh\", { name: \"Body\" })",
            "const m = body.mesh",
            "m.clear()",
            "m.skeleton({ joints: [{ name: \"root\", at: [0, 0, 0] }, { name: \"hand\", parent: \"root\", at: [0.5, 1, 0] }] })",
            "const ring = y => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]",
            "m.loft({ rings: [ring(0), ring(1)], caps: \"both\", weights: [[[\"root\", 1]], [[\"hand\", 1]]] })",
            "const held = m.join({ from: stone, joint: \"hand\" })",
            "const byId = m.join({ from: stone.id, joint: \"root\", at: [0, -0.5, 0] })",
            "let caught = \"\"",
            "try { m.join({ from: \"no-such-node\" }) } catch (e) { caught = e.message }",
            "const a = m.arrays()",
            "return { held: held.made.verts.length, byId: byId.made.faces.length, rows: a.ids.length, joints: Array.from(a.joints).filter((_, i) => i % 4 === 0), stone: stone.mesh.info().vertices, caught }",
        ].join("\n"), { name: "carry.js" })
        expect(r.data.success).toBe(true)
        const value = r.data.value as { held: number; byId: number; rows: number; joints: number[]; stone: number; caught: string }
        expect(value.held).toBe(8)
        expect(value.byId).toBe(6)
        expect(value.rows).toBe(24)
        expect(value.joints).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0])
        // The piece's own node is as it was.
        expect(value.stone).toBe(8)
        expect(value.caught.length > 0).toBe(true)
    })

    test("mesh.check() answers the mesh's health, with symmetry and hidden parts on asking", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Box\" })",
            "n.mesh.primitive({ shape: \"cube\" })",
            "const whole = n.mesh.check()",
            "const across = n.mesh.check({ symmetry: \"x\" })",
            "const all = n.mesh.check({ symmetry: \"x\", hidden: true })",
            "return { ok: whole.ok, faces: whole.faces, welded: whole.welded.open, sym: across.symmetry, unpaired: across.unpaired, hidden: all.hiddenFaces }",
        ].join("\n"), { name: "check.js" })
        expect(r.data.success).toBe(true)
        expect(r.data.value).toEqual({ ok: true, faces: 6, welded: 0, sym: "x", unpaired: 0, hidden: 0 })
    })

    test("a refused op stops the run, names the script's line, and the board is as it was", () => {
        const w = world()
        w.log.markSavePoint()
        const before = w.graph()
        const r = w.run([
            "const n = board.add(\"mesh\", { name: \"Half\" })",
            "n.mesh.primitive({ shape: \"cube\" })",
            "n.mesh.inset({ faces: [n.mesh.elements().faces[0].id], thickness: 0.1 })",
            "",
            "    n.mesh.inset({ faces: [99999], thickness: 0.1 })",
            "return 1",
        ].join("\n"), { name: "bad.js" })
        expect(r.isError).toBe(true)
        expect(r.data.success).toBe(false)
        expect(r.data.error?.where?.file).toBe("bad.js")
        expect(r.data.error?.where?.line).toBe(5)
        expect(r.data.error?.message.startsWith("inset: ")).toBe(true)
        expect(r.text.startsWith("bad.js:5:")).toBe(true)
        expect(r.text).toContain("The board is as it was before the run.")
        // The op that was refused, as the script gave it.
        expect(r.data.error?.refused?.tool).toBe("mesh")
        expect(r.data.error?.refused?.args.ops?.[0].op).toBe("inset")
        expect((r.data.error?.refused?.args.ops?.[0].faces as number[])[0]).toBe(99999)
        // Nothing of the run is left: not on the board, not in Undo, not in Redo.
        expect(w.graph()).toBe(before)
        expect(w.log.getState().canUndo).toBe(false)
        expect(w.log.getState().canRedo).toBe(false)
        expect(w.log.isAtSavePoint()).toBe(true)
        expect(r.data.undoSteps).toBe(0)
    })

    test("the script's own throw and a syntax error carry their lines; the first line's column is the script's", () => {
        const w = world()
        const thrown = w.run("const a = 1\nboard.add(\"mesh\")\nthrow new RangeError(\"too tall\")", { name: "t.js" })
        expect(thrown.isError).toBe(true)
        expect(thrown.data.error?.message).toBe("RangeError: too tall")
        expect(thrown.data.error?.where?.line).toBe(3)
        expect(thrown.data.error?.refused).toBeUndefined()
        expect(w.graph().nodes.length).toBe(1)

        const first = w.run("  nope()", { name: "t.js" })
        expect(first.data.error?.where?.line).toBe(1)
        expect(first.data.error?.where?.column).toBeLessThan(12)
        expect(first.data.error?.message).toContain("nope")

        const syntax = w.run("const a = 1\nconst b = )", { name: "t.js" })
        expect(syntax.isError).toBe(true)
        expect(syntax.data.error?.message.startsWith("SyntaxError")).toBe(true)
        expect(syntax.data.error?.where?.line).toBe(2)
    })

    test("a script may catch a refused op and go on: what it kept is the step", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\")",
            "n.mesh.primitive({ shape: \"cube\" })",
            "let said = \"\"",
            "try { n.mesh.bevel({ edges: [99999], width: 0.1 }) } catch (e) { said = e.message }",
            "return said",
        ].join("\n"))
        expect(r.isError).toBeFalsy()
        expect(String(r.data.value).startsWith("bevel: ")).toBe(true)
        expect(w.graph().nodes.length).toBe(2)
    })

    test("the script's context holds the language and its own names, nothing of the app's", () => {
        const w = world()
        const r = w.run([
            "const g = Function(\"return this\")()",
            "return {",
            "    names: [typeof g.magerie, typeof g.stats, typeof require, typeof process, typeof setTimeout, typeof fetch, typeof globalThis.host],",
            "    own: [typeof board.add, typeof board.connect, typeof picture, typeof exportImage, typeof save, typeof readFile, typeof writeFile, typeof listFolder, typeof pixels, Array.isArray(args), typeof console.log, typeof magerie.ops.blur, typeof stats],",
            "    globals: Object.getOwnPropertyNames(g).filter(k => /magerie|bridge|host|tool|board|stats|React/i.test(k)),",
            "}",
        ].join("\n"))
        expect(r.isError).toBeFalsy()
        const v = r.data.value as { names: string[]; own: Array<string | boolean>; globals: string[] }
        expect(v.names.every(t => t === "undefined")).toBe(true)
        expect(v.own.join()).toBe("function,function,function,function,function,function,function,function,function,true,function,function,function")
        expect(v.globals.length).toBe(0)
        // And nothing of the script's is left in the app's context.
        expect((globalThis as Record<string, unknown>).board).toBeUndefined()
    })

    test("past its time a script is stopped, catch or not, and the board is as it was", () => {
        const w = world()
        const r = w.run("board.add(\"mesh\")\ntry { for (;;) {} } catch (e) {}\nfor (;;) {}", { timeoutSec: 0.25 })
        expect(r.isError).toBe(true)
        expect(r.data.error?.message).toContain("ran past 0.25 s")
        expect(r.data.error?.message).toContain("larger timeoutSec to run_script")
        expect(w.graph().nodes.length).toBe(1)
        expect(w.log.getState().canUndo).toBe(false)
        // The app's own JS runs on.
        expect(w.run("return 2").data.value).toBe(2)
    })

    test("maxCalls holds even when the script catches the refusal", () => {
        const w = world()
        const r = w.run([
            "const n = board.add(\"mesh\")",
            "let reads = 0",
            "for (let i = 0; i < 50; i++) { try { n.mesh.info(); reads++ } catch (e) {} }",
            "return reads",
        ].join("\n"), { maxCalls: 6 })
        expect(r.isError).toBe(true)
        expect(r.data.error?.message).toContain("more than 6 calls")
        expect(r.data.error?.message).toContain("larger maxCalls to run_script")
        expect(w.graph().nodes.length).toBe(1)
    })

    test("args, console, set and get, connect by first ports and by name", () => {
        const w = world()
        const r = w.run([
            "const a = board.add(\"noise\", { name: \"Grain\", position: { x: 1200, y: 40 } })",
            "const b = board.add(\"blur\")",
            "const c = board.add(\"blur\")",
            "board.connect(a, b)",
            "board.connect([b, b.id + \"-out-image\"], [c, c.id + \"-in-image\"])",
            "b.set({ radius: 7 })",
            "console.log(\"radius\", b.get().radius, { n: args.length })",
            "console.warn(\"careful\")",
            "return { first: args[0], radius: b.get().radius }",
        ].join("\n"), { args: ["--tris", "1500"] })
        expect(r.isError).toBeFalsy()
        const v = r.data.value as { first: string; radius: number }
        expect(v.first).toBe("--tris")
        expect(v.radius).toBe(7)
        expect(r.data.console[0].text).toBe("radius 7 {\"n\":2}")
        expect(r.data.console[1].level).toBe("warn")
        expect(w.graph().connections.length).toBe(2)
        const grain = w.graph().nodes.find(n => n.label === "Grain")
        expect(grain?.x).toBe(1200)
        // Nodes with no position line up to the right of what is there, apart.
        const [b, c] = r.data.nodes.slice(1).map(n => w.graph().nodes.find(x => x.id === n.id)!)
        expect(c.x - b.x).toBe(360)
        expect(w.log.getState().undoLabel).toBe("Run crate.js")
        w.log.undo()
        expect(w.graph().nodes.length).toBe(1)
        expect(w.graph().connections.length).toBe(0)
    })

    test("board.node finds a node already on the board by id or name, and board.nodes lists them by type or name", () => {
        const w = world()
        // The board as the person left it: the world's noise-1, and two more from an earlier run.
        const before = w.run("board.add(\"blur\", { name: \"Rock\" })\nboard.add(\"noise\", { name: \"Grain\" })")
        expect(before.isError).toBeFalsy()
        const rock = w.graph().nodes.find(n => n.label === "Rock")!
        const r = w.run([
            "const byId = board.node(\"noise-1\")",
            "const rock = board.node(\"Rock\")",
            "rock.set({ radius: 9 })",
            "return {",
            "    byId: { id: byId.id, type: byId.type },",
            "    rock: { id: rock.id, type: rock.type, name: rock.name, radius: rock.get().radius },",
            "    all: board.nodes().map(n => n.id).sort(),",
            "    noises: board.nodes({ type: \"noise\" }).map(n => n.id).sort(),",
            "    grain: board.nodes({ name: \"Grain\" }).map(n => n.type),",
            "}",
        ].join("\n"))
        expect(r.isError).toBeFalsy()
        const v = r.data.value as Record<string, unknown>
        const grain = w.graph().nodes.find(n => n.label === "Grain")!
        expect(v.byId).toEqual({ id: "noise-1", type: "noise" })
        expect(v.rock).toEqual({ id: rock.id, type: "blur", name: "Rock", radius: 9 })
        expect(v.all).toEqual(["noise-1", rock.id, grain.id].sort())
        expect(v.noises).toEqual(["noise-1", grain.id].sort())
        expect(v.grain).toEqual(["noise"])
        // A found node is not one the run made, and its set is one step with the rest.
        expect(r.data.nodes.length).toBe(0)
        expect(w.log.getState().undoLabel).toBe("Run crate.js")
    })

    test("board.node refuses a name it cannot settle in words, and a found node's set checks its keys", () => {
        const w = world()
        expect(w.run("board.add(\"blur\", { name: \"Rock\" })\nboard.add(\"blur\", { name: \"Rock\" })").isError).toBeFalsy()
        const rocks = w.graph().nodes.filter(n => n.label === "Rock").map(n => n.id)
        const none = w.run("board.node(\"Pebble\")")
        expect(none.isError).toBe(true)
        expect(none.data.error?.message).toContain("No node is named or has the id \"Pebble\"")
        expect(none.data.error?.message).toContain("Rock")
        expect(none.data.error?.where?.line).toBe(1)
        const two = w.run("board.node(\"Rock\")")
        expect(two.isError).toBe(true)
        expect(two.data.error?.message).toContain("2 nodes are named \"Rock\"")
        for (const id of rocks) expect(two.data.error?.message).toContain(id)
        const key = w.run(`board.node("${rocks[0]}").set({ raduis: 3 })`)
        expect(key.isError).toBe(true)
        expect(key.data.error?.message).toContain("set: a blur node has no param \"raduis\"")
        // The liveness of the refusals: a right key on a found node lands.
        expect(w.run(`board.node("${rocks[0]}").set({ radius: 3 })`).isError).toBeFalsy()
        expect(w.graph().nodes.find(n => n.id === rocks[0])!.params?.radius).toBe(3)
    })

    // One filter's ports exported: its input and output proxies share the
    // port's name, as the node's own Image in and Image out do (port review
    // B2). A script tells them apart by direction.
    test("an input and an output proxy of one name: found by direction, and the refusal says so", () => {
        const invert = createGraphNode({ type: "invert", x: 0, y: 0, id: "inv", label: "Invert" })
        const exported = createInterfacesForOpenPorts({ nodes: [invert], connections: [] }, new Set(["inv"]))!
        const w = world(exported.graph)
        const proxyId = (feeds: boolean) => exported.createdIds.find(id => exported.graph.connections.some(c => (feeds ? c.fromNodeId : c.toNodeId) === id))!
        const [inId, outId] = [proxyId(true), proxyId(false)]
        expect(exported.graph.nodes.filter(n => exported.createdIds.includes(n.id)).map(n => n.label)).toEqual(["Image", "Image"])

        const both = w.run("board.node(\"Image\")")
        expect(both.isError).toBe(true)
        expect(both.data.error?.message).toBe("2 nodes are named \"Image\": one input, one output. Pass { direction: \"in\" } or an id.")

        const r = w.run([
            "const pick = (n) => ({ id: n.id, name: n.name, direction: n.direction })",
            "return {",
            "    in: pick(board.node(\"Image\", { direction: \"in\" })),",
            "    out: pick(board.node(\"Image\", { direction: \"out\" })),",
            "    named: board.nodes({ name: \"Image\" }).map(pick).sort((a, b) => a.direction.localeCompare(b.direction)),",
            "    outs: board.nodes({ name: \"Image\", direction: \"out\" }).map(n => n.id),",
            "    invert: \"direction\" in board.node(\"Invert\"),",
            "}",
        ].join("\n"))
        expect(r.isError).toBeFalsy()
        expect(r.data.value).toEqual({
            in: { id: inId, name: "Image", direction: "in" },
            out: { id: outId, name: "Image", direction: "out" },
            named: [{ id: inId, name: "Image", direction: "in" }, { id: outId, name: "Image", direction: "out" }],
            outs: [outId],
            invert: false,
        })

        const bad = w.run("board.node(\"Image\", { direction: \"up\" })")
        expect(bad.isError).toBe(true)
        expect(bad.data.error?.message).toContain("direction is \"in\" or \"out\"")
    })

    test("a wire that does not fit, a tool outside the list and a relative path with no folder are refused in words", () => {
        const w = world()
        const wire = w.run("const a = board.add(\"noise\")\nconst m = board.add(\"mesh\")\nboard.connect(m, a)")
        expect(wire.isError).toBe(true)
        expect(wire.data.error?.where?.line).toBe(3)
        expect(w.graph().nodes.length).toBe(1)

        // A port by its name, not its id (a cold agent wrote
        // [shader, "image"]): the refusal names the ids the node has.
        const byName = w.run("const a = board.add(\"noise\")\nconst b = board.add(\"blur\", { name: \"Soft\" })\nboard.connect(a, [b, \"image\"])")
        expect(byName.isError).toBe(true)
        expect(byName.data.error?.message).toMatch(/Connection failed: "Soft" \(\S+\) has no input "image"\. Its inputs: in-image, in-param-radius\./)
        expect(w.graph().nodes.length).toBe(1)

        const path = w.run("const m = board.add(\"mesh\")\nm.mesh.export({ filePath: \"crate.glb\" })")
        expect(path.isError).toBe(true)
        expect(path.data.error?.message).toContain("relative path")
        expect(path.data.error?.where?.line).toBe(2)
        expect(w.graph().nodes.length).toBe(1)
    })

    test("a param key the node does not have is refused with the node's own keys, on add and on set", () => {
        const w = world()
        const add = w.run("const g = board.add(\"noise\", { name: \"Grain\", noiseType: \"perlin\", scale: 4 })")
        expect(add.isError).toBe(true)
        expect(add.data.error?.message).toContain("board.add: a noise node has no param \"noiseType\". Its params: ")
        expect(add.data.error?.message).toContain(", type, ")
        expect(add.data.error?.where?.line).toBe(1)
        expect(w.graph().nodes.length).toBe(1)
        const set = w.run("const g = board.add(\"noise\", { type: \"perlin\" })\ng.set({ scale: 4 })\ng.set({ scael: 4 })")
        expect(set.isError).toBe(true)
        expect(set.data.error?.message).toContain("set: a noise node has no param \"scael\"")
        expect(set.data.error?.where?.line).toBe(3)
        // The right keys land: the liveness of the two refusals above.
        const ok = w.run("const g = board.add(\"noise\", { type: \"perlin\", scale: 4 })\nreturn g.get()")
        expect(ok.isError).toBeFalsy()
        expect(ok.data.value).toMatchObject({ type: "perlin", scale: 4 })
    })

    test("a script that changes nothing makes no undo step", () => {
        const w = world()
        const r = w.run("return 6 * 7")
        expect(r.data.value).toBe(42)
        expect(r.data.undoSteps).toBe(0)
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("a script imports a kit beside it and a part under its folder; the default export is the result", () => {
        const dir = folderWith({
            "kit.js": KIT,
            "parts/handle.js": "import { box, HAND } from \"../kit.js\"\nexport const handle = mesh => box(mesh, HAND.grip * 2)\n",
        })
        try {
            const w = world()
            const r = w.run([
                "import { namedMesh, box, HAND } from \"./kit.js\"",
                "import { handle } from \"./parts/handle.js\"",
                "const prop = namedMesh(\"Prop\")",
                "box(prop.mesh, 0.1)",
                "handle(prop.mesh)",
                "console.log(\"grip\", HAND.grip)",
                "export default { faces: prop.mesh.info().faces, args }",
            ].join("\n"), { name: "prop.js", dir, args: ["a"] })
            expect(r.isError).toBeFalsy()
            expect(r.data.value).toEqual({ faces: 12, args: ["a"] })
            expect(r.data.nodes.map(n => n.name)).toEqual(["Prop"])
            expect(r.data.meshes?.[0].faces).toBe(12)
            expect(r.data.console).toEqual([{ level: "log", text: "grip 0.015" }])
            expect(r.data.undoSteps).toBe(1)
            // And a module that exports nothing answers null, as a body that returns nothing does.
            const quiet = w.run("import { HAND } from \"./kit.js\"\nconsole.log(HAND.grip)", { name: "quiet.js", dir })
            expect(quiet.isError).toBeFalsy()
            expect(quiet.data.value).toBe(null)
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("an import outside the script's folder, by a bare name, of a hidden file or with no folder is refused in words", () => {
        const dir = folderWith({ "kit.js": KIT, "notes.txt": "export const a = 1\n", ".hidden/kit.js": KIT })
        const outside = folderWith({ "kit.js": KIT })
        try {
            const w = world()
            const refusal = (line: string, more: Record<string, unknown> = { dir }) => {
                const r = w.run(`${line}\nexport default 1`, { name: "prop.js", ...more })
                expect(r.isError).toBe(true)
                expect(r.data.success).toBe(false)
                expect(r.text).toContain("The board is as it was before the run.")
                expect(w.graph().nodes.length).toBe(1)
                return r.data.error?.message ?? ""
            }
            expect(refusal("import { box } from \"kit.js\"")).toContain("by a relative path such as \"./kit.js\"")
            expect(refusal(`import { box } from ${JSON.stringify(magerie.fs.join(outside, "kit.js"))}`)).toContain("by a relative path")
            expect(refusal("import { box } from \"https://example.com/kit.js\"")).toContain("by a relative path")
            expect(refusal("import { box } from \"../kit.js\"")).toContain("outside the script's folder")
            expect(refusal("import { box } from \"./a/../../kit.js\"")).toContain("outside the script's folder")
            expect(refusal("import { a } from \"./notes.txt\"")).toContain("allowed type")
            expect(refusal("import { box } from \"./.hidden/kit.js\"")).toContain("Hidden folders")
            expect(refusal("import { box } from \"./none.js\"")).toContain("there is no file at")
            expect(refusal("import { box } from \"./kit.js\"", {})).toContain("no folder to read it from")
            // A link inside the folder that leads out of it reads nothing.
            if (magerie.fs._symlinkForTests(magerie.fs.join(outside, "kit.js"), magerie.fs.join(dir, "link.js"))) {
                expect(refusal("import { box } from \"./link.js\"")).toContain("outside the script's folder")
            }
        } finally {
            magerie.fs.deleteRecursive(dir)
            magerie.fs.deleteRecursive(outside)
        }
    })

    test("readFile gives a script the text of a file in its own folder, and an imported file reads too", () => {
        const dir = folderWith({ "data/rings.json": JSON.stringify({ rings: [1, 2, 3], name: "h\u00e4nd" }), "notes.txt": "two\nlines", "kit.js": "export const load = () => JSON.parse(readFile(\"./data/rings.json\")).rings.length\n" })
        try {
            const w = world()
            const r = w.run("const d = JSON.parse(readFile(\"data/rings.json\"))\nreturn [d.rings.length, d.name, readFile(\"./notes.txt\"), readFile(\"data//rings.json\").length > 0]", { name: "prop.js", dir })
            expect(r.isError).toBeFalsy()
            expect(r.data.value).toEqual([3, "h\u00e4nd", "two\nlines", true])
            const m = w.run("import { load } from \"./kit.js\"\nexport default load()", { name: "prop.js", dir })
            expect(m.isError).toBeFalsy()
            expect(m.data.value).toBe(3)
            // A refusal is an Error the script may catch.
            const caught = w.run("try { readFile(\"../x.json\") } catch (e) { return String(e.message) }", { name: "prop.js", dir })
            expect(caught.data.value).toContain("climbs out of the script's folder")
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("readFile refuses everything outside the script's folder: an absolute path, a climb, a hidden file, a link out, no folder", () => {
        const dir = folderWith({ "data.json": "{}", ".secret/key.txt": "k", "sub/a.txt": "a" })
        const outside = folderWith({ "secret.json": "{\"token\":1}" })
        try {
            const w = world()
            const refusal = (path: string, more: Record<string, unknown> = { dir }) => {
                const r = w.run(`return readFile(${JSON.stringify(path)})`, { name: "prop.js", ...more })
                expect(r.isError).toBe(true)
                expect(r.data.success).toBe(false)
                return r.data.error?.message ?? ""
            }
            // Liveness: the same call with a path inside the folder reads.
            expect(w.run("return readFile(\"data.json\")", { name: "prop.js", dir }).data.value).toBe("{}")
            const secret = magerie.fs.join(outside, "secret.json")
            expect(refusal(secret)).toContain("is an absolute path")
            expect(refusal("C:\\Users\\x\\secret.json")).toContain("is an absolute path")
            expect(refusal("\\\\server\\share\\secret.json")).toContain("is an absolute path")
            expect(refusal("file:///etc/hosts")).toContain("is an absolute path")
            expect(refusal("~/secret.json")).toContain("is an absolute path")
            expect(refusal("../secret.json")).toContain("climbs out of the script's folder")
            expect(refusal("sub/../../secret.json")).toContain("climbs out of the script's folder")
            expect(refusal("sub\\..\\..\\secret.json")).toContain("climbs out of the script's folder")
            // A climb is refused even when it would land back inside.
            expect(refusal("sub/../data.json")).toContain("climbs out of the script's folder")
            expect(refusal(".secret/key.txt")).toContain("Hidden folders")
            expect(refusal("none.json")).toContain("there is no file at")
            expect(refusal("sub")).toContain("is not a file")
            expect(refusal("")).toContain("readFile takes a path inside the script's folder")
            expect(w.run("return readFile(7)", { name: "prop.js", dir }).data.error?.message ?? "").toContain("readFile takes a path inside the script's folder")
            expect(refusal("data.json", {})).toContain("no folder to read from")
            // A link inside the folder to a file outside it, and a linked folder that leads out.
            if (!magerie.fs._symlinkForTests(secret, magerie.fs.join(dir, "link.json"))) return skip(missing("symlinks"))
            expect(refusal("link.json")).toContain("outside the script's folder")
            expect(magerie.fs._symlinkForTests(outside, magerie.fs.join(dir, "away"))).toBe(true)
            expect(refusal("away/secret.json")).toContain("outside the script's folder")
            // A link that stays inside the folder reads.
            expect(magerie.fs._symlinkForTests(magerie.fs.join(dir, "data.json"), magerie.fs.join(dir, "same.json"))).toBe(true)
            expect(w.run("return readFile(\"same.json\")", { name: "prop.js", dir }).data.value).toBe("{}")
        } finally {
            magerie.fs.deleteRecursive(dir)
            magerie.fs.deleteRecursive(outside)
        }
    })

    test("readFile(path, { bytes: true }) gives a file's bytes exactly, every byte value and an empty file; the text form is unchanged", () => {
        const dir = folderWith({ "notes.txt": "two\nlines", "empty.bin": "" })
        try {
            // Every byte value, 0 and the ones no UTF-8 text holds among them.
            const every = new Uint8Array(512).map((_, i) => (i * 7 + 3) % 256)
            expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, "lut.bin"), every.buffer as ArrayBuffer).ok).toBe(true)
            const w = world()
            const r = w.run([
                "const b = readFile(\"lut.bin\", { bytes: true })",
                "return { typed: b instanceof Uint8Array, bytes: [...b], empty: readFile(\"empty.bin\", { bytes: true }).length,",
                "    text: readFile(\"notes.txt\"), asText: readFile(\"notes.txt\", { bytes: false }), utf8: [...readFile(\"notes.txt\", { bytes: true })] }",
            ].join("\n"), { name: "prop.js", dir })
            expect(r.data.error?.message ?? "").toBe("")
            const v = r.data.value as { typed: boolean; bytes: number[]; empty: number; text: string; asText: string; utf8: number[] }
            expect(v.typed).toBe(true)
            expect(v.bytes).toEqual([...every])
            expect(v.empty).toBe(0)
            expect(v.text).toBe("two\nlines")
            expect(v.asText).toBe("two\nlines")
            expect(v.utf8).toEqual([116, 119, 111, 10, 108, 105, 110, 101, 115])
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("readFile's bytes form keeps the text form's rules: its folder only, 16 MB at most, and options in words", () => {
        const dir = folderWith({ "data.json": "{}", ".secret/key.bin": "k" })
        try {
            const big = new Uint8Array(16 * 1024 * 1024 + 1)
            expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, "big.bin"), big.buffer as ArrayBuffer).ok).toBe(true)
            const w = world()
            const said = (call: string) => {
                const r = w.run(`try { readFile(${call}); return "read" } catch (e) { return e.message }`, { name: "prop.js", dir })
                expect(r.data.error?.message ?? "").toBe("")
                return String(r.data.value)
            }
            // Liveness: inside the folder it reads.
            expect(said("\"data.json\", { bytes: true }")).toBe("read")
            expect(said("\"../data.json\", { bytes: true }")).toContain("climbs out of the script's folder")
            expect(said("\".secret/key.bin\", { bytes: true }")).toContain("Hidden folders")
            expect(said("\"none.bin\", { bytes: true }")).toContain("there is no file at")
            expect(said("\"big.bin\", { bytes: true }")).toContain("readFile takes up to 16 MB")
            expect(said("\"data.json\", { bytes: \"yes\" }")).toContain("options is { bytes: true }")
            expect(said("\"data.json\", { as: \"bytes\" }")).toContain("options is { bytes: true }")
            expect(said("\"data.json\", null")).toContain("options is { bytes: true }")
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a throw or a syntax error in an imported file names that file and its line", () => {
        const dir = folderWith({ "kit.js": KIT, "broken.js": "export const a = 1\nexport const b = )\n" })
        try {
            const w = world()
            const thrown = w.run("import { fails, namedMesh } from \"./kit.js\"\nnamedMesh(\"Gone\")\nfails()\nexport default 1", { name: "prop.js", dir })
            expect(thrown.isError).toBe(true)
            expect(thrown.data.error?.message).toBe("RangeError: the kit says no")
            expect(thrown.data.error?.where?.file).toBe("kit.js")
            expect(thrown.data.error?.where?.line).toBe(12)
            expect(thrown.text.startsWith("kit.js:12:")).toBe(true)
            expect(w.graph().nodes.length).toBe(1)

            const syntax = w.run("import { a } from \"./broken.js\"\nexport default a", { name: "prop.js", dir })
            expect(syntax.isError).toBe(true)
            expect(syntax.data.error?.message.startsWith("SyntaxError")).toBe(true)
            expect(syntax.data.error?.where?.file).toBe("broken.js")
            expect(syntax.data.error?.where?.line).toBe(2)

            // In the script itself, a module's first line keeps its own column (no wrapper).
            const own = w.run("import { HAND } from \"./kit.js\"\n   nope(HAND)\nexport default 1", { name: "prop.js", dir })
            expect(own.data.error?.where?.file).toBe("prop.js")
            expect(own.data.error?.where?.line).toBe(2)
        } finally {
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("a script is a module when a line begins an import or export statement, else a function body", () => {
        expect(isModuleScript("import { a } from \"./kit.js\"\nexport default a")).toBe(true)
        expect(isModuleScript("  import * as kit from './kit.js'")).toBe(true)
        expect(isModuleScript("import \"./side.js\"")).toBe(true)
        expect(isModuleScript("const a = 1\nexport default a")).toBe(true)
        expect(isModuleScript("return 1")).toBe(false)
        expect(isModuleScript("const important = 1\nreturn important")).toBe(false)
        expect(isModuleScript("const exported = 1\n// import later\nreturn exported")).toBe(false)
        expect(isModuleScript("m.mesh.import({ filePath: \"a.glb\" })")).toBe(false)
    })

    test("every mesh op is a method, and scriptFrame reads both stack forms", () => {
        const w = world()
        const r = w.run("return Object.getOwnPropertyNames(Object.getPrototypeOf(board.add(\"mesh\").mesh)).sort()")
        const methods = r.data.value as string[]
        for (const op of SCRIPT_MESH_OPS) expect(methods).toContain(op)
        expect(methods).toContain("info")
        expect(methods).toContain("elements")

        const stack = "    at ask (<magerie run>:5:25)\n    at inset (<magerie run>:27:23)\n    at <anonymous> (a b.js:14:27)\n"
        expect(scriptFrame(stack, "a b.js")).toEqual({ file: "a b.js", line: 14, column: 27 })
        expect(scriptFrame("    at t.js:2:11\n", "t.js")).toEqual({ file: "t.js", line: 2, column: 11 })
        expect(scriptFrame(stack, "other.js")).toBe(null)
        expect(scriptFrame("    at fails (kit.js:3:11)\n    at <anonymous> (a b.js:1:40)\n", "a b.js", ["kit.js"], false)).toEqual({ file: "kit.js", line: 3, column: 11 })
        expect(scriptFrame("    at <anonymous> (a b.js:1:40)\n", "a b.js", [], false)).toEqual({ file: "a b.js", line: 1, column: 40 })
    })
})
