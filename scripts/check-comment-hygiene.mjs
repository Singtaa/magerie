#!/usr/bin/env node
// check-comment-hygiene.mjs: comments stay short and true (clean-code
// review, plan #1). Per file, shrink-only against
// comment-hygiene-baseline.json:
//   rules    comment lines that are only a rule: // -----, # =====
//   dated    comment lines carrying a YYYY-MM-DD date
//   history  a history phrase (HISTORY below)
//   long     comment blocks over 25 lines
//   todo     a TODO or FIXME without an issue number (#NNN)
//   paths    a file path in a comment that resolves nowhere
//   private  a file in someone's own Downloads or Desktop folder
// Growth fails; a count below its baseline fails too, so the baseline stays
// exact (--write-baseline after a cleanup).
//
//   node scripts/check-comment-hygiene.mjs --check | --write-baseline

import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { fileComments, isCFamily, isScript, isShell } from "./source-comments.mjs"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const BASELINE = join(ROOT, "scripts/comment-hygiene-baseline.json")
const KINDS = ["rules", "dated", "history", "long", "todo", "paths", "private"]

const git = (args, input) => execFileSync("git", args, { cwd: ROOT, input, maxBuffer: 1 << 28 }).toString()
const manifest = JSON.parse(readText(join(ROOT, "third-party/manifest.json"))).components
const vendoredTrees = manifest.filter(c => c.tree).map(c => `${c.tree}/`)
const vendoredFiles = new Set(manifest.flatMap(c => c.files ?? []))
const tracked = git(["ls-files"]).split("\n").filter(Boolean)
const trackedSet = new Set(tracked)
const files = tracked.filter(f => (isScript(f) || isCFamily(f) || isShell(f)) && !vendoredFiles.has(f)
    && !vendoredTrees.some(v => f.startsWith(v)) && !f.startsWith("website/src/generated/"))
// Folder names within three levels of the root: a path is checked when it
// starts with one (or with ./ ../). Others name build outputs, paths inside a
// .mage, or other repos.
const FOLDERS = new Set(tracked.flatMap(t => t.split("/").slice(0, -1).slice(0, 3)))

// Ellipsis lines ("...") are elisions in examples, not rules.
const RULE = /^(?!\.+$)[-=─━═_*~#+•.]{3,}$/
const DATE = /\b20\d\d-[01]\d-[0-3]\d\b/
const HISTORY = /\b(used to|no longer|previously|was changed)\b/i
const TODO = /\b(TODO|FIXME)\s*[:(]/
const PRIVATE = /~\/(Downloads|Desktop)\/\w/
const PATH = /(?<![\w/.:@-])((?:\.\.?\/)*(?:[\w@-][\w.@-]*\/)+[\w-][\w.-]*\.(?:tsx?|mjs|cjs|js|json|md|c|cc|cpp|h|hpp|mm|m|metal|hlsl|sh|ps1|py|cmake|yml|yaml|mage|png|wav|mp4|m4a))(?![\w/])/g

// A path resolves from the repo root, from the file's folder, as the tail of
// a tracked path (`nodes/types.ts`), or to a gitignored output.
function resolves(from, p) {
    const bare = p.replace(/^(\.\.?\/)+/, "")
    const candidates = [normalize(join(dirname(from), p)), bare]
    return candidates.some(c => trackedSet.has(c)) || tracked.some(t => t.endsWith(`/${bare}`))
}

const counts = {}, deadPaths = []
for (const f of files) {
    const c = Object.fromEntries(KINDS.map(k => [k, 0]))
    const comments = fileComments(f, readText(join(ROOT, f)))
    let run = 0, prev = -1
    for (const { line, text, whole } of comments) {
        if (whole) { run = line === prev + 1 ? run + 1 : 1; prev = line; if (run === 26) c.long++ }
        if (whole && RULE.test(text)) c.rules++
        if (DATE.test(text)) c.dated++
        if (HISTORY.test(text)) c.history++
        if (TODO.test(text) && !/#\d+/.test(text)) c.todo++
        if (PRIVATE.test(text)) c.private++
        for (const m of text.matchAll(PATH)) {
            const p = m[1]
            if (!p.startsWith(".") && !FOLDERS.has(p.split("/")[0])) continue
            if (resolves(f, p)) continue
            deadPaths.push({ f, line, p })
        }
    }
    counts[f] = c
}
// Unresolved paths that git ignores are local outputs (build/, fixtures/), not dead.
if (deadPaths.length) {
    const asked = deadPaths.map(d => {
        const bare = d.p.replace(/^(\.\.?\/)+/, ""), rel = normalize(join(dirname(d.f), d.p))
        return d.p.startsWith(".") && !rel.startsWith("..") ? rel : bare
    })
    let ignored = new Set()
    try { ignored = new Set(git(["check-ignore", "--no-index", "--stdin"], asked.join("\n")).split("\n")) } catch { /* exit 1: none ignored */ }
    deadPaths.splice(0, deadPaths.length, ...deadPaths.filter((d, i) => !ignored.has(asked[i])))
}
for (const d of deadPaths) counts[d.f].paths++

const now = {}
for (const k of KINDS) {
    now[k] = {}
    for (const f of Object.keys(counts).sort()) if (counts[f][k]) now[k][f] = counts[f][k]
}
const total = k => Object.values(now[k]).reduce((a, b) => a + b, 0)
const summary = KINDS.map(k => `${k} ${total(k)}`).join(", ")

if (process.argv.includes("--write-baseline")) {
    writeFileSync(BASELINE, JSON.stringify(now, null, 1) + "\n")
    console.log(`comment hygiene baseline written: ${summary}`)
    process.exit(0)
}

const base = JSON.parse(readText(BASELINE))
const grew = [], tighter = []
for (const k of KINDS) {
    for (const f of new Set([...Object.keys(now[k]), ...Object.keys(base[k] ?? {})])) {
        const was = base[k]?.[f] ?? 0, is = now[k][f] ?? 0
        if (is > was) grew.push(`  ${k}: ${f} ${was} -> ${is}`)
        else if (is < was) tighter.push(`  ${k}: ${f} ${was} -> ${is}`)
    }
}
console.log(`comment hygiene, ${files.length} files: ${summary}`)
if (grew.length) {
    console.log(`✗ comment hygiene grew in ${grew.length} place(s):`)
    console.log(grew.slice(0, 40).join("\n"))
    for (const d of deadPaths.filter(d => grew.some(g => g.includes(`paths: ${d.f} `))).slice(0, 20)) console.log(`    ${d.f}:${d.line} names ${d.p}`)
    console.log("Fix: no rule-only lines, dates or history stories in comments; a TODO names its issue (#NNN); a named path must exist, and never in someone's Downloads or Desktop; long blocks become fragments.")
}
if (tighter.length) {
    console.log(`✗ comment hygiene baseline can tighten in ${tighter.length} place(s):`)
    console.log(tighter.slice(0, 20).join("\n"))
    console.log("Run: node scripts/check-comment-hygiene.mjs --write-baseline")
}
if (process.argv.includes("--check") && (grew.length || tighter.length)) process.exit(1)
