#!/usr/bin/env node
// check-key-overlaps.mjs: no two keys share a chord by accident (hotkeys
// review 6.4).
//
// The static key table: every app command in its scope (registerAppCommands),
// every declared key (each keys.ts: a node's in node:<type>, a member or edit
// mode's in its scopes) and every callback key under js/src (useShortcut,
// registerCallbackShortcut, with a literal chord and scope). Two keys on one
// chord overlap when they meet by keybindings' chordMeeting, the rule the
// Shortcuts page reads: in one scope, in board and app (both always up), or
// in two kinds of scope that stack, where the upper one takes the key while
// it is up. Two of a kind (two node types, two edit modes) are apart. Each
// overlap needs an entry in scripts/key-overlaps.json saying why it is meant:
// { chord, upper, lower, reason }, where upper and lower name a scope, a kind
// ("edit:*"), any scope ("*") or a list of these (one key over several
// scopes); a clash, where one key never runs, needs
// an entry naming both scopes. The table is read twice: for the Mac, and for
// Windows (Cmd is Ctrl, and a key's chordWindows).
//
// Usage:
//   node scripts/check-key-overlaps.mjs --check   exit 1 on an overlap with no entry, an entry nothing needs, a command id declared twice or run by name and never registered
//   node scripts/check-key-overlaps.mjs --list    print every overlap and the entry that covers it

import { readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = join(ROOT, "js", "src")
const ALLOWLIST = join(ROOT, "scripts", "key-overlaps.json")
// The provider and its docs, and the prototypes, which the app never mounts.
const SKIP_DIRS = new Set([join(SRC, "keybindings"), join(SRC, "examples")])

function walk(dir, pick, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name)
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(p)) walk(p, pick, out) }
        else if (pick(entry.name)) out.push(p)
    }
    return out
}

// --- The modules: app commands, chordMeeting, normalizeShortcut, each keys.ts

async function loadModules(keyFiles) {
    const esbuild = createRequire(join(ROOT, "js", "package.json"))("esbuild")
    const lines = [
        `export { registerAppCommands, CMD } from "./commands/app-commands"`,
        `export { chordMeeting } from "./keybindings/scopeStack"`,
        `export { normalizeShortcut } from "./keybindings/utils"`,
        ...keyFiles.map((f, i) => `export * as keys${i} from "./${relative(SRC, f).replace(/\\/g, "/").replace(/\.ts$/, "")}"`),
    ]
    const built = await esbuild.build({
        stdin: { contents: lines.join("\n"), resolveDir: SRC, loader: "ts" },
        bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent",
    })
    return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`)
}

// --- Bindings: { chord, chordWindows?, scope, owner, unit }: two keys of one
// unit (a command, or a file's callbacks) never count as an overlap.

function commandBindings(registerAppCommands) {
    const regs = []
    registerAppCommands({ register: (r) => regs.push(r) })
    const out = []
    for (const r of regs) {
        if (!r.shortcut) continue
        const scopes = r.scopes?.length ? r.scopes : [r.scope ?? "app"]
        const chords = [r.shortcut, ...(r.bound && r.fixed ? r.alsoShortcuts ?? [] : [])]
        for (const scope of scopes) for (const chord of chords) out.push({ chord, scope, owner: r.type, unit: r.type })
    }
    return out
}

// As node-graph/nodeKeys.ts registers them: a node's keys in node:<type>,
// any other table's in its scopes; a fixed key's alsoChords beside its chord.
function declaredBindings(file, mod, errors) {
    const where = relative(ROOT, file)
    const out = []
    for (const table of tablesOf(mod)) {
        let nodeScope
        if (mod.keyTable === table) {
            const type = dirname(file).split(/[\\/]/).pop()
            if (table.keys.some((k) => !k.command.startsWith(`${type}.`))) {
                errors.push(`${where}: a node's keys.ts sits in its type's folder and names its commands <type>.<name>; "${type}" does not match every command`)
                continue
            }
            nodeScope = `node:${type}`
        }
        for (const key of table.keys) {
            const scopes = key.scopes ?? (nodeScope ? [nodeScope] : table.scopes ?? ["app"])
            const also = key.fixed ? key.alsoChords ?? [] : []
            for (const scope of scopes) {
                out.push({ chord: key.chord, chordWindows: key.chordWindows, scope, owner: key.command, unit: key.command })
                for (const chord of also) out.push({ chord, scope, owner: key.command, unit: key.command })
            }
        }
    }
    return out
}

/** The call's argument text, from its open paren to the matching close. */
function callText(text, open) {
    let depth = 0
    let quote = null
    for (let i = open; i < text.length; i++) {
        const c = text[i]
        if (quote) {
            if (c === "\\") i++
            else if (c === quote) quote = null
            continue
        }
        if (c === "\"" || c === "'" || c === "`") quote = c
        else if (c === "(") depth++
        else if (c === ")" && --depth === 0) return text.slice(open + 1, i)
    }
    return null
}

