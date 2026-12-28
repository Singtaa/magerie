#!/usr/bin/env node
// check-doc-claims.mjs: what a doc names exists (audit M32). --check: exit 1 on a miss.
//
// Docs: docs/ (not archive/, reviews/), READMEs. Fenced code skipped.
//   LINK     ](target) is a tracked file or folder
//   ANCHOR   #anchor is a heading (GitHub slug) or <a name|id>
//   PATH     `repo/path` (top-level entry first, or ./ ../): from the doc's
//            folder, an enclosing folder or the root; gitignored ok; :N in range
//   BINDING  `magerie.a.b`: declared (magerie*.d.ts, script API) or registered natively
//   NATIVE   `Class::Method`: in C++ / Objective-C++ source
// PATH, BINDING, NATIVE: a line saying the thing is gone or planned is not a claim.
// A record of the past opts out whole: <!-- doc-claims: skip (reason) -->

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const P = path.posix
// Notes and tools that are not in the public repository; older pages still name some.
const NOT_PUBLISHED = JSON.parse(readText(path.join(ROOT, "scripts/not-published.json")))
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean)
const fileSet = new Set(tracked)
const dirSet = new Set()
for (const f of tracked) for (let d = P.dirname(f); d !== "."; d = P.dirname(d)) dirSet.add(d)
const TOP = new Set(tracked.map(f => f.split("/")[0]))
const VENDORED = /^src\/core\/(layout\/yoga|scripting\/quickjs|path\/libtess2|terminal\/libvterm)\//
const docs = tracked.filter(f =>
    /(^|\/)CLAUDE\.md$/.test(f) ||
    /^docs\/(?!archive\/|reviews\/).*\.md$/.test(f) ||
    (/(^|\/)README\.md$/.test(f) && !VENDORED.test(f)))
const HISTORY = /\b(deleted|removed|retired|never created|does not exist|there is no|no longer|originally|formerly|planned)\b/i

const read = (f) => readText(path.join(ROOT, f))
const exists = (p) => fileSet.has(p) || dirSet.has(p)
const ignored = (p) => [p, `${p}/`].some(q => {
    try { execFileSync("git", ["check-ignore", "-q", "--no-index", q], { cwd: ROOT }); return true } catch { return false }
})

const slug = (h) => h.trim().toLowerCase().replace(/[`*_~]/g, "").replace(/[^\w\- ]+/g, "").replace(/ /g, "-")
const anchorCache = new Map()
function anchorsOf(f) {
    if (anchorCache.has(f)) return anchorCache.get(f)
    const out = new Set(), seen = {}
    let fence = false
    for (const l of read(f).split("\n")) {
        if (/^\s*```/.test(l)) fence = !fence
        if (fence) continue
        const h = l.match(/^#{1,6}\s+(.*)$/)
        if (h) {
            let s = slug(h[1])
            if (seen[s] !== undefined) s = `${s}-${++seen[s]}`
            else seen[s] = 0
            out.add(s)
        }
        for (const a of l.matchAll(/<a (?:name|id)="([^"]+)"/g)) out.add(a[1])
    }
    anchorCache.set(f, out)
    return out
}

