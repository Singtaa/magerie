// What an agent's `magerie extension new | list | check | run` answers (the
// mcp module's MCPExtensions, Part 8): the host's state in words a shell
// prints, and the same as data.

import type { MCPExtensionAnswer, MCPExtensions } from "../mcp"
import type { ExtensionHost } from "./host"
import { checkFolderName } from "./manifest"
import { STARTER_COMMAND, starterFiles } from "./starter"
import { askedLine } from "./runner"
import type { ExtensionAgentOptions, ExtensionArgSpec, ExtensionCommand, ExtensionInfo, ExtensionKeys, ExtensionProblem, ExtensionRunner, ExtensionRunResult, HeldKey } from "./types"

/** "extension.js:24, frame 3 is empty". */
function problemLine(p: ExtensionProblem): string {
    return p.where ? `${p.where.file}:${p.where.line}, ${p.message}` : p.message
}

/** "columns (number, default 4, 1 to 16)". */
function argLine(name: string, spec: ExtensionArgSpec): string {
    const parts: string[] = [spec.type]
    if (spec.default !== undefined) parts.push(`default ${JSON.stringify(spec.default)}`)
    if (spec.type === "number" && (spec.min !== undefined || spec.max !== undefined)) {
        parts.push(spec.min !== undefined && spec.max !== undefined ? `${spec.min} to ${spec.max}` : spec.min !== undefined ? `at least ${spec.min}` : `at most ${spec.max}`)
    }
    return `${name} (${parts.join(", ")})`
}

/** A save's time as the person's editor shows it: hours to seconds. */
function clock(ms: number): string {
    const d = new Date(ms)
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":")
}

/** "loaded", and from which save when that is known. */
function loadedLine(info: ExtensionInfo): string {
    return info.savedAt !== undefined ? `loaded, from the save at ${clock(info.savedAt)}` : "loaded"
}

/** One extension in words, and as data. `held` says who holds a command's
 *  default key, or null. */
function describe(info: ExtensionInfo, held: (c: ExtensionCommand) => HeldKey | null): { lines: string[]; data: Record<string, unknown> } {
    const name = info.manifest?.name ?? info.id
    const head = info.manifest ? `${info.id}  ${name} ${info.manifest.version}` : info.id
    const lines: string[] = []
    if (info.status === "broken") lines.push(`${head}, broken: ${problemLine(info.problem ?? { message: "it did not load." })}`)
    else if (info.problem) lines.push(`${head}, ${loadedLine(info)}; the last change did not load, so the version before it runs: ${problemLine(info.problem)}`)
    else lines.push(`${head}, ${loadedLine(info)}`)
    const commands = info.commands.map(c => {
        const h = c.key ? held(c) : null
        const key = !c.key ? "" : h ? `  (${c.key} is held by ${h.heldBy}, so it has no key)` : `  ${c.key}`
        lines.push(`  ${c.id}  ${c.label}${key}`)
        const args = Object.entries(c.args)
        if (args.length > 0) lines.push(`    args: ${args.map(([n, s]) => argLine(n, s)).join(", ")}`)
        return { id: c.id, label: c.label, ...(c.key ? { key: c.key } : {}), ...(h ? { keyHeldBy: h.heldBy } : {}), args: c.args }
    })
    for (const w of info.warnings) lines.push(`  warning: ${w}`)
    return {
        lines,
        data: {
            id: info.id, name, folder: info.dir, status: info.status,
            ...(info.manifest ? { version: info.manifest.version } : {}),
            ...(info.problem ? { problem: info.problem } : {}),
            ...(info.savedAt !== undefined ? { savedAt: info.savedAt } : {}),
            warnings: info.warnings, commands,
        },
    }
}

/** A text given for a number or a switch, as a shell gives every arg ("4",
 *  "true"), read as one; anything else as given, for the run to judge. */
