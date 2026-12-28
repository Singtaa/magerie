// Extensions, phase 1 (docs/develop-your-own-tool.md Part 8): the host finds
// each folder under its root, loads it in a sandbox with no board, and runs
// a command against a real board through the real server's tools. Pinned:
// a call's own runtime is capped and freed whole (nothing left behind); a
// load reaches no board; a broken folder names its reason and line; a reload
// that fails keeps the last good commands; a run is one undo step named
// after its label, or none, all or nothing; args take their defaults and are
// checked; the selection arrives; the person mid-gesture is never run over;
// no run writes a file outside a folder the person allowed, and a write
// there asks them (Allow and Run Again runs it again); each run starts fresh.

import { describe, test, expect, afterEach, scratchFolder } from "./framework"
import { createMCPContext, getAllResourceHandlers, getAllTools } from "../src/mcp"
import type { MCPAppRefs, MCPContext } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { ExtensionHost, MEMORY_LIMIT_BYTES, createExtensionRunner, extensionCommandOf, extensionsForAgents, BUSY_FOR_AGENT, BUSY_FOR_PERSON, isGranted, withGrant, withoutGrant } from "../src/extensions"
import type { ExtensionBoard, ExtensionCard, ExtensionFolderAsk, ExtensionKeys, ExtensionRunEnv, ExtensionRunner } from "../src/extensions"
import type { ExtensionFolderGrant } from "../src/settings"
import { commandMemoryFor } from "../src/action-bar"

const roots: string[] = []

/** A fresh extensions folder of this process's own: a plain one, since its
 *  tests write under it (tempDir is under AppData on Windows). */
function freshRoot(): string {
    const root = scratchFolder(`extensions-${roots.length}`)
    magerie.fs.mkdir(root, true)
    roots.push(root)
    return root
}

