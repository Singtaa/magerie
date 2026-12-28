#!/usr/bin/env node
// check-native-layers.mjs: the C++ include direction (#926 A5), the native
// twin of check-module-dag.mjs. A module is a src/core folder (scripting/
// bindings is its own), src/core/Types.h, or a platform folder. Every quoted
// #include / #import is resolved the way the compiler does (the including
// file's folder, then CMakeLists.txt's include roots), so a spelling cannot
// hide an edge. Vendored trees and generated headers are skipped.
//   layers  a file includes its own layer or lower (LAYERS, docs/architecture.md
//           "Dependency direction, native"). The layer is the file's: a
//           boundary header (BOUNDARY_FILES) is layer 2 inside its feature
//           folder, and a platform entry point (ENTRY_FILES) is the
//           composition root. Today's upward includes are BACK_EDGES, exact
//           per module pair: growth fails, and so does a count that can drop.
//           A module with no layer fails, and so does a layer entry naming
//           no module.
//   cycles  includes that do not point up form no cycle between modules
//           outside CYCLES (today's, exact member lists, shrink only).
//
//   node scripts/check-native-layers.mjs           report
//   node scripts/check-native-layers.mjs --check   gate

import { execFileSync } from "node:child_process"
import { dirname, join, posix, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")

// Lowest first; a file may include its own layer and below. Placed by role,
// not by what the folder includes today.
const LAYERS = [
    ["foundation", ["Types.h", "Style.h", "JsMath.h", "MeshView.h", "MeshViewLight.cpp", "MeshSpriteNoise.h", "MeshSpriteFlame.h", "json", "crypto", "path", "imaging", "lasso", "async", "fs", "power", "progress", "runtime", "os"]],
    ["boundaries", ["dialogs", "clipboard", "updater", "websocket", "webpage", "codexconfig", "link"]],
    ["features", ["actions", "animation", "canvas", "effect", "elements", "graph", "http", "icon", "inference", "input", "mesh", "pipeline", "renderer",
        "record", "scene", "session", "settings", "sheet", "storage", "stroke", "terminal", "video", "voice", "webvideo"]],
    ["bindings", ["scripting", "bindings"]],
    ["composition root", ["app"]],
]
// Platform backends implement layer-2 interfaces: they include layers 1-3,
// and only another backend or the composition root includes them.
const BACKENDS = ["apple/shared", "apple/macos", "windows"]
// Layer-2 interfaces that live in a feature folder beside their users.
const BOUNDARY_FILES = ["renderer/IRenderer.h", "renderer/ITextEngine.h", "video/IVideoEngine.h", "video/IVideoEngineTestHooks.h", "terminal/Pty.h", "webvideo/WebVideoPlayer.h"]
// Platform files that build App and wire it to the OS: they include anything.
// HeadlessHost.mm and its Windows twin WindowsHeadlessHost.cpp are the
// windowless app's (docs/design/headless.md): each builds App, the renderer
// and the text engine with no window and runs the loop.
const ENTRY_FILES = ["windows/WinMain.cpp", "windows/WindowsHeadlessHost.cpp", "apple/macos/main.mm", "apple/macos/HeadlessHost.mm"]

// Upward includes allowed today, per module pair: shrink only.
const BACK_EDGES = {
    "apple/macos -> app": 4,
    "apple/macos -> bindings": 2,
    "bindings -> app": 5,
    "updater -> settings": 1,
    "windows -> app": 6,
    "windows -> bindings": 1,
}
// Same-layer cycles allowed today, members sorted: shrink only.
const CYCLES = [
    ["animation", "elements", "input", "renderer", "terminal"],
    ["async", "fs", "runtime"],
]

// Scan
const VENDORED = /^src\/core\/(layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl)/
const tracked = execFileSync("git", ["ls-files", "src/core", "src/platform"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => /\.(cpp|h|hpp|inl|mm|m)$/.test(f) && !VENDORED.test(f))
const known = new Set(tracked)

// The include roots of the Magerie target, in CMakeLists.txt order.
const cmake = readText(join(ROOT, "CMakeLists.txt"))
const roots = [...cmake.matchAll(/target_include_directories\(Magerie PRIVATE([^)]*)\)/g)]
    .flatMap(m => [...m[1].matchAll(/\$\{CMAKE_SOURCE_DIR\}\/(src[^\s"]*)/g)].map(r => r[1]))
if (roots.length === 0) { console.error("✗ no include roots found in CMakeLists.txt: update the parse in scripts/check-native-layers.mjs"); process.exit(1) }

const moduleOf = f => {
    const p = f.split("/")
    if (p[1] === "platform") return p[2] === "apple" ? `apple/${p[3]}` : p[2]
    if (p.length === 3) return p[2]
    return p[2] === "scripting" && p[3] === "bindings" ? "bindings" : p[2]
}
const LAYER = new Map(LAYERS.flatMap(([, ms], i) => ms.map(m => [m, i + 1])))
const layerNumber = name => LAYERS.findIndex(([n]) => n === name) + 1
const BACKEND_LAYER = layerNumber("features") + 0.5   // includes up to features
for (const m of BACKENDS) LAYER.set(m, BACKEND_LAYER)
const ROOT_LAYER = layerNumber("composition root")
const layerOf = f => {
    const rel = f.split("/").slice(2).join("/")   // renderer/IRenderer.h, windows/WinMain.cpp
    if (BOUNDARY_FILES.includes(rel)) return layerNumber("boundaries")
    if (ENTRY_FILES.includes(rel)) return ROOT_LAYER
    return LAYER.get(moduleOf(f))
}
const layerName = n => n === BACKEND_LAYER ? "backends" : LAYERS[n - 1][0]
// An include points up when it reaches a higher layer, or a backend from
// outside the backends and the composition root.
const pointsUp = (a, b) => b > a || (b === BACKEND_LAYER && a !== BACKEND_LAYER && a !== ROOT_LAYER)
const modules = new Set(tracked.map(moduleOf))

function resolveInclude(file, spec) {
    for (const base of [posix.dirname(file), ...roots]) {
        const cand = posix.normalize(posix.join(base, spec))
        if (known.has(cand)) return cand
    }
    return null   // vendored, generated or an SDK header
}

// { from, to, fromFile, toFile, site }
const edges = []
for (const file of tracked) {
    const lines = readText(join(ROOT, file)).split("\n")
    lines.forEach((line, i) => {
        const m = /^\s*#\s*(?:include|import)\s+"([^"]+)"/.exec(line)
        if (!m) return
        const to = resolveInclude(file, m[1])
        if (!to || moduleOf(to) === moduleOf(file)) return
        edges.push({ from: moduleOf(file), to: moduleOf(to), fromFile: file, toFile: to, site: `${file}:${i + 1} → ${m[1]}` })
    })
}

// Layers
const unlayered = [...modules].filter(m => !LAYER.has(m)).sort()
const upward = new Map()   // "from -> to" -> [edge]
const level = []
for (const e of edges) {
    const a = layerOf(e.fromFile), b = layerOf(e.toFile)
    if (a === undefined || b === undefined) continue
    if (!pointsUp(a, b)) { level.push(e); continue }
    const key = `${e.from} -> ${e.to}`
    if (!upward.has(key)) upward.set(key, [])
    upward.get(key).push(e)
}

// Cycles: Tarjan SCC over the includes that do not point up
const graph = new Map()
for (const e of level) {
    if (!graph.has(e.from)) graph.set(e.from, new Set())
    graph.get(e.from).add(e.to)
}
let index = 0
const stack = [], onStack = new Set(), idx = new Map(), low = new Map(), sccs = []
function strongconnect(v) {
    idx.set(v, index); low.set(v, index); index++
    stack.push(v); onStack.add(v)
    for (const w of graph.get(v) ?? []) {
        if (!idx.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))) }
        else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)))
    }
    if (low.get(v) === idx.get(v)) {
        const comp = []
        let w
        do { w = stack.pop(); onStack.delete(w); comp.push(w) } while (w !== v)
        if (comp.length > 1) sccs.push(comp.sort())
    }
}
for (const v of modules) if (!idx.has(v)) strongconnect(v)
sccs.sort((a, b) => b.length - a.length)
const sccEdges = comp => level.filter(e => comp.includes(e.from) && comp.includes(e.to))

