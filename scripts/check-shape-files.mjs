#!/usr/bin/env node
// check-shape-files.mjs: a module's contract lives in its types.ts (#926 A8,
// #922 L7 option a), or in a types/ folder split
// by concern where one file would pass the max-lines cap
// (docs/architecture.md "Contract files").
//
//   functions     functions and classes in a types.ts or under a types/
//                 folder (types only there)
//   typeExports   types an entry file exports that are declared outside a
//                 types.ts or types/ folder; a component's `*Props` beside
//                 its .tsx is fine. A types/index.ts is not an entry file.
//                 Kept by name: a new one fails while an old one moves.
//   unused        value exports in js/src that no file imports, through any
//                 chain of re-exports
//
// Syntax only (no type checker): imports and re-exports are resolved by path,
// the tsconfig alias included; `import * as` and `import()` count as using
// every export. Each kind is a shrink-only count per file in
// scripts/shape-files-baseline.json (typeExports: the names): more fails,
// fewer asks for --write-baseline. examples/ and fixtures/ import but are not
// checked.
//
//   node scripts/check-shape-files.mjs                    report (exit 0)
//   node scripts/check-shape-files.mjs --check            gate: exit 1 on drift
//   node scripts/check-shape-files.mjs --write-baseline   after a shrink

import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = join(ROOT, "js/src")
const TESTS = join(ROOT, "js/tests")
const BASELINE = join(ROOT, "scripts/shape-files-baseline.json")
const KINDS = ["functions", "typeExports", "unused"]
const NOT_CHECKED = new Set(["examples", "fixtures"])

const ts = createRequire(join(ROOT, "js/package.json"))("typescript")
const TSCONFIG = JSON.parse(readText(join(ROOT, "js/tsconfig.json"))).compilerOptions
const BASE_URL = resolve(ROOT, "js", TSCONFIG.baseUrl)
const ALIASES = Object.entries(TSCONFIG.paths ?? {}).map(([k, [v]]) => [k, resolve(BASE_URL, v)])

const files = []
const walk = dir => {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p) }
        else if (/\.(tsx?|mjs)$/.test(name) && !name.endsWith(".d.ts")) files.push(p)
    }
}
walk(SRC)
walk(TESTS)
const fileSet = new Set(files)
const rel = f => relative(ROOT, f).split(sep).join("/")
const moduleOf = f => relative(SRC, f).split(sep)[0]
const checked = f => f.startsWith(SRC + sep) && !NOT_CHECKED.has(moduleOf(f))
const inTypesDir = f => dirname(f).split(sep).pop() === "types"
const isTypesHome = f => f.split(sep).pop() === "types.ts" || inTypesDir(f)

function resolveSpec(from, spec) {
    let base
    if (spec.startsWith(".")) base = resolve(dirname(from), spec)
    else {
        const alias = ALIASES.find(([k]) => k === spec)
        base = alias ? alias[1] : resolve(BASE_URL, spec)
    }
    for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
        if (fileSet.has(c)) return c
    }
    return null
}

// Per file: what it declares, re-exports and imports.
const info = new Map()
for (const f of files) {
    const src = ts.createSourceFile(f, readText(f), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const it = { decls: new Map(), named: new Map(), stars: [], imports: [], all: [], functions: 0 }
    const exported = n => ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Export
    const line = n => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1
    for (const st of src.statements) {
        if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) it.functions++
        if (ts.isVariableStatement(st) && st.declarationList.declarations.some(d => d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer) || ts.isClassExpression(d.initializer)))) it.functions++
        if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
            const target = resolveSpec(f, st.moduleSpecifier.text)
            const b = st.importClause?.namedBindings
            if (!target) continue
            if (b && ts.isNamespaceImport(b)) it.all.push(target)
            for (const e of b && ts.isNamedImports(b) ? b.elements : []) it.imports.push([target, (e.propertyName ?? e.name).text])
            if (st.importClause?.name) it.imports.push([target, "default"])
            continue
        }
        if (ts.isExportDeclaration(st)) {
            const target = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? resolveSpec(f, st.moduleSpecifier.text) : null
            if (!st.exportClause) { if (target) it.stars.push(target); continue }
            if (ts.isNamespaceExport(st.exportClause)) { if (target) it.all.push(target); continue }
            for (const e of st.exportClause.elements) {
                const from = (e.propertyName ?? e.name).text
                if (target) it.named.set(e.name.text, [target, from])
                else it.named.set(e.name.text, [f, from])   // export { local }
            }
            continue
        }
        if (!exported(st)) continue
        const kind = ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) ? "type" : "value"
        if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) { if (ts.isIdentifier(d.name)) it.decls.set(d.name.text, { kind, line: line(d) }) }
        else if (st.name) it.decls.set(st.name.text, { kind, line: line(st) })
        if (ts.getCombinedModifierFlags(st) & ts.ModifierFlags.Default) it.decls.set("default", { kind, line: line(st) })
    }
    // import("...") anywhere uses the whole module.
    const visit = n => {
        if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
            const target = resolveSpec(f, n.arguments[0].text)
            if (target) it.all.push(target)
        }
        ts.forEachChild(n, visit)
    }
    visit(src)
    info.set(f, it)
}