/** `for (const [name, ...] of rows)` above the call, over a literal array of
 *  tuples: the first string of each row. */
function loopChords(before, name) {
    const loops = [...before.matchAll(new RegExp(`for\\s*\\(const\\s*\\[\\s*${name}\\b[^\\]]*\\]\\s*of\\s+(\\w+)\\)`, "g"))]
    if (!loops.length) return null
    const rows = loops[loops.length - 1][1]
    const decl = before.match(new RegExp(`const\\s+${rows}\\b[^\\n]*?=\\s*\\[`))
    if (!decl) return null
    const start = decl.index + decl[0].length - 1
    let depth = 0
    for (let i = start; i < before.length; i++) {
        if (before[i] === "[") depth++
        else if (before[i] === "]" && --depth === 0) {
            const chords = [...before.slice(start + 1, i).matchAll(/\[\s*"([^"]+)"/g)].map((m) => m[1])
            return chords.length ? chords : null
        }
    }
    return null
}

/** `scope: "..."` in the options, or in the `const name = { ... }` they
 *  name or spread. */
function optionScope(args, text) {
    const lit = args.match(/\bscope:\s*"([^"]+)"/)
    if (lit) return lit[1]
    const named = args.match(/\.\.\.(\w+)/) ?? args.match(/,\s*(\w+)\s*$/)
    if (!named) return null
    const obj = text.match(new RegExp(`const\\s+${named[1]}\\s*=\\s*\\{([^}]*)\\}`))
    return obj?.[1].match(/\bscope:\s*"([^"]+)"/)?.[1] ?? null
}

function callbackBindings(errors) {
    const out = []
    for (const file of walk(SRC, (n) => /\.tsx?$/.test(n) && !n.endsWith(".d.ts"))) {
        const text = readText(file)
        for (const m of text.matchAll(/\b(useShortcut|registerCallbackShortcut)\(/g)) {
            const lineStart = text.lastIndexOf("\n", m.index) + 1
            if (/^\s*(\/\/|\*|\/\*)/.test(text.slice(lineStart, m.index))) continue
            const line = text.slice(0, m.index).split("\n").length
            const where = `${relative(ROOT, file).replace(/\\/g, "/")}:${line}`
            const args = callText(text, m.index + m[0].length - 1)
            let chords = null
            if (m[1] === "useShortcut") {
                const lit = args?.match(/^\s*"([^"]+)"/)
                const ident = args?.match(/^\s*(\w+)\s*,/)
                chords = lit ? [lit[1]] : ident ? loopChords(text.slice(0, m.index), ident[1]) : null
            } else {
                const lit = args?.match(/\bshortcut:\s*"([^"]+)"/)
                const ident = args?.match(/\bshortcut(?::\s*(\w+))?\s*[,}]/)
                chords = lit ? [lit[1]] : ident ? loopChords(text.slice(0, m.index), ident[1] ?? "shortcut") : null
            }
            const scope = args ? optionScope(args, text) : null
            if (!chords || !scope) {
                errors.push(`${where}: cannot read this key's ${chords ? "scope" : "chord"}. Write the chord as a string literal (or a for-of over a literal array of [chord, ...] rows) and the scope as scope: "<id>" in the options, or in a const object they name`)
                continue
            }
            // One file's keys are one owner: Delete beside Backspace, Cmd+D
            // beside Ctrl+D, one handler.
            for (const chord of chords) out.push({ chord, scope, owner: where, unit: relative(ROOT, file) })
        }
    }
    return out
}