function fromShell(command: ExtensionCommand, given: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(given)) {
        const spec = command.args[k]
        if (typeof v === "string" && spec?.type === "number" && v.trim() !== "" && Number.isFinite(Number(v))) out[k] = Number(v)
        else if (typeof v === "string" && spec?.type === "switch" && (v === "true" || v === "false")) out[k] = v === "true"
        else out[k] = v
    }
    return out
}

/** A run's answer: what it did, or why not, in words. */
function runText(label: string, r: ExtensionRunResult): string {
    if (!r.success) {
        // The host names the command in some reasons already ("Add noise: The arg ...").
        const why = problemLine(r.error ?? { message: "it failed." })
        const lines = [`${label} failed: ${why.startsWith(`${label}: `) ? why.slice(label.length + 2) : why}`]
        if (r.error?.refused) lines.push(`The refused call: ${r.error.refused.tool} ${JSON.stringify(r.error.refused.args)}`)
        if (r.calls > 0) lines.push("The board is as it was, and it wrote no file.")
        for (const c of r.console) lines.push(`console.${c.level}: ${c.text}`)
        return lines.join("\n")
    }
    const lines = [`${label}: done. ${r.undoSteps > 0 ? `One undo step, "${r.undoLabel}".` : "It changed nothing on the board."}`]
    for (const f of r.files) lines.push(r.replaced?.includes(f) ? `Replaced ${f} (the old one is in the Trash)` : `Wrote ${f}`)
    if (r.value !== undefined && r.value !== null) lines.push(`Returned ${JSON.stringify(r.value)}`)
    for (const c of r.console) lines.push(`console.${c.level}: ${c.text}`)
    const kb = r.peakBytes !== undefined ? `, ${Math.ceil(r.peakBytes / 1024)} KB at most` : ""
    lines.push(`${r.ms} ms, ${r.calls} calls into the app${kb}.`)
    return lines.join("\n")
}

/** How long an agent's run that asked waits for the person's answer: under
 *  the shell's 45 s a call, with room for the run their Allow starts. */
const AGENT_ANSWER_WAIT_MS = 40_000

function answerOf(label: string, r: ExtensionRunResult): MCPExtensionAnswer {
    return { ok: r.success, text: runText(label, r), data: { ...r } }
}