// The file that declares `name` as seen through `f`'s exports, or null.
function declaring(f, name, seen = new Set()) {
    const key = `${f}#${name}`
    if (seen.has(key)) return null
    seen.add(key)
    const it = info.get(f)
    if (!it) return null
    if (it.decls.has(name)) return { file: f, name, ...it.decls.get(name) }
    const n = it.named.get(name)
    if (n) return n[0] === f ? (it.decls.has(n[1]) ? { file: f, name: n[1], ...it.decls.get(n[1]) } : null) : declaring(n[0], n[1], seen)
    for (const s of it.stars) { const d = declaring(s, name, seen); if (d) return d }
    return null
}

// Used declarations: every import, followed down its re-export chain.
const used = new Set(), wholeFiles = new Set()
const markAll = (f, seen = new Set()) => {
    if (seen.has(f)) return
    seen.add(f)
    wholeFiles.add(f)
    const it = info.get(f)
    if (!it) return
    for (const [t] of it.named.values()) markAll(t, seen)
    for (const s of it.stars) markAll(s, seen)
}
for (const [f, it] of info) {
    for (const [target, name] of it.imports) { const d = declaring(target, name); if (d && d.file !== f) used.add(`${d.file}#${d.name}`) }
    for (const target of it.all) markAll(target)
}

const now = Object.fromEntries(KINDS.map(k => [k, {}]))
const add = (k, f, by = 1) => { now[k][rel(f)] = (now[k][rel(f)] ?? 0) + by }
const addName = (k, f, name) => { (now[k][rel(f)] ??= []).push(name) }
for (const [f, it] of info) {
    if (!checked(f)) continue
    const base = f.split(sep).pop()
    if (isTypesHome(f) && it.functions) add("functions", f, it.functions)
    if (/^index\.tsx?$/.test(base) && dirname(f) !== SRC && !inTypesDir(f)) {
        const names = new Set([...it.decls.keys(), ...it.named.keys()])
        for (const s of it.stars) for (const n of exportNames(s)) names.add(n)
        for (const n of names) {
            const d = declaring(f, n)
            if (!d || d.kind !== "type" || moduleOf(d.file) !== moduleOf(f)) continue
            if (isTypesHome(d.file) || (/Props$/.test(n) && d.file.endsWith(".tsx"))) continue
            addName("typeExports", f, n)
        }
    }
    if (wholeFiles.has(f)) continue
    for (const [n, d] of it.decls) if (d.kind === "value" && !used.has(`${f}#${n}`)) add("unused", f)
}
function exportNames(f, seen = new Set()) {
    if (seen.has(f)) return []
    seen.add(f)
    const it = info.get(f)
    if (!it) return []
    return [...it.decls.keys(), ...it.named.keys(), ...it.stars.flatMap(s => exportNames(s, seen))].filter(n => n !== "default")
}

const size = v => Array.isArray(v) ? v.length : v ?? 0
const total = k => Object.values(now[k]).reduce((a, b) => a + size(b), 0)
const summary = KINDS.map(k => `${k} ${total(k)}`).join(", ")
const sorted = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, Array.isArray(o[k]) ? [...o[k]].sort() : o[k]]))
if (process.argv.includes("--write-baseline")) {
    writeFileSync(BASELINE, JSON.stringify(Object.fromEntries(KINDS.map(k => [k, sorted(now[k])])), null, 1) + "\n")
    console.log(`shape files baseline written: ${summary}`)
    process.exit(0)
}
const base = existsSync(BASELINE) ? JSON.parse(readText(BASELINE)) : {}
const grew = [], tighter = []
for (const k of KINDS) {
    for (const f of new Set([...Object.keys(now[k]), ...Object.keys(base[k] ?? {})])) {
        const was = base[k]?.[f], is = now[k][f]
        if (Array.isArray(is) || Array.isArray(was)) {
            const old = new Set(was ?? []), cur = new Set(is ?? [])
            const added = [...cur].filter(n => !old.has(n)), gone = [...old].filter(n => !cur.has(n))
            if (added.length) grew.push(`  ${k}: ${f} exports ${added.join(", ")}, declared outside a types.ts`)
            if (gone.length) tighter.push(`  ${k}: ${f} no longer exports ${gone.join(", ")} from outside a types.ts`)
            continue
        }
        if (size(is) > size(was)) grew.push(`  ${k}: ${f} ${size(was)} -> ${size(is)}`)
        else if (size(is) < size(was)) tighter.push(`  ${k}: ${f} ${size(was)} -> ${size(is)}`)
    }
}
console.log(`shape files, ${files.length} files: ${summary}`)
if (grew.length) {
    console.log(`✗ shape files grew in ${grew.length} place(s):`)
    console.log(grew.slice(0, 40).join("\n"))
    console.log("Fix: a types.ts holds types only; a module's entry exports types from its types.ts (a component's *Props may sit beside it); delete an export nothing imports.")
}
if (tighter.length) {
    console.log(`✗ shape files baseline can tighten in ${tighter.length} place(s):`)
    console.log(tighter.slice(0, 20).join("\n"))
    console.log("Run: node scripts/check-shape-files.mjs --write-baseline")
}
if (process.argv.includes("--check") && (grew.length || tighter.length)) process.exit(1)
