#!/usr/bin/env node
// check-native-executor-params.mjs — JS param spec vs native executor drift gate.
//
// Production runs a C++ executor for several node types
// (src/core/pipeline/ExecutorRegistry.cpp); the JS definition's execute() is
// the twin that unit tests and the CPU fallback call. Native reads params by
// hand-typed JSON key with a hand-typed fallback, and NOTHING tied those to
// the JS `parameters` spec: a param added to definition.ts alone is a dead
// control on the board while every test passes (#588: Noise fractal / warp /
// lacunarity / Voronoi Cell shipped as no-ops for weeks). Docs said "read it
// natively in the same commit"; an agent cannot remember a rule across
// sessions, so this makes it a gate.
//
// For every `registry.Register("<type>", Execute<Fn>)` pair it compares:
//   1. every JS `parameters` key is read in the native body            (#588 class)
//   2. every key the native body reads exists in the JS `parameters`  (phantom key)
//   3. where both sides carry a LITERAL default, the values are equal (default drift:
//      a native fallback that differs from the spec default changes what a saved
//      document without that key renders as; see insight_param_compat_display)
//   4. every port id the native body names ("in-a", "out-image") is a port of
//      the JS definition, an input for "in-", an output for "out-". Native
//      reads its inputs and names its outputs by these literals, so a port
//      renamed in definition.ts alone passes every other check and leaves the
//      node reading nothing in production. A literal in a function the
//      executor calls (SingleInputFilter) counts for each executor calling it;
//      one in no executor's reach fails, since no node can be checked for it.
//
// Parsing: the native side is regex over `params.{Number,String,Bool}Or("key",
// <fallback>)` on the core JSON value each executor parses its paramsJson into
// (+ the `params.Find("key")` / `FindArray` / `FindObject` probes);
// the JS side is the TypeScript compiler API over the definition's
// `parameters:` object literal, so nested objects and comments are safe.
//
// Modes:
//   node scripts/check-native-executor-params.mjs            report (always exit 0)
//   node scripts/check-native-executor-params.mjs --check    gate: exit 1 on any drift

import { existsSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const REGISTRY = join(ROOT, "src/core/pipeline/ExecutorRegistry.cpp")
const NODES_DIR = join(ROOT, "js/src/nodes")
const CHECK = process.argv.includes("--check")

const require = createRequire(join(ROOT, "js/package.json"))
const ts = require("typescript")

// Allowlist
// Keys a native executor reads that are deliberately NOT JS parameters, or
// JS parameters that are deliberately not read natively. Every entry needs a
// reason; the list only shrinks.
const ALLOW = {
    // (none today: all nine twins are in sync as of 2026-09-10)
}

// Native side
const cpp = readText(REGISTRY)

// registry.Register("blend", ExecuteBlend);
const registered = []
for (const m of cpp.matchAll(/registry\.Register\("([^"]+)",\s*([A-Za-z0-9_]+)\)/g)) {
    registered.push({ type: m[1], fn: m[2] })
}
if (registered.length === 0) {
    console.error("check-native-executor-params: found no registry.Register() calls; parser out of date?")
    process.exit(1)
}

function nativeBody(fn) {
    const start = cpp.indexOf(`ExecutorResult ${fn}(`)
    if (start < 0) return null
    // Body runs until the next top-level definition or section banner.
    const rest = cpp.slice(start + 1)
    const next = rest.search(/\n(ExecutorResult |void |static |\/\/ ──)/)
    return next < 0 ? cpp.slice(start) : cpp.slice(start, start + 1 + next)
}

function parseLiteral(text) {
    const t = text.trim()
    if (/^-?\d+(\.\d+)?f?$/.test(t)) return { kind: "number", value: parseFloat(t) }
    if (/^"([^"\\]|\\.)*"$/.test(t)) return { kind: "string", value: JSON.parse(t) }
    if (t === "true" || t === "false") return { kind: "boolean", value: t === "true" }
    return null // computed fallback (req.outputWidth, finalScale, ...): not comparable
}

function nativeReads(body) {
    const reads = new Map() // key -> { default: literal|null, line }
    const lineOf = (idx) => body.slice(0, idx).split("\n").length
    const re = /\bparams\.(Number|String|Bool)Or\(\s*"([^"]+)"(?:\s*,\s*([^)]*?))?\)/g
    for (const m of body.matchAll(re)) {
        const key = m[2]
        const def = m[3] !== undefined ? parseLiteral(m[3]) : null
        if (!reads.has(key)) reads.set(key, { default: def, line: lineOf(m.index) })
    }
    // Presence and structure probes: params.Find("scaleLock"), params.FindArray("colors")
    for (const m of body.matchAll(/\bparams\.Find(?:Array|Object)?\(\s*"([^"]+)"\s*\)/g)) {
        if (!reads.has(m[1])) reads.set(m[1], { default: null, line: lineOf(m.index) })
    }
    return reads
}