const EXTS = ["", ".ts", ".tsx", ".mjs", ".h", "/index.ts"]
/** The tracked path `raw` names; "" when not a repo path (or gitignored), null when missing. */
function resolvePath(raw, doc) {
    const t = raw.replace(/(#|::?)[A-Za-z_][\w-]*.*$/, "").replace(/\/$/, "")
    const relative = /^\.\.?\//.test(t)
    if (!t || (!relative && !(TOP.has(t.split("/")[0]) && (t.includes("/") || fileSet.has(t))))) return ""
    const bases = []
    for (let d = P.dirname(doc); d !== "."; d = P.dirname(d)) bases.push(P.normalize(P.join(d, t)))
    bases.push(P.normalize(t))
    const inRepo = bases.filter(b => !b.startsWith(".."))
    for (const base of inRepo) for (const ext of EXTS) if (exists(base + ext)) return base + ext
    if (relative && !/\.\w+$/.test(t)) return ""   // an import specifier ("../types")
    return inRepo.some(ignored) ? "" : null
}
const expand = (p) => {
    const m = p.match(/^(.*?)\{([^}]+)\}(.*)$/)
    return m ? m[2].split(",").flatMap(x => expand(m[1] + x + m[3])) : [p]
}

const nativeSrc = tracked.filter(f => /\.(cpp|h|mm|hpp)$/.test(f) && !VENDORED.test(f)).map(read).join("\n")
const api = [...tracked.filter(f => /^js\/src\/magerie[^/]*\.d\.ts$/.test(f)), "js/src/nodes/scriptapi/types.ts"].map(read).join("\n")
const declared = new Set(api.match(/\b[A-Za-z_$][\w$]*(?=\??\s*[:(<])/g))
for (const m of nativeSrc.matchAll(/SetProperty\("(\w+)"/g)) declared.add(m[1])
// `magerie.generators.gradient`: a registry key under a Record namespace.
const records = new Set([...api.matchAll(/\b(\w+)\??\s*:\s*Record<string/g)].map(m => m[1]))

const misses = []
for (const doc of docs) {
    let text
    try { text = read(doc) } catch { continue }
    if (/<!-- doc-claims: skip \(.+\) -->/.test(text)) continue
    let fence = false
    text.split("\n").forEach((line, i) => {
        if (/^\s*```/.test(line)) { fence = !fence; return }
        if (fence) return
        const at = `${doc}:${i + 1}`
        for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
            const target = m[1]
            if (/^(https?:|mailto:)/.test(target)) continue
            const [p, anchor] = target.split("#")
            const full = p ? P.normalize(P.join(P.dirname(doc), p)).replace(/\/$/, "") : doc
            if (!exists(full)) { misses.push(`LINK     ${at} ${target}`); continue }
            if (anchor && full.endsWith(".md") && fileSet.has(full) && !anchorsOf(full).has(anchor)) misses.push(`ANCHOR   ${at} ${target}`)
        }
        if (HISTORY.test(line)) return
        for (const m of line.matchAll(/`([^`\s]+)`/g)) {
            const tok = m[1].replace(/[,;.]$/, "")
            const b = tok.match(/^magerie\.([\w$.]+?)(\(.*)?$/)
            if (b) {
                const segs = b[1].split(".").filter(Boolean)
                const name = segs.find(s => records.has(s)) ?? segs.at(-1)
                if (!/^(exe|app|mage|cmd|ts)$/.test(name) && !declared.has(name)) misses.push(`BINDING  ${at} ${tok}`)
                continue
            }
            const n = tok.match(/^([A-Z]\w+)::([A-Za-z_]\w+)(\(.*)?$/)
            if (n) {
                if (!new RegExp(`\\b${n[1]}::${n[2]}\\b|\\b${n[2]}\\b`).test(nativeSrc)) misses.push(`NATIVE   ${at} ${tok}`)
                continue
            }
            if (/[<>*()=@|\\[\]"'$]/.test(tok) || tok.includes("://")) continue
            const lm = tok.match(/^(.*?):(\d+)(?:-(\d+))?$/)
            for (const t of expand(lm ? lm[1] : tok)) {
                const hit = resolvePath(t, doc)
                if (hit === null && !NOT_PUBLISHED.some(p => t.replace(/^(\.\.?\/)+/, "").startsWith(p) || p === `${t}/`)) misses.push(`PATH     ${at} ${t}`)
                const last = lm && hit ? Number(lm[3] ?? lm[2]) : 0
                if (last && fileSet.has(hit) && last > read(hit).split("\n").length) misses.push(`LINE     ${at} ${tok} (past the end of ${hit})`)
            }
        }
    })
}

console.log(`doc claims: ${docs.length} docs, ${misses.length} miss(es)`)
for (const m of misses) console.log(`  ${m}`)
if (misses.length > 0) {
    console.log("Fix the doc, or restore what it names.")
    if (process.argv.includes("--check")) process.exit(1)
}
