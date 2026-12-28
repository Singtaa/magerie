#!/usr/bin/env node
// home-entries.mjs: a test run leaves the real home folder as it found it.
//
// New names: a test once made magerie-policy-link-<time> in the home on every
// run, until there were 93. Tests write into scratchFolder() (js/tests/framework/
// scratchFolder.ts) or magerie.fs.tempDir instead.
//
// The agents' MCP servers (~/.claude.json mcpServers, ~/.codex/config.toml
// [mcp_servers.*]): a suite once registered its own short-lived server with
// the person's Claude Code and Codex. Under --test the
// bindings use the process's scratch profile (MCPBindings.cpp ClaudeRootsNow);
// this is the guard that goes red if a path still reaches the real ones.
// The same for the magerie command a Connect links (~/.local/bin/magerie),
// and /usr/local/bin/magerie, which no Magerie writes since
// round 5.
//
// test.sh and test.ps1 snapshot before the test processes start and check
// after they end. Read only. The snapshot keeps names and per-server digests,
// never a server's settings (they can hold keys). Names other programs make
// during a run are in IGNORED with their reasons.
//
//   node scripts/home-entries.mjs snapshot --out <file>
//   node scripts/home-entries.mjs check --before <file>   exit 1 on a change
//   node scripts/home-entries.mjs self-test               the check's own pins

import { readdirSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, lstatSync, readlinkSync, symlinkSync } from "node:fs"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

// Names other programs on a shared box make in a home on their own.
const IGNORED = new Map([
    [".zsh_history", "zsh, the first time a shell exits"],
    [".zsh_sessions", "Terminal's per-window shell history"],
    [".bash_history", "bash, the first time a shell exits"],
    [".lesshst", "less, the first time it runs"],
    [".viminfo", "vim, the first time it exits"],
    [".node_repl_history", "node's REPL"],
    [".python_history", "python's REPL"],
    [".DS_Store", "Finder, when the home is opened"],
    [".Trash", "Finder"],
    [".magerie-lane", "scripts/lane: the lane's own state, made by the run's launcher"],
])

function names(home) {
    return readdirSync(home).sort()
}

/** The new names in `after`, less the ignored ones. */
export function newEntries(before, after) {
    const had = new Set(before)
    return after.filter(n => !had.has(n) && !IGNORED.has(n))
}

const digest = s => createHash("sha256").update(s).digest("hex").slice(0, 16)

/** JSON with sorted keys, so a rewrite that only reorders is no change. */
function canonical(v) {
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
    if (v && typeof v === "object") {
        return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
    }
    return JSON.stringify(v)
}

/** Claude Code's user-scope servers from ~/.claude.json: name -> digest. */
export function claudeServers(text) {
    const servers = JSON.parse(text).mcpServers ?? {}
    return Object.fromEntries(Object.keys(servers).sort().map(n => [n, digest(canonical(servers[n]))]))
}

/**
 * Codex's servers from config.toml: name -> digest of the lines that make it,
 * by the text: a TOML parser is no dependency of the scripts, and a change of
 * any byte is the question. A server is named every way TOML allows (Codex
 * review low 12): a [mcp_servers.<name>] header and its sub-tables, spaced or
 * quoted ([ "mcp_servers" . 'x' ]); <name>.key = ... or <name> = { ... } under
 * [mcp_servers]; and a mcp_servers.<name>.key = ... line before any header.
 */