// Report
const upwardCount = [...upward.values()].reduce((n, l) => n + l.length, 0)
console.log(`src: ${modules.size} modules, ${tracked.length} files, ${edges.length} cross-module includes`)
console.log(`layers: ${upward.size} upward pair(s), ${upwardCount} include(s)${unlayered.length ? `; no layer: ${unlayered.join(", ")}` : ""}`)
console.log(sccs.length === 0 ? "cycles: none" : sccs.map(c => `cycles: ${c.length} modules: ${c.join(", ")}`).join("\n"))

if (!process.argv.includes("--check")) {
    for (const [key, list] of [...upward].sort((x, y) => y[1].length - x[1].length)) console.log(`  ${key} ${list.length}  (${list[0].site})`)
    for (const c of sccs) for (const e of sccEdges(c)) console.log(`  cycle edge ${e.site}`)
    process.exit(0)
}
const failures = []
for (const m of unlayered) failures.push(`${m} has no layer: add it to LAYERS in scripts/check-native-layers.mjs by its role (docs/architecture.md)`)
for (const m of LAYER.keys()) if (!modules.has(m)) failures.push(`${m} is in LAYERS but src has no such module: delete it from LAYERS in scripts/check-native-layers.mjs`)
for (const f of [...BOUNDARY_FILES.map(f => `src/core/${f}`), ...ENTRY_FILES.map(f => `src/platform/${f}`)]) {
    if (!known.has(f)) failures.push(`${f} is listed in scripts/check-native-layers.mjs but does not exist: update the list`)
}
for (const key of new Set([...upward.keys(), ...Object.keys(BACK_EDGES)])) {
    const list = upward.get(key) ?? [], allowed = BACK_EDGES[key] ?? 0
    if (list.length > allowed) {
        const [from, to] = key.split(" -> ")
        failures.push(`${key} (${layerName(layerOf(list[0].fromFile))} includes ${layerName(layerOf(list[0].toFile))}): ${list.length} upward include(s), ${allowed} allowed\n` +
            list.map(e => `      ${e.site}`).join("\n") +
            `\n    Fix: include your own layer or lower. Move the shared code down to the layer that owns it, or have ${to} hand ${from} what it needs (docs/architecture.md).`)
    } else if (list.length < allowed) {
        failures.push(`${key}: ${list.length} upward include(s), BACK_EDGES allows ${allowed}. Tighten: set "${key}": ${list.length}${list.length === 0 ? " (delete the line)" : ""} in scripts/check-native-layers.mjs`)
    }
}
const allowedCycles = new Set(CYCLES.map(c => c.join(", ")))
const seenCycles = new Set(sccs.map(c => c.join(", ")))
for (const c of sccs) {
    if (allowedCycles.has(c.join(", "))) continue
    failures.push(`NEW include cycle between ${c.join(", ")} (not in CYCLES)\n` +
        sccEdges(c).map(e => `      ${e.site}`).join("\n") +
        "\n    Fix: break one edge: move what both sides need into the lower module, or pass it in.")
}
for (const c of allowedCycles) {
    if (!seenCycles.has(c)) failures.push(`CYCLES lists [${c}], which is no longer a cycle. Tighten: replace or delete it in scripts/check-native-layers.mjs`)
}
if (failures.length > 0) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log("✓ native layers and cycles within baseline")
