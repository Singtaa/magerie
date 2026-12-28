// The extension host (README.md): finds each folder under the extensions
// folder, loads it, and runs its commands. Every load and every run is a
// fresh sandboxed JS context with a runtime of its own (mcp runSandboxed,
// magerie.script.run with memoryLimitBytes), freed when the call ends, so
// no extension holds memory between calls.

import { runSandboxed, SCRIPT_TOOLS } from "../mcp"
import type { SandboxOutcome, SandboxSpec } from "../mcp"
import type { ExtensionFolderGrant } from "../settings"
import { checkArgSpecs, resolveArgs } from "./args"
import { isGranted } from "./grants"
import { checkFolderName, readManifest } from "./manifest"
import { SOURCE_FILE } from "./names"
import { EXTENSION_PRELUDE } from "./prelude"
import type { ExtensionBoard, ExtensionCheck, ExtensionCommand, ExtensionEvent, ExtensionHostOptions, ExtensionInfo, ExtensionProblem, ExtensionRunEnv, ExtensionRunResult } from "./types"

/** The cap on each call's own runtime. */
export const MEMORY_LIMIT_BYTES = 64 * 1024 * 1024
/** Wall clock for a load: setup only adds commands. */
const LOAD_TIMEOUT_MS = 2_000
/** Wall clock for a run. A run is synchronous on the app's thread, so the
 *  app waits for it: past this it stops, and the board goes back. */
const RUN_TIMEOUT_MS = 10_000
/** The most calls into the app a run makes, as a build script's default. */
const MAX_CALLS = 20_000

const NO_BOARD = "setup runs before any board is open: it only adds commands. Reach the board from a command's run."

interface Loaded {
    info: ExtensionInfo
    /** The source of the last good load: what a run evaluates. */
    source: string | null
}

function problemOf(outcome: SandboxOutcome): ExtensionProblem {
    const e = outcome.error
    return { message: e?.message ?? "It failed.", ...(e?.where ? { where: e.where } : {}) }
}

export class ExtensionHost {
    readonly root: string
    private readonly loadTimeoutMs: number
    private readonly runTimeoutMs: number
    private readonly grants: () => readonly ExtensionFolderGrant[]
    private readonly extensions = new Map<string, Loaded>()
    private readonly listeners = new Set<(event: ExtensionEvent) => void>()
    private watcher: { unsubscribe(): void } | null = null

    constructor(options: ExtensionHostOptions = {}) {
        this.root = options.root ?? magerie.fs.extensionsDir
        this.loadTimeoutMs = options.loadTimeoutMs ?? LOAD_TIMEOUT_MS
        this.grants = options.grants ?? (() => [])
        this.runTimeoutMs = options.runTimeoutMs ?? RUN_TIMEOUT_MS
    }

    /** Every extension, by folder name. */
    list(): ExtensionInfo[] {
        return [...this.extensions.values()].map(e => e.info).sort((a, b) => a.id.localeCompare(b.id))
    }

    get(id: string): ExtensionInfo | undefined {
        return this.extensions.get(id)?.info
    }

    /** The command of this id (`<extension>.<command>`) a loaded extension holds. */
    command(commandId: string): ExtensionCommand | undefined {
        const dot = commandId.indexOf(".")
        if (dot < 0) return undefined
        return this.extensions.get(commandId.slice(0, dot))?.info.commands.find(c => c.id === commandId)
    }

    subscribe(listener: (event: ExtensionEvent) => void): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    private emit(event: ExtensionEvent): void {
        for (const l of [...this.listeners]) l(event)
    }

    /** Loads every folder under the root, and forgets the ones gone. */
    scan(): ExtensionInfo[] {
        const seen = new Set<string>()
        const dir = magerie.fs.readDir(this.root)
        if (dir.ok) {
            for (const entry of dir.value) {
                if (!entry.isDirectory || entry.name.startsWith(".")) continue
                seen.add(entry.name)
                this.load(entry.name)
            }
        }
        for (const id of [...this.extensions.keys()]) if (!seen.has(id)) this.remove(id)
        return this.list()
    }

    /** Loads (or reloads) the folder `id`. A reload that fails keeps the last
     *  good version's commands, with the new problem beside them. */
    load(id: string): ExtensionInfo {
        const dir = magerie.fs.join(this.root, id)
        const before = this.extensions.get(id)
        const read = this.read(id, dir)
        const lastGood = before && before.source !== null ? before : null
        let loaded: Loaded
        if (read.ok) {
            loaded = { info: read.info, source: read.source }
        } else if (lastGood) {
            loaded = { info: { ...lastGood.info, problem: read.problem, warnings: read.warnings }, source: lastGood.source }
        } else {
            loaded = { info: { id, dir, status: "broken", commands: [], problem: read.problem, warnings: read.warnings, ...(read.manifest ? { manifest: read.manifest } : {}) }, source: null }
        }
        this.extensions.set(id, loaded)
        this.emit({ kind: loaded.info.problem ? "broken" : "loaded", extension: loaded.info })
        return loaded.info
    }

