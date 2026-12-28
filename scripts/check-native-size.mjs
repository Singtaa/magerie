#!/usr/bin/env node
// Native file size ratchet (#922 M30), the C++ twin of the JS max-lines rule.
// A native file (src/**/*.{cpp,h,mm,m}, vendored trees out) stays at or under
// 1500 lines unless scripts/native-size-caps.json gives it a cap; a capped
// file stays at or under its cap. Caps only go down: --update lowers each to
// size + 50 and drops the rows of files back within the limit. `notes` says
// why a cap stands where it is, by file; --update keeps a note while its
// file keeps a cap.
//
//   node scripts/check-native-size.mjs            check
//   node scripts/check-native-size.mjs --update   lower caps after a split
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CAPS_FILE = path.join(ROOT, "scripts", "native-size-caps.json")
const LIMIT = 1500
const HEADROOM = 50
const VENDORED = /^src\/core\/(layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl)/

const files = execFileSync("git", ["ls-files", "src"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter((f) => /\.(cpp|h|mm|m)$/.test(f) && !VENDORED.test(f))
const lineCount = (f) => {
    const text = readText(path.join(ROOT, f))
    return text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
}
const sizes = new Map(files.map((f) => [f, lineCount(f)]))
const { caps, notes = {} } = JSON.parse(readText(CAPS_FILE))

if (process.argv.includes("--update")) {
    const next = {}
    for (const [f, n] of [...sizes].sort()) {
        if (n <= LIMIT) continue
        next[f] = caps[f] === undefined ? n + HEADROOM : Math.min(caps[f], n + HEADROOM)
    }
    const keptNotes = Object.fromEntries(Object.entries(notes).filter(([f]) => next[f] !== undefined))
    fs.writeFileSync(CAPS_FILE, JSON.stringify({ limit: LIMIT, caps: next, notes: keptNotes }, null, 4) + "\n")
    console.log(`check-native-size: ${Object.keys(next).length} caps written`)
    process.exit(0)
}

const errors = []
for (const [f, n] of sizes) {
    const cap = caps[f]
    if (cap === undefined && n > LIMIT) {
        errors.push(`${f}: ${n} lines, over ${LIMIT}. Split it by feature (deep units behind small headers)`)
    } else if (cap !== undefined && n > cap) {
        errors.push(`${f}: ${n} lines, over its cap of ${cap}. Move a feature out, or name the reason in review and raise the cap`)
    }
}
for (const f of Object.keys(notes)) {
    if (caps[f] === undefined) errors.push(`scripts/native-size-caps.json: a note for ${f}, which has no cap; drop the note`)
}
for (const [f, cap] of Object.entries(caps)) {
    const n = sizes.get(f)
    if (n === undefined) errors.push(`scripts/native-size-caps.json: ${f} is gone; drop its row (--update)`)
    else if (n <= LIMIT) errors.push(`scripts/native-size-caps.json: ${f} is ${n} lines, within ${LIMIT}; drop its row (--update)`)
    else if (cap > n + HEADROOM) errors.push(`scripts/native-size-caps.json: ${f} is ${n} lines under a cap of ${cap}; lower it (--update)`)
}

if (errors.length) {
    for (const e of errors) console.error(e)
    console.error(`\ncheck-native-size: ${errors.length} problem(s). Each line names its fix; --update only lowers caps (after a split), never raises one`)
    process.exit(1)
}
console.log(`check-native-size: ${sizes.size} native files, ${Object.keys(caps).length} over ${LIMIT} and each at or under its cap`)
