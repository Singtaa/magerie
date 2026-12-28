#!/usr/bin/env node
// golden-macos-faults.mjs: names a macOS fault behind a failed golden step
// when the unified log shows it, so the red says what macOS did. The step
// still fails and the run stays red, with nothing relaunched:
// scripts/golden-path-known.json is shrink-only, and a fault named at run
// time is not an entry in it.
//
// One fault so far (#1022): appleeventsd keeps a record for a pid that an
// older process had. When the pid comes round again it refuses the new
// process's launch hint, so the open-document event that `open` sent never
// reaches the app; AppKit makes a fake first oapp and opens an untitled
// document. The app cannot see a document it was never told about. Its line:
//   appleeventsd: Attempted to hint an app for which we already have an app,
//   with the same pid, but with a different ASN. pid=76037 asn=... vs ...
// The stale records came from our own runner, which never checked in under
// its hint (#1036). It does now, and the golden's relaunch came out after a
// reboot cleared the old records. scripts/runner-app/hint-check.mjs lists any
// hint that never checked in, so a named fault points at what left it.
//
//   node scripts/golden-macos-faults.mjs --self-check   (run by test.sh)

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

export const ODOC_FAULT_ISSUE = 1022
const HINT = "Attempted to hint an app for which we already have an app, with the same pid, but with a different ASN."

/** The line golden-path.mjs --drop-odoc reads for a launch it made without
 *  its file: appleeventsd's own words, with `pid` and no real ASN. */
export const simulatedOdocFaultLine = pid => `appleeventsd: (simulated by golden-path.mjs --drop-odoc) ${HINT} pid=${pid} asn=0x0-0x0 vs 0x0-0x0`

/** appleeventsd's refused-hint line for `pid` in `logText`, or null. */
export function odocFaultLine(logText, pid) {
    for (const line of String(logText ?? "").split(/\r?\n/)) {
        if (!line.includes(HINT)) continue
        const m = line.match(/\bpid=(\d+)\b/)
        if (m && Number(m[1]) === pid) return line.trim()
    }
    return null
}

const pad = n => String(n).padStart(2, "0")
/** `log show --start` takes local time. */
const localStamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`

function readLog(since) {
    return execFileSync("/usr/bin/log", ["show", "--start", localStamp(since), "--style", "compact", "--info",
        "--predicate", `process == "appleeventsd" AND eventMessage CONTAINS "${HINT.slice(0, 40)}"`],
    { encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
}

/** The fault for a launch of `pid` that began at `since` (a Date): `{ line }`,
 *  `{ line: null }` when the log has none, `{ error }` when it cannot be read. */
export function readOdocFault(pid, since, { read = readLog } = {}) {
    try { return { line: odocFaultLine(read(since), pid) } } catch (e) { return { error: String(e.message ?? e).split("\n")[0] } }
}

/** A launch-with-a-file step's failure detail: the fault named when its line
 *  is there for `pid`, else `plain` (with why the log was not read, if it was not). */
export function odocFaultDetail(fault, pid, plain) {
    if (fault.line) return `macOS appleeventsd dropped the launch's open-document event for pid ${pid} (#${ODOC_FAULT_ISSUE}), so the app opened untitled: ${fault.line}\n      ${plain}`
    if (fault.error) return `${plain}\n      (the unified log could not be read for #${ODOC_FAULT_ISSUE}'s line: ${fault.error})`
    return plain
}

// Self-check