// JS side
function findDefinitionFile(type) {
    // Walk js/src/nodes for a definition.ts whose top-level `type: "<type>"`.
    const stack = [NODES_DIR]
    const needle = new RegExp(`^\\s{4}type: "${type}",`, "m")
    const { readdirSync, statSync } = require("node:fs")
    while (stack.length) {
        const dir = stack.pop()
        for (const entry of readdirSync(dir)) {
            const p = join(dir, entry)
            if (statSync(p).isDirectory()) { stack.push(p); continue }
            if (entry === "definition.ts" && needle.test(readText(p))) return p
        }
    }
    return null
}

function jsLiteral(node) {
    if (!node) return null
    if (ts.isNumericLiteral(node)) return { kind: "number", value: parseFloat(node.text) }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
        return { kind: "number", value: -parseFloat(node.operand.text) }
    }
    if (ts.isStringLiteral(node)) return { kind: "string", value: node.text }
    if (node.kind === ts.SyntaxKind.TrueKeyword) return { kind: "boolean", value: true }
    if (node.kind === ts.SyntaxKind.FalseKeyword) return { kind: "boolean", value: false }
    return null
}

function jsParams(file) {
    const src = readText(file)
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
    let params = null
    function visit(node) {
        if (params) return
        if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "parameters" && ts.isObjectLiteralExpression(node.initializer)) {
            params = new Map()
            for (const prop of node.initializer.properties) {
                if (!ts.isPropertyAssignment(prop)) continue
                const key = prop.name.getText(sf).replace(/^["']|["']$/g, "")
                let def = null, deprecated = false
                if (ts.isObjectLiteralExpression(prop.initializer)) {
                    for (const inner of prop.initializer.properties) {
                        if (!ts.isPropertyAssignment(inner)) continue
                        const n = inner.name.getText(sf)
                        if (n === "default") def = jsLiteral(inner.initializer)
                        if (n === "deprecated" && inner.initializer.kind === ts.SyntaxKind.TrueKeyword) deprecated = true
                    }
                }
                params.set(key, { default: def, deprecated, line: sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1 })
            }
            return
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
    return params
}

// Port ids
// Comments blanked to spaces, so offsets still match `cpp` and a port id
// quoted in a comment is not a read.
const cppCode = cpp.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => m.startsWith("\"") ? m : m.replace(/[^\n]/g, " "))
const PORT_ID = /"((?:in|out)-[A-Za-z0-9-]+)"/g

function bodyRange(fn) {
    const start = cpp.indexOf(`ExecutorResult ${fn}(`)
    if (start < 0) return null
    return [start, start + nativeBody(fn).length]
}

// `fn` and every ExecutorResult function of this file it calls, transitively.
function reachable(fn) {
    const seen = new Set([fn])
    const stack = [fn]
    while (stack.length) {
        const range = bodyRange(stack.pop())
        if (!range) continue
        for (const m of cppCode.slice(range[0], range[1]).matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
            if (seen.has(m[1]) || !cpp.includes(`ExecutorResult ${m[1]}(`)) continue
            seen.add(m[1])
            stack.push(m[1])
        }
    }
    return [...seen]
}

function nativePortIds(fns) {
    const ids = new Map() // id -> line in ExecutorRegistry.cpp
    for (const f of fns) {
        const range = bodyRange(f)
        if (!range) continue
        for (const m of cppCode.slice(range[0], range[1]).matchAll(PORT_ID)) {
            if (!ids.has(m[1])) ids.set(m[1], cpp.slice(0, range[0] + m.index).split("\n").length)
        }
    }
    return ids
}

// The definition's `ports: { inputs: [...], outputs: [...] }`, ids as written.
// A port that is not an object literal with a string `id` makes the list
// unreadable (null): the gate then says so instead of guessing.
function jsPorts(file) {
    const src = readText(file)
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
    let ports = null
    function visit(node) {
        if (ports) return
        if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "ports" && ts.isObjectLiteralExpression(node.initializer)) {
            ports = { inputs: new Set(), outputs: new Set(), unreadable: [] }
            for (const side of node.initializer.properties) {
                if (!ts.isPropertyAssignment(side)) continue
                const key = side.name.getText(sf)
                if (key !== "inputs" && key !== "outputs") continue
                if (!ts.isArrayLiteralExpression(side.initializer)) { ports.unreadable.push(key); continue }
                for (const el of side.initializer.elements) {
                    const id = ts.isObjectLiteralExpression(el)
                        ? el.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(sf) === "id")
                        : null
                    if (id && ts.isStringLiteral(id.initializer)) ports[key].add(id.initializer.text)
                    else ports.unreadable.push(`${key}[${side.initializer.elements.indexOf(el)}]`)
                }
            }
            return
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
    return ports
}

// Compare
const problems = []
const checkedRanges = []
const rows = []
for (const { type, fn } of registered) {
    const body = nativeBody(fn)
    if (!body) { problems.push(`${type}: native function ${fn} not found in ExecutorRegistry.cpp`); continue }
    const defFile = findDefinitionFile(type)
    if (!defFile) { problems.push(`${type}: no js/src/nodes/**/definition.ts with type: "${type}"`); continue }
    const native = nativeReads(body)
    const js = jsParams(defFile)
    if (!js) { problems.push(`${type}: ${rel(defFile)} has no \`parameters:\` object literal`); continue }
    const allow = ALLOW[type] || {}
    const fnLine = cpp.slice(0, cpp.indexOf(`ExecutorResult ${fn}(`)).split("\n").length

    for (const [key, spec] of js) {
        if (native.has(key) || allow[key]) continue
        problems.push(
            `${type}: JS param "${key}" (${rel(defFile)}:${spec.line}) is never read by ${fn} (${rel(REGISTRY)}:${fnLine}).\n` +
            `    Production runs the native executor, so this control does nothing on the board.\n` +
            `    Fix: read it in ${fn} via params.NumberOr("${key}", <spec default>) (or StringOr / BoolOr) and pin it with an engine-level test.`)
    }
    for (const [key, read] of native) {
        if (js.has(key) || allow[key]) continue
        problems.push(
            `${type}: ${fn} reads "${key}" (${rel(REGISTRY)}:${fnLine + read.line - 1}) but ${rel(defFile)} declares no such parameter.\n` +
            `    Fix: add it to \`parameters\` (or to ALLOW in this script with a reason if it is intentionally native-only).`)
    }
    for (const [key, read] of native) {
        const spec = js.get(key)
        if (!spec || !spec.default || !read.default) continue
        if (spec.default.kind !== read.default.kind || spec.default.value !== read.default.value) {
            problems.push(
                `${type}: default drift on "${key}": JS spec ${JSON.stringify(spec.default.value)} (${rel(defFile)}:${spec.line}) vs native fallback ${JSON.stringify(read.default.value)} (${rel(REGISTRY)}:${fnLine + read.line - 1}).\n` +
                `    A saved document without this key renders differently in production than the spec promises. Make them equal.`)
        }
    }
    const fns = reachable(fn)
    for (const f of fns) { const r = bodyRange(f); if (r) checkedRanges.push(r) }
    const nativePorts = nativePortIds(fns)
    const ports = jsPorts(defFile)
    if (!ports || ports.unreadable.length) {
        problems.push(
            `${type}: ${rel(defFile)} has ${ports ? `ports this script cannot read (${ports.unreadable.join(", ")})` : "no `ports:` object literal"}, so the port ids ${fn} names cannot be checked.\n` +
            `    Fix: write each port as { id: "<literal>", ... } in the definition, or teach this script the new form.`)
    } else {
        for (const [id, line] of nativePorts) {
            const isInput = id.startsWith("in-")
            if ((isInput ? ports.inputs : ports.outputs).has(id)) continue
            problems.push(
                `${type}: ${fn} names port "${id}" (${rel(REGISTRY)}:${line}) but ${rel(defFile)} has no such ${isInput ? "input" : "output"}.\n` +
                `    Production runs the native executor, so that ${isInput ? "input is never read" : "output never reaches a wire"}.\n` +
                `    Fix: use the definition's port id in ExecutorRegistry.cpp, or put the old id back in the definition (saved wires hold port ids).`)
        }
    }
    rows.push(`  ${type.padEnd(10)} ${String(js.size).padStart(2)} JS params  ${String(native.size).padStart(2)} native reads  ${String(nativePorts.size).padStart(2)} port ids  (${rel(defFile)})`)
}

for (const m of cppCode.matchAll(PORT_ID)) {
    if (checkedRanges.some(([a, b]) => m.index >= a && m.index < b)) continue
    problems.push(
        `port id "${m[1]}" (${rel(REGISTRY)}:${cpp.slice(0, m.index).split("\n").length}) sits outside every registered executor and the functions they call, so no node definition can be checked for it.\n` +
        `    Fix: name it inside the executor that reads it (or a function that executor calls), or teach this script where it belongs.`)
}

function rel(p) { return p.slice(ROOT.length + 1).split(sep).join("/") }

console.log(`check-native-executor-params: ${registered.length} native executor twin(s)`)
for (const r of rows) console.log(r)
if (problems.length) {
    console.log("")
    console.log(`${problems.length} drift problem(s):`)
    for (const p of problems) console.log(`- ${p}`)
    if (CHECK) process.exit(1)
} else {
    console.log("  all twins in sync")
}
