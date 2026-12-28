// A script's writes (docs/develop-your-own-tool.md Part 8). A build script's
// writeFile writes a text file at once, under export_image's rule, and a
// second run replaces it. An extension's run (runSandboxed with `extension`)
// checks each write at its call and makes it only when the run succeeds:
// a throw, or a write its grants refuse (even one the script catches),
// leaves no file of the run behind, and the board goes back. A run that
// succeeds makes its writes in order, a save last holding the board it
// left, and no staging folder stays.

import { describe, test, expect, afterEach, scratchFolder } from "./framework"
import { access, createMCPContext, createMCPServer, getAllResourceHandlers, getAllTools, runSandboxed } from "../src/mcp"
import { _setStageDirForTests } from "../src/mcp/testing"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, MCPContext, SandboxOutcome, SandboxSpec, AccessMode } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { releaseAllMeshes } from "../src/mesh"

const fs = magerie.fs
let made = 0
const roots: string[] = []

function folder(): string {
    // Not under tempDir: on Windows that is under AppData, which no write takes.
    const root = scratchFolder(`write-file-${made++}`)
    expect(fs.mkdir(root, true).ok).toBe(true)
    roots.push(root)
    return root
}

function cleanUp(): void {
    for (const root of roots.splice(0)) fs.deleteRecursive(root)
    releaseAllMeshes()
}

const read = (path: string) => { const r = fs.readFile(path); return r.ok ? r.value : null }
/** How many staging folders the temp dir holds. */
function staging(): number {
    const list = fs.readDir(fs.tempDir)
    return list.ok ? list.value.filter(e => e.name.startsWith("magerie-writes-")).length : -1
}

interface World {
    log: ActionLog
    graph: () => Graph
    ctx: MCPContext
    /** Each save: the file, and how many nodes the board held then. */
    saves: Array<{ path: string; nodes: number }>
    tool: (name: string, args: Record<string, unknown>) => { isError?: boolean; data: Record<string, unknown> }
}

