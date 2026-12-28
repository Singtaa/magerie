// One access rule for every path (design v2). Whoever asks, an agent's own
// tool, a build script or an extension, a path goes through access(): the
// forbidden places first (hidden, system, app data), then the places that
// caller may reach. Pinned here for each kind of path a script has: a .glb
// import, an Image node's file, readFile, and a write from an extension's
// setup. Before this, the import and the Image node's file skipped the second
// check, and a setup's writeFile skipped the person's grants.

import { describe, test, expect, afterEach, scratchFolder, skip, missing, platform } from "./framework"
import { isWindowsPlatform } from "../src/utils"
import { createMCPContext, createMCPServer, getAllResourceHandlers, getAllTools } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, MCPContext } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { releaseAllMeshes } from "../src/mesh"
import { ExtensionHost } from "../src/extensions"
import type { ExtensionBoard, ExtensionRunEnv } from "../src/extensions"
import type { ExtensionFolderGrant } from "../src/settings"
import { PNG_SIGNATURE, pngChunk, u32be, zlibStored } from "./test-helpers"

interface World {
    graph: () => Graph
    ctx: MCPContext
    board: ExtensionBoard
    env: () => ExtensionRunEnv
    call: (name: string, args: Record<string, unknown>) => { isError: boolean; text: string; data: Record<string, unknown> }
}