const KEY = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)`
/** A TOML key unquoted: a basic string's escapes (\uXXXX and \UXXXXXXXX
 *  included, which JSON lacks), a literal string as written. */
const ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" }
const unquote = k => {
    if (k.startsWith("'")) return k.slice(1, -1)
    if (!k.startsWith('"')) return k
    return k.slice(1, -1).replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)/g, (_, e) =>
        e.length > 1 ? String.fromCodePoint(parseInt(e.slice(1), 16)) : ESCAPES[e] ?? e)
}
/** A dotted key's parts, unquoted: `a . "b.c"` -> ["a", "b.c"]. */
function keyParts(text) {
    const parts = []
    const re = new RegExp(String.raw`^\s*(${KEY})\s*(\.)?`)
    let rest = text
    for (;;) {
        const m = re.exec(rest)
        if (!m) return parts
        parts.push(unquote(m[1]))
        rest = rest.slice(m[0].length)
        if (!m[2]) return parts
    }
}
/** The top-level keys of a line's inline table: `x = { a = 1, "b" = { c = 2 } }` -> a, b. */
function inlineKeys(line) {
    const open = line.indexOf("{", line.indexOf("="))
    if (open < 0) return []
    const names = []
    let depth = 0, expectKey = false
    for (let i = open; i < line.length; i++) {
        const ch = line[i]
        if (ch === '"' || ch === "'") {
            // A string: a key when one is due at depth 1, else skipped.
            let j = i + 1
            while (j < line.length && line[j] !== ch) j += ch === '"' && line[j] === "\\" ? 2 : 1
            if (depth === 1 && expectKey) { names.push(unquote(line.slice(i, j + 1))); expectKey = false }
            i = j
        } else if (ch === "{" || ch === "[") {
            depth++
            if (depth === 1) expectKey = true
        } else if (ch === "}" || ch === "]") {
            depth--
            if (depth === 0) break
        } else if (ch === "," && depth === 1) {
            expectKey = true
        } else if (depth === 1 && expectKey && /[A-Za-z0-9_-]/.test(ch)) {
            const m = /^[A-Za-z0-9_-]+/.exec(line.slice(i))
            names.push(m[0])
            expectKey = false
            i += m[0].length - 1
        }
    }
    return names
}

/** Where the value over lines closing with `three` ends on `line`, from
 *  `from` (the index after its quotes), or -1: still open. In a """ string
 *  a backslash escapes the next character, so \""" closes nothing (round 5);
 *  ''' has no escapes. Up to two more quotes before the close are content. */
function closeOf(line, from, three) {
    for (let k = from; k < line.length; k++) {
        if (three === '"""' && line[k] === "\\") {
            k++
            continue
        }
        if (!line.startsWith(three, k)) continue
        let end = k + 3
        while (end < line.length && end - k < 5 && line[end] === three[0]) end++
        return end
    }
    return -1
}

/** The quotes of a string over lines this line leaves open (""" or '''),
 *  or null. Quotes inside a one-line string or a comment open none (round 4). */
function opensOverLines(line) {
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (ch === "#") return null
        if (ch !== '"' && ch !== "'") continue
        const three = ch.repeat(3)
        if (line.startsWith(three, i)) {
            const end = closeOf(line, i + 3, three)
            if (end < 0) return three
            i = end - 1
            continue
        }
        let j = i + 1
        while (j < line.length && line[j] !== ch) j += ch === '"' && line[j] === "\\" ? 2 : 1
        i = j
    }
    return null
}

export function codexServers(text) {
    // A Map: a server may be named constructor or __proto__ (round 3).
    const lines = new Map()
    const add = (name, raw) => {
        if (!lines.has(name)) lines.set(name, [])
        lines.get(name).push(raw.trimEnd())
    }
    // The current table: null (top level), [] (another table), or its key parts.
    let table = null
    // Inside a value over lines: its closing quotes, and the servers whose
    // value it is (its lines are theirs, whatever they look like).
    let multi = null, multiNames = []
    for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
        if (multi) {
            for (const name of multiNames) add(name, raw)
            const end = closeOf(raw, 0, multi)
            // Closed here: the rest of the line may open another.
            if (end >= 0) multi = opensOverLines(raw.slice(end))
            continue
        }
        const trimmed = raw.trimStart()
        if (trimmed.startsWith("[")) {
            // Parsed as keys, so a quoted name may hold ']' (the re-review);
            // an array-of-tables header names its server the same way.
            table = keyParts(trimmed.slice(trimmed.startsWith("[[") ? 2 : 1))
            if (table.length >= 2 && table[0] === "mcp_servers") add(table[1], raw)
            continue
        }
        if (!trimmed || trimmed.startsWith("#")) {
            if (table && table.length >= 2 && table[0] === "mcp_servers") add(table[1], raw)
            continue
        }
        const key = keyParts(trimmed)
        const full = table === null ? key : [...table, ...key]
        let names = []
        if (full.length >= 2 && full[0] === "mcp_servers") names = [full[1]]
        // The whole map inline: mcp_servers = { name = {...}, ... }. Each
        // name its own, the line the digest of each (any byte is the question).
        else if (full.length === 1 && full[0] === "mcp_servers") names = inlineKeys(raw)
        for (const name of names) add(name, raw)
        // A value opening over lines: """ or ''' left open on this one.
        multi = opensOverLines(raw)
        multiNames = names
    }
    return Object.fromEntries([...lines.keys()].sort().map(n => [n, digest(lines.get(n).join("\n"))]))
}

/** The two configs this machine's agents read, by their own rules. */
function agentConfigs(home, env) {
    return [
        { agent: "Claude Code", path: join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"), read: claudeServers },
        { agent: "Codex", path: join(env.CODEX_HOME || join(home, ".codex"), "config.toml"), read: codexServers },
    ]
}

/** name -> digest, null with no file. A live agent rewrites ~/.claude.json:
 *  a read mid-write is retried before it counts as unreadable. */
function readServers(c) {
    for (let attempt = 0; ; attempt++) {
        let text
        try { text = readFileSync(c.path, "utf8") } catch (e) {
            if (e.code === "ENOENT") return null
            throw e
        }
        try { return c.read(text) } catch (e) {
            if (attempt >= 5) return { "(unreadable)": digest(text) }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
        }
    }
}

/** Lines naming each server added, removed or changed between two reads. */
export function serverChanges(agent, before, after) {
    const b = before ?? {}, a = after ?? {}
    const out = []
    for (const n of Object.keys({ ...b, ...a }).sort()) {
        if (!Object.hasOwn(b, n)) out.push(`${agent}: server "${n}" added`)
        else if (!Object.hasOwn(a, n)) out.push(`${agent}: server "${n}" removed`)
        else if (a[n] !== b[n]) out.push(`${agent}: server "${n}" changed`)
    }
    return out
}

function snapshotAgents(home, env) {
    return agentConfigs(home, env).map(c => ({ agent: c.agent, path: c.path, servers: readServers(c) }))
}

function agentChanges(before, home, env) {
    const now = snapshotAgents(home, env)
    return before.flatMap((b, i) => serverChanges(`${b.agent} (${b.path})`, b.servers, now[i].servers))
}

/** The magerie command's two places: what each holds, as a digest; null: nothing there. */
function commandPlaces(home, systemDir) {
    return [join(home, ".local", "bin", "magerie"), join(systemDir, "magerie")]
}

function commandAt(path) {
    let st
    try { st = lstatSync(path) } catch { return null }
    if (st.isSymbolicLink()) return digest(`link ${readlinkSync(path)}`)
    try { return digest(`file ${readFileSync(path, "utf8")}`) } catch { return digest(`other ${st.mode}`) }
}

function snapshotCommands(home, systemDir) {
    return commandPlaces(home, systemDir).map(path => ({ path, at: commandAt(path) }))
}

/** Lines naming each place whose magerie appeared, went or changed. */
export function commandChanges(before) {
    return before.flatMap(({ path, at }) => {
        const now = commandAt(path)
        if (now === at) return []
        return [`magerie command ${path} ${at === null ? "added" : now === null ? "removed" : "changed"}`]
    })
}

function arg(name) {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : undefined
}

// A pinned home (the scripts' own tests) reads no agent location from this
// process's environment.
const home = process.env.MAGERIE_HOME_ENTRIES_DIR || homedir()
const env = process.env.MAGERIE_HOME_ENTRIES_DIR ? {} : process.env
const systemDir = process.env.MAGERIE_HOME_ENTRIES_DIR ? join(home, "usr-local-bin") : "/usr/local/bin"
const mode = process.argv[2]
if (mode === "snapshot") {
    const out = arg("--out")
    if (!out) throw new Error("snapshot needs --out <file>")
    writeFileSync(out, JSON.stringify({ home, names: names(home), agents: snapshotAgents(home, env), commands: snapshotCommands(home, systemDir) }))
} else if (mode === "check") {
    const before = JSON.parse(readFileSync(arg("--before"), "utf8"))
    const added = newEntries(before.names, names(before.home))
    const changed = [
        ...(before.agents ? agentChanges(before.agents, before.home, env) : []),
        ...(before.commands ? commandChanges(before.commands) : []),
    ]
    if (changed.length) {
        console.log(`✗ The real home's agent servers or magerie command changed during the run (${changed.length})`)
        for (const line of changed) console.log(`  ${line}`)
        console.log("  Check for a manual Connect before cleaning up. If a test made the change, look for a path")
        console.log("  that bypassed its scratch profile (_setClaudeRootsForTests, _setCodexRootsForTests or")
        console.log("  magerie.commandLine._rootsForTests). For a test registration, use `claude mcp remove <name> -s user`")
        console.log("  or Magerie's Disconnect Codex. Live sessions rewrite ~/.claude.json. Never edit it by hand.")
    }
    if (added.length) {
        console.log(`✗ Found ${added.length} new home entr${added.length === 1 ? "y" : "ies"} during the run (${before.home})`)
        for (const n of added) console.log(`  ${n}`)
        console.log("  Snapshots cannot identify the writer. Another program or run may have created the entry.")
        console.log("  Investigate before deleting anything. If a test wrote here, use scratchFolder() and")
        console.log("  removeScratchFolder() (js/tests/framework/scratchFolder.ts) or magerie.fs.tempDir.")
    }
    if (changed.length || added.length) process.exit(1)
    console.log(`✓ Nothing new in the home (${before.names.length} entries before and after), agents' servers and magerie command unchanged`)
} else if (mode === "self-test") {
    const dir = mkdtempSync(join(tmpdir(), "home-entries-"))
    const fail = msg => { throw new Error(`self-test: ${msg}`) }
    try {
        // Exercise the same exit status and output the two test runners consume.
        const profile = join(dir, "home")
        const snapshot = join(dir, "before.json")
        mkdirSync(profile)
        const run = (...args) => spawnSync(process.execPath, [process.argv[1], ...args], {
            encoding: "utf8", env: { ...process.env, MAGERIE_HOME_ENTRIES_DIR: profile }
        })
        const snap = run("snapshot", "--out", snapshot)
        if (snap.status !== 0) fail(snap.stderr || snap.error)
        const check = () => run("check", "--before", snapshot)
        if (check().status !== 0) fail("clean home failed")
        const planted = "folder-from-test"
        mkdirSync(join(profile, planted))
        const result = check()
        if (result.status !== 1 || result.stdout.split(/\r?\n/)[1] !== "  " + planted ||
            !result.stdout.includes("cannot identify the writer")) fail("expected a named failure with unknown writer")

        mkdirSync(join(dir, "Documents"))
        const before = names(dir)
        mkdirSync(join(dir, "magerie-policy-link-1"))
        mkdirSync(join(dir, ".zsh_sessions"))
        const added = newEntries(before, names(dir))
        if (added.join() !== "magerie-policy-link-1") fail(`expected the leftover alone, got [${added}]`)
        if (newEntries(names(dir), names(dir)).length) fail("an unchanged home reported a new entry")

        // Today's leak: a test's server registered with both agents.
        const claude = join(dir, ".claude.json"), codex = join(dir, ".codex", "config.toml")
        mkdirSync(join(dir, ".codex"))
        writeFileSync(claude, JSON.stringify({ projects: { "/a": {} }, mcpServers: { other: { type: "stdio", command: "x" } } }))
        writeFileSync(codex, 'model = "m"\r\n[mcp_servers.other]\r\ncommand = "x"\r\n[projects."/a"]\r\ntrust_level = "trusted"\r\n')
        const agents = snapshotAgents(dir, {})
        if (agentChanges(agents, dir, {}).length) fail("unchanged configs reported a change")
        // A live session's rewrite of other keys, in another key order, and another Codex section: no change.
        writeFileSync(claude, JSON.stringify({ mcpServers: { other: { command: "x", type: "stdio" } }, projects: { "/b": {} }, tips: 3 }))
        writeFileSync(codex, 'model = "n"\r\n[mcp_servers.other]\r\ncommand = "x"\r\n[projects."/b"]\r\ntrust_level = "trusted"\r\n')
        if (agentChanges(agents, dir, {}).length) fail("a change outside the servers reported one")
        const helper = "/var/folders/T/magerie-test-93763/agent/mcp-auth-helper.sh"
        writeFileSync(claude, JSON.stringify({ mcpServers: { other: { type: "stdio", command: "x" },
            magerie: { type: "http", url: "http://127.0.0.1:7896/mcp", headersHelper: helper } } }))
        writeFileSync(codex, `[mcp_servers.other]\ncommand = "x"\n[mcp_servers.magerie]\nurl = "http://127.0.0.1:7896/mcp"\nhttp_headers_helper = "'${helper}'"\n`)
        const leak = agentChanges(agents, dir, {}).map(l => l.replace(/ \(.*\)/, ""))
        if (leak.join("|") !== 'Claude Code: server "magerie" added|Codex: server "magerie" added') fail(`the leak read as [${leak}]`)
        // A moved port, a sub-table line, a removal: each named.
        const leaked = snapshotAgents(dir, {})
        writeFileSync(codex, `[mcp_servers.other]\ncommand = "x"\n[mcp_servers.other.env]\nK = "v"\n`)
        const moved = agentChanges(leaked, dir, {}).map(l => l.replace(/ \(.*\)/, ""))
        if (moved.join("|") !== 'Codex: server "magerie" removed|Codex: server "other" changed') fail(`the edit read as [${moved}]`)
        // Every way TOML names a server (Codex review low 12): spaced or quoted
        // headers, dotted keys and inline tables under [mcp_servers], and
        // top-level dotted keys.
        for (const [toml, want] of [
            ['[mcp_servers . other]\ncommand = "x"\n', "other"],
            ['[ "mcp_servers" . \'other\' ]\ncommand = "x"\n', "other"],
            ['[mcp_servers]\nother.command = "x"\nthird = { command = "y" }\n', "other,third"],
            ['mcp_servers.other.command = "x"\n[model]\nname = "m"\n', "other"],
            ['[mcp_servers."a.b"]\ncommand = "x"\n[mcp_servers.a.env]\nK = "v"\n', "a,a.b"],
            // The re-review: a root inline map, a quoted name holding ']'.
            ['mcp_servers = { tools = { command = "first" }, docs = { command = "d" } }\n', "docs,tools"],
            ['[mcp_servers."tool]set"]\ncommand = "x"\n', "tool]set"],
        ]) {
            const got = Object.keys(codexServers(toml)).join()
            if (got !== want) fail(`${JSON.stringify(toml)} read as [${got}], not [${want}]`)
        }
        // A changed command inside the root inline map is a change.
        const inline = c => codexServers(`mcp_servers = { tools = { command = "${c}" } }\n`)
        if (inline("first").tools === inline("second").tools) fail("a command changed in a root inline map went unnamed")
        // Round 3: a value over lines whose text looks like
        // a header, an array-of-tables header, names that are Object's own
        // keys or written with a \U escape. Each named, each change seen.
        const multi = v => codexServers(`[mcp_servers.demo]\ncommand = \"\"\"\n[placeholder]\n${v}\n\"\"\"\n`)
        if (Object.keys(multi("old")).join() !== "demo") fail(`a value over lines read as [${Object.keys(multi("old"))}]`)
        if (multi("old").demo === multi("new").demo) fail("a change inside a value over lines went unnamed")
        const aot = v => codexServers(`[[mcp_servers.demo.headers]]\nname = "${v}"\n`)
        if (Object.keys(aot("old")).join() !== "demo") fail(`an array-of-tables header read as [${Object.keys(aot("old"))}]`)
        if (aot("old").demo === aot("new").demo) fail("a change under an array-of-tables header went unnamed")
        for (const [toml, want] of [
            ['[mcp_servers.constructor]\ncommand = "x"\n', "constructor"],
            ['[mcp_servers."t\\U00000041"]\ncommand = "x"\n', "tA"],
            ['[mcp_servers."t\\u0041"]\ncommand = "x"\n', "tA"],
        ]) {
            const got = Object.keys(codexServers(toml)).join()
            if (got !== want) fail(`${JSON.stringify(toml)} read as [${got}], not [${want}]`)
        }
        // Round 4: triple quotes inside a one-line string or a comment open
        // no value over lines; the servers after them are still read.
        for (const lead of ['project = "example" # """\n', "project = '\"\"\"'\n", "project = \"'''\"\n"]) {
            const demo = c => codexServers(`${lead}[mcp_servers.demo]\ncommand = "${c}"\n`)
            if (!demo("old").demo || demo("old").demo === demo("new").demo) fail(`after ${JSON.stringify(lead)}, a change to demo went unnamed`)
        }
        // Round 5: an escaped quote inside a basic string over lines does not
        // close it; what follows the real close is still read.
        const escaped = c => codexServers(`project = """\n\\""" \\"""\ndummy = '''\n"""\n[mcp_servers.demo]\ncommand = "${c}"\n`)
        if (!escaped("old").demo || escaped("old").demo === escaped("new").demo) fail("after an escaped quote over lines, a change to demo went unnamed")
        // A server named as one of Object's own keys, added or removed, is said so.
        const ctor = { constructor: "d" }
        if (serverChanges("x", {}, ctor).join() !== 'x: server "constructor" added') fail(`constructor added read as [${serverChanges("x", {}, ctor)}]`)
        if (serverChanges("x", ctor, {}).join() !== 'x: server "constructor" removed') fail(`constructor removed read as [${serverChanges("x", ctor, {})}]`)
        // No config at all, before and after: no change; one appearing: named.
        rmSync(claude)
        const none = snapshotAgents(dir, {})
        if (agentChanges(none, dir, {}).length) fail("a missing config reported a change")
        writeFileSync(claude, JSON.stringify({ mcpServers: { magerie: { url: "u" } } }))
        if (agentChanges(none, dir, {}).length !== 1) fail("a config made during the run went unnamed")

        // The magerie command: a person's shim stays; a test's link over it, or a new one, is named.
        const sys = join(dir, "usr-local-bin")
        mkdirSync(join(dir, ".local", "bin"), { recursive: true })
        mkdirSync(sys)
        const local = join(dir, ".local", "bin", "magerie")
        writeFileSync(local, "#!/bin/sh\nexec /x/Magerie.app/Contents/Resources/bin/magerie \"$@\"\n")
        const cmds = snapshotCommands(dir, sys)
        if (commandChanges(cmds).length) fail("an unchanged command reported a change")
        rmSync(local)
        symlinkSync("/t/Magerie.app/Contents/Resources/bin/magerie", local)
        symlinkSync("/t/Magerie.app/Contents/Resources/bin/magerie", join(sys, "magerie"))
        const cmdLines = commandChanges(cmds).map(l => l.replace(dir, "~").replaceAll("\\", "/"))
        if (cmdLines.join("|") !== "magerie command ~/.local/bin/magerie changed|magerie command ~/usr-local-bin/magerie added") fail(`the command read as [${cmdLines}]`)
        console.log("✓ home-entries self-test")
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
} else {
    console.error("usage: home-entries.mjs snapshot --out <file> | check --before <file> | self-test")
    process.exit(2)
}
