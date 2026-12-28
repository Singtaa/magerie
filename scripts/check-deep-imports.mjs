#!/usr/bin/env node
// check-deep-imports.mjs — entry-point-bypass scanner (audit-12).
//
// docs/architecture.md and components/README forbid deep imports: code must
// import a subsystem through its entry point (index.ts), not reach past it into
// an internal file. check-module-dag.mjs catches IMPORT CYCLES; this catches
// ENTRY-POINT BYPASSES, which are a different invariant.
//
// An import from OUTSIDE a gated module into one of its internal files is a
// violation. In js/src that counts type-only imports and inline `import("...")`
// types too: a type another module reads is part of the contract, so it comes
// through the entry, which exports it from its types.ts (check-shape-files.mjs;
// #922 L7, option a). Two things are explicitly allowed:
//   - the module root           (`../components`)
//   - a sub-entry-point         (`../components/chat` — a dir with its own index)
// Only a bare internal file (`../components/View`, `../nodes/sourceDirectives`)
// trips the gate.
//
// Scope: gated to the modules with a single clean entry point that the audit
// flagged (components, nodes, mal); since 2026-09-30 every module directory
// under js/src is gated. examples/ and fixtures/ are dev-only and exempt.
//
// js/tests is scanned too (architecture review 2026-10-06, R3): a test that
// reaches past an entry point couples the suite to a file layout, so splitting
// NodeGraph.tsx or usePainting.ts breaks dozens of suites with no behaviour
// change. The imports that exist for a reason (the symbol is a test-only
// internal the entry does not export) are listed, file by file, in
// scripts/deep-imports-tests-allowlist.json, each internal with its reason.
// That list only shrinks: a new test deep import fails the gate, and an entry
// a test no longer needs fails it too until --update-allowlist drops it.
//
// `<module>/testing` is the test-only entry point (js/src/README.md): free for
// js/tests, a violation from js/src (ESLint refuses it there too).
//
// Modes:
//   node scripts/check-deep-imports.mjs                     report (always exit 0)
//   node scripts/check-deep-imports.mjs --check             gate: exit 1 on any new
//                                                           (non-allowlisted) violation
//                                                           or stale test allowlist entry
//   node scripts/check-deep-imports.mjs --update-allowlist  drop stale test entries
//                                                           (never adds one)

import { readdirSync, statSync, existsSync, writeFileSync } from "node:fs"
import { join, dirname, resolve, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../js/src")
const TESTS = resolve(SRC, "../tests")
const REPO = resolve(SRC, "../..")
const TESTS_ALLOWLIST = resolve(REPO, "scripts/deep-imports-tests-allowlist.json")

// Config
const SKIP_DIRS = new Set(["examples", "fixtures"]) // dev-only, not app modules
// Every js/src module directory is gated (widened from components / nodes /
// mal after the 2026-09-30 audit found the whole tree already clean).
const GATED_MODULES = new Set(readdirSync(SRC).filter(d => !SKIP_DIRS.has(d) && statSync(join(SRC, d)).isDirectory()))

// Known, intentional bypasses (normalized "module/subpath" target keys, no
// extension). `--check` fails on any deep import NOT in this set. Keep the list
// short and justified; prefer fixing over adding.
//   - nodes/_floodFillSeed: a `_`-prefixed private GPU helper deliberately
//     shared with node-graph's Color Drop tool;
//     promoting it to the public nodes/ surface would over-expose an internal.
const ALLOWED = new Set([
    "nodes/_floodFillSeed",
])

// Source walk
function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        const st = statSync(p)
        if (st.isDirectory()) {
            if (dir === SRC && SKIP_DIRS.has(name)) continue
            if (name === "node_modules") continue
            yield* walk(p)
        } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
            yield p
        }
    }
}

function moduleOf(file) {
    return relative(SRC, file).split(sep)[0]
}

// Import parsing (mirrors check-module-dag.mjs)
const IMPORT_RE = /(?:^|\n)\s*(import|export)\s+([\s\S]*?)\s*from\s*["']([^"']+)["']/g
// An inline type (`import("../x").T`) or a dynamic import.
const IMPORT_CALL_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g

function isTypeOnlyClause(clause) {
    const c = clause.trim()
    if (c.startsWith("type ") || c.startsWith("type{")) return true
    const m = c.match(/^\{([\s\S]*)\}$/)
    if (m) {
        const specs = m[1].split(",").map(s => s.trim()).filter(Boolean)
        if (specs.length > 0 && specs.every(s => s.startsWith("type "))) return true
    }
    return false
}

/** Does `abs` resolve to a directory that has its own index.{ts,tsx} (a sub-entry)? */
function isEntryPointDir(abs) {
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return false
    return existsSync(join(abs, "index.ts")) || existsSync(join(abs, "index.tsx"))
}

// Scan
const violations = []
/** Test deep imports: "module/subpath" -> Set of repo-relative test files. */
const testImports = new Map()