/** Writes an extension folder: its manifest (or the text given) and its code. */
function put(root: string, id: string, source: string | null, manifest: string | Record<string, unknown> | null = { name: "Test", version: "1.0.0", api: 1 }): void {
    const dir = magerie.fs.join(root, id)
    magerie.fs.mkdir(dir, true)
    if (manifest !== null) magerie.fs.writeFile(magerie.fs.join(dir, "extension.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest))
    if (source !== null) magerie.fs.writeFile(magerie.fs.join(dir, "extension.js"), source)
}

interface Board {
    log: ActionLog
    graph: () => Graph
    ctx: MCPContext
    board: ExtensionBoard
    env: (more?: Partial<ExtensionRunEnv>) => ExtensionRunEnv
}

/** A board as run_script's tests have it: the reducer, one graph action per
 *  dispatch in the document's log, and the real server's tools. */
function boardWorld(): Board {
    let graph: Graph = { nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "noise-1" })], connections: [] }
    graph.nodes[0].label = "Rock"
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
            log.append({
                id: `g-test-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(),
                apply: () => set(after),
                revert: () => set(before),
            })
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
    }
    syncGraphToNativeShadow(graph)
    const ctx = createMCPContext(refs)
    const windowId = ctx.getActiveWindowId() ?? "w1"
    return {
        log,
        graph: () => graph,
        ctx,
        board: { ctx, tools: getAllTools(), resources: getAllResourceHandlers() },
        env: (more = {}) => ({ windowId, selection: [], busy: null, ...more }),
    }
}

/** Each suite deletes the folders its tests made. */
function cleanRoots(): void {
    for (const root of roots.splice(0)) magerie.fs.deleteRecursive(root)
}

const SHEET = `// Story B's command, cut down: a Frame Grid beside the selection.
export default function setup({ board, commands }) {
    commands.add({
        id: "packSheet",
        label: "Pack sprite sheet",
        key: "F5",
        args: { columns: { type: "number", default: 4, min: 1, max: 16 }, name: { type: "text" }, trim: { type: "switch", default: true } },
        run({ args, selection }) {
            const grid = board.add("noise", { name: "Sheet " + args.columns })
            return { grid: grid.id, args, picked: selection.map(n => n.name || n.id) }
        },
    })
}
`

describe("extension sandbox: a runtime of its own", () => {
    const host = (kind: string, json: string): string => {
        if (kind === "log") return JSON.stringify({ ok: true, value: null })
        return JSON.stringify({ ok: true, value: { meshOps: [], args: [] } })
    }
    const prelude = "(function (host) { var r = function (body) { return JSON.stringify({ value: body() }) }; return r })"

    test("a run past its cap fails with pastMemory, and its runtime leaves nothing behind", () => {
        const out = magerie.script!.run({
            prelude, host, name: "big.js", memoryLimitBytes: 8 * 1024 * 1024,
            source: "(function () { var keep = []; for (var i = 0; i < 1e7; i++) keep.push(\"x\" + i); return keep.length })",
        })
        expect(out.ok).toBe(false)
        expect(!out.ok && out.pastMemory).toBe(true)
        expect(out.peakBytes ?? 0).toBeGreaterThan(4 * 1024 * 1024)
        expect(out.peakBytes ?? Infinity).toBeLessThanOrEqual(8 * 1024 * 1024)
        expect(out.leftBytes).toBe(0)
    })

    test("a run under its cap answers, with its peak, and frees it all", () => {
        const out = magerie.script!.run({ prelude, host, name: "small.js", memoryLimitBytes: 8 * 1024 * 1024, source: "(function () { return [1, 2, 3].map(function (x) { return x * 2 }) })" })
        expect(out.ok && JSON.parse(out.result).value).toEqual([2, 4, 6])
        expect(out.peakBytes ?? 0).toBeGreaterThan(0)
        expect(out.leftBytes).toBe(0)
    })

    test("without a cap the run is the app's runtime's, as build scripts are: no heap figures", () => {
        const out = magerie.script!.run({ prelude, host, name: "plain.js", source: "(function () { return 1 })" })
        expect(out.ok).toBe(true)
        expect(out.peakBytes).toBeUndefined()
    })

    test("its own runtime sees nothing of the app's: no magerie, no app globals", () => {
        (globalThis as Record<string, unknown>).__extensionProbe = 42
        try {
            const out = magerie.script!.run({ prelude, host, name: "probe.js", memoryLimitBytes: 8 * 1024 * 1024, source: "(function () { return [typeof magerie, typeof __extensionProbe] })" })
            expect(out.ok && JSON.parse(out.result).value).toEqual(["undefined", "undefined"])
        } finally {
            delete (globalThis as Record<string, unknown>).__extensionProbe
        }
    })

    test("a loop in its own runtime stops at the time limit", () => {
        const out = magerie.script!.run({ prelude, host, name: "loop.js", memoryLimitBytes: 8 * 1024 * 1024, timeoutMs: 200, source: "(function () { for (;;) {} })" })
        expect(out.ok).toBe(false)
        expect(!out.ok && out.pastTime).toBe(true)
    })

    test("a runaway recursion throws in the script, not past the thread's stack", () => {
        const out = magerie.script!.run({ prelude, host, name: "deep.js", memoryLimitBytes: 8 * 1024 * 1024, source: "(function () { function f(n) { return f(n + 1) + 1 } return f(0) })" })
        expect(out.ok).toBe(false)
        expect(!out.ok && out.message).toContain("call stack")
        expect(out.leftBytes).toBe(0)
    })
})

describe("extension host: load", () => {
    afterEach(cleanRoots)
    test("a folder with a manifest and setup loads its commands, under <folder>.<id>", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", SHEET, { name: "Sprite Sheet", version: "1.0.0", api: 1 })
        const [ext] = new ExtensionHost({ root }).scan()
        expect(ext.status).toBe("loaded")
        expect(ext.problem).toBeUndefined()
        expect(ext.manifest).toEqual({ name: "Sprite Sheet", version: "1.0.0", api: 1 })
        expect(ext.commands).toEqual([{
            id: "sprite-sheet.packSheet", localId: "packSheet", label: "Pack sprite sheet", key: "F5",
            args: { columns: { type: "number", default: 4, min: 1, max: 16 }, name: { type: "text" }, trim: { type: "switch", default: true } },
        }])
    })

    test("each broken folder names its reason", () => {
        const root = freshRoot()
        put(root, "Bad_Name", SHEET)
        put(root, "no-manifest", SHEET, null)
        put(root, "not-json", SHEET, "{ name: ")
        put(root, "old-api", SHEET, { name: "Old", version: "1", api: 2 })
        put(root, "no-code", null)
        put(root, "not-setup", "export default 42\n")
        put(root, "twice", "export default function setup({ commands }) {\n    commands.add({ id: \"a\", label: \"A\", run() {} })\n    commands.add({ id: \"a\", label: \"A again\", run() {} })\n}\n")
        put(root, "bad-arg", "export default function setup({ commands }) {\n    commands.add({ id: \"a\", label: \"A\", args: { n: { type: \"colour\" } }, run() {} })\n}\n")
        put(root, "no-run", "export default function setup({ commands }) {\n    commands.add({ id: \"a\", label: \"A\" })\n}\n")
        const host = new ExtensionHost({ root })
        host.scan()
        const why = (id: string) => host.get(id)?.problem?.message ?? ""
        for (const id of ["Bad_Name", "no-manifest", "not-json", "old-api", "no-code", "not-setup", "twice", "bad-arg", "no-run"]) {
            expect(host.get(id)?.status).toBe("broken")
            expect(host.get(id)?.commands).toEqual([])
        }
        expect(why("Bad_Name")).toContain("lowercase letters, digits and single hyphens")
        expect(why("no-manifest")).toContain("extension.json is missing")
        expect(why("not-json")).toContain("is not JSON")
        expect(why("old-api")).toContain("\"api\" is 2, and this Magerie runs api 1")
        expect(why("no-code")).toContain("extension.js is missing")
        expect(why("not-setup")).toContain("its default export is setup, a function")
        expect(why("twice")).toContain("the id \"a\" is added twice")
        expect(host.get("twice")?.problem?.where?.file).toBe("extension.js")
        expect(host.get("twice")?.problem?.where?.line).toBe(3)
        expect(why("bad-arg")).toContain("the types are number, text, switch")
        expect(why("no-run")).toContain("run is a function")
    })

    test("setup throwing names extension.js and its line", () => {
        const root = freshRoot()
        put(root, "throws", "export default function setup({ commands }) {\n    const x = 1\n    throw new Error(\"not ready\")\n}\n")
        const [ext] = new ExtensionHost({ root }).scan()
        expect(ext.status).toBe("broken")
        expect(ext.problem?.message).toBe("not ready")
        expect(ext.problem?.where?.file).toBe("extension.js")
        expect(ext.problem?.where?.line).toBe(3)
    })

    test("setup reaches no board: a board call at load fails, saying where the board is reached", () => {
        const root = freshRoot()
        put(root, "eager", "export default function setup({ board, commands }) {\n    board.add(\"noise\")\n}\n")
        const [ext] = new ExtensionHost({ root }).scan()
        expect(ext.status).toBe("broken")
        expect(ext.problem?.message).toContain("setup runs before any board is open")
    })

    test("setup that loops is stopped at the load limit", () => {
        const root = freshRoot()
        put(root, "spins", "export default function setup() {\n    for (;;) {}\n}\n")
        const [ext] = new ExtensionHost({ root, loadTimeoutMs: 200 }).scan()
        expect(ext.status).toBe("broken")
        expect(ext.problem?.message).toContain("ran past 0.2 s, the limit for a load")
    })

    test("a manifest field this Magerie does not read is a warning, and the extension loads", () => {
        const root = freshRoot()
        put(root, "later", SHEET, { name: "Later", version: "1.0.0", api: 1, asks: { exportTo: ["~/Game"] } })
        const [ext] = new ExtensionHost({ root }).scan()
        expect(ext.status).toBe("loaded")
        expect(ext.warnings).toEqual(["extension.json: \"asks\" is not a field this Magerie reads; it is left alone."])
    })

    test("a reload that fails keeps the last good commands, with the new problem; a fix clears it", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", SHEET)
        const host = new ExtensionHost({ root })
        host.scan()
        const events: string[] = []
        host.subscribe(e => events.push(`${e.kind} ${e.extension.id}`))
        put(root, "sprite-sheet", "export default function setup( {\n")
        const kept = host.load("sprite-sheet")
        expect(kept.status).toBe("loaded")
        expect(kept.commands.map(c => c.id)).toEqual(["sprite-sheet.packSheet"])
        expect(kept.problem?.message).toContain("SyntaxError")
        put(root, "sprite-sheet", SHEET.replace("Pack sprite sheet", "Pack sheet"))
        const fixed = host.load("sprite-sheet")
        expect(fixed.problem).toBeUndefined()
        expect(fixed.commands[0].label).toBe("Pack sheet")
        expect(events).toEqual(["broken sprite-sheet", "loaded sprite-sheet"])
    })

    test("list and check say which save is running: an AI that edits can tell whether its edit is the one that runs", () => {
        const root = freshRoot()
        const file = magerie.fs.join(root, "sprite-sheet", "extension.js")
        const savedAt = (): number => { const st = magerie.fs.stat(file); if (!st.ok) throw new Error(st.error.message); return st.value.modifiedAt }
        // The wall clock, hours to seconds: the time the person's editor saved it.
        const clock = (ms: number): string => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":") }
        put(root, "sprite-sheet", SHEET)
        const first = savedAt()
        const host = new ExtensionHost({ root })
        host.scan()
        const noKeys = { heldKey: () => null, holder: () => null } as unknown as ExtensionKeys
        const agents = extensionsForAgents(host, null as unknown as ExtensionRunner, noKeys)
        expect(agents.list().text.split("\n")[0]).toBe(`sprite-sheet  Test 1.0.0, loaded, from the save at ${clock(first)}`)
        expect(agents.check("sprite-sheet").text.split("\n").pop()).toBe("OK: 1 command. It is the version running.")

        // Saved, not yet reloaded: check reads the new one, and says the old one still runs.
        put(root, "sprite-sheet", SHEET.replace("Pack sprite sheet", "Pack sheet"))
        const second = savedAt()
        const waiting = agents.check("sprite-sheet").text.split("\n")
        expect(waiting[0]).toBe(`sprite-sheet  Test 1.0.0, loaded, from the save at ${clock(second)}`)
        expect(waiting.pop()).toBe(`OK: 1 command. Not running yet: the version running is from the save at ${clock(first)}. A save reloads it within a second; check again.`)
        host.load("sprite-sheet")
        expect(agents.check("sprite-sheet").text.split("\n").pop()).toBe("OK: 1 command. It is the version running.")

        // A save that does not load: the last good one runs, and both say from which save.
        put(root, "sprite-sheet", "export default function setup( {\n")
        host.load("sprite-sheet")
        // The parser stops past the unclosed call, at the end: line 2.
        expect(agents.list().text.split("\n")[0]).toBe(`sprite-sheet  Test 1.0.0, loaded, from the save at ${clock(second)}; the last change did not load, so the version before it runs: extension.js:2, SyntaxError: invalid property name`)
        expect(agents.check("sprite-sheet").text.split("\n").pop()).toBe(`It does not load. The version running is from the save at ${clock(second)}.`)
    })

    test("a change routes to its folder: an edit reloads it, a removed folder is forgotten", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", SHEET)
        const host = new ExtensionHost({ root })
        host.scan()
        put(root, "sprite-sheet", SHEET.replace("Pack sprite sheet", "Renamed"))
        host.changed(magerie.fs.join(root, "sprite-sheet", "extension.js"))
        expect(host.command("sprite-sheet.packSheet")?.label).toBe("Renamed")
        magerie.fs.deleteRecursive(magerie.fs.join(root, "sprite-sheet"))
        host.changed(magerie.fs.join(root, "sprite-sheet", "extension.js"))
        expect(host.get("sprite-sheet")).toBeUndefined()
        expect(host.command("sprite-sheet.packSheet")).toBeUndefined()
    })

    test("a change named by the root's real path routes too; a path beside the root does not", () => {
        // The temp dir is under /var, which is /private/var: FSEvents names the latter.
        const root = freshRoot()
        const real = magerie.fs.resolve(root)
        put(root, "sprite-sheet", SHEET)
        const host = new ExtensionHost({ root })
        host.scan()
        put(root, "sprite-sheet", SHEET.replace("Pack sprite sheet", "Renamed"))
        host.changed(magerie.fs.join(real, "sprite-sheet", "extension.js"))
        expect(host.command("sprite-sheet.packSheet")?.label).toBe("Renamed")
        put(root, "sprite-sheet", SHEET)
        host.changed(`${root}-other/sprite-sheet/extension.js`)
        expect(host.command("sprite-sheet.packSheet")?.label).toBe("Renamed")
    })

    test("scan forgets a folder that is gone", () => {
        const root = freshRoot()
        put(root, "one", SHEET)
        put(root, "two", SHEET)
        const host = new ExtensionHost({ root })
        expect(host.scan().map(e => e.id)).toEqual(["one", "two"])
        magerie.fs.deleteRecursive(magerie.fs.join(root, "one"))
        expect(host.scan().map(e => e.id)).toEqual(["two"])
    })
})

describe("extension host: run", () => {
    afterEach(cleanRoots)
    function loaded(source: string, id = "sprite-sheet", options: { runTimeoutMs?: number } = {}): ExtensionHost {
        const root = freshRoot()
        put(root, id, source)
        const host = new ExtensionHost({ root, ...options })
        host.scan()
        expect(host.get(id)?.status).toBe("loaded")
        return host
    }

    test("a run is one undo step named after its label, and undo takes it all back", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        const r = host.run("sprite-sheet.packSheet", { name: "hero_run" }, w.env(), w.board)
        expect(r.success).toBe(true)
        expect(r.undoSteps).toBe(1)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock", "Sheet 4"])
        expect(w.log.getState().undoLabel).toBe("Pack sprite sheet")
        w.log.undo()
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock"])
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("args take their defaults, a caller's override them, and each is checked", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        const value = (given: Record<string, unknown>) => {
            const r = host.run("sprite-sheet.packSheet", given, w.env(), w.board)
            return r.success ? (r.value as { args: unknown }).args : r.error?.message
        }
        expect(value({})).toEqual({ columns: 4, trim: true })
        expect(value({ columns: 8, name: "hero_run", trim: false })).toEqual({ columns: 8, name: "hero_run", trim: false })
        expect(value({ colums: 8 })).toBe("Pack sprite sheet: No arg \"colums\". Its args: columns, name, trim.")
        expect(value({ columns: "8" })).toBe("Pack sprite sheet: The arg \"columns\" is a number; it was given \"8\".")
        expect(value({ columns: 32 })).toBe("Pack sprite sheet: The arg \"columns\" is at most 16; it was given 32.")
        expect(value({ trim: "yes" })).toBe("Pack sprite sheet: The arg \"trim\" is true or false; it was given \"yes\".")
    })

    test("run receives the selection as nodes, by name and id", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        const r = host.run("sprite-sheet.packSheet", {}, w.env({ selection: [{ id: "noise-1", type: "noise", name: "Rock" }] }), w.board)
        expect(r.success).toBe(true)
        expect((r.value as { picked: string[] }).picked).toEqual(["Rock"])
    })

    test("a run that throws after changing the board leaves it as it was, names its line, and makes no step", () => {
        const w = boardWorld()
        const host = loaded("export default function setup({ board, commands }) {\n    commands.add({ id: \"half\", label: \"Half done\", run() {\n        board.add(\"noise\", { name: \"Left behind\" })\n        throw new Error(\"frame 3 is empty\")\n    } })\n}\n")
        const steps = w.log.getState().canUndo
        const r = host.run("sprite-sheet.half", {}, w.env(), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe("frame 3 is empty")
        expect(r.error?.where?.file).toBe("extension.js")
        expect(r.error?.where?.line).toBe(4)
        expect(r.undoSteps).toBe(0)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock"])
        expect(w.log.getState().canUndo).toBe(steps)
    })

    test("a run that changes nothing makes no undo step", () => {
        const w = boardWorld()
        const host = loaded("export default function setup({ board, commands }) {\n    commands.add({ id: \"look\", label: \"Look\", run() { return board.node(\"Rock\").type } })\n}\n")
        const r = host.run("sprite-sheet.look", {}, w.env(), w.board)
        expect(r.success).toBe(true)
        expect(r.value).toBe("noise")
        expect(r.undoSteps).toBe(0)
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("while the person is mid-stroke or mid-drag, no command runs and the board is untouched", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        const r = host.run("sprite-sheet.packSheet", {}, w.env({ busy: "The person is drawing or dragging: run it again when they let go." }), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe("The person is drawing or dragging: run it again when they let go.")
        expect(w.graph().nodes).toHaveLength(1)
        expect(w.log.getState().canUndo).toBe(false)
    })

    test("no file is written outside a folder the person allowed: exportImage and save are refused, naming the folder, and the board goes back", () => {
        const w = boardWorld()
        const dir = freshRoot()
        const out = magerie.fs.join(dir, `ext-export-${Date.now()}.png`)
        const folder = magerie.fs.resolve(dir)
        const host = loaded(`export default function setup({ board, exportImage, save, commands }) {
    commands.add({ id: "out", label: "Export", run() { board.add("noise"); exportImage("noise-1", ${JSON.stringify(out)}) } })
    commands.add({ id: "keep", label: "Save", run() { save(${JSON.stringify(out.replace(/\.png$/, ".mage"))}) } })
}
`)
        const r = host.run("sprite-sheet.out", {}, w.env(), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe(`exportImage: Test saves files only in a folder the person allowed, and ${folder} is not one.`)
        expect(r.error?.refused?.tool).toBe("export_image")
        expect(r.needsFolder).toBe(folder)
        expect(magerie.fs.exists(out)).toBe(false)
        expect(w.graph().nodes).toHaveLength(1)
        const s = host.run("sprite-sheet.keep", {}, w.env(), w.board)
        expect(s.error?.message).toBe(`save: Test saves files only in a folder the person allowed, and ${folder} is not one.`)
        expect(s.needsFolder).toBe(folder)
    })

    test("a command that loops forever is stopped at the run limit, and the board goes back", () => {
        const w = boardWorld()
        const host = loaded("export default function setup({ board, commands }) {\n    commands.add({ id: \"spin\", label: \"Spin\", run() { board.add(\"noise\"); for (;;) {} } })\n}\n", "sprite-sheet", { runTimeoutMs: 300 })
        const r = host.run("sprite-sheet.spin", {}, w.env(), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe("It ran past 0.3 s, the limit for a command, and was stopped.")
        expect(w.graph().nodes).toHaveLength(1)
    })

    test("a command past the memory cap is stopped, and its runtime leaves nothing behind", () => {
        const w = boardWorld()
        const host = loaded("export default function setup({ commands }) {\n    commands.add({ id: \"hog\", label: \"Hog\", run() { const keep = []; for (;;) keep.push(new Array(1e5).fill(1)) } })\n}\n")
        const r = host.run("sprite-sheet.hog", {}, w.env(), w.board)
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe(`It took more than ${MEMORY_LIMIT_BYTES / (1024 * 1024)} MB, the limit for an extension, and was stopped.`)
        expect(r.leftBytes).toBe(0)
    })

    test("each run starts fresh: module state does not carry from one run to the next", () => {
        const w = boardWorld()
        const host = loaded("let count = 0\nexport default function setup({ commands }) {\n    commands.add({ id: \"count\", label: \"Count\", run() { return ++count } })\n}\n")
        expect(host.run("sprite-sheet.count", {}, w.env(), w.board).value).toBe(1)
        expect(host.run("sprite-sheet.count", {}, w.env(), w.board).value).toBe(1)
    })

    test("a run names a missing extension or command, and the ones there are", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        expect(host.run("nope.packSheet", {}, w.env(), w.board).error?.message).toBe("No extension \"nope\" is loaded. Command ids are <extension>.<command>; loaded: sprite-sheet.")
        expect(host.run("sprite-sheet.pack", {}, w.env(), w.board).error?.message).toBe("The extension \"sprite-sheet\" has no command \"pack\". Its commands: sprite-sheet.packSheet.")
    })

    test("a run's cost: its time and its runtime's peak, freed whole", () => {
        const w = boardWorld()
        const host = loaded(SHEET)
        const r = host.run("sprite-sheet.packSheet", {}, w.env(), w.board)
        expect(r.success).toBe(true)
        expect(r.peakBytes ?? 0).toBeGreaterThan(0)
        expect(r.peakBytes ?? Infinity).toBeLessThan(4 * 1024 * 1024)
        expect(r.leftBytes).toBe(0)
        console.log(`[extension-cost] packSheet: ${r.ms} ms, peak ${((r.peakBytes ?? 0) / 1024).toFixed(0)} KB, ${r.calls} calls`)
    })

    test("the stories' commands cost a few ms and well under a MB a press, and free it all", () => {
        // Story A's command part (a seamless set in four colours, from the
        // node named Rock) and Story B's (a sheet from the selection; E's F5
        // is the same command on a key). Exports wait for the folder grant.
        const w = boardWorld()
        const root = freshRoot()
        put(root, "game-art", `export default function setup({ board, commands }) {
    commands.add({ id: "seamless", label: "Seamless set", args: { versions: { type: "number", default: 4, min: 1, max: 8 } }, run({ args }) {
        const rock = board.node("Rock")
        const shifted = board.add("tile", { name: "Half offset" })
        board.connect(rock, shifted)
        const seam = board.add("blend", { name: "Seam" })
        board.connect(shifted, seam)
        const mask = board.add("mask", { name: "Cross" })
        board.connect(seam, mask)
        const made = []
        for (let i = 0; i < args.versions; i++) {
            const v = board.add("hslAdjust", { name: "rock_0" + (i + 1) })
            board.connect(mask, v)
            made.push(v.id)
        }
        return made
    } })
    commands.add({ id: "flipbook", label: "A flipbook to pick", run() { return board.add("flipbook", { name: "Hero Run" }).id } })
    commands.add({ id: "sheet", label: "Pack sprite sheet", key: "F5", run({ selection }) {
        const grid = board.add("frameGrid", { name: "Sheet" })
        if (selection.length > 0) board.connect([selection[0], "out-frames"], grid)
        return grid.id
    } })
}
`)
        const host = new ExtensionHost({ root })
        const loadStart = Date.now()
        expect(host.scan()[0].status).toBe("loaded")
        const loadMs = Date.now() - loadStart
        const lines = [`load: ${loadMs} ms`]
        const flipbook = host.run("game-art.flipbook", {}, w.env(), w.board).value as string
        for (const [id, env] of [["game-art.seamless", w.env()], ["game-art.sheet", w.env({ selection: [{ id: flipbook, type: "flipbook", name: "Hero Run" }] })]] as const) {
            const r = host.run(id, {}, env, w.board)
            expect(r.error?.message ?? "").toBe("")
            expect(r.undoSteps).toBe(1)
            expect(r.peakBytes ?? Infinity).toBeLessThan(1024 * 1024)
            expect(r.leftBytes).toBe(0)
            lines.push(`${id}: ${r.ms} ms, peak ${((r.peakBytes ?? 0) / 1024).toFixed(0)} KB, ${r.calls} calls`)
        }
        console.log(`[extension-cost] ${lines.join("; ")}`)
    })
})

describe("extension runner: from a key, a slot or an agent", () => {
    afterEach(cleanRoots)

    /** A runner over `SHEET` on a fresh board, its cards kept. */
    function runnerWorld(): { w: Board; runner: ExtensionRunner; cards: ExtensionCard[]; setBusy(b: boolean): void; select(ids: string[]): void } {
        const w = boardWorld()
        const root = freshRoot()
        put(root, "sprite-sheet", SHEET)
        put(root, "broken-run", "export default function setup({ board, commands }) {\n    commands.add({ id: \"go\", label: \"Go\", run() {\n        board.add(\"noise\", { name: \"Left behind\" })\n        throw new Error(\"frame 3 is empty\")\n    } })\n}\n")
        const host = new ExtensionHost({ root })
        host.scan()
        const cards: ExtensionCard[] = []
        let busy = false
        let selected: string[] = []
        const runner = createExtensionRunner(host, {
            board: () => w.board,
            log: () => w.log,
            selection: () => w.graph().nodes.filter(n => selected.includes(n.id)).map(n => ({ id: n.id, type: n.type, name: n.label })),
            windowId: () => w.env().windowId,
            busy: () => busy,
            notify: (card) => { cards.push(card) },
        })
        return { w, runner, cards, setBusy: (b) => { busy = b }, select: (ids) => { selected = ids } }
    }

    test("a key's run is the board's last command, so Cmd+Alt+digit binds it with its args, and no card shows", () => {
        const { w, runner, cards, select } = runnerWorld()
        select(["noise-1"])
        const r = runner.run("sprite-sheet.packSheet", { columns: 8 }, "key")
        expect(r.success).toBe(true)
        expect((r.value as { picked: string[] }).picked).toEqual(["Rock"])
        expect(cards).toEqual([])
        const last = commandMemoryFor(w.log).last("board")
        expect(last?.name).toBe("extension:sprite-sheet.packSheet")
        expect(last?.title).toBe("Pack sprite sheet")
        expect(last?.params).toEqual({ columns: 8 })
        expect(extensionCommandOf(last!)).toBe("sprite-sheet.packSheet")
        expect(extensionCommandOf({ name: "board.align" })).toBe(null)
        // Undone, it is not the last command: a bind takes what is applied.
        w.log.undo()
        expect(commandMemoryFor(w.log).last("board")).toBe(null)
    })

    test("pressed mid-stroke: not run, the board untouched, and a card says to let go first", () => {
        const { w, runner, cards, setBusy } = runnerWorld()
        setBusy(true)
        const r = runner.run("sprite-sheet.packSheet", {}, "slot")
        expect(r.success).toBe(false)
        expect(r.error?.message).toBe(BUSY_FOR_PERSON)
        expect(w.graph().nodes.length).toBe(1)
        expect(w.log.getState().canUndo).toBe(false)
        expect(cards.map(c => [c.title, c.body, c.tone])).toEqual([["Pack sprite sheet", "Let go first, then press again.", "neutral"]])
        expect(cards[0].durationMs ?? 0).toBeGreaterThan(0)
        setBusy(false)
        expect(runner.run("sprite-sheet.packSheet", {}, "slot").success).toBe(true)
        expect(w.graph().nodes.length).toBe(2)
    })

    test("an agent's run mid-stroke is refused with its retry line, and shows no card", () => {
        const { w, runner, cards, setBusy } = runnerWorld()
        setBusy(true)
        const r = runner.run("sprite-sheet.packSheet", {}, "agent")
        expect(r.error?.message).toBe(BUSY_FOR_AGENT)
        expect(w.graph().nodes.length).toBe(1)
        expect(cards).toEqual([])
    })

    test("a run that throws puts the board back, and its card names the file, line and message", () => {
        const { w, runner, cards } = runnerWorld()
        const r = runner.run("broken-run.go", {}, "key")
        expect(r.success).toBe(false)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock"])
        expect(cards.map(c => [c.title, c.body, c.tone])).toEqual([["Go failed", "extension.js:4, frame 3 is empty", "error"]])
        expect(commandMemoryFor(w.log).last("board")).toBe(null)
        // An agent's failure is answered, not carded.
        runner.run("broken-run.go", {}, "agent")
        expect(cards.length).toBe(1)
    })
})

describe("extension folder grants: a write asks, and Allow runs it again", () => {
    afterEach(cleanRoots)

    const WRITER = `export default function setup({ board, writeFile, commands }) {
    commands.add({ id: "atlas", label: "Write atlas", args: { to: { type: "text" } }, run({ args }) {
        board.add("noise", { name: "Sheet" })
        writeFile(args.to, JSON.stringify({ frames: 8 }))
    } })
}
`

    test("a folder held takes the write and the folders under it; another extension's grant does not", () => {
        const w = boardWorld()
        const root = freshRoot()
        put(root, "atlas", WRITER)
        const art = magerie.fs.resolve(freshRoot())
        magerie.fs.mkdir(magerie.fs.join(art, "sheets"), true)
        let grants: ExtensionFolderGrant[] = [{ extension: "other", name: "Other", folder: art }]
        const host = new ExtensionHost({ root, grants: () => grants })
        host.scan()
        const to = magerie.fs.join(art, "sheets", "hero.json")
        const refused = host.run("atlas.atlas", { to }, w.env(), w.board)
        expect(refused.success).toBe(false)
        expect(refused.needsFolder).toBe(magerie.fs.join(art, "sheets"))
        expect(magerie.fs.exists(to)).toBe(false)
        grants = withGrant(grants, { extension: "atlas", name: "Test", folder: art })
        const ok = host.run("atlas.atlas", { to }, w.env(), w.board)
        expect(ok.error).toBeUndefined()
        expect(ok.files).toEqual([to])
        expect(ok.needsFolder).toBeUndefined()
        expect(magerie.fs.readFile(to).ok).toBe(true)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock", "Sheet"])
    })

    test("the grant list: a folder under one held adds nothing, a wider one takes its place, Remove takes one out", () => {
        const a: ExtensionFolderGrant = { extension: "atlas", name: "Atlas", folder: "/Users/me/Game/Art/sheets" }
        const wide: ExtensionFolderGrant = { ...a, folder: "/Users/me/Game/Art" }
        const once = withGrant([], a)
        expect(withGrant(once, a)).toEqual([a])
        expect(withGrant(once, wide)).toEqual([wide])
        expect(withGrant([wide], a)).toEqual([wide])
        expect(isGranted([wide], "atlas", "/Users/me/Game/Art/sheets/x.json")).toBe(true)
        // Opening: only a yes given to opening and saving (opens), not one from
        // before that saved only; that yes again takes its place.
        expect(isGranted([wide], "atlas", "/Users/me/Game/Art/x.png", "read")).toBe(false)
        expect(isGranted([{ ...wide, opens: true }], "atlas", "/Users/me/Game/Art/x.png", "read")).toBe(true)
        expect(isGranted([{ ...wide, opens: true }], "atlas", "/Users/me/Game/Art", "list")).toBe(true)
        expect(withGrant([wide, a], { ...a, opens: true })).toEqual([{ ...a, opens: true }, wide])
        expect(withGrant([{ ...wide, opens: true }], { ...a, opens: true })).toEqual([{ ...wide, opens: true }])
        expect(isGranted([wide], "atlas", "/Users/me/Game/Artwork/x.json")).toBe(false)
        expect(isGranted([wide], "other", "/Users/me/Game/Art/x.json")).toBe(false)
        // Windows paths: case and slashes do not matter.
        expect(isGranted([{ ...a, folder: "C:\\Users\\Me\\Art" }], "atlas", "c:/users/me/art/x.json")).toBe(true)
        expect(withoutGrant([wide, { ...a, extension: "other" }], "atlas", "/Users/me/Game/Art/")).toEqual([{ ...a, extension: "other" }])
    })

    /** A runner over WRITER whose asks are kept, and answered by `answer`. */
    function askWorld(canAsk: boolean) {
        const w = boardWorld()
        const root = freshRoot()
        put(root, "atlas", WRITER, { name: "Sprite Sheet", version: "1.0.0", api: 1 })
        const art = magerie.fs.resolve(freshRoot())
        let grants: ExtensionFolderGrant[] = []
        const host = new ExtensionHost({ root, grants: () => grants })
        host.scan()
        const cards: ExtensionCard[] = []
        const asks: ExtensionFolderAsk[] = []
        const runner = createExtensionRunner(host, {
            board: () => w.board, log: () => w.log, selection: () => [], windowId: () => w.env().windowId, busy: () => false,
            notify: (card) => { cards.push(card) },
            askFolder: (ask) => { if (canAsk) asks.push(ask); return canAsk },
        })
        /** What the dialog's Allow and Run Again does. */
        const allow = (ask: ExtensionFolderAsk) => { grants = withGrant(grants, { extension: ask.extension, name: ask.name, folder: ask.folder }); ask.again() }
        return { w, art, host, runner, cards, asks, allow, to: magerie.fs.join(art, "hero.json") }
    }

    test("a key's write outside its folders asks the person, with the real folder, and no failure card; Allow runs it again and it lands", () => {
        const { w, art, runner, cards, asks, allow, to } = askWorld(true)
        const r = runner.run("atlas.atlas", { to }, "key")
        expect(r.success).toBe(false)
        expect(asks.map(a => [a.extension, a.name, a.folder])).toEqual([["atlas", "Sprite Sheet", art]])
        expect(cards).toEqual([])
        expect(magerie.fs.exists(to)).toBe(false)
        expect(w.graph().nodes).toHaveLength(1)
        allow(asks[0])
        expect(magerie.fs.exists(to)).toBe(true)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Rock", "Sheet"])
        expect(w.log.getState().undoLabel).toBe("Write atlas")
        expect(asks).toHaveLength(1)
    })

    test("an agent's write outside its folders says it asked the person; with no one to ask, it says so, and a person gets a card", () => {
        const one = askWorld(true)
        const r = one.runner.run("atlas.atlas", { to: one.to }, "agent")
        expect(r.error?.message).toBe(`writeFile: Sprite Sheet saves files only in a folder the person allowed, and ${one.art} is not one. Asked the person to allow ${one.art}; if they do, it runs again.`)
        expect(one.asks).toHaveLength(1)
        const none = askWorld(false)
        const h = none.runner.run("atlas.atlas", { to: none.to }, "agent")
        expect(h.error?.message).toBe(`writeFile: Sprite Sheet saves files only in a folder the person allowed, and ${none.art} is not one. No one is at this board to allow it.`)
        none.runner.run("atlas.atlas", { to: none.to }, "key")
        expect(none.cards.map(c => [c.title, c.tone])).toEqual([["Write atlas failed", "error"]])
    })

    test("a write over a file that is there sends the old one to the Trash first, and says so on the person's key and to an agent", async () => {
        const one = askWorld(true)
        one.runner.run("atlas.atlas", { to: one.to }, "key")
        one.allow(one.asks[0])
        // Liveness: the grant holds and a new file is written, with no card.
        expect(magerie.fs.exists(one.to)).toBe(true)
        expect(one.cards).toEqual([])
        const trash = magerie.fs.join(magerie.fs.tempDir, "magerie-test-trash")
        const inTrash = (): string[] => {
            const list = magerie.fs.readDir(trash)
            return list.ok ? list.value.filter(e => e.name.endsWith("-hero.json")).map(e => (magerie.fs.readFile(magerie.fs.join(trash, e.name)) as { ok: true; value: string }).value) : []
        }
        const before = inTrash().length
        // The person's own file under the name an old output had.
        magerie.fs.writeFile(one.to, "mine")
        const r = one.runner.run("atlas.atlas", { to: one.to }, "key")
        expect(r.error).toBeUndefined()
        expect(r.replaced).toEqual([one.to])
        expect(JSON.parse((magerie.fs.readFile(one.to) as { ok: true; value: string }).value)).toEqual({ frames: 8 })
        expect(inTrash().slice(before)).toEqual(["mine"])
        expect(one.cards.map(c => [c.title, c.body, c.tone])).toEqual([["Write atlas", "Replaced hero.json (the old one is in the Trash).", "neutral"]])
        const noKeys = { heldKey: () => null, holder: () => null } as unknown as ExtensionKeys
        const a = await extensionsForAgents(one.host, one.runner, noKeys).run("atlas.atlas", { to: one.to })
        expect(a.ok).toBe(true)
        expect(a.text.split("\n").filter(l => l.includes("hero.json"))).toEqual([`Replaced ${one.to} (the old one is in the Trash)`])
        expect(inTrash().slice(before)).toEqual(["mine", "{\"frames\":8}"])
    })

    test("an agent's ask the person has not answered in time: its answer says so, and their Allow later still runs it", async () => {
        const one = askWorld(true)
        const noKeys = { heldKey: () => null, holder: () => null } as unknown as ExtensionKeys
        const agents = extensionsForAgents(one.host, one.runner, noKeys, { answerWaitMs: 30 })
        const a = await agents.run("atlas.atlas", { to: one.to })
        expect(a.ok).toBe(false)
        expect(a.text.split("\n")[0].endsWith(`Asked the person to allow ${one.art} and waited 30 ms; they have not answered yet. If they allow it, it runs again.`)).toBe(true)
        expect(one.asks).toHaveLength(1)
        one.allow(one.asks[0])
        expect(magerie.fs.exists(one.to)).toBe(true)
    })
})
