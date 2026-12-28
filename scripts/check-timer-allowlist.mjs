#!/usr/bin/env node
// check-timer-allowlist.mjs: each line of the #897 timer allowlist
// (js/tests/framework/timer-allowlist.json) names one site. The runner keys an
// entry by the pending callback's function name and the functions that set
// it (the site's first frame); this proves the callback is defined in the
// entry's file and in no other file under js/src, each madeIn function is
// defined in that file, and that file makes a timer. Each entry needs a
// reason, and no name is listed twice.
//
//   node scripts/check-timer-allowlist.mjs --check

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs"
import { join, dirname, resolve, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const LIST = "js/tests/framework/timer-allowlist.json"

function sources(dir, out = []) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) sources(path, out)
        else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(path)
    }
    return out
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const defines = (text, name) => new RegExp(`\\bfunction\\s+${escape(name)}\\s*\\(|\\b(?:const|let|var)\\s+${escape(name)}\\s*[:=]`).test(text)

const entries = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")).entries ?? []
const files = sources(join(ROOT, "js/src")).map(path => ({ rel: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") }))
const problems = []
const seen = new Set()
for (const e of entries) {
    const label = `"${e.name}" (${e.file})`
    if (!e.name || !/^[A-Za-z_$][\w$]*$/.test(e.name)) { problems.push(`${label}: the name must be a function name`); continue }
    if (seen.has(e.name)) problems.push(`${label}: listed twice`)
    seen.add(e.name)
    if (!e.reason || !e.reason.trim()) problems.push(`${label}: give the reason it may outlive its test`)
    if (!existsSync(join(ROOT, e.file))) { problems.push(`${label}: no such file`); continue }
    const own = files.find(f => f.rel === e.file)
    if (!own || !defines(own.text, e.name)) problems.push(`${label}: the file defines no function of that name (name the callback: function ${e.name}() {...})`)
    if (own && !/\bset(Timeout|Interval)\s*\(/.test(own.text)) problems.push(`${label}: the file makes no timer`)
    if (!Array.isArray(e.madeIn) || e.madeIn.length === 0) problems.push(`${label}: name the functions that set the timer (madeIn)`)
    else for (const fn of e.madeIn) if (own && !defines(own.text, fn)) problems.push(`${label}: madeIn "${fn}" is not a function in the file`)
    const others = files.filter(f => f.rel !== e.file && defines(f.text, e.name)).map(f => f.rel)
    if (others.length > 0) problems.push(`${label}: also defined in ${others.join(", ")}; the name must place one site (rename one)`)
}

if (problems.length > 0) {
    console.error(`check-timer-allowlist: ${problems.length} problem(s) in ${LIST}:`)
    for (const p of problems) console.error(`  ${p}`)
    process.exit(1)
}
console.log(`check-timer-allowlist: ${entries.length} entr${entries.length === 1 ? "y" : "ies"}, each a single site`)