function world(): World {
    let graph: Graph = { nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "noise-1" })], connections: [] }
    const log = new ActionLog()
    let nextId = 1
    let filePath: string | null = null
    const saves: Array<{ path: string; nodes: number }> = []
    const set = (g: Graph) => { graph = g; syncGraphToNativeShadow(g) }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => filePath,
        getIsDirty: () => false,
        dispatchAction: (action) => {
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({ id: `g-test-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        meshOps: (nodeId, ops) => meshStep(log, nodeId, ops),
        // The app's save: the file, and the board it held.
        saveDocument: (path) => {
            saves.push({ path, nodes: graph.nodes.length })
            const w = fs.writeFile(path, "mage")
            if (!w.ok) return { ok: false, error: w.error.message }
            filePath = path
            return { ok: true }
        },
    }
    syncGraphToNativeShadow(graph)
    const ctx = createMCPContext(refs)
    const server = createMCPServer(ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const tool = (name: string, args: Record<string, unknown>) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { isError?: boolean; structuredContent?: Record<string, unknown> }
        return { isError: r.isError, data: r.structuredContent ?? {} }
    }
    return { log, graph: () => graph, ctx, saves, tool }
}

/** An extension's run: runSandboxed as the extension "Test", whose grants `granted` answers. */
function runStaged(w: World, source: string, dir: string, granted: (path: string, mode: AccessMode) => boolean): SandboxOutcome {
    const spec: SandboxSpec = {
        source, name: "extension.js", undoLabel: "Pack", dir, args: [], timeoutMs: 5000, maxCalls: 1000, windowId: "main",
        pastTime: "too long", pastCalls: () => "too many", extension: { name: "Test", granted },
    }
    return runSandboxed(spec, w.ctx, getAllTools(), getAllResourceHandlers())
}

describe("writeFile in a build script", () => {
    afterEach(cleanUp)

    test("it writes a text file beside the script, and a second run replaces it", () => {
        const w = world()
        const dir = folder()
        const first = w.tool("run_script", { source: "return writeFile(\"atlas.json\", JSON.stringify({ frames: 8 }))", dir })
        expect(first.isError).toBeFalsy()
        const path = fs.resolve(fs.join(dir, "atlas.json"))
        expect((first.data.value as { filePath: string }).filePath).toBe(path)
        expect(first.data.files).toEqual([path])
        expect(read(path)).toBe("{\"frames\":8}")
        // Not a Lottie, and still replaced: a script writes its own file again.
        const second = w.tool("run_script", { source: "writeFile(\"atlas.json\", \"{}\")", dir })
        expect(second.isError).toBeFalsy()
        expect(read(path)).toBe("{}")
    })

    test("its file gets what a plain write gives, as an export's does, in a build script and staged in an extension's run", () => {
        const w = world()
        const dir = folder()
        const real = fs.resolve(dir)
        // The permissions this folder gives a file a person writes there.
        const plain = fs.join(real, "plain.json")
        expect(fs.writeFile(plain, "{}").ok).toBe(true)
        const modeOf = (path: string): number => { const s = fs.stat(path); return s.ok ? s.value.mode & 0o777 : -1 }
        const expected = modeOf(plain)
        expect(expected).not.toBe(-1)
        const direct = w.tool("run_script", { source: "writeFile(\"direct.json\", \"{}\")", dir })
        expect(direct.isError).toBeFalsy()
        expect(read(fs.join(real, "direct.json"))).toBe("{}")
        const out = runStaged(w, "writeFile(\"staged.json\", \"{}\")", dir, () => true)
        expect(out.error).toBeUndefined()
        expect(read(fs.join(real, "staged.json"))).toBe("{}")
        // Not the credentials write's owner-only 0600: a sprite sheet's .json
        // is read by a game build, as its .png is.
        expect(modeOf(fs.join(real, "direct.json"))).toBe(expected)
        expect(modeOf(fs.join(real, "staged.json"))).toBe(expected)
    })

    test("it refuses another type, a hidden folder, and a text that is not a string, in words", () => {
        const w = world()
        const dir = folder()
        const tries = w.tool("run_script", {
            dir,
            source: [
                "const out = []",
                "for (const f of [() => writeFile(\"run.sh\", \"x\"), () => writeFile(\".hidden/a.txt\", \"x\"), () => writeFile(\"a.json\", { a: 1 })]) {",
                "    try { f(); out.push(\"written\") } catch (e) { out.push(e.message) }",
                "}",
                "return out",
            ].join("\n"),
        })
        const out = tries.data.value as string[]
        expect(out[0]).toContain("writeFile: Magerie does not save .sh files")
        expect(out[1]).toContain("writeFile: Hidden folders and files are not accessible")
        expect(out[2]).toBe("writeFile(file, text): text is a string. JSON.stringify an object first.")
        expect(fs.exists(fs.join(dir, "run.sh"))).toBe(false)
        // The liveness of the refusals: a right one lands.
        expect(w.tool("run_script", { source: "writeFile(\"notes.md\", \"# hi\")", dir }).isError).toBeFalsy()
        expect(read(fs.join(dir, "notes.md"))).toBe("# hi")
    })
})

describe("an extension's writes: made only when its run succeeds", () => {
    afterEach(cleanUp)

    test("a throw after two writes leaves neither file, the board back, and no staging folder", () => {
        const w = world()
        const dir = folder()
        const before = staging()
        const out = runStaged(w, "board.add(\"noise\")\nwriteFile(\"a.json\", \"{}\")\nwriteFile(\"b.txt\", \"b\")\nthrow new Error(\"frame 3 is empty\")", dir, () => true)
        expect(out.success).toBe(false)
        expect(out.error?.message).toBe("frame 3 is empty")
        expect(out.files).toEqual([])
        expect(fs.exists(fs.join(dir, "a.json"))).toBe(false)
        expect(fs.exists(fs.join(dir, "b.txt"))).toBe(false)
        expect(w.graph().nodes.length).toBe(1)
        expect(staging()).toBe(before)
    })

    test("a write its grants refuse stops the run, even caught, and the write before it is not made", () => {
        const w = world()
        const dir = folder()
        const other = folder()
        const allowed = fs.resolve(dir)
        const checks: string[] = []
        const out = runStaged(w, [
            "board.add(\"noise\")",
            "writeFile(\"a.json\", \"{}\")",
            `try { writeFile(${JSON.stringify(fs.join(other, "b.json"))}, "{}") } catch (e) {}`,
            "board.add(\"blur\")",
        ].join("\n"), dir, (path, mode) => {
            checks.push(`${mode} ${path}`)
            // By folder, not a "/" prefix: Windows paths join with "\\".
            return fs.dirname(path) === allowed
        })
        expect(checks).toEqual([`write ${fs.join(allowed, "a.json")}`, `write ${fs.join(fs.resolve(other), "b.json")}`])
        expect(out.success).toBe(false)
        expect(out.error?.message).toBe(`writeFile: Test saves files only in a folder the person allowed, and ${fs.resolve(other)} is not one.`)
        expect(out.needsFolder).toBe(fs.resolve(other))
        expect(fs.exists(fs.join(dir, "a.json"))).toBe(false)
        expect(fs.exists(fs.join(other, "b.json"))).toBe(false)
        expect(w.graph().nodes.length).toBe(1)
    })

    test("a run that succeeds makes its writes in order, a mesh export and a save among them, the save holding the board it left", () => {
        const w = world()
        const dir = folder()
        const real = fs.resolve(dir)
        const before = staging()
        const out = runStaged(w, [
            "const m = board.add(\"mesh\")",
            "const made = m.mesh.export({ filePath: \"crate.glb\" })",
            "writeFile(\"crate.json\", JSON.stringify({ file: made.exported[0].filePath }))",
            "save(\"board.mage\")",
            "board.add(\"noise\")",
        ].join("\n"), dir, () => true)
        expect(out.error).toBeUndefined()
        expect(out.success).toBe(true)
        const glb = fs.join(real, "crate.glb")
        expect(out.files).toEqual([glb, fs.join(real, "crate.json"), fs.join(real, "board.mage")])
        // The script saw the file it named, not where it waited.
        expect(JSON.parse(read(fs.join(real, "crate.json"))!)).toEqual({ file: glb })
        const glbStat = fs.stat(glb)
        expect(glbStat.ok && glbStat.value.size > 0).toBe(true)
        // Saved after the run: the board as it left it, three nodes.
        expect(w.saves).toEqual([{ path: fs.join(real, "board.mage"), nodes: 3 }])
        expect(staging()).toBe(before)
    })

    test("a script whose folder sits under a hidden one (an agent's ~/.claude/...) saves in its own folder; a hidden name inside it, or a file beside it, stays refused", () => {
        const w = world()
        const parent = fs.join(folder(), ".agent-like")
        const dir = fs.join(parent, "job", "study")
        expect(fs.mkdir(dir, true).ok).toBe(true)
        const real = fs.resolve(dir)
        const beside = fs.join(parent, "job", "notes.md")
        const tries = w.tool("run_script", {
            dir,
            source: [
                "const out = []",
                `for (const f of [() => writeFile("out.json", "{}"), () => writeFile("deep/out.md", "# a"), () => writeFile(".hidden/a.txt", "x"), () => writeFile(${JSON.stringify(beside)}, "x")]) {`,
                "    try { f(); out.push(\"written\") } catch (e) { out.push(e.message) }",
                "}",
                "return out",
            ].join("\n"),
        })
        const out = tries.data.value as string[]
        expect(out[0]).toBe("written")
        expect(out[1]).toBe("written")
        expect(read(fs.join(real, "out.json"))).toBe("{}")
        expect(read(fs.join(real, "deep", "out.md"))).toBe("# a")
        expect(out[2]).toContain("writeFile: Hidden folders and files are not accessible")
        expect(out[3]).toContain("writeFile: Hidden folders and files are not accessible")
        expect(fs.exists(beside)).toBe(false)
        // An agent's own tool lifts nothing: export_image to the same folder is refused.
        const agent = access(fs.join(real, "x.png"), "write")
        expect(agent.ok).toBe(false)
        expect(agent.error ?? "").toContain("Hidden folders and files are not accessible")
    })

    test("its writes wait in a folder of the run's own even when the temp folder is under a hidden one (an app started from an agent's shell)", () => {
        const w = world()
        const dir = folder()
        const real = fs.resolve(dir)
        const hidden = fs.join(folder(), ".agent-tmp")
        fs.mkdir(hidden, true)
        _setStageDirForTests(hidden)
        try {
            const out = runStaged(w, [
                "const m = board.add(\"mesh\")",
                "m.mesh.export({ filePath: \"crate.glb\" })",
                "writeFile(\"crate.json\", \"{}\")",
            ].join("\n"), dir, () => true)
            expect(out.error).toBeUndefined()
            expect(out.files).toEqual([fs.join(real, "crate.glb"), fs.join(real, "crate.json")])
            expect(fs.exists(fs.join(real, "crate.glb"))).toBe(true)
            // A hidden folder named by the script itself is refused still.
            const named = runStaged(w, "writeFile(" + JSON.stringify(fs.join(hidden, "x.json")) + ", \"{}\")", dir, () => true)
            expect(named.error?.message ?? "").toContain("Hidden folders and files are not accessible")
            const list = fs.readDir(hidden)
            expect(list.ok ? list.value.length : -1).toBe(0)
        } finally {
            _setStageDirForTests(null)
        }
    })
})

describe("one table of the endings a save may make (design v2)", () => {
    afterEach(cleanUp)

    test("a .cube LUT, a .gpl, .hex and .pal palette are text a script writes", () => {
        const w = world()
        const dir = folder()
        const out = runStaged(w, ["lut.cube", "swatches.gpl", "swatches.hex", "swatches.pal"].map(f => `writeFile("${f}", "x")`).join("\n"), dir, () => true)
        expect(out.error?.message).toBeUndefined()
        expect(out.files.map(f => fs.basename(f))).toEqual(["lut.cube", "swatches.gpl", "swatches.hex", "swatches.pal"])
    })

    test("nothing that runs on a double-click is saved, even where a caller names its ending", () => {
        const dir = fs.resolve(folder())
        const made: string[] = []
        for (const ext of ["command", "app", "sh", "ps1", "bat", "lnk"]) {
            const check = access(fs.join(dir, `run.${ext}`), "write", { extensions: [ext] })
            if (check.ok) made.push(ext)
            else expect(check.error ?? "").toContain(`Magerie does not save .${ext} files`)
        }
        expect(made).toEqual([])
        // Liveness: the same call takes an ending of the table.
        expect(access(fs.join(dir, "run.json"), "write", { extensions: ["json"] }).ok).toBe(true)
    })
})