    /** Reads the folder `id` afresh, as a load would, and keeps nothing:
     *  no command changes, no listener hears of it. Says beside it which
     *  version runs, so an edit can be told apart from the one running. */
    check(id: string): ExtensionCheck {
        const dir = magerie.fs.join(this.root, id)
        const read = this.read(id, dir)
        const now = this.extensions.get(id)
        const running = now && now.source !== null ? now : null
        const info: ExtensionInfo = read.ok ? read.info
            : { id, dir, status: "broken", commands: [], problem: read.problem, warnings: read.warnings, ...(read.manifest ? { manifest: read.manifest } : {}) }
        return { info, running: running ? running.info : null, runsThis: read.ok && running !== null && running.source === read.source }
    }

    /** Forgets the folder `id` and its commands. */
    remove(id: string): void {
        const gone = this.extensions.get(id)
        if (!gone) return
        this.extensions.delete(id)
        this.emit({ kind: "removed", extension: gone.info })
    }

    private read(id: string, dir: string):
        | { ok: true; info: ExtensionInfo; source: string }
        | { ok: false; problem: ExtensionProblem; warnings: string[]; manifest?: ExtensionInfo["manifest"] } {
        const badName = checkFolderName(id)
        if (badName) return { ok: false, problem: { message: badName }, warnings: [] }
        const m = readManifest(dir)
        if (!m.ok) return { ok: false, problem: { message: m.error }, warnings: [] }
        const file = magerie.fs.join(dir, SOURCE_FILE)
        const text = magerie.fs.exists(file) ? magerie.fs.readFile(file) : null
        if (!text || !text.ok) {
            return { ok: false, manifest: m.manifest, warnings: m.warnings, problem: { message: text ? `${SOURCE_FILE} could not be read: ${text.error.message}` : `${SOURCE_FILE} is missing. It is an ES module: export default function setup({ commands }) { ... }.` } }
        }
        const outcome = this.sandbox(dir, text.value, { extension: { mode: "load" } }, "", null, this.loadTimeoutMs, "", this.caller(id, m.manifest.name))
        if (!outcome.success) return { ok: false, manifest: m.manifest, warnings: m.warnings, problem: problemOf(outcome) }
        const added = ((outcome.value as { commands?: unknown } | null)?.commands ?? []) as Array<{ id: string; label: string; key?: string; args?: unknown }>
        const commands: ExtensionCommand[] = []
        for (const c of added) {
            const args = checkArgSpecs(c.id, c.args)
            if (!args.ok) return { ok: false, manifest: m.manifest, warnings: m.warnings, problem: { message: args.error } }
            commands.push({ id: `${id}.${c.id}`, localId: c.id, label: c.label, ...(c.key !== undefined ? { key: c.key } : {}), args: args.args })
        }
        const stat = magerie.fs.stat(file)
        const savedAt = stat.ok ? { savedAt: stat.value.modifiedAt } : {}
        return { ok: true, source: text.value, info: { id, dir, status: "loaded", manifest: m.manifest, commands, warnings: m.warnings, ...savedAt } }
    }

    /** This extension as access() asks for its paths: beyond its own folder,
     *  only in a folder the person allowed (opening only where that yes opens). */
    private caller(id: string, name: string): NonNullable<SandboxSpec["extension"]> {
        return { name, granted: (path, mode) => isGranted(this.grants(), id, path, mode) }
    }

    private sandbox(dir: string, source: string, start: Record<string, unknown>, undoLabel: string, board: ExtensionBoard | null, timeoutMs: number, windowId: string, extension: NonNullable<SandboxSpec["extension"]>): SandboxOutcome {
        const seconds = timeoutMs / 1000
        return runSandboxed({
            source,
            name: SOURCE_FILE,
            undoLabel,
            dir,
            args: [],
            timeoutMs,
            maxCalls: MAX_CALLS,
            windowId,
            module: true,
            prelude: EXTENSION_PRELUDE,
            start,
            memoryLimitBytes: MEMORY_LIMIT_BYTES,
            tools: board ? SCRIPT_TOOLS : [],
            noBoard: NO_BOARD,
            pastTime: board
                ? `It ran past ${seconds} s, the limit for a command, and was stopped.`
                : `setup ran past ${seconds} s, the limit for a load, and was stopped. setup only adds commands; the work goes in each run.`,
            pastCalls: (max) => `It made more than ${max} calls into the app, the limit for a command, and was stopped.`,
            pastMemory: `It took more than ${MEMORY_LIMIT_BYTES / (1024 * 1024)} MB, the limit for an extension, and was stopped.`,
            extension,
        }, board?.ctx ?? null, board?.tools ?? [], board?.resources ?? [])
    }