// --- Command ids

const tablesOf = (mod) => [...(mod.keyTable ? [mod.keyTable] : []), ...(mod.keyTables ?? [])]

/** Every registered id with where each of its rows is: the app's commands
 *  and each keys.ts row. */
function registeredIds(mod, keyFiles) {
    const ids = new Map()
    const add = (id, where) => ids.set(id, [...(ids.get(id) ?? []), where])
    mod.registerAppCommands({ register: (r) => add(r.type, "js/src/commands/app-commands.ts") })
    keyFiles.forEach((f, i) => {
        for (const table of tablesOf(mod[`keys${i}`])) for (const key of table.keys) add(key.command, relative(ROOT, f).replace(/\\/g, "/"))
    })
    return ids
}

/** The registry keeps one row an id: a second one's key never runs, and an
 *  id run by name that nothing registers does nothing. */
function checkIds(mod, keyFiles, errors) {
    const ids = registeredIds(mod, keyFiles)
    for (const [id, where] of ids) {
        if (where.length > 1) errors.push(`Command "${id}" is declared ${where.length} times (${where.join(", ")}): the registry keeps the first, so the others' keys never run. Give each its own id`)
    }
    const known = new Set(ids.keys())
    const files = walk(SRC, (n) => /\.tsx?$/.test(n) && !n.endsWith(".d.ts")).map((file) => ({ file, text: readText(file) }))
    // Registered only on some builds (Send Feedback, Remove Command Line).
    for (const { text } of files) {
        if (!text.includes("registry.register(")) continue
        for (const m of text.matchAll(/\btype:\s*(?:"([^"]+)"|CMD\.(\w+))/g)) known.add(m[1] ?? mod.CMD[m[2]])
    }
    let runs = 0
    for (const { file, text } of files) {
        for (const m of text.matchAll(/\brunCommand\(/g)) {
            const lineStart = text.lastIndexOf("\n", m.index) + 1
            if (/^\s*(\/\/|\*|\/\*)/.test(text.slice(lineStart, m.index))) continue
            const args = callText(text, m.index + m[0].length - 1) ?? ""
            const named = [...args.matchAll(/"([\w-]+(?:\.[\w-]+)+)"/g)].map((a) => a[1])
            for (const a of args.matchAll(/\bCMD\.(\w+)/g)) named.push(mod.CMD[a[1]] ?? `CMD.${a[1]}`)
            for (const id of named) {
                runs++
                if (known.has(id)) continue
                const line = text.slice(0, m.index).split("\n").length
                errors.push(`${relative(ROOT, file).replace(/\\/g, "/")}:${line}: runs "${id}", which nothing registers: the call does nothing. Name a command app-commands.ts or a keys.ts registers`)
            }
        }
    }
    return { ids: ids.size, runs }
}

// --- Overlaps

const PLATFORMS = ["Mac", "Windows"]

function platformChord(b, platform, normalizeShortcut) {
    const n = normalizeShortcut(platform === "Windows" && b.chordWindows ? b.chordWindows : b.chord)
    if (platform !== "Windows") return n
    // Windows: Cmd is Ctrl (keybindings/utils.ts parseKeyboardEvent).
    const parts = n.split("+")
    const key = parts.pop()
    const mods = [...new Set(parts.map((p) => (p === "ctrl" ? "cmd" : p)))].sort()
    return [...mods, key].join("+")
}

function findOverlaps(bindings, platform, { chordMeeting, normalizeShortcut }) {
    const byChord = new Map()
    for (const b of bindings) {
        const chord = platformChord(b, platform, normalizeShortcut)
        if (!byChord.has(chord)) byChord.set(chord, [])
        byChord.get(chord).push(b)
    }
    const out = new Map()
    for (const [chord, list] of byChord) {
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const [a, b] = [list[i], list[j]]
                if (a.unit === b.unit) continue
                const meet = chordMeeting(a.scope, b.scope)
                if (meet === "apart") continue
                // A clash is one scope, or board over app.
                const [up, low] = meet === "over" ? [a, b] : meet === "under" || a.scope === "app" ? [b, a] : [a, b]
                const id = `${chord} ${up.scope} ${low.scope}`
                const o = out.get(id) ?? { chord, upper: up.scope, lower: low.scope, clash: meet === "clash", owners: new Set() }
                o.owners.add(up.owner)
                o.owners.add(low.owner)
                out.set(id, o)
            }
        }
    }
    return out
}

