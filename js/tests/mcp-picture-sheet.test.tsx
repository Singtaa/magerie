// picture_sheet (docs/design/3d-character-gap.md section 21): several
// pictures of Mesh nodes in one PNG, a grid of square cells with a label
// under each, through the real server, the real mesh pass and the real
// encoder. A read: no texture is left behind.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import type { NativePipelineEngine } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { releaseAllMeshes, generatedMeshForNode } from "../src/mesh"
import { base64Decode } from "../src/document"

interface Reply {
    isError?: boolean
    text: string
    image?: string
    facts: Record<string, unknown>
}

/** A board with two Mesh nodes (cubes), a Noise node and a Weapon. */
function world(): (name: string, args: Record<string, unknown>) => Reply {
    const graph: Graph = {
        nodes: [
            createGraphNode({ type: "mesh", x: 0, y: 0, id: "slab", label: "Slab" }),
            createGraphNode({ type: "mesh", x: 0, y: 400, id: "cube", label: "Cube" }),
            createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" }),
            createGraphNode({ type: "bodyWeapon", x: 400, y: 400, id: "weapon-1", label: "Weapon" }),
        ],
        connections: [],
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
        pipeline: isGPUAvailable() ? createMCPPipelineRefs(engine, () => null, () => {}) : { getNodeOutput: () => null, execute: () => {} },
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

describe("mcp picture_sheet: what it refuses", () => {
    afterEach(() => releaseAllMeshes())

    test("cells that are no rows, a member a cell does not have, a colour that is none and a node with no picture are each named", () => {
        const call = world()
        for (const [args, words] of [
            [{ cells: [] }, "cells is the rows"],
            [{ cells: [{ nodeId: "slab" }] }, "cells[0] is a row"],
            [{ cells: [[{ nodeId: "slab", scale: 2 }]] }, "cells[0][0] has an unknown member \"scale\""],
            [{ cells: [[{ nodeId: "slab", zoom: 2 }]] }, "zoom is for a picture's cell; node \"slab\" is a mesh"],
            [{ cells: [[{ view: "front" }]] }, "cells[0][0] needs nodeId"],
            [{ cells: [[{ nodeId: "slab" }]], background: "grey" }, "background is a colour as \"#rrggbb\""],
            [{ cells: [[{ nodeId: "slab" }]], blind: "yes" }, "blind is true or false"],
            [{ cells: [[{ nodeId: "slab" }, { nodeId: "noise-1" }]] }, "Node \"noise-1\" has no output to picture."],
        ] as Array<[Record<string, unknown>, string]>) {
            const r = call("picture_sheet", args)
            expect(`${r.isError} ${r.text.includes(words) ? words : r.text}`).toBe(`true ${words}`)
        }
    })
})

describeIf(isGPUAvailable(), "mcp picture_sheet (GPU)", () => {
    afterEach(() => releaseAllMeshes())

    const SIZE = 64, GAP = 8, STRIP = 24

    test("a grid of cells, each the node from its view, a label under the ones that have one, an empty place left empty", () => {
        const call = world()
        // The slab is 3 m along X: wide from the front, a square from its end.
        expect(call("mesh", { nodeId: "slab", op: { op: "transform", matrix: [3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } }).isError === true).toBe(false)
        const before = getGPUTextureCount()
        const r = call("picture_sheet", {
            size: SIZE,
            cells: [
                [{ nodeId: "slab", view: "front", label: "Slab front" }, { nodeId: "slab", view: "right" }],
                [{ nodeId: "cube", view: "front", label: "Cube" }, null],
            ],
        })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        const width = 2 * SIZE + 3 * GAP, height = 2 * (SIZE + STRIP) + 3 * GAP
        expect(`${r.facts.width} ${r.facts.height}`).toBe(`${width} ${height}`)
        const cells = r.facts.cells as Array<Array<{ nodeId: string; x: number; y: number; size: number; camera: { yaw: number } } | null>>
        expect(cells.map(row => row.map(c => c && `${c.nodeId} ${c.x} ${c.y} ${c.size} ${c.camera.yaw}`))).toEqual([
            ["slab 8 8 64 0", "slab 80 8 64 90"],
            ["cube 8 104 64 0", null],
        ])

        const bytes = new Uint8Array(base64Decode(r.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        expect(`${loaded.width} ${loaded.height}`).toBe(`${width} ${height}`)
        const ground = (x: number, y: number) => {
            const p = px.at(x, y)
            return p.a === 255 && Math.abs(p.r - 0x26) <= 1 && Math.abs(p.g - 0x26) <= 1 && Math.abs(p.b - 0x26) <= 1
        }
        /** How many pixels of a box are far brighter than the ground: text. */
        const bright = (x0: number, y0: number, w: number, h: number) => {
            let n = 0
            for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (px.at(x, y).r > 150 && px.at(x, y).a === 255) n++
            return n
        }
        // The ground between the cells, opaque.
        expect(ground(2, 2)).toBe(true)
        expect(ground(8 + SIZE + 4, 40)).toBe(true)
        // Each cell holds its mesh in the middle.
        expect(ground(8 + 32, 8 + 32)).toBe(false)
        expect(ground(80 + 32, 8 + 32)).toBe(false)
        expect(ground(8 + 32, 104 + 32)).toBe(false)
        // From the front the slab reaches near the cell's sides; its end and the cube do not.
        expect(ground(8 + 6, 8 + 32)).toBe(false)
        expect(ground(80 + 6, 8 + 32)).toBe(true)
        expect(ground(8 + 6, 104 + 32)).toBe(true)
        // The empty place is ground, cell and strip.
        expect(bright(80, 104, SIZE, SIZE + STRIP)).toBe(0)
        expect(ground(80 + 32, 104 + 32)).toBe(true)
        // A label under the cells that have one, none under the one that has none.
        expect(bright(8, 8 + SIZE, SIZE, STRIP)).toBeGreaterThan(20)
        expect(bright(8, 104 + SIZE, SIZE, STRIP)).toBeGreaterThan(8)
        expect(bright(80, 8 + SIZE, SIZE, STRIP)).toBe(0)
        magerie.gpu!.releaseTexture(loaded.textureId)
        // A read.
        expect(getGPUTextureCount()).toBe(before)
    })

    test("a node that builds its mesh (a Weapon) is a cell: its own mesh drawn, no cube made under its id", () => {
        const call = world()
        const id = generatedMeshForNode("weapon-1")!
        expect(magerie.mesh!.apply(id, { op: "bodyPart", part: "weapon", settings: { kind: 4 } }) !== null).toBe(true)
        const meshes = magerie.mesh!.count()
        const r = call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "weapon-1", view: "front", wire: true }]] })
        expect(r.isError === true ? r.text : "ok").toBe("ok")
        expect(magerie.mesh!.count()).toBe(meshes)
        const bytes = new Uint8Array(base64Decode(r.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        const p = px.at(8 + SIZE / 2, 8 + SIZE / 2)
        expect(Math.abs(p.r - 0x26) > 4 || Math.abs(p.g - 0x26) > 4).toBe(true)
        magerie.gpu!.releaseTexture(loaded.textureId)
        // The picture tool too.
        const one = call("picture", { nodeId: "weapon-1", view: "front", size: 64 })
        expect(one.isError === true ? one.text : "ok").toBe("ok")
        expect(magerie.mesh!.count()).toBe(meshes)
    })

    test("a light ground takes black labels, no label means no strip, and a cell's own error names the cell", () => {
        const call = world()
        const before = getGPUTextureCount()
        const light = call("picture_sheet", { size: SIZE, background: "#f0f0f0", cells: [[{ nodeId: "cube", view: "front", label: "Cube" }]] })
        expect(light.isError === true ? light.text : "ok").toBe("ok")
        const bytes = new Uint8Array(base64Decode(light.image!)!)
        const loaded = magerie.gpu!.loadImageFromBytes(bytes.buffer as ArrayBuffer)!
        const px = readTexture(loaded.textureId)!
        let dark = 0
        for (let y = 8 + SIZE; y < 8 + SIZE + STRIP; y++) for (let x = 8; x < 8 + SIZE; x++) if (px.at(x, y).r < 90) dark++
        expect(dark).toBeGreaterThan(8)
        magerie.gpu!.releaseTexture(loaded.textureId)

        // A label of three lines makes the strip two lines taller, for every cell of the sheet.
        const lined = call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube", label: "eyes 0.31\nbrow 0.12\nmouth ok" }, { nodeId: "cube", label: "B" }]] })
        expect(`${lined.facts.width} ${lined.facts.height}`).toBe(`${2 * SIZE + 3 * 8} ${SIZE + STRIP + 2 * 16 + 2 * 8}`)
        const linedBytes = new Uint8Array(base64Decode(lined.image!)!)
        const linedLoaded = magerie.gpu!.loadImageFromBytes(linedBytes.buffer as ArrayBuffer)!
        const linedPx = readTexture(linedLoaded.textureId)!
        const inked = (y0: number, y1: number) => {
            let n = 0
            for (let y = y0; y < y1; y++) for (let x = 8; x < 8 + SIZE; x++) if (linedPx.at(x, y).r > 150) n++
            return n
        }
        // Ink in each of the three lines' bands under the first cell.
        const top = 8 + SIZE + 4
        expect([inked(top, top + 16) > 4, inked(top + 16, top + 32) > 4, inked(top + 32, top + 48) > 4]).toEqual([true, true, true])
        magerie.gpu!.releaseTexture(linedLoaded.textureId)

        const bare = call("picture_sheet", { size: SIZE, gap: 0, cells: [[{ nodeId: "cube" }, { nodeId: "slab" }]] })
        expect(`${bare.facts.width} ${bare.facts.height}`).toBe(`${2 * SIZE} ${SIZE}`)

        const wrong = call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube" }], [{ nodeId: "cube", view: "sideways" }]] })
        expect(wrong.isError).toBe(true)
        expect(wrong.text).toContain("Row 2, cell 1: Unknown view \"sideways\"")

        const big = call("picture_sheet", { size: 1024, cells: [[{ nodeId: "cube" }, { nodeId: "cube" }, { nodeId: "cube" }, { nodeId: "cube" }]] })
        expect(big.isError).toBe(true)
        expect(big.text).toContain("the most is 4096 a side")
        // Nothing left behind by a sheet that failed part way.
        expect(getGPUTextureCount()).toBe(before)
    })

    test("labels: a line its own colour, a long line runs on past its cell, one alignment for every label (#1245)", () => {
        const call = world()
        const before = getGPUTextureCount()
        /** The sheet's pixels, read and released. */
        const pixels = (r: Reply) => {
            expect(r.isError === true ? r.text : "ok").toBe("ok")
            const loaded = magerie.gpu!.loadImageFromBytes(new Uint8Array(base64Decode(r.image!)!).buffer as ArrayBuffer)!
            const px = readTexture(loaded.textureId)!
            magerie.gpu!.releaseTexture(loaded.textureId)
            return px
        }
        type Px = ReturnType<typeof pixels>
        const count = (px: Px, x0: number, y0: number, w: number, h: number, hit: (p: { r: number; g: number; b: number }) => boolean) => {
            let n = 0
            for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (hit(px.at(x, y))) n++
            return n
        }
        const white = (p: { r: number; g: number; b: number }) => p.r > 150 && p.g > 150 && p.b > 150
        const red = (p: { r: number; g: number; b: number }) => p.r > 150 && p.g < 90 && p.b < 90
        /** The first column with ink in a band, from the cell's left. */
        const firstInk = (px: Px, x0: number, y0: number, h: number) => {
            for (let x = x0; x < x0 + SIZE; x++) if (count(px, x, y0, 1, h, white) > 0) return x - x0
            return -1
        }
        const band = 8 + SIZE + 4

        // A line its own colour: a failing check in red over a white one.
        const coloured = pixels(call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube", label: [{ text: "FAIL", colour: "#ff3030" }, "ok"] }]] }))
        expect(count(coloured, 8, band, SIZE, 16, red)).toBeGreaterThan(8)
        expect(count(coloured, 8, band, SIZE, 16, white)).toBe(0)
        expect(count(coloured, 8, band + 16, SIZE, 16, white)).toBeGreaterThan(4)
        expect(count(coloured, 8, band + 16, SIZE, 16, red)).toBe(0)

        // A line longer than its 64 px cell runs on under the next cell when
        // that one has no label of its own (it was cut at its cell's edge)...
        const long = "mouth 0.31 brow 0.12 eyes ok"
        const ran = pixels(call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube", label: long }, { nodeId: "cube" }]] }))
        expect(count(ran, 8 + SIZE + 8, band, SIZE, 16, white)).toBeGreaterThan(8)
        // ...and stops at the gap before the next label.
        const stopped = pixels(call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube", label: long }, { nodeId: "cube", label: [{ text: "", colour: "#000000" }, "B"] }]] }))
        expect(count(stopped, 8 + SIZE, band, 8, 16, white)).toBe(0)
        expect(count(stopped, 8 + SIZE + 8, band, SIZE, 16, white)).toBe(0)

        // One line and several start at the same place: their cell's left by
        // default (one line was centred beside several starting left).
        const mixed = { size: SIZE, cells: [[{ nodeId: "cube", label: "one" }, { nodeId: "cube", label: "one\ntwo" }]] }
        const left = pixels(call("picture_sheet", mixed))
        const [a, b] = [firstInk(left, 8, band, 16), firstInk(left, 8 + SIZE + 8, band, 16)]
        expect(a >= 0 && a <= 2 ? "left" : `${a}`).toBe("left")
        expect(Math.abs(a - b)).toBeLessThan(2)
        // labelAlign "centre" centres every line under its cell alike.
        const centred = pixels(call("picture_sheet", { ...mixed, labelAlign: "centre" }))
        const [c, d] = [firstInk(centred, 8, band, 16), firstInk(centred, 8 + SIZE + 8, band, 16)]
        expect(c).toBeGreaterThan(12)
        expect(Math.abs(c - d)).toBeLessThan(2)

        // What a label cannot be is named.
        const bad = (label: unknown, extra: Record<string, unknown> = {}) => call("picture_sheet", { size: SIZE, cells: [[{ nodeId: "cube", label }]], ...extra }).text
        expect(bad(5)).toContain("cells[0][0].label is text, or a list of lines")
        expect(bad([{ text: "x", colour: "red" }])).toContain("line colour is \"#rrggbb\"")
        expect(bad([{ text: "x", weight: 2 }])).toContain("unknown member \"weight\"")
        expect(bad("x", { labelAlign: "middle" })).toContain("labelAlign is \"left\" or \"centre\"")
        expect(getGPUTextureCount()).toBe(before)
    })
})
