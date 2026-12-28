#!/usr/bin/env node
// check-bare-meta.mjs: no bare Meta in js/tests. --check: exit 1 on any.
//
// The app's Cmd is Meta on the Mac and Ctrl on Windows, and tests inject it
// with primaryModifier() (js/tests/framework/utils.ts, docs/testing-api.md).
// A bare Meta is the Windows key on Windows: a Cmd-drag there reads Ctrl, so
// the test fails, and a key test passes without ever pressing Ctrl.
//
// A bare Meta is any of:
//   - `Modifier.Meta`, as `magerie.Modifier.Meta` or through a local name for
//     `magerie.Modifier` (`const M = magerie.Modifier`, then `M.Meta`), or
//     destructured from it;
//   - `metaKey: true` in an object, which injectClick and injectClickOnElement
//     turn into the Meta bit. A helper that forwards its caller's `{ metaKey }`
//     is not one; the caller that sets it true is;
//   - the Meta bit as a number (8, or a sum holding it, as 9 for Shift+Meta)
//     where a modifier mask goes: `modifiers: 8`, or an element's key handler
//     called with it (`elem.handleSelectKeyDown("a", 8)`, #1030: m101's
//     Windows full went red on that one, which the matcher could not see).
// Fix: `primaryModifier()`, or `{ modifiers: primaryModifier() }` for a click.
// A line that really means the Meta key (a test of Meta itself) says why with
// a `// bare Meta: <why>` comment on that line or on the line above it.
//
// Comment lines are not scanned. Before the scan, the matcher is run on fixed
// samples, so a matcher that stopped matching is red, not a pass.

import { execFileSync } from "node:child_process"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const MARK = /\/\/.*\bbare Meta:\s*\S/
const COMMENT = /^\s*(\/\/|\/\*|\*)/
const META_TRUE = /(?<![\w.])metaKey\s*:\s*true\b/
// A number literal in a modifier mask's place: a `modifiers:` field, or the
// second argument of an element's handle...Key... method.
const MASK_NUMBER = /(?:\bmodifiers\s*:\s*|\.handle\w*Key\w*\(\s*[^,()]*,\s*)(\d+)\b/g
const metaNumber = (text) => [...text.matchAll(MASK_NUMBER)].some(m => (Number(m[1]) & 8) !== 0)

/** The lines of one file that hold a bare Meta, as { line, text }. */
export function bareMetaLines(source) {
    const lines = source.split("\n")
    const aliases = new Set(["Modifier"])
    for (const m of source.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*magerie\.Modifier\b(?!\s*\.)/g)) aliases.add(m[1])
    const destructured = /\b(?:const|let|var)\s*\{[^}]*\bMeta\b[^}]*\}\s*=\s*magerie\.Modifier\b/
    const viaName = new RegExp(`\\b(?:${[...aliases].join("|")})\\.Meta\\b`)
    const hits = []
    lines.forEach((text, i) => {
        if (COMMENT.test(text)) return
        if (!viaName.test(text) && !META_TRUE.test(text) && !destructured.test(text) && !metaNumber(text)) return
        if (MARK.test(text) || (i > 0 && COMMENT.test(lines[i - 1]) && MARK.test(lines[i - 1]))) return
        hits.push({ line: i + 1, text: text.trim() })
    })
    return hits
}

const SAMPLES = [
    ["magerie.injectKey(\"a\", \"KeyA\", { modifiers: magerie.Modifier.Meta })", 1],
    ["const M = magerie.Modifier\nmagerie.injectDrag(0, 0, 9, 9, { modifiers: M.Meta | M.Shift })", 1],
    ["const META = magerie.Modifier.Meta", 1],
    ["const { Meta } = magerie.Modifier", 1],
    ["magerie.injectClick(x, y, { metaKey: true })", 1],
    ["elem.handleSelectKeyDown(\"a\", 8)", 1],
    ["magerie.injectKey(\"a\", \"KeyA\", { modifiers: 9 })", 1],
    ["elem.handleSelectKeyDown(\"a\", 2)", 0],
    ["elem.handleSelectKeyDown(\"a\", primaryModifier())", 0],
    ["magerie.injectKey(\"a\", \"KeyA\", { modifiers: 1 })", 0],
    ["magerie.injectKey(\"a\", \"KeyA\", { modifiers: primaryModifier() })", 0],
    ["magerie.injectClickOnElement(id, { metaKey })", 0],
    ["expect(e.metaKey).toBe(true)", 0],
    ["// a bare magerie.Modifier.Meta is the Windows key there", 0],
    ["const bit = magerie.Modifier.Meta   // bare Meta: this test reads the Meta key itself", 0],
    ["// bare Meta: this test reads the Meta key itself\nconst bit = magerie.Modifier.Meta", 0],
    ["// bare Meta:\nconst bit = magerie.Modifier.Meta", 1],
]

const misjudged = SAMPLES.filter(([src, want]) => bareMetaLines(src).length !== want)
if (misjudged.length > 0) {
    console.log("check-bare-meta: the matcher misjudges its own samples:")
    for (const [src, want] of misjudged) console.log(`  wanted ${want}, got ${bareMetaLines(src).length}: ${JSON.stringify(src)}`)
    process.exit(1)
}

const files = execFileSync("git", ["ls-files", "js/tests/*.ts", "js/tests/*.tsx"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(Boolean)

const hits = []
for (const f of files) {
    let text
    try { text = readText(join(ROOT, f)) } catch { continue }   // deleted in the work tree
    for (const h of bareMetaLines(text)) hits.push(`  ${f}:${h.line}: ${h.text.slice(0, 120)}`)
}

console.log(`bare Meta in ${files.length} test files: ${hits.length}`)
if (hits.length > 0) {
    console.log(hits.slice(0, 40).join("\n"))
    if (hits.length > 40) console.log(`  ... and ${hits.length - 40} more`)
    console.log("Inject the app's Cmd with primaryModifier() (js/tests/framework), or { modifiers: primaryModifier() } for a click.")
    console.log("A line that means the Meta key itself says why: // bare Meta: <why>")
    if (process.argv.includes("--check")) process.exit(1)
}
