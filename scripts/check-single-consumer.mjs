#!/usr/bin/env node
// check-single-consumer.mjs: shared homes hold shared code (#926 A18).
//
// utils/ and the UI kit (components/) are where code goes once two modules
// use it. Code only one module uses belongs in that module (docs/architecture.md,
// deep modules): read with its caller, not beside unrelated helpers. The unit
// is a source file, or a subfolder (a kit family such as components/nodes),
// and a consumer is a top-level js/src module other than the home; tests,
// examples and fixtures do not count. A unit with exactly one consumer fails
// unless ALLOWED names it (shrink only); one with none is the unused-export
// ratchet's business, not this one's.
//
//   node scripts/check-single-consumer.mjs           exit 1 on a new single-consumer unit
//   node scripts/check-single-consumer.mjs --list    every unit and its consumers

import { readdirSync, statSync } from "node:fs"
import { join, dirname, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = join(ROOT, "js/src")
const ts = createRequire(join(ROOT, "js/package.json"))("typescript")

const HOMES = ["utils", "components"]

// Single-consumer units allowed today, per home: shrink only. Each says why it
// stays shared, or is a move still owed.
const PUBLISHED = "the engine's published component set (docs/ui-components.md): offered to any surface, not app code"
const ALLOWED = {
    utils: {
        cursorClaims: "the cursor override's one writer: every surface that sets a cursor asks here (lint, docs/cursor-states.md)",
    },
    components: {
        Checkerboard: PUBLISHED,
        ErrorBoundary: PUBLISHED,
        FlatList: PUBLISHED,
        HSVColorPicker: PUBLISHED,
        KeyboardHints: PUBLISHED,
        ShortcutHint: PUBLISHED,
        Svg: PUBLISHED,
        divider: PUBLISHED,
        toolbar: "the toolbar shells, one family with its own doc (docs/ui-toolbar.md)",
        recentColors: "a seam: the kit's ColorPickerPanel reads it and settings provides it, so it cannot live in settings",
        Ruler: "owed: moves beside node-graph/frame/FrameRulers with the Frame split (#926 A10 step 4)",
        PixelGrid: "owed: moves beside node-graph/frame/FramePixelGrid with the Frame split (#926 A10 step 4)",
    },
}

const SKIP_DIRS = new Set(["examples", "fixtures"])
const files = []
const walk = dir => {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) { if (dir !== SRC || !SKIP_DIRS.has(name)) walk(p) }
        else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) files.push(p)
    }
}
walk(SRC)
const moduleOf = f => relative(SRC, f).split(sep)[0].replace(/\.tsx?$/, "")

const parse = file => ts.createSourceFile(file, readText(file), ts.ScriptTarget.Latest, true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

/** A specifier's target path without extension, or null for a package. */
function resolveSpec(file, spec) {
    return spec.startsWith(".") ? resolve(dirname(file), spec) : null
}

/** The unit a path inside `home` belongs to: its first segment, extension off. */
function unitOf(home, abs) {
    const rel = relative(join(SRC, home), abs)
    if (rel.startsWith("..")) return null
    const first = rel.split(sep)[0].replace(/\.tsx?$/, "")
    return first === "" || first === "index" ? "index" : first
}

/** Name -> unit for everything `home`'s index exports from inside the home. */
function exportMap(home) {
    const indexFile = ["index.ts", "index.tsx"].map(n => join(SRC, home, n)).find(p => { try { return statSync(p).isFile() } catch { return false } })
    const map = new Map()
    const names = new Set()
    const addFile = (file, unit) => {
        const sf = parse(file)
        for (const st of sf.statements) {
            const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) ?? [] : []
            if (!mods.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
            if (st.name?.text) map.set(st.name.text, unit)
            if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) map.set(d.name.text, unit)
        }
    }
    const sf = parse(indexFile)
    for (const st of sf.statements) {
        if (!ts.isExportDeclaration(st)) continue
        if (!st.moduleSpecifier) continue
        const abs = resolveSpec(indexFile, st.moduleSpecifier.text)
        const unit = abs && unitOf(home, abs)
        if (!unit) continue   // a re-export of another module
        if (!st.exportClause) {
            const target = [".ts", ".tsx", "/index.ts", "/index.tsx"].map(x => abs + x).find(p => { try { return statSync(p).isFile() } catch { return false } })
            if (target) addFile(target, unit)
            continue
        }
        if (ts.isNamedExports(st.exportClause)) for (const el of st.exportClause.elements) { map.set(el.name.text, unit); names.add(el.name.text) }
    }
    return map
}

const report = new Map()   // "home/unit" -> Set(consumer module)
const maps = Object.fromEntries(HOMES.map(h => [h, exportMap(h)]))
for (const home of HOMES) for (const unit of new Set(maps[home].values())) report.set(`${home}/${unit}`, new Set())

for (const file of files) {
    const from = moduleOf(file)
    const sf = parse(file)
    const visit = node => {
        const spec = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
            ? node.moduleSpecifier.text : null
        if (spec) {
            const abs = resolveSpec(file, spec)
            for (const home of HOMES) {
                if (!abs || from === home) continue
                const unit = unitOf(home, abs)
                if (!unit) continue
                const credit = u => { if (!report.has(`${home}/${u}`)) report.set(`${home}/${u}`, new Set()); report.get(`${home}/${u}`).add(from) }
                if (unit !== "index") { credit(unit); continue }
                const clause = ts.isImportDeclaration(node) ? node.importClause : null
                const bindings = clause?.namedBindings
                const exportEls = ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : null
                const els = bindings && ts.isNamedImports(bindings) ? bindings.elements : exportEls
                if (!els) { for (const u of new Set(maps[home].values())) credit(u); continue }   // namespace or star: every unit
                for (const el of els) {
                    const name = (el.propertyName ?? el.name).text
                    const u = maps[home].get(name)
                    if (u) credit(u)
                }
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
}

if (process.argv.includes("--list")) {
    for (const [unit, consumers] of [...report].sort()) console.log(`${unit.padEnd(44)} ${[...consumers].sort().join(" ") || "(none)"}`)
    process.exit(0)
}

const problems = []
for (const [key, consumers] of report) {
    const [home, unit] = key.split("/")
    const allowed = ALLOWED[home]?.[unit] !== undefined
    if (consumers.size === 1 && !allowed) problems.push(`${key}: only ${[...consumers][0]} uses it. Move it into ${[...consumers][0]}/, or say in ALLOWED why it stays shared.`)
    if (consumers.size !== 1 && allowed) problems.push(`${key}: ALLOWED, but ${consumers.size} module(s) use it now. Take it off the list (shrink only).`)
}
for (const [home, units] of Object.entries(ALLOWED)) for (const unit of Object.keys(units)) {
    if (!report.has(`${home}/${unit}`)) problems.push(`${home}/${unit}: ALLOWED, but no longer exported. Take it off the list.`)
}
if (problems.length) {
    for (const p of problems.sort()) console.error(p)
    process.exit(1)
}
const counted = [...report.values()].filter(c => c.size >= 2).length
console.log(`check-single-consumer: OK, ${counted} shared unit(s) in ${HOMES.join(", ")}, ${Object.values(ALLOWED).reduce((n, u) => n + Object.keys(u).length, 0)} allowed single-consumer.`)