    /** Runs a command against a board, as one undo step named after its
     *  label, or none. `given` holds the caller's args; the rest take their
     *  defaults. A failure leaves the board as it was. */
    run(commandId: string, given: Record<string, unknown>, env: ExtensionRunEnv, board: ExtensionBoard): ExtensionRunResult {
        const started = Date.now()
        const failed = (message: string, label = ""): ExtensionRunResult => ({
            success: false, commandId, undoSteps: 0, undoLabel: label, files: [], console: [], calls: 0, ms: Date.now() - started, error: { message },
        })
        const dot = commandId.indexOf(".")
        const ext = dot > 0 ? this.extensions.get(commandId.slice(0, dot)) : undefined
        if (!ext) {
            const ids = this.list().map(e => e.id)
            return failed(`No extension "${dot > 0 ? commandId.slice(0, dot) : commandId}" is loaded. Command ids are <extension>.<command>${ids.length > 0 ? `; loaded: ${ids.join(", ")}` : ""}.`)
        }
        const command = ext.info.commands.find(c => c.id === commandId)
        if (!command || ext.source === null) {
            if (ext.source === null) return failed(`The extension "${ext.info.id}" did not load: ${ext.info.problem?.message ?? "it is broken"}`)
            return failed(`The extension "${ext.info.id}" has no command "${commandId.slice(dot + 1)}". Its commands: ${ext.info.commands.map(c => c.id).join(", ") || "none"}.`)
        }
        if (env.busy !== null) return failed(env.busy, command.label)
        const args = resolveArgs(command.args, given)
        if (!args.ok) return failed(`${command.label}: ${args.error}`, command.label)

        // Each write is checked against the person's grants; the first one
        // outside them stops the run, and its folder is the one to ask for.
        const outcome = this.sandbox(ext.info.dir, ext.source,
            { extension: { mode: "run", command: command.localId, args: args.args, selection: env.selection } },
            command.label, board, this.runTimeoutMs, env.windowId, this.caller(ext.info.id, ext.info.manifest?.name ?? ext.info.id))
        return {
            success: outcome.success,
            commandId,
            ...(outcome.success ? { value: outcome.value ?? null } : {}),
            undoSteps: outcome.undoSteps,
            undoLabel: command.label,
            files: outcome.files,
            ...(outcome.replaced ? { replaced: outcome.replaced } : {}),
            console: outcome.console,
            calls: outcome.calls,
            ms: outcome.ms,
            ...(outcome.peakBytes !== undefined ? { peakBytes: outcome.peakBytes, leftBytes: outcome.leftBytes } : {}),
            ...(outcome.success ? {} : { error: { ...problemOf(outcome), ...(outcome.error?.refused ? { refused: outcome.error.refused } : {}) } }),
            ...(outcome.needsFolder !== undefined ? { needsFolder: outcome.needsFolder } : {}),
        }
    }

    /** Watches the root: a change in a folder reloads that extension, a new
     *  folder loads, a removed one is forgotten. Makes the root if it is
     *  missing, so there is a folder to watch and to put extensions in. */
    watch(): void {
        if (this.watcher) return
        if (!magerie.fs.exists(this.root)) magerie.fs.mkdir(this.root, true)
        this.watcher = magerie.fs.watch(this.root, (event) => this.changed(event.path), { recursive: true, debounce: 150 })
    }

    unwatch(): void {
        this.watcher?.unsubscribe()
        this.watcher = null
    }

    /** A change at `path`: the folder it is in, reloaded or forgotten. The
     *  watcher may name the root's real path (macOS's /var is /private/var,
     *  and a person's ~/.magerie may be a link), so either form is the root. */
    changed(path: string): void {
        const trim = (p: string) => p.replace(/[\\/]+$/, "")
        const roots = [trim(this.root), trim(magerie.fs.resolve(this.root))]
        const root = roots.find(r => path === r || path.startsWith(r + "/") || path.startsWith(r + "\\"))
        const rest = root !== undefined ? path.slice(root.length).replace(/^[\\/]+/, "") : ""
        const id = rest.split(/[\\/]/)[0]
        if (!id || id.startsWith(".")) return
        const dir = magerie.fs.join(this.root, id)
        const stat = magerie.fs.stat(dir)
        if (stat.ok && stat.value.isDirectory) this.load(id)
        else this.remove(id)
    }
}
