#!/usr/bin/env node
// check-cli-signals.mjs: the magerie CLI signals no process (#1286). It holds
// the headless app it starts as its own child, by a pipe (--parent-pipe), and
// waits for it. A pid it read off output or a runtime file outlives its
// process, and the OS may hand it to any other: a signal there ends a
// stranger. --check: exit 1 on a hit (after the self-check). --self-check: the
// planted cases below only.
//
// What it matches, in each sh script in assets/terminal/bin (a #! line naming
// sh), with comments dropped (a line starting #, and the rest of a line after
// a # that follows a space):
//   - `kill` as a word, unless it is `kill -0` (a probe, which sends nothing):
//     kill -TERM, kill -9, kill -s KILL, kill "$pid", /bin/kill, command kill,
//     builtin kill, env kill, xargs kill, launchctl kill, a kill in any
//     function;
//   - pkill and killall.
// In each .ps1 and .cmd there: Stop-Process and its aliases (kill, spps),
// taskkill, a .Kill( method and TerminateProcess. Known sites are listed below,
// shrink-only; there are none: both launchers hold their app by a pipe.
// What it cannot see: a command name made at run time (a variable holding
// "kill", eval, sh -c "$cmd"), a signal sent by a program under another name
// (timeout's TERM to its own child; osascript quitting an app by name), and a
// kill after a " #" inside a quoted string on the same line.

import { readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const BIN = "assets/terminal/bin"

// Known sites, shrink-only: file -> how many hits it may have. Empty since the
// Windows launcher's half of #1286 (Start-Child, Wait-Child).
const KNOWN = {}

const SH_RULES = [
    { name: "kill", re: /(^|[^\w-])kill\b(?!\s+-0\b)/ },
    { name: "pkill", re: /\bpkill\b/ },
    { name: "killall", re: /\bkillall\b/ },
]
const WIN_RULES = [
    { name: "Stop-Process", re: /\bStop-Process\b/i },
    { name: "kill (Stop-Process)", re: /(^|[\s;|({])(kill|spps)(\s|$)/i },
    { name: "taskkill", re: /\btaskkill\b/i },
    { name: ".Kill(", re: /\.Kill\s*\(/i },
    { name: "TerminateProcess", re: /\bTerminateProcess\b/i },
]

function shCode(line) {
    if (/^\s*#/.test(line)) return ""
    const at = line.search(/\s#/)
    return at >= 0 ? line.slice(0, at) : line
}
function winCode(line, state) {
    // PowerShell <# ... #> blocks, # comments, cmd's REM and ::.
    let s = line
    if (state.block) {
        const end = s.indexOf("#>")
        if (end < 0) return ""
        state.block = false
        s = s.slice(end + 2)
    }
    const open = s.indexOf("<#")
    if (open >= 0) {
        const end = s.indexOf("#>", open + 2)
        if (end < 0) { state.block = true; s = s.slice(0, open) } else s = s.slice(0, open) + s.slice(end + 2)
    }
    if (/^\s*(#|rem\b|::)/i.test(s)) return ""
    const at = s.search(/\s#/)
    return at >= 0 ? s.slice(0, at) : s
}

/** Every hit in `text`: [line number, rule, line]. */
export function hits(text, kind) {
    const out = []
    const state = { block: false }
    text.split("\n").forEach((line, i) => {
        const code = kind === "sh" ? shCode(line) : winCode(line, state)
        for (const r of kind === "sh" ? SH_RULES : WIN_RULES) {
            if (r.re.test(code)) { out.push([i + 1, r.name, line.trim()]); break }
        }
    })
    return out
}

function kindOf(name, text) {
    if (/\.(ps1|cmd)$/i.test(name)) return "win"
    if (/^#!.*\bsh\b/.test(text.split("\n")[0] ?? "")) return "sh"
    return null
}

function selfCheck() {
    const caught = {
        sh: ['kill -TERM "$pid"', 'kill "$p"', "kill -9 1", "kill -s KILL 1", "/bin/kill 1", "command kill 1", "builtin kill 1",
            "env kill 1", "ps x | xargs kill", "launchctl kill TERM gui/1/x", 'f() { kill -HUP "$1"; }', "x && kill -KILL $own 2>/dev/null",
            "pkill -f Magerie", "killall Magerie"],
        win: ["Stop-Process -Id 1 -Force", "kill 1", "spps -Id 1", "taskkill /PID 1 /F", "$p.Kill()", "[K]::TerminateProcess($h, 1)",
            "Get-Process x | kill"],
    }
    const passed = {
        sh: ['kill -0 "$pid" 2>/dev/null', "# kill -TERM in a comment", 'x=1  # then kill -TERM "$pid"', "echo skilled; killed=1"],
        win: ["# Stop-Process in a comment", "<# taskkill /PID 1 #>", "REM taskkill /PID 1", ":: taskkill /PID 1", "$killed = 1", "Write-Host 'skill'"],
    }
    const wrong = []
    for (const kind of ["sh", "win"]) {
        for (const c of caught[kind]) if (hits(c, kind).length !== 1) wrong.push(`not caught (${kind}): ${c}`)
        for (const c of passed[kind]) if (hits(c, kind).length !== 0) wrong.push(`caught, but sends nothing (${kind}): ${c}`)
    }
    const block = hits("<#\nStop-Process -Id 1\n#>\nStop-Process -Id 2", "win")
    if (block.length !== 1 || block[0][0] !== 4) wrong.push("a <# #> block over lines: only the line after it is a hit")
    return wrong
}

const wrong = selfCheck()
if (wrong.length) {
    console.log(`check-cli-signals: the self-check failed:\n  ${wrong.join("\n  ")}`)
    process.exit(1)
}
if (process.argv.includes("--self-check")) {
    console.log("check-cli-signals: every planted signal caught, every probe and comment passed")
    process.exit(0)
}

const red = []
const notes = []
let scanned = 0
// One folder deep: bin/agents holds the plain claude / codex shims.
const binFiles = readdirSync(join(ROOT, BIN), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? readdirSync(join(ROOT, BIN, e.name)).map((n) => `${e.name}/${n}`) : [e.name]).sort()
for (const name of binFiles) {
    const rel = `${BIN}/${name}`
    const text = readText(join(ROOT, rel))
    const kind = kindOf(name, text)
    if (!kind) continue
    scanned++
    const found = hits(text, kind)
    const allowed = KNOWN[rel] ?? 0
    if (found.length > allowed) {
        red.push(`${rel}: ${found.length} signal site(s), ${allowed} allowed`)
        for (const [n, rule, line] of found) red.push(`  ${rel}:${n} (${rule}): ${line.slice(0, 120)}`)
    } else if (found.length < allowed) {
        notes.push(`${rel} has ${found.length} of its ${allowed} known site(s): lower KNOWN in scripts/check-cli-signals.mjs`)
    }
}
for (const rel of Object.keys(KNOWN)) {
    if (!binFiles.includes(rel.slice(BIN.length + 1))) notes.push(`${rel} is gone: drop it from KNOWN`)
}

console.log(`check-cli-signals: ${scanned} CLI scripts, ${red.length ? "a signal sent" : "no signal sent but the known sites"}`)
for (const n of notes) console.log(`  ${n}`)
if (red.length || notes.length) {
    for (const r of red) console.log(r)
    if (red.length) {
        console.log("The CLI holds the app it starts by its pipe and waits for its own child (assets/terminal/bin/magerie,")
        console.log("spawn_headless, #1286): close fd 9 and wait, or quit_app for an app it did not start. Never signal a pid.")
    }
    if (process.argv.includes("--check")) process.exit(1)
}