export function extensionsForAgents(host: ExtensionHost, runner: ExtensionRunner, keys: ExtensionKeys, options: ExtensionAgentOptions = {}): MCPExtensions {
    const fail = (text: string, data: Record<string, unknown> = {}): MCPExtensionAnswer => ({ ok: false, text, data: { error: text, ...data } })
    const missing = (id: string): string => `No extension "${id}" in ${host.root}. magerie extension list shows them; magerie extension new ${id} starts one.`

    return {
        list() {
            const all = host.list()
            if (all.length === 0) {
                return { ok: true, text: `No extensions yet in ${host.root}. Start one: magerie extension new <name>.`, data: { folder: host.root, extensions: [] } }
            }
            const each = all.map(info => describe(info, c => keys.heldKey(c.id)))
            return { ok: true, text: [...each.flatMap(e => e.lines), `(${host.root})`].join("\n"), data: { folder: host.root, extensions: each.map(e => e.data) } }
        },

        check(id) {
            const bad = checkFolderName(id)
            if (bad) return fail(bad)
            if (!magerie.fs.exists(magerie.fs.join(host.root, id))) return fail(missing(id))
            const { info, running, runsThis } = host.check(id)
            // A key a command asks for, and who would hold it now.
            const described = describe(info, c => c.key ? keys.holder(c.id, c.key) : null)
            const ok = info.status === "loaded"
            const count = info.commands.length
            const from = running?.savedAt !== undefined ? ` from the save at ${clock(running.savedAt)}` : ""
            // Whether the version read is the one that runs: an edit is not
            // running until its reload lands.
            const runs = runsThis ? " It is the version running."
                : !running ? " Nothing of it runs yet."
                : ok ? ` Not running yet: the version running is${from}. A save reloads it within a second; check again.`
                : ` The version running is${from}.`
            const verdict = (ok ? `OK: ${count === 1 ? "1 command" : `${count} commands`}.` : "It does not load.") + runs
            return { ok, text: [...described.lines, verdict].join("\n"), data: { ...described.data, running: running ? { ...(running.savedAt !== undefined ? { savedAt: running.savedAt } : {}) } : null, runsThis } }
        },

        create(id) {
            const bad = checkFolderName(id)
            if (bad) return fail(bad)
            const dir = magerie.fs.join(host.root, id)
            if (magerie.fs.exists(dir)) return fail(`There is a folder "${id}" already: ${dir}. Pick another name, or edit that one.`)
            const made = magerie.fs.mkdir(dir, true)
            if (!made.ok) return fail(`Could not make ${dir}: ${made.error.message}`)
            const files = starterFiles(id)
            for (const f of files) {
                const w = magerie.fs.writeFile(magerie.fs.join(dir, f.file), f.text)
                if (!w.ok) return fail(`Could not write ${f.file} in ${dir}: ${w.error.message}`)
            }
            // Loaded now, not when the watcher next looks: a run may follow at once.
            const info = host.load(id)
            if (info.status !== "loaded") return fail(`Made ${dir}, but it does not load: ${problemLine(info.problem ?? { message: "?" })}`, { folder: dir })
            const command = `${id}.${STARTER_COMMAND}`
            return {
                ok: true,
                text: [
                    `Made ${dir}: ${files.map(f => f.file).join(", ")}.`,
                    `Its command: ${command}. Run it: magerie extension run ${command} scale=12`,
                    "Edit extension.js; a save reloads it. The guide: magerie read magerie://docs/extensions",
                ].join("\n"),
                data: { folder: dir, files: files.map(f => magerie.fs.join(dir, f.file)), commands: info.commands.map(c => c.id) },
            }
        },

        run(commandId, given) {
            const command = host.command(commandId)
            if (!command) {
                const dot = commandId.indexOf(".")
                if (dot < 0) return fail(`A command is <extension>.<command>, such as sprite-sheet.packSheet; "${commandId}" has no dot. magerie extension list shows them.`)
                const ext = host.get(commandId.slice(0, dot))
                if (!ext) return fail(missing(commandId.slice(0, dot)))
                if (ext.status === "broken") return fail(`${ext.manifest?.name ?? ext.id} did not load: ${problemLine(ext.problem ?? { message: "?" })}`)
                const has = ext.commands.map(c => c.id)
                return fail(`${ext.manifest?.name ?? ext.id} has no command "${commandId}". ${has.length > 0 ? `Its commands: ${has.join(", ")}.` : "It has no commands."}`)
            }
            const r = runner.run(commandId, fromShell(command, given), "agent")
            const { answer, ...plain } = r
            if (!answer || plain.needsFolder === undefined) return answerOf(command.label, plain)
            // It asked the person: the answer waits for theirs, a while.
            const folder = plain.needsFolder
            const saying = (then: string): ExtensionRunResult => ({
                ...plain,
                error: { ...(plain.error ?? { message: "" }), message: (plain.error?.message ?? "").replace(askedLine(folder), then) },
            })
            const waitMs = options.answerWaitMs ?? AGENT_ANSWER_WAIT_MS
            const waited = waitMs >= 1000 ? `${Math.round(waitMs / 1000)} s` : `${waitMs} ms`
            return new Promise<MCPExtensionAnswer>(resolve => {
                const timer = setTimeout(() => {
                    resolve(answerOf(command.label, saying(`Asked the person to allow ${folder} and waited ${waited}; they have not answered yet. If they allow it, it runs again.`)))
                }, waitMs)
                answer.then(a => {
                    clearTimeout(timer)
                    if (!a.allowed) { resolve(answerOf(command.label, saying(`Asked the person to allow ${folder}: they did not.`))); return }
                    const { answer: _again, ...rerun } = a.rerun
                    const said = answerOf(command.label, rerun)
                    resolve({ ...said, text: `Asked the person to allow ${folder}: they did, and it ran again.\n${said.text}` })
                })
            })
        },
    }
}