/** A board with the real server's tools and the mesh engine, as run_script's tests have it. */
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
            log.append({ id: `g-test-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
    }
    syncGraphToNativeShadow(graph)
    const ctx = createMCPContext(refs)
    const server = createMCPServer(ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const windowId = ctx.getActiveWindowId() ?? "w1"
    return {
        graph: () => graph,
        ctx,
        board: { ctx, tools: getAllTools(), resources: getAllResourceHandlers() },
        env: () => ({ windowId, selection: [], busy: null }),
        call: (name, args) => {
            const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
                .result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> }
            return { isError: r.isError === true, text: r.content[0]?.text ?? "", data: r.structuredContent ?? {} }
        },
    }
}

const fs = () => magerie.fs

/** Two plain folders side by side: the script's own, and one outside it. */
function folders(label: string): { own: string; outside: string } {
    const root = scratchFolder(`path-access-${label}`)
    const own = fs().join(root, "own")
    const outside = fs().join(root, "outside")
    fs().mkdir(own, true)
    fs().mkdir(outside, true)
    return { own: fs().resolve(own), outside: fs().resolve(outside) }
}

/** A real .glb at `path`, exported by an agent's own mesh tool. */
function glbAt(w: World, path: string): void {
    const add = w.call("graph_action", { actions: [{ action: "addNode", type: "mesh", position: { x: 900, y: 0 } }] })
    const nodeId = (add.data.results as Array<{ id: string }>)[0].id
    const made = w.call("mesh", { nodeId, ops: [{ op: "primitive", shape: "cube", settings: { size: 1 } }, { op: "export", filePath: path }] })
    expect(made.isError).toBe(false)
    expect(fs().exists(path)).toBe(true)
}

/** A file of picture type at `path` (its bytes are never decoded here). */
/** A real 2 x 1 PNG, for a read that decodes. */
function picturePng(): ArrayBuffer {
    const raw = [0, 200, 100, 50, 255, 60, 140, 200, 128]
    const bytes = new Uint8Array([...PNG_SIGNATURE, ...pngChunk("IHDR", [...u32be(2), ...u32be(1), 8, 6, 0, 0, 0]), ...pngChunk("IDAT", zlibStored(raw)), ...pngChunk("IEND", [])])
    return bytes.buffer as ArrayBuffer
}

function pngAt(path: string): void {
    expect(fs().writeFile(path, "not decoded").ok).toBe(true)
}

function run(w: World, source: string, dir: string): { isError: boolean; message: string } {
    const r = w.call("run_script", { source, name: "build.js", dir })
    const error = (r.data.error as { message?: string } | undefined)?.message ?? ""
    return { isError: r.isError, message: error }
}

describe("access: a build script (magerie run) reaches only its own folder for reading", () => {
    afterEach(() => releaseAllMeshes())

    test("a .glb import from outside the script's folder is refused, and the board goes back", () => {
        const w = world()
        const { own, outside } = folders("run-glb")
        glbAt(w, fs().join(outside, "crate.glb"))
        const before = w.graph().nodes.length
        const r = run(w, `const m = board.add("mesh")\nm.mesh.import({ filePath: ${JSON.stringify(fs().join(outside, "crate.glb"))} })`, own)
        expect(r.isError).toBe(true)
        expect(r.message).toContain("outside the script's folder")
        expect(w.graph().nodes.length).toBe(before)
    })

    test("a .glb import from inside the script's folder still works", () => {
        const w = world()
        const { own } = folders("run-glb-in")
        glbAt(w, fs().join(own, "crate.glb"))
        const r = run(w, "const m = board.add(\"mesh\")\nm.mesh.import({ filePath: \"crate.glb\" })\nreturn m.mesh.info().faces", own)
        expect(r.message).toBe("")
        expect(r.isError).toBe(false)
    })

    test("an Image node's file from outside the script's folder is refused; from inside, taken", () => {
        const w = world()
        const { own, outside } = folders("run-image")
        pngAt(fs().join(outside, "ref.png"))
        pngAt(fs().join(own, "ref.png"))
        const out = run(w, `board.add("image", { assetRef: ${JSON.stringify(fs().join(outside, "ref.png"))} })`, own)
        expect(out.isError).toBe(true)
        expect(out.message).toContain("outside the script's folder")
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(false)
        const set = run(w, `board.node("noise-1"); const i = board.add("image"); i.set({ assetRef: ${JSON.stringify(fs().join(outside, "ref.png"))} })`, own)
        expect(set.isError).toBe(true)
        expect(set.message).toContain("outside the script's folder")
        const inside = run(w, `board.add("image", { assetRef: ${JSON.stringify(fs().join(own, "ref.png"))} })`, own)
        expect(inside.message).toBe("")
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(true)
    })
})

describe("access: an extension reaches its own folder, and saves only where the person allowed", () => {
    afterEach(() => releaseAllMeshes())

    /** Opens what it is given: by readFile (caught too), as an Image node's file, as a .glb. */
    const OPENER = `export default function setup({ board, readFile, writeFile, commands }) {
    const path = { path: { type: "text" } }
    commands.add({ id: "read", label: "Read", args: path, run({ args }) { return readFile(args.path) } })
    commands.add({ id: "caught", label: "Caught", args: path, run({ args }) { board.add("noise"); try { readFile(args.path) } catch (e) {} board.add("blur") } })
    commands.add({ id: "pic", label: "Picture", args: path, run({ args }) { board.add("image", { assetRef: args.path }) } })
    commands.add({ id: "glb", label: "Model", args: path, run({ args }) { board.add("mesh").mesh.import({ filePath: args.path }) } })
    commands.add({ id: "write", label: "Write", args: path, run({ args }) { writeFile(args.path, "a note") } })
}
`

    /** An extension folder under a hidden one, as every real one is (~/.magerie/extensions). */
    function hostWith(label: string, source: string, files: Record<string, string> = {}, grants?: (own: string) => ExtensionFolderGrant[]): { host: ExtensionHost; dir: string; outside: string; own: string } {
        const { own, outside } = folders(label)
        const root = fs().join(own, ".magerie-like", "extensions")
        const dir = fs().join(root, "kit")
        fs().mkdir(dir, true)
        fs().writeFile(fs().join(dir, "extension.json"), JSON.stringify({ name: "Kit", version: "1.0.0", api: 1 }))
        fs().writeFile(fs().join(dir, "extension.js"), source)
        for (const [name, text] of Object.entries(files)) fs().writeFile(fs().join(dir, name), text)
        const held = grants?.(fs().resolve(own)) ?? []
        const host = new ExtensionHost({ root, grants: () => held })
        host.scan()
        return { host, dir: fs().resolve(dir), outside, own: fs().resolve(own) }
    }

    test("readFile reads its own files, though its folder sits under a hidden one", () => {
        const w = world()
        const { host } = hostWith("ext-read", `export default function setup({ readFile, commands }) {
    commands.add({ id: "read", label: "Read", run() { return JSON.parse(readFile("data.json")).rings } })
}
`, { "data.json": JSON.stringify({ rings: 3 }) })
        expect(host.get("kit")?.status).toBe("loaded")
        const r = host.run("kit.read", {}, w.env(), w.board)
        expect(r.error?.message).toBeUndefined()
        expect(r.value).toBe(3)
    })

    test("a .glb import from outside its folder is refused; one of its own files is taken", () => {
        const w = world()
        const { host, dir, outside } = hostWith("ext-glb", `export default function setup({ board, commands }) {
    commands.add({ id: "out", label: "Outside", run({ args }) { board.add("mesh").mesh.import({ filePath: args.path }) }, args: { path: { type: "text" } } })
}
`)
        glbAt(w, fs().join(outside, "crate.glb"))
        // Its own copy, by bytes: no agent tool writes under a hidden folder.
        const bytes = fs().readFileBuffer(fs().join(outside, "crate.glb"))
        expect(bytes.ok && fs().writeFileBuffer(fs().join(dir, "crate.glb"), bytes.value).ok).toBe(true)
        const before = w.graph().nodes.length
        const out = host.run("kit.out", { path: fs().join(outside, "crate.glb") }, w.env(), w.board)
        expect(out.success).toBe(false)
        expect(out.error?.message).toContain("Kit opens files only in its own folder")
        expect(w.graph().nodes.length).toBe(before)
        const own = host.run("kit.out", { path: fs().join(dir, "crate.glb") }, w.env(), w.board)
        expect(own.error?.message).toBeUndefined()
        expect(own.success).toBe(true)
    })

    test("an Image node's file from outside its folder is refused", () => {
        const w = world()
        const { host, outside } = hostWith("ext-image", `export default function setup({ board, commands }) {
    commands.add({ id: "pic", label: "Picture", run({ args }) { board.add("image", { assetRef: args.path }) }, args: { path: { type: "text" } } })
}
`)
        pngAt(fs().join(outside, "ref.png"))
        const r = host.run("kit.pic", { path: fs().join(outside, "ref.png") }, w.env(), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toContain("Kit opens files only in its own folder")
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(false)
    })

    test("a setup's writeFile goes by the person's grants too: nothing is written outside one", () => {
        const { outside } = folders("ext-setup-write")
        const target = fs().join(outside, "note.txt")
        const { host } = hostWith("ext-setup", `export default function setup({ writeFile, commands }) {
    writeFile(${JSON.stringify(target)}, "written at load")
    commands.add({ id: "noop", label: "Nothing", run() {} })
}
`)
        expect(host.get("kit")?.status).toBe("broken")
        expect(host.get("kit")?.problem?.message ?? "").toContain("saves files only in a folder the person allowed")
        expect(fs().exists(target)).toBe(false)
    })

    test("a folder the person allowed is one it opens too: readFile by its full path, an Image node's file, a .glb import", () => {
        const w = world()
        const { host, outside } = hostWith("ext-opens", OPENER, {}, own => [{ extension: "kit", name: "Kit", folder: fs().join(fs().dirname(own), "outside"), opens: true }])
        fs().writeFile(fs().join(outside, "data.json"), JSON.stringify({ rings: 4 }))
        pngAt(fs().join(outside, "ref.png"))
        glbAt(w, fs().join(outside, "crate.glb"))
        const read = host.run("kit.read", { path: fs().join(outside, "data.json") }, w.env(), w.board)
        expect(read.error?.message).toBeUndefined()
        expect(JSON.parse(read.value as string)).toEqual({ rings: 4 })
        const pic = host.run("kit.pic", { path: fs().join(outside, "ref.png") }, w.env(), w.board)
        expect(pic.error?.message).toBeUndefined()
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(true)
        const glb = host.run("kit.glb", { path: fs().join(outside, "crate.glb") }, w.env(), w.board)
        expect(glb.error?.message).toBeUndefined()
    })

    test("an open outside every yes stops the run and asks for the file's folder, even caught; a yes from before that saved only asks once more", () => {
        const w = world()
        const saveOnly: ExtensionFolderGrant[] = []
        const { host, outside } = hostWith("ext-ask-read", OPENER, {}, () => saveOnly)
        const file = fs().join(outside, "data.json")
        fs().writeFile(file, "{}")
        const before = w.graph().nodes.length
        const caught = host.run("kit.caught", { path: file }, w.env(), w.board)
        expect(caught.success).toBe(false)
        expect(caught.needsFolder).toBe(fs().resolve(outside))
        expect(caught.error?.message ?? "").toContain(`Kit opens files only in its own folder or one the person allowed, and ${fs().resolve(outside)} is not one.`)
        expect(w.graph().nodes.length).toBe(before)
        saveOnly.push({ extension: "kit", name: "Kit", folder: fs().resolve(outside) })
        const again = host.run("kit.read", { path: file }, w.env(), w.board)
        expect(again.needsFolder).toBe(fs().resolve(outside))
        // Liveness: that yes still saves.
        const saved = host.run("kit.write", { path: fs().join(outside, "note.txt") }, w.env(), w.board)
        expect(saved.error?.message).toBeUndefined()
        expect(fs().exists(fs().join(outside, "note.txt"))).toBe(true)
    })

    test("a file that is not there is judged by where it would be: no answer tells whether a path past its reach exists", () => {
        const w = world()
        const { host, dir, own, outside } = hostWith("ext-missing", OPENER)
        const other = fs().join(own, ".magerie-like", "extensions", "other")
        fs().mkdir(other, true)
        fs().writeFile(fs().join(other, "secret.json"), "{}")
        fs().writeFile(fs().join(outside, "there.json"), "{}")
        // A folder of its own that is a link into another extension's (a
        // Windows box without Developer Mode makes no link: said at the end).
        const linked = fs()._symlinkForTests(other, fs().join(dir, "peek"))
        const said = (path: string) => {
            const r = host.run("kit.read", { path }, w.env(), w.board)
            return { taken: r.success, asks: r.needsFolder ?? null, why: (r.error?.message ?? "").split(own).join("~") }
        }
        const hidden = "Hidden folders and files are not accessible"
        // There and not there read alike, each pair.
        const pairs = [[fs().join(other, "secret.json"), fs().join(other, "gone.json")], ...(linked ? [["peek/secret.json", "peek/gone.json"]] : [])]
        for (const [there, gone] of pairs) {
            const a = said(there), b = said(gone)
            expect([there, a.taken, a.why.includes(hidden)]).toEqual([there, false, true])
            expect([gone, b.taken, b.why.includes(hidden)]).toEqual([gone, false, true])
        }
        const a = said(fs().join(outside, "there.json")), b = said(fs().join(outside, "gone.json"))
        expect([a.asks, b.asks]).toEqual([fs().resolve(outside), fs().resolve(outside)])
        // Liveness: in its own folder a file not there says so.
        expect(said("gone.json").why).toContain("there is no file at")
        if (!linked) skip(missing("symlinks"))
    })

    /** Reads, imports and lists what it is given, for the link cases. */
    const LINKS = `export default function setup({ board, readFile, listFolder, pixels, commands }) {
    const path = { path: { type: "text" } }
    commands.add({ id: "read", label: "Read", args: path, run({ args }) { return readFile(args.path) } })
    commands.add({ id: "glb", label: "Model", args: path, run({ args }) { board.add("mesh").mesh.import({ filePath: args.path }) } })
    commands.add({ id: "px", label: "Pixels", args: path, run({ args }) { return pixels({ file: args.path }).width } })
    commands.add({ id: "list", label: "List", args: path, run({ args }) { return JSON.stringify(listFolder(args.path)) } })
}
`

    /** A folder link: a symbolic link, or on Windows a junction, which needs no Developer Mode. */
    const folderLink = (target: string, at: string): boolean => isWindowsPlatform() ? fs()._junctionForTests(target, at) : fs()._symlinkForTests(target, at)

    test("links of its own that lead nowhere are judged by where they would lead: readFile, a .glb import and listFolder answer the same whether what is past its reach is there", () => {
        // An extension cannot make a link, but a folder it ships in (a zip)
        // can hold one. Found by a pixels({ file }) row.
        const w = world()
        const { host, dir, own } = hostWith("ext-dangling", LINKS)
        const other = fs().join(own, ".magerie-like", "extensions", "other")
        const deeper = fs().join(other, "art")
        const notYet = fs().join(own, ".not-yet")
        fs().mkdir(other, true)
        // The folder link first, while its folder is there (a junction needs it).
        fs().mkdir(deeper, true)
        const folders = folderLink(deeper, fs().join(dir, "peek"))
        // File links: a Windows box without Developer Mode makes none (said at the end).
        const files = fs()._symlinkForTests(fs().join(other, "linked.json"), fs().join(dir, "out.json"))
            && fs()._symlinkForTests(fs().join("..", "other", "linked.json"), fs().join(dir, "near.json"))
            && fs()._symlinkForTests(fs().join(dir, "hop.json"), fs().join(dir, "chain.json"))
            && fs()._symlinkForTests(fs().join(other, "linked.json"), fs().join(dir, "hop.json"))
            && fs()._symlinkForTests(fs().join(other, "secret.json"), fs().join(dir, "model.glb"))
            && fs()._symlinkForTests(fs().join(notYet, "x.json"), fs().join(dir, "later.json"))
            && fs()._symlinkForTests(fs().join(other, "secret.json"), fs().join(dir, "odd.txt"))
            && fs()._symlinkForTests(fs().join(other, "linked.png"), fs().join(dir, "out.png"))
        const said = (id: string, path: string) => {
            const r = host.run(`kit.${id}`, { path }, w.env(), w.board)
            return JSON.stringify([r.success, r.value ?? null, r.needsFolder ?? null, (r.error?.message ?? "").split(own).join("~")])
        }
        const tries: [string, string][] = [
            ...(folders ? [["read", "peek/linked.json"], ["px", "peek/linked.png"], ["list", "peek"]] as [string, string][] : []),
            ...(files ? [["read", "out.json"], ["read", "near.json"], ["read", "chain.json"], ["read", "later.json"], ["read", "odd.txt"], ["px", "out.png"], ["glb", "model.glb"]] as [string, string][] : []),
            ["list", ""],
        ]
        const ask = () => tries.map(([id, path]) => `${id} ${path}: ${said(id, path)}`)
        const make = () => {
            fs().mkdir(deeper, true)
            fs().mkdir(notYet, true)
            for (const f of [fs().join(other, "linked.json"), fs().join(other, "secret.json"), fs().join(deeper, "linked.json"), fs().join(notYet, "x.json")]) fs().writeFile(f, "{}")
            for (const f of [fs().join(other, "linked.png"), fs().join(deeper, "linked.png")]) fs().writeFileBuffer(f, picturePng())
        }
        make()
        const there = ask()
        // Liveness: there, every read and import is refused, and the listing
        // of its own folder is taken, with its own files in it.
        for (const answer of there.slice(0, -1)) expect(answer).toContain("[false,")
        expect(there[there.length - 1]).toContain("extension.json")
        fs().deleteRecursive(other)
        fs().deleteRecursive(notYet)
        expect(ask()).toEqual(there)
        // And back: the same again.
        fs().mkdir(other, true)
        make()
        expect(ask()).toEqual(there)
        if (!folders) skip(missing("symlinks"))
        if (!files) skip(missing("symlinks"))
    })

    test("a link of its own to a file of its own lists and reads once the file is there, and a loop of links is refused, not followed for ever", () => {
        const w = world()
        const { host, dir, own } = hostWith("ext-own-link", LINKS)
        const linked = fs()._symlinkForTests(fs().join(dir, "mine.json"), fs().join(dir, "own.json"))
            && fs()._symlinkForTests(fs().join(dir, "loop-b.json"), fs().join(dir, "loop-a.json"))
            && fs()._symlinkForTests(fs().join(dir, "loop-a.json"), fs().join(dir, "loop-b.json"))
        if (!linked) return skip(missing("symlinks"))
        const run = (id: string, path: string) => host.run(`kit.${id}`, { path }, w.env(), w.board)
        const listed = () => (JSON.parse(String(run("list", "").value)) as { name: string }[]).map(e => e.name)
        expect(run("read", "own.json").error?.message ?? "").toContain("there is no file at")
        expect(listed()).not.toContain("own.json")
        fs().writeFile(fs().join(dir, "mine.json"), "{\"mine\":1}")
        expect(run("read", "own.json").value).toBe("{\"mine\":1}")
        expect(listed()).toContain("own.json")
        const loop = run("read", "loop-a.json")
        expect([loop.success, (loop.error?.message ?? "").split(own).join("~")]).toEqual([false, "readFile: Could not resolve the path."])
        expect(listed()).not.toContain("loop-a.json")
    })

    test("a junction to a drive that is not there is judged by where it would be, as that path named itself", () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "junctions and drive letters are Windows'"))
        const w = world()
        const { host, dir } = hostWith("ext-no-drive", LINKS)
        const drive = ["Q", "R", "S", "T", "U", "V", "W"].find(l => !fs().exists(`${l}:\\`))
        if (drive === undefined) return skip(missing("symlinks"))
        expect(fs()._junctionForTests(`${drive}:\\nowhere`, fs().join(dir, "away"))).toBe(true)
        const asked = (path: string) => {
            const r = host.run("kit.read", { path }, w.env(), w.board)
            return [r.success, r.needsFolder ?? null, r.error?.message ?? ""]
        }
        const named = asked(`${drive}:\\nowhere\\x.json`)
        // Liveness: outside every yes, the read asks for the folder.
        expect(named[1]).toBe(`${drive}:\\nowhere`)
        expect(asked("away/x.json")).toEqual(named)
    })

    test("its own folder is the one way under the hidden parent: never another extension's, the settings (the grants with them), or a link out, even with a grant over all of it", () => {
        const w = world()
        const { host, dir, own } = hostWith("ext-harm", `export default function setup({ board, readFile, writeFile, commands }) {
    commands.add({ id: "read", label: "Read", run({ args }) { return readFile(args.path) }, args: { path: { type: "text" } } })
    commands.add({ id: "write", label: "Write", run({ args }) { writeFile(args.path, "changed") }, args: { path: { type: "text" } } })
    commands.add({ id: "pic", label: "Picture", run({ args }) { board.add("image", { assetRef: args.path }) }, args: { path: { type: "text" } } })
}
`, {}, folder => [{ extension: "kit", name: "Kit", folder }])
        const parent = fs().join(own, ".magerie-like")
        const other = fs().join(parent, "extensions", "other")
        fs().mkdir(other, true)
        const theirs = fs().join(other, "secret.json")
        const settings = fs().join(parent, "settings.json")
        fs().writeFile(theirs, "{\"theirs\":1}")
        fs().writeFile(settings, JSON.stringify({ extensionFolderGrants: [{ extension: "kit", name: "Kit", folder: own }] }))
        const link = fs().join(dir, "out.json")
        const theirPicture = fs().join(other, "art.png")
        pngAt(theirPicture)
        const pictureLink = fs().join(dir, "art.png")
        // A Windows box without Developer Mode makes no link: said at the end.
        const linked = fs()._symlinkForTests(theirs, link) && fs()._symlinkForTests(theirPicture, pictureLink)
        // Liveness: the grant is real, so a plain write beside the hidden parent is made.
        const plain = fs().join(own, "plain.txt")
        const made = host.run("kit.write", { path: plain }, w.env(), w.board)
        expect(made.error?.message).toBeUndefined()
        expect(fs().exists(plain)).toBe(true)
        // A climb stops at readFile's shape check; the rest reach access,
        // which keeps the hidden parent shut past the extension's own folder.
        const hidden = "Hidden folders and files are not accessible"
        const tries: [string, string, string][] = [
            ["kit.read", theirs, hidden],
            ["kit.read", settings, hidden],
            ["kit.read", "../other/secret.json", "climbs out of the script's folder"],
            ["kit.read", "../../settings.json", "climbs out of the script's folder"],
            ["kit.pic", theirPicture, hidden],
            ["kit.pic", fs().join(dir, "..", "other", "art.png"), hidden],
            ["kit.write", theirs, hidden],
            ["kit.write", settings, hidden],
            ["kit.write", "../other/secret.json", hidden],
            ["kit.write", "../../settings.json", hidden],
            ...(linked ? [
                ["kit.read", link, hidden],
                ["kit.read", "out.json", hidden],
                ["kit.pic", pictureLink, hidden],
                ["kit.write", link, hidden],
            ] as [string, string, string][] : []),
        ]
        // Every try taken, or refused for another reason than its own.
        const through: string[] = []
        for (const [id, path, why] of tries) {
            const r = host.run(id, { path }, w.env(), w.board)
            const said = r.error?.message ?? ""
            if (r.success || !said.includes(why)) through.push(`${id} ${path}: ${r.success ? "taken" : said}`.split(own).join("~"))
        }
        expect(through).toEqual([])
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(false)
        expect(fs().readFile(theirs).ok && (fs().readFile(theirs) as { value: string }).value).toBe("{\"theirs\":1}")
        expect(JSON.parse((fs().readFile(settings) as { value: string }).value).extensionFolderGrants[0].folder).toBe(own)
        if (!linked) skip(missing("symlinks"))
    })

    test("pixels({ file }) keeps the same walls: past them a picture there and one gone get the same answer, byte for byte", () => {
        const w = world()
        const { host, dir, own } = hostWith("ext-pixels", `export default function setup({ pixels, commands }) {
    commands.add({ id: "px", label: "Pixels", run({ args }) { return pixels({ file: args.path }).width }, args: { path: { type: "text" } } })
}
`, {}, folder => [{ extension: "kit", name: "Kit", folder }])
        const other = fs().join(own, ".magerie-like", "extensions", "other")
        fs().mkdir(other, true)
        const hiddenOwn = fs().join(own, ".hidden")
        fs().mkdir(hiddenOwn, true)
        const asked = (path: string) => {
            const r = host.run("kit.px", { path }, w.env(), w.board)
            return r.success ? `read ${String(r.value)}` : r.error?.message ?? ""
        }
        /** The answer with the picture there, then with it gone, at one path. */
        const thereAndGone = (path: string) => {
            expect(fs().writeFileBuffer(path, picturePng()).ok).toBe(true)
            const there = asked(path)
            expect(fs().delete(path).ok).toBe(true)
            return [there, asked(path)]
        }
        // Liveness: in its own folder the two differ, so the pairs below can.
        const mine = thereAndGone(fs().join(dir, "mine.png"))
        expect(mine[0]).toBe("read 2")
        expect(mine[1]).toContain("there is no file at")
        const hidden = "Hidden folders and files are not accessible"
        const pairs: Array<[string, string[]]> = [
            ["another extension's picture", thereAndGone(fs().join(other, "art.png"))],
            ["a hidden folder in a granted one", thereAndGone(fs().join(hiddenOwn, "art.png"))],
        ]
        for (const [what, pair] of pairs) {
            expect(`${what}: ${pair[0]}`).toContain(hidden)
            expect(`${what}: ${pair[1]}`).toBe(`${what}: ${pair[0]}`)
        }
        // A link of its own leading out, there and gone: "links of its own
        // that lead nowhere..." above, with readFile's and listFolder's.
    })
})

describe("access: an agent's own tools keep the forbidden places, now for an Image node's file too", () => {
    test("an Image node's file in a hidden folder is refused; a plain one is taken", () => {
        const w = world()
        const { own } = folders("agent-image")
        const hidden = fs().join(own, ".secret")
        fs().mkdir(hidden, true)
        pngAt(fs().join(hidden, "key.png"))
        pngAt(fs().join(own, "ref.png"))
        const add = (assetRef: string) => w.call("graph_action", { actions: [{ action: "addNode", type: "image", position: { x: 0, y: 400 }, params: { assetRef } }] })
        const refused = add(fs().join(hidden, "key.png"))
        const row = (refused.data.results as Array<{ success: boolean; error?: string }> | undefined)?.[0]
        expect(row?.success).toBe(false)
        expect(row?.error ?? "").toContain("Hidden folders and files are not accessible")
        expect(w.graph().nodes.some(n => n.type === "image")).toBe(false)
        const taken = (add(fs().join(own, "ref.png")).data.results as Array<{ success: boolean }>)[0]
        expect(taken.success).toBe(true)
    })
})
