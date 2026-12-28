// The extensions guide (magerie://docs/extensions) runs as written: each
// worked example in it, put in a folder as the guide says, loads with its
// key and args, and its command does what the guide says on a board with
// the person's folder allowed. Story A exports rock_01..04.png from the
// Rock node, and a second run updates the same nodes; Story B packs the
// selected Flipbook into hero_run.png with a .json of each frame's rect.

import { describe, test, expect, afterEach, scratchFolder } from "./framework"
import { createMCPContext, getAllResourceHandlers, getAllTools } from "../src/mcp"
import type { MCPAppRefs, MCPContext } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { ExtensionHost, MEMORY_LIMIT_BYTES, SETUP_SCRIPT_NAMES } from "../src/extensions"
import type { ExtensionBoard, ExtensionRunEnv } from "../src/extensions"

const fs = magerie.fs
const PLACEHOLDER = "/Users/me/Game/Art"
const made: string[] = []

function guide(): string {
    const uri = "magerie://docs/extensions"
    const handler = getAllResourceHandlers().find(h => h.matches(uri))
    if (!handler) throw new Error("no extensions guide")
    return (handler.read(uri, {} as MCPContext) as Array<{ text?: string }>)[0].text ?? ""
}

/** Each "## Story X" section's folder and its js block. */
function examples(): Map<string, { folder: string; source: string }> {
    const out = new Map<string, { folder: string; source: string }>()
    for (const m of guide().matchAll(/^## Story ([A-Z]):[^\n]*\n\nFolder `([a-z0-9-]+)`[\s\S]*?```js\n([\s\S]*?)```/gm)) out.set(m[1], { folder: m[2], source: m[3] })
    return out
}

function fresh(prefix: string): string {
    // Not under tempDir: on Windows that is under AppData, which no write takes.
    const dir = scratchFolder(`${prefix}-${made.length}`)
    fs.mkdir(dir, true)
    made.push(dir)
    return fs.resolve(dir)
}

/** What an export writes: a Frame Grid its columns of cells across, each
 *  frame taller than wide (its height follows the frames' aspect, here 3:2);
 *  any other node 64 square. */
function pictureSize(graph: Graph, nodeId: string): { width: number; height: number } {
    const node = graph.nodes.find(x => x.id === nodeId)
    if (node?.type !== "frameGrid") return { width: 64, height: 64 }
    const columns = Number(node.params?.columns ?? 1), cell = Number(node.params?.cellSize ?? 64)
    const book = graph.nodes.find(x => x.type === "flipbook")
    const frames = (book?.params?.frames as unknown[] | undefined)?.length ?? 1
    return { width: columns * cell, height: Math.ceil(frames / columns) * cell * 1.5 }
}

interface World { graph: () => Graph; log: ActionLog; board: ExtensionBoard; env: (more?: Partial<ExtensionRunEnv>) => ExtensionRunEnv }

/** A board holding the person's Rock and a Flipbook of six frames; every
 *  node has a picture, and an export writes a file. */
function world(): World {
    const rock = createGraphNode({ type: "noise", x: 0, y: 0, id: "rock-1" })
    rock.label = "Rock"
    const book = createGraphNode({ type: "flipbook", x: 0, y: 300, id: "book-1" })
    book.label = "Hero run"
    book.params = { ...book.params, frames: Array.from({ length: 6 }, (_, i) => ({ id: `f${i}` })) }
    let graph: Graph = { nodes: [rock, book], connections: [] }
    const log = new ActionLog()
    let n = 0
    const set = (g: Graph) => { graph = g; syncGraphToNativeShadow(g) }
    const refs: MCPAppRefs = {
        getGraph: () => graph, getDocumentName: () => "Board", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: (action) => {
            const before = graph
            const after = applyGraphAction(graph, action)
            // As the board: an action that changes nothing is no step
            // (useGraphActions: a param set to the value it holds).
            if (after === before || JSON.stringify(after) === JSON.stringify(before)) return
            set(after)
            log.append({ id: `guide-${n++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: {
            getNodeOutput: (nodeId: string) => ({ type: "image", handle: { textureId: "tex-1", ...pictureSize(graph, nodeId), isGPU: true } }),
            execute: () => {},
            exportTexture: (_texture, filePath) => fs.writeFile(filePath, "png").ok,
        },
        undo: () => { log.undo() }, redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo, getCanRedo: () => log.getState().canRedo,
    }
    syncGraphToNativeShadow(graph)
    const ctx = createMCPContext(refs)
    const windowId = ctx.getActiveWindowId() ?? "w1"
    return {
        graph: () => graph, log,
        board: { ctx, tools: getAllTools(), resources: getAllResourceHandlers() },
        env: (more = {}) => ({ windowId, selection: [], busy: null, ...more }),
    }
}

/** The example in its folder, as the guide says, writing in `art`, allowed there. */
function install(story: string, art: string): ExtensionHost {
    const ex = examples().get(story)!
    const root = fresh("guide-extensions")
    const dir = fs.join(root, ex.folder)
    fs.mkdir(dir, true)
    fs.writeFile(fs.join(dir, "extension.json"), JSON.stringify({ name: `Story ${story}`, version: "1.0.0", api: 1 }))
    expect(ex.source.split(PLACEHOLDER).length).toBe(2)
    // Into a JS string literal, as a person's agent must write it: a Windows
    // path's backslashes doubled.
    fs.writeFile(fs.join(dir, "extension.js"), ex.source.replace(PLACEHOLDER, () => JSON.stringify(art).slice(1, -1)))
    const host = new ExtensionHost({ root, grants: () => [{ extension: ex.folder, name: `Story ${story}`, folder: art }] })
    host.scan()
    return host
}

describe("the extensions guide's examples run as written", () => {
    afterEach(() => { for (const d of made.splice(0)) fs.deleteRecursive(d) })

    test("the guide has Stories A and B, each with its folder and code, and says the limits the host keeps", () => {
        expect([...examples().keys()]).toEqual(["A", "B"])
        expect(examples().get("A")!.folder).toBe("rock-set")
        expect(examples().get("B")!.folder).toBe("sprite-sheet")
        expect(guide()).toContain(`${MEMORY_LIMIT_BYTES / (1024 * 1024)} MB of memory`)
        expect(guide()).not.toContain("—")
    })

    // Each line answers a question a cold agent stopped on in the end-to-end
    // run: where the folder is, one grant per extension, a
    // run with no args, which writes make folders, what "seamless" means and what
    // a smaller HUES leaves, how the person changes an arg for the key, and
    // where node params are listed.
    test("the guide answers what the cold agents had to guess", () => {
        const text = guide()
        expect(text).toContain("its last line is the extensions folder's full path (~/.magerie/extensions;\n   a development build: ~/.magerie-dev/extensions)")
        expect(text).toContain("The person allows a folder once for each extension, not for each command:\ncommands that should share a folder belong in one extension.")
        expect(text).toContain("A command with no args runs with plain `magerie extension run rock-set.rockSet`.")
        expect(text).toContain("`exportImage` makes no folder: the folder must already exist, or the run\nfails and says so. `writeFile` makes the folders it needs.")
        expect(text).toContain("`exportImage` answers `{ filePath, format, width, height }`")
        expect(text).toContain("\"Seamless\" here is a Tile of 2 by 2, mirrored: each edge meets its mirror")
        expect(text).toContain("Making `HUES` shorter later leaves the versions it made before on the board\nand their files in the folder: a command cannot remove nodes")
        expect(text).toContain("A key and an Action Bar slot run a command with its args' defaults")
        expect(text).toContain("`magerie read magerie://nodes/catalog`")
        // A cold agent read "Nothing else" in a list that lacked pixels and
        // listFolder: the list is every name setup gets.
        const listed = /`setup` gets the build-script names[^]*?Nothing else/.exec(text)?.[0] ?? ""
        const names = [...listed.matchAll(/`(\w+)`/g)].map(m => m[1]).filter(n => n !== "setup" && n !== "commands")
        expect(names.slice().sort()).toEqual([...SETUP_SCRIPT_NAMES].sort())
        // Seen on Windows: a pasted C:\ path lost its backslashes.
        expect(text).toContain("On Windows, double each backslash in a folder written into the code\n(`\"C:\\\\Users\\\\me\\\\Game\\\\Art\"`): in a JavaScript string one backslash starts\nan escape, so `\"C:\\Users\"` reads as `\"C:Users\"`.")
    })

    test("Story A: rock_01..04.png from the Rock node in one undo step, and a second run updates the same nodes", () => {
        const art = fresh("guide-art")
        const host = install("A", art)
        const ext = host.get("rock-set")!
        expect(ext.status).toBe("loaded")
        expect(ext.commands.map(c => [c.id, c.label, c.key])).toEqual([["rock-set.rockSet", "Export rock set", "F6"]])
        const w = world()
        const first = host.run("rock-set.rockSet", {}, w.env(), w.board)
        expect(first.error).toBeUndefined()
        expect(first.undoSteps).toBe(1)
        const names = ["rock_01", "rock_02", "rock_03", "rock_04"]
        expect(first.files).toEqual(names.map(x => fs.join(art, `${x}.png`)))
        for (const x of names) expect(fs.exists(fs.join(art, `${x}.png`))).toBe(true)
        const g = w.graph()
        const tile = g.nodes.find(x => x.label === "Rock seamless")!
        expect(tile.type).toBe("tile")
        expect(g.connections.some(c => c.fromNodeId === "rock-1" && c.toNodeId === tile.id)).toBe(true)
        const versions = names.map(x => g.nodes.find(node => node.label === x)!)
        expect(versions.map(v => v.params?.hue)).toEqual([0, 30, 160, -90])
        for (const v of versions) expect(g.connections.some(c => c.fromNodeId === tile.id && c.toNodeId === v.id)).toBe(true)
        const count = g.nodes.length
        const steps = w.log.getState().undoCount
        const again = host.run("rock-set.rockSet", {}, w.env(), w.board)
        expect(again.error).toBeUndefined()
        expect(w.graph().nodes.length).toBe(count)
        expect(again.files).toEqual(first.files)
        // The same hues set again: nothing changed, so no step, and it says so.
        expect(w.log.getState().undoCount).toBe(steps)
        expect(again.undoSteps).toBe(0)
    })

    test("Story B: the selected Flipbook packed 4 across into hero_run.png, with each frame's rect in hero_run.json", () => {
        const art = fresh("guide-art")
        const host = install("B", art)
        const ext = host.get("sprite-sheet")!
        expect(ext.status).toBe("loaded")
        expect(ext.commands.map(c => [c.id, c.key, Object.keys(c.args)])).toEqual([["sprite-sheet.packSheet", "F5", ["columns", "cell", "name"]]])
        const w = world()
        const r = host.run("sprite-sheet.packSheet", {}, w.env({ selection: [{ id: "book-1", type: "flipbook", name: "Hero run" }] }), w.board)
        expect(r.error).toBeUndefined()
        expect(r.undoSteps).toBe(1)
        expect(r.value).toEqual({ frames: 6 })
        expect(r.files).toEqual([fs.join(art, "hero_run.png"), fs.join(art, "hero_run.json")])
        const sheet = w.graph().nodes.find(x => x.type === "frameGrid")!
        // Named for what it is, so a find by the output's name meets only its own sheet.
        expect([sheet.label, sheet.params?.columns, sheet.params?.cellSize]).toEqual(["hero_run sheet", 4, 192])
        expect(w.graph().connections.filter(c => c.toNodeId === sheet.id).map(c => [c.fromNodeId, c.fromPortId, c.toPortId])).toEqual([["book-1", "book-1-out-frames", `${sheet.id}-in-frames`]])
        const json = fs.readFile(fs.join(art, "hero_run.json"))
        const rects = JSON.parse(json.ok ? json.value : "{}") as { image: string; width: number; height: number; frames: Array<{ x: number; y: number; w: number; h: number }> }
        // The rects come from the size the export wrote: a frame's height follows its aspect.
        expect([rects.image, rects.width, rects.height]).toEqual(["hero_run.png", 768, 576])
        expect(rects.frames.length).toBe(6)
        expect(rects.frames[1]).toEqual({ x: 192, y: 0, w: 192, h: 288 })
        expect(rects.frames[4]).toEqual({ x: 0, y: 288, w: 192, h: 288 })
        // Again with other columns: the same Frame Grid, set anew.
        const count = w.graph().nodes.length
        const again = host.run("sprite-sheet.packSheet", { columns: 2 }, w.env(), w.board)
        expect(again.error).toBeUndefined()
        expect(w.graph().nodes.length).toBe(count)
        expect(w.graph().nodes.find(x => x.id === sheet.id)?.params?.columns).toBe(2)
        // With nothing selected it finds the board's Flipbook, under another name a sheet of its own.
        const named = host.run("sprite-sheet.packSheet", { columns: 2, name: "two" }, w.env(), w.board)
        expect(named.error).toBeUndefined()
        expect(named.files).toEqual([fs.join(art, "two.png"), fs.join(art, "two.json")])
        expect(w.graph().nodes.filter(x => x.type === "frameGrid").length).toBe(2)
    })
})
