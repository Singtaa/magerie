#!/usr/bin/env node
// check-em-dash.mjs: no em dash in tracked Markdown (audit M3). --check: exit 1 on any.
// js/src strings: the no-em-dash lint rule. At landing: 955 on 915 lines, 138 files.
// Skipped: docs/archive/ (records), vendored trees.

import { execFileSync } from "node:child_process"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DASH = "\u2014"
const SKIP = [
    /^docs\/archive\//,
    /^src\/core\/(layout\/yoga|scripting\/quickjs|path\/libtess2|terminal\/libvterm)\//,
]

const files = execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => f && !SKIP.some(re => re.test(f)))

const hits = []
for (const f of files) {
    let text
    try { text = readText(join(ROOT, f)) } catch { continue }   // deleted in the work tree
    if (!text.includes(DASH)) continue
    text.split("\n").forEach((line, i) => {
        if (line.includes(DASH)) hits.push(`  ${f}:${i + 1}: ${line.trim().slice(0, 120)}`)
    })
}

console.log(`em dashes in ${files.length} tracked Markdown files: ${hits.length}`)
if (hits.length > 0) {
    console.log(hits.slice(0, 40).join("\n"))
    if (hits.length > 40) console.log(`  ... and ${hits.length - 40} more`)
    console.log("Replace each with a colon, a comma, parentheses or a period (no em dashes anywhere).")
    if (process.argv.includes("--check")) process.exit(1)
}