const scopeMatches = (pattern, id) => Array.isArray(pattern) ? pattern.some((p) => scopeMatches(p, id))
    : pattern === "*" || pattern === id || (pattern.endsWith(":*") && id.startsWith(pattern.slice(0, -1)))
// A pattern covers only keys that stack; a clash (one scope, or board and
// app, where one key never runs) needs an entry naming both scopes.
const covers = (e, o) => o.clash ? e.upper === o.upper && e.lower === o.lower : scopeMatches(e.upper, o.upper) && scopeMatches(e.lower, o.lower)

async function main() {
    const mode = process.argv[2]
    if (mode !== "--check" && mode !== "--list") {
        console.error("Usage: node scripts/check-key-overlaps.mjs --check | --list")
        process.exit(2)
    }
    const keyFiles = walk(SRC, (n) => n === "keys.ts").sort()
    const mod = await loadModules(keyFiles)
    const errors = []
    const bindings = [
        ...commandBindings(mod.registerAppCommands),
        ...keyFiles.flatMap((f, i) => declaredBindings(f, mod[`keys${i}`], errors)),
        ...callbackBindings(errors),
    ]
    const { ids, runs } = checkIds(mod, keyFiles, errors)

    const entries = JSON.parse(readText(ALLOWLIST)).overlaps
    for (const e of entries) {
        if (!e.chord || !e.upper || !e.lower || !e.reason) errors.push(`${relative(ROOT, ALLOWLIST)}: every entry needs chord, upper, lower and reason (${JSON.stringify(e)})`)
    }
    const used = new Set()
    const unlisted = []
    const listed = []
    for (const platform of PLATFORMS) {
        for (const o of findOverlaps(bindings, platform, mod).values()) {
            const i = entries.findIndex((e) => platformChord(e, platform, mod.normalizeShortcut) === o.chord && covers(e, o))
            const row = `${o.chord}: ${o.upper} ${o.clash ? "and" : "over"} ${o.lower} (${platform}): ${[...o.owners].sort().join(", ")}`
            if (i < 0) unlisted.push(row)
            else { used.add(i); listed.push(`${row}\n    ${entries[i].reason}`) }
        }
    }
    const stale = entries.filter((_, i) => !used.has(i))

    if (mode === "--list") {
        console.log([...listed, ...unlisted.map((r) => `${r}\n    NO ENTRY`)].join("\n"))
    }
    for (const e of errors) console.error(e)
    for (const r of unlisted) console.error(`Unlisted key overlap: ${r}`)
    for (const e of stale) console.error(`${relative(ROOT, ALLOWLIST)}: no overlap needs the entry ${JSON.stringify({ chord: e.chord, upper: e.upper, lower: e.lower })}: drop it`)
    if (unlisted.length) {
        console.error(`Fix: move one of the keys, or if the overlap is meant, add { "chord", "upper", "lower", "reason" } to ${relative(ROOT, ALLOWLIST)} saying why the upper one takes the key while it is up.`)
    }
    if (errors.length || unlisted.length || stale.length) process.exit(1)
    console.log(`No unlisted key overlaps: ${bindings.length} keys, ${used.size} listed overlap(s); ${ids} command ids, each declared once, ${runs} run by name, each registered`)
}

main().catch((e) => { console.error(e.message ?? e); process.exit(2) })