function* deepImports(file, from, isTest = false) {
    const src = readText(file)
    const specs = []
    for (const [, , clause, spec] of src.matchAll(IMPORT_RE)) {
        // A test may name an internal type; js/src goes through the entry.
        if (isTest && isTypeOnlyClause(clause)) continue
        specs.push(spec)
    }
    if (!isTest) for (const [, spec] of src.matchAll(IMPORT_CALL_RE)) specs.push(spec)
    for (const spec of specs) {
        if (!spec.startsWith(".")) continue

        const abs = resolve(dirname(file), spec)
        const rel = relative(SRC, abs)
        if (rel.startsWith("..")) continue // escapes js/src

        const parts = rel.split(sep)
        const target = parts[0]
        if (target === from) continue            // intra-module
        if (!GATED_MODULES.has(target)) continue // not a gated subsystem

        const subpath = parts.slice(1).join("/")
        if (subpath === "" || subpath === "index") continue // module root
        if (isEntryPointDir(abs)) continue                  // sub-entry-point (dir w/ index)
        if (isTest && subpath === "testing") continue        // test-only entry point

        const key = `${target}/${subpath}`.replace(/\.(ts|tsx)$/, "")
        if (ALLOWED.has(key)) continue
        yield { spec, key }
    }
}

for (const file of walk(SRC)) {
    for (const d of deepImports(file, moduleOf(file))) violations.push({ from: relative(SRC, file), ...d })
}

// Tests: every import from js/tests comes from outside every module.
const testsAllow = existsSync(TESTS_ALLOWLIST) ? JSON.parse(readText(TESTS_ALLOWLIST)) : { internals: {} }
const testViolations = []
for (const file of walk(TESTS)) {
    const rel = relative(REPO, file).split(sep).join("/")
    for (const d of deepImports(file, null, true)) {
        if (!testImports.has(d.key)) testImports.set(d.key, new Set())
        testImports.get(d.key).add(rel)
        if (!testsAllow.internals[d.key]?.files.includes(rel)) testViolations.push({ from: rel, ...d })
    }
}
const stale = []
for (const [key, entry] of Object.entries(testsAllow.internals)) {
    for (const file of entry.files) if (!testImports.get(key)?.has(file)) stale.push({ key, file })
}
if (process.argv.includes("--update-allowlist")) {
    for (const { key, file } of stale) {
        const entry = testsAllow.internals[key]
        entry.files = entry.files.filter(f => f !== file)
        if (entry.files.length === 0) delete testsAllow.internals[key]
    }
    writeFileSync(TESTS_ALLOWLIST, JSON.stringify(testsAllow, null, 4) + "\n")
    console.log(`Dropped ${stale.length} stale test allowlist entr${stale.length === 1 ? "y" : "ies"}.`)
    stale.length = 0
}

// Report
console.log(`js/src deep-import scan (gated: ${[...GATED_MODULES].join(", ")})`)
console.log("")
if (ALLOWED.size > 0) {
    console.log(`Allowlisted deep imports (intentional): ${[...ALLOWED].join(", ")}`)
    console.log("")
}
if (violations.length === 0) {
    console.log("No entry-point bypasses: gated subsystems are imported through their entry points.")
} else {
    console.log(`Entry-point bypasses: ${violations.length}`)
    for (const v of violations) {
        console.log(`  ${v.from}`)
        console.log(`      ${v.spec}   (route through "../${v.key.split("/")[0]}")`)
    }
}

const allowedTestImports = Object.values(testsAllow.internals).reduce((n, e) => n + e.files.length, 0)
console.log("")
console.log(`js/tests: ${testViolations.length} new deep import(s); ${allowedTestImports - stale.length} allowlisted (test-only internals, ${Object.keys(testsAllow.internals).length} files of js/src)`)
for (const v of testViolations) {
    console.log(`  ${v.from}`)
    console.log(`      ${v.spec}   (route through "src/${v.key.split("/")[0]}")`)
}
for (const s of stale) console.log(`  stale allowlist entry: ${s.file} no longer imports ${s.key}`)

if (process.argv.includes("--check") && (violations.length > 0 || testViolations.length > 0 || stale.length > 0)) {
    console.error("")
    if (violations.length > 0) {
        console.error(`✗ ${violations.length} deep import(s) in js/src bypass a subsystem entry point`)
        console.error("  Import through the module's index.ts, or add a justified entry to ALLOWED.")
    }
    if (testViolations.length > 0) {
        console.error(`✗ ${testViolations.length} deep import(s) in js/tests bypass a subsystem entry point`)
        console.error("  Import through the module's entry (it may already export the symbol). If the test needs an")
        console.error("  internal the entry should not export, add the file under that internal in")
        console.error("  scripts/deep-imports-tests-allowlist.json, with the reason.")
    }
    if (stale.length > 0) {
        console.error(`✗ ${stale.length} test allowlist entr${stale.length === 1 ? "y is" : "ies are"} stale (the import is gone): the list only shrinks.`)
        console.error("  Run: node scripts/check-deep-imports.mjs --update-allowlist")
    }
    process.exit(1)
}
