// listFolder(folder) (design v2 § 1): one level of a folder, in name order,
// hidden entries skipped, each entry's path the form readFile takes back
// from the same caller. It goes through access(folder, "list") as whoever
// runs: a build script lists only its own folder or under it, and an
// extension its own folder or one the person allowed for opening; a list
// outside stops the run and asks for that folder, as a read does.

import { describe, test, expect, scratchFolder } from "./framework"
import { folderLink } from "./test-helpers"
import { createMCPContext, createMCPServer, getAllResourceHandlers, getAllTools } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, MCPContext } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { ExtensionHost } from "../src/extensions"
import type { ExtensionBoard, ExtensionRunEnv } from "../src/extensions"
import type { ExtensionFolderGrant } from "../src/settings"

interface World {
    graph: () => Graph
    board: ExtensionBoard
    env: () => ExtensionRunEnv
    call: (name: string, args: Record<string, unknown>) => { isError: boolean; data: Record<string, unknown> }
}

function world(): World {
    let graph: Graph = { nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "noise-1" })], connections: [] }
    const log = new ActionLog()
    let nextId = 1
    const set = (g: Graph) => { graph = g; syncGraphToNativeShadow(g) }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => {
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({ id: `g-list-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
    }
    syncGraphToNativeShadow(graph)
    const ctx: MCPContext = createMCPContext(refs)
    const server = createMCPServer(ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const windowId = ctx.getActiveWindowId() ?? "w1"
    return {
        graph: () => graph,
        board: { ctx, tools: getAllTools(), resources: getAllResourceHandlers() },
        env: () => ({ windowId, selection: [], busy: null }),
        call: (name, args) => {
            const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
                .result as { isError?: boolean; structuredContent?: Record<string, unknown> }
            return { isError: r.isError === true, data: r.structuredContent ?? {} }
        },
    }
}

const fs = () => magerie.fs

interface Entry { name: string; path: string; folder: boolean }

/** A script's folder holding two files, a folder with a file in it, and a
 *  hidden file and folder; and a folder beside it. Real paths. */
function folders(label: string): { own: string; outside: string } {
    const root = scratchFolder(`list-folder-${label}`)
    const own = fs().join(root, "own")
    const outside = fs().join(root, "outside")
    for (const f of [own, fs().join(own, "frames"), fs().join(own, ".git"), outside]) fs().mkdir(f, true)
    fs().writeFile(fs().join(own, "walk_02.png"), "b")
    fs().writeFile(fs().join(own, "Walk_01.png"), "a")
    fs().writeFile(fs().join(own, "notes.txt"), "the notes")
    fs().writeFile(fs().join(own, ".env"), "SECRET=1")
    fs().writeFile(fs().join(own, "frames", "f1.json"), "{\"frame\":1}")
    fs().writeFile(fs().join(outside, "palette.gpl"), "GIMP Palette")
    return { own: fs().resolve(own), outside: fs().resolve(outside) }
}

function run(w: World, source: string, dir: string): { isError: boolean; message: string; value: unknown } {
    const r = w.call("run_script", { source, name: "build.js", dir })
    return { isError: r.isError, message: (r.data.error as { message?: string } | undefined)?.message ?? "", value: r.data.value }
}

describe("listFolder in a build script (magerie run): its own folder or under it", () => {
    test("one level of its own folder, in name order, hidden entries skipped, each path one readFile takes back", () => {
        const w = world()
        const { own } = folders("run-own")
        const r = run(w, "const all = listFolder()\nreturn { all, notes: readFile(all.find(e => e.name === \"notes.txt\").path) }", own)
        expect(r.message).toBe("")
        const { all, notes } = r.value as { all: Entry[]; notes: string }
        expect(all.map(e => e.name)).toEqual(["frames", "notes.txt", "Walk_01.png", "walk_02.png"])
        expect(all.find(e => e.name === "frames")?.folder).toBe(true)
        expect(all.find(e => e.name === "notes.txt")).toEqual({ name: "notes.txt", path: "notes.txt", folder: false })
        expect(notes).toBe("the notes")
    })

    test("a folder under it by a relative path; its entries' paths are from the script's folder", () => {
        const w = world()
        const { own } = folders("run-sub")
        const r = run(w, "const f = listFolder(\"frames\")\nreturn { f, first: JSON.parse(readFile(f[0].path)) }", own)
        expect(r.message).toBe("")
        expect(r.value).toEqual({ f: [{ name: "f1.json", path: "frames/f1.json", folder: false }], first: { frame: 1 } })
    })

    test("a full path, a climb out, a hidden folder, a file and a missing folder are refused, and the board goes back", () => {
        const w = world()
        const { own, outside } = folders("run-refused")
        const before = w.graph().nodes.length
        const cases: Array<[string, string]> = [
            [JSON.stringify(outside), "is an absolute path"],
            ["\"../outside\"", "climbs out"],
            ["\".git\"", "Hidden folders and files are not accessible"],
            ["\"notes.txt\"", "is not a folder"],
            ["\"nowhere\"", "there is no folder at"],
        ]
        for (const [arg, says] of cases) {
            const r = run(w, `board.add("blur")\nlistFolder(${arg})`, own)
            expect(r.isError).toBe(true)
            expect(r.message).toContain(says)
            expect(w.graph().nodes.length).toBe(before)
        }
    })
})

describe("listFolder in an extension: its own folder, or one the person allowed for opening", () => {
    const LISTER = `export default function setup({ board, listFolder, readFile, commands }) {
    const path = { path: { type: "text" } }
    commands.add({ id: "list", label: "List", args: path, run({ args }) { return listFolder(args.path || undefined) } })
    commands.add({ id: "first", label: "First", args: path, run({ args }) { return readFile(listFolder(args.path)[0].path) } })
    commands.add({ id: "caught", label: "Caught", args: path, run({ args }) { board.add("noise"); try { listFolder(args.path) } catch (e) {} board.add("blur") } })
}
`

    /** An extension folder under a hidden one, as every real one is (~/.magerie/extensions). */
    function hostWith(label: string, grants: (outside: string) => ExtensionFolderGrant[]): { host: ExtensionHost; dir: string; outside: string; own: string } {
        const { own, outside } = folders(label)
        const root = fs().join(own, ".magerie-like", "extensions")
        const dir = fs().join(root, "kit")
        fs().mkdir(dir, true)
        fs().writeFile(fs().join(dir, "extension.json"), JSON.stringify({ name: "Kit", version: "1.0.0", api: 1 }))
        fs().writeFile(fs().join(dir, "extension.js"), LISTER)
        fs().writeFile(fs().join(dir, "readme.md"), "kit")
        const held = grants(outside)
        const host = new ExtensionHost({ root, grants: () => held })
        host.scan()
        return { host, dir: fs().resolve(dir), outside, own }
    }

    test("a folder the person allowed for opening, by its full path: full paths that readFile takes back", () => {
        const w = world()
        const { host, outside } = hostWith("ext-allowed", o => [{ extension: "kit", name: "Kit", folder: o, opens: true }])
        const listed = host.run("kit.list", { path: outside }, w.env(), w.board)
        expect(listed.error?.message).toBeUndefined()
        expect(listed.value).toEqual([{ name: "palette.gpl", path: fs().join(outside, "palette.gpl"), folder: false }])
        const first = host.run("kit.first", { path: outside }, w.env(), w.board)
        expect(first.error?.message).toBeUndefined()
        expect(first.value).toBe("GIMP Palette")
    })

    test("its own folder with no path, without the hidden ones", () => {
        const w = world()
        const { host, dir } = hostWith("ext-own", () => [])
        const listed = host.run("kit.list", { path: "" }, w.env(), w.board)
        expect(listed.error?.message).toBeUndefined()
        expect((listed.value as Entry[]).map(e => e.name)).toEqual(["extension.js", "extension.json", "readme.md"])
        expect((listed.value as Entry[])[2].path).toBe(fs().join(dir, "readme.md"))
    })

    test("a folder outside every yes stops the run and asks for that folder, even caught; a yes that only saves asks too", () => {
        const w = world()
        const saveOnly: ExtensionFolderGrant[] = []
        const { host, outside } = hostWith("ext-ask", () => saveOnly)
        const before = w.graph().nodes.length
        const caught = host.run("kit.caught", { path: outside }, w.env(), w.board)
        expect(caught.success).toBe(false)
        expect(caught.needsFolder).toBe(outside)
        expect(caught.error?.message ?? "").toContain(`Kit opens files only in its own folder or one the person allowed, and ${outside} is not one.`)
        expect(w.graph().nodes.length).toBe(before)
        saveOnly.push({ extension: "kit", name: "Kit", folder: outside })
        const again = host.run("kit.list", { path: outside }, w.env(), w.board)
        expect(again.needsFolder).toBe(outside)
    })

    test("a folder that is not there is judged by where it would be: no answer tells whether a folder past its reach exists", () => {
        const w = world()
        const { host, dir, own, outside } = hostWith("ext-missing", () => [])
        const other = fs().join(own, ".magerie-like", "extensions", "other")
        fs().mkdir(fs().join(other, "sub"), true)
        // A folder of its own that is a link into another extension's.
        expect(folderLink(other, fs().join(dir, "peek"))).toBe(true)
        const said = (path: string) => {
            const r = host.run("kit.list", { path }, w.env(), w.board)
            return { taken: r.success, asks: r.needsFolder ?? null, why: r.error?.message ?? "" }
        }
        const hidden = "Hidden folders and files are not accessible"
        // There and not there read alike, each pair.
        for (const [there, gone] of [[fs().join(other, "sub"), fs().join(other, "gone")], ["peek/sub", "peek/gone"]]) {
            const a = said(there), b = said(gone)
            expect([there, a.taken, a.why.includes(hidden)]).toEqual([there, false, true])
            expect([gone, b.taken, b.why.includes(hidden)]).toEqual([gone, false, true])
        }
        const a = said(outside), b = said(fs().join(outside, "gone"))
        expect([a.asks, b.asks]).toEqual([outside, fs().join(outside, "gone")])
        expect(b.why).not.toContain("there is no folder")
        // Liveness: in its own folder a folder not there says so.
        expect(said("gone").why).toContain("there is no folder at")
    })
})