function selfCheck() {
    const bad = []
    const want = (name, ok) => { if (!ok) bad.push(name) }
    const line = `2026-10-25 17:09:55.467 E  appleeventsd[567:11ee0ad] [com.apple.appleevents:main] ${HINT} pid=76037 asn=0x0-0x3a93a90 vs 0x0-0x57f07eb`
    const other = line.replace("pid=76037", "pid=7603")
    const longer = line.replace("pid=76037", "pid=760370")
    const near = line.replace(HINT, "Attempted to hint an app for which we already have an app.")
    want("the line for this pid is named", odocFaultLine(`x\n${line}\ny`, 76037) === line.trim())
    want("a line for a shorter pid is not this pid's", odocFaultLine(other, 76037) === null)
    want("a line for a longer pid is not this pid's", odocFaultLine(longer, 76037) === null)
    want("another appleeventsd message is not the fault", odocFaultLine(near, 76037) === null)
    want("no log text, no fault", odocFaultLine("", 76037) === null && odocFaultLine(undefined, 76037) === null)
    want("a CRLF log still names it", odocFaultLine(`a\r\n${line}\r\n`, 76037) === line.trim())
    const since = new Date(2026, 9, 25, 17, 9, 53)
    let asked = null
    const f1 = readOdocFault(76037, since, { read: s => { asked = s; return line } })
    want("a read with the line gives it", f1.line === line.trim() && !f1.error)
    want("the read starts at the launch", asked === since)
    const f2 = readOdocFault(76037, since, { read: () => other })
    want("a read without this pid's line gives none", f2.line === null && !f2.error)
    const f3 = readOdocFault(76037, since, { read: () => { throw new Error("log: not permitted\nmore") } })
    want("an unreadable log is an error, not a fault", f3.error === "log: not permitted" && !f3.line)
    want("local time for --start", localStamp(since) === "2026-10-25 17:09:53")
    const plain = '{"filePath":null}'
    const d1 = odocFaultDetail({ line }, 76037, plain)
    want("the named detail says #1022, the pid and the line, and keeps the window state", d1.includes("#1022") && d1.includes("pid 76037") && d1.includes(line.trim()) && d1.includes(plain))
    want("no line: the detail is the plain one", odocFaultDetail({ line: null }, 76037, plain) === plain)
    const d3 = odocFaultDetail({ error: "log: not permitted" }, 76037, plain)
    want("an unreadable log: the plain detail, saying why", d3.startsWith(plain) && d3.includes("could not be read") && !d3.includes("dropped"))
    want("--drop-odoc's line is the fault for its pid, and only its pid", odocFaultLine(simulatedOdocFaultLine(76037), 76037) !== null && odocFaultLine(simulatedOdocFaultLine(76037), 7603) === null)

    // golden-path.mjs looks the fault up on every step that checks a launch
    // with a file opened it, keeps the step a failure, and records the named
    // fault in its verdict.
    const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
    const g = readText(path.join(ROOT, "scripts", "golden-path.mjs"))
    want("golden-path.mjs imports readOdocFault and odocFaultDetail", /import \{[^}]*\breadOdocFault\b[^}]*\} from "\.\/golden-macos-faults\.mjs"/.test(g) && /import \{[^}]*\bodocFaultDetail\b[^}]*\} from "\.\/golden-macos-faults\.mjs"/.test(g))
    want("golden-path.mjs: a function detail is called only on a failure, with the step's name", /function failStep\(name, detail\) \{\n\s*if \(typeof detail === "function"\) detail = detail\(name\)/.test(g))
    const lines = g.split("\n")
    const launches = lines.flatMap((l, i) => /\bawait launch\((?!null\b|\))/.test(l) ? [i] : [])
    want(`golden-path.mjs: its 11 launches with a file are found (${launches.length})`, launches.length >= 11)
    for (const i of launches) {
        const next = lines.slice(i + 1, i + 9).join("\n")
        // Recover answers a crashed session at boot: its dialog is the step.
        if (/offers Recover/.test(next)) continue
        want(`golden-path.mjs:${i + 1}: the step after a launch with a file fails through openedDetail`, /\bmust\([^\n]*openedDetail\(/.test(next))
    }
    const body = g.slice(g.indexOf("const openedDetail = "), g.indexOf("\n}\n", g.indexOf("const openedDetail = ")))
    want("golden-path.mjs: openedDetail only names the fault (no pass, no result, no known entry)", body.length > 0 && /readOdocFault\(/.test(body) && !/\bpass\(|\bresults\b|\bknown/.test(body))
    want("golden-path.mjs records macosFaults in its verdict", /writeVerdict\(VERDICT, \{[^]*?\n\s*macosFaults,\n[^]*?\}\)/.test(g))
    want("golden-path.mjs: --drop-odoc reads only its own launch's simulated log", /read: drop \? \(\) => simulatedOdocFaultLine\(launched\) : undefined/.test(g) && /readOdocFault\(l\.pid, l\.at, \{ read: l\.read \}\)/.test(body))
    want("golden-path.mjs: a --drop-odoc run is never green", /const failed = [^\n]*\+ simulated\.length/.test(g) && /\n\s*\.\.\.simulated,\n/.test(g))
    const launchBody = g.slice(g.indexOf("async function launch("), g.indexOf("\n}\n", g.indexOf("async function launch(")))
    want("golden-path.mjs: launch() relaunches nothing (no relaunchOf, no retry, no untitled-launch probe)", /async function launch\(file, extraEnv = \{\}\) \{/.test(g) && !/\b(relaunchOf|retryDroppedOdoc|cameUpUntitled|relaunchedAs)\b/.test(g))
    want("golden-path.mjs: --drop-odoc drops the nth launch with a file", /const drop = !WIN && !!file && \+\+fileLaunches === DROP_ODOC/.test(launchBody))
    want("golden-path.mjs: a named fault leaves green and the failed count alone", !/green:[^\n]*macosFaults/.test(g) && !/const failed = [^\n]*macosFaults/.test(g))

    if (bad.length) {
        console.error(`golden-macos-faults: ${bad.length} case(s) wrong:\n${bad.map(b => `  - ${b}`).join("\n")}`)
        process.exit(1)
    }
    console.log("golden-macos-faults: the appleeventsd fault is named only for its own pid, the step stays red, and nothing is relaunched")
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--self-check")) selfCheck()
