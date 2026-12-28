#!/usr/bin/env node
// comment-only-diff.mjs: proves an edit touched only comments and whitespace.
//
//   node scripts/comment-only-diff.mjs [--base <ref>] [path ...]
//
// Every source file under the paths that differs from <ref> (default
// origin/main): both versions' token streams, comments and whitespace
// skipped, must match. TS/JS: the TypeScript parser. C, C++, ObjC, Metal,
// HLSL: source-comments.mjs. Exit 1 names the first differing token. Directive
// comments (eslint-*, @ts-*, NOLINT, clang-format, shader-twin: ok, ...)
// steer tools without a token: they must survive verbatim and in order.
// C-family added lines: no non-ASCII byte (MSVC builds without /utf-8) and
// no trailing backslash (it would splice the next line into the comment).
// Also prints comment and code line counts, before and after. Not a gate:
// a tool for comment-only commits (renames go in their own commit).

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { commentOnlyVerdicts, isCFamily, isScript } from "./source-comments.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

const args = process.argv.slice(2)
let base = "origin/main"
const paths = []
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--base") base = args[++i]
    else paths.push(args[i])
}
if (paths.length === 0) paths.push("js/src")

const git = (...a) => execFileSync("git", a, { cwd: ROOT, maxBuffer: 1 << 28 }).toString()
const isSource = f => isScript(f) || isCFamily(f)

// Lines that are //, /*, {/* or inside a block comment; blank lines count as
// neither.
function lineCounts(src) {
    let comment = 0, code = 0, inBlock = false
    for (const raw of src.split("\n")) {
        const l = raw.trim()
        if (!l) continue
        if (inBlock) { comment++; if (l.includes("*/")) inBlock = false; continue }
        if (l.startsWith("//")) { comment++; continue }
        if (l.startsWith("/*") || l.startsWith("{/*")) { comment++; if (!l.includes("*/")) inBlock = true; continue }
        code++
    }
    return { comment, code }
}

const verdicts = commentOnlyVerdicts(base, null, paths)
const bad = verdicts.filter(v => v.verdict !== "ok")
for (const v of bad) console.log(`${v.verdict.padEnd(8)} ${v.file}${v.detail ? `: ${v.detail}` : ""}`)

const total = { before: { comment: 0, code: 0 }, after: { comment: 0, code: 0 } }
for (const f of git("ls-tree", "-r", "--name-only", base, "--", ...paths).split("\n").filter(isSource)) {
    const c = lineCounts(git("show", `${base}:${f}`))
    total.before.comment += c.comment; total.before.code += c.code
}
for (const f of git("ls-files", "--", ...paths).split("\n").filter(isSource)) {
    const c = lineCounts(readFileSync(join(ROOT, f), "utf8"))
    total.after.comment += c.comment; total.after.code += c.code
}
console.log(`${verdicts.length} changed file(s) vs ${base}; ${bad.length ? `${bad.length} with code or directive changes` : "code identical in all"}`)
console.log(`comment lines ${total.before.comment} -> ${total.after.comment}, code lines ${total.before.code} -> ${total.after.code}`)
process.exit(bad.length ? 1 : 0)
