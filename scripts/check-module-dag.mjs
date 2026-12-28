#!/usr/bin/env node
// check-module-dag.mjs: js/src module dependencies (a module: a top-level
// folder or file). One TypeScript-parser scan, two checks:
//   cycles  value edges only (type imports are erased; import() and a
//           function-body require are the lazy seam): no strongly-connected
//           component over BASELINE.maxSccSize, no mutual pair outside
//           BASELINE.allowedMutualPairs (#316).
//   layers  every edge (value, type, import(), require, the magerie-react
//           alias, baseUrl): a module imports its own tier or lower (TIERS,
//           docs/architecture.md "Dependency direction, JS"). Today's upward
//           edges are BACK_EDGES, exact per pair: growth fails, and so does a
//           count that can drop. A module with no tier fails, and so does a
//           tier entry naming no module. ENGINES (domain engines in the
//           execution tier) also import no React, no UI-engine module and
//           hold no .tsx. SUBMODULES (a module's domain folders, #926 A10)
//           are reached only through their index.ts, and CORE_TO_DOMAIN
//           counts the rest of the module's imports of each, exact per
//           domain like BACK_EDGES. The report also gives the NAMES those
//           imports take (a statement-only count barely moves when a seam
//           narrows one import): the core's own, and the module entry's
//           re-exports (its public surface) apart. DOMAIN_NAMES holds both,
//           exact per domain too.
//
//   node scripts/check-module-dag.mjs                           report
//   node scripts/check-module-dag.mjs --check [cycles|layers]   gate (both by default)

import { readdirSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = join(ROOT, "js/src")
const ts = createRequire(join(ROOT, "js/package.json"))("typescript")

const BASELINE = {
    maxSccSize: 1,
    allowedMutualPairs: [],
}

// Lowest first; a module may import its own tier and below. Placed by role
// (from an architecture review), not by what it imports today.
const CONTRACT = /^(magerie.*|globals)\.d\.ts$/   // tier 0: the native contract
const TIERS = [
    ["kernel", ["styles", "utils", "signal", "live", "fs", "startup-timing.ts", "api-target.ts", "tokenizers", "sl", "distribution", "determinism"]],
    ["UI engine", ["reconciler", "primitives", "theme", "animation", "commands", "keybindings", "number-drag"]],
    ["data model", ["graph-model", "node-types"]],
    ["execution", ["pipeline-core", "pipeline", "nodes", "inference", "image-array", "video", "canvas2d", "vector", "share", "addons", "brush-simple", "webvideo", "mesh", "scene", "effect", "sheet"]],
    ["document", ["document", "assets", "mal", "canvas", "actions", "cloning", "context", "library", "user-library", "board"]],
    ["UI kit", ["components", "editor", "keycap", "notifications", "progress", "tooltip", "spreadsheet", "timeline"]],
    ["features", ["node-graph", "brush", "lasso", "mcp", "panels", "settings", "auth", "devtools", "frame-debugger",
        "license", "lottie", "frame-hierarchy", "frame-snap", "paint-tool-contract.ts", "updater", "action-bar", "brush-library", "board-control", "paste", "record", "voice", "mesh-editor", "editor3d", "scene-editor", "effect-editor", "mesh-paint", "extensions", "feedback"]],
    ["app", ["app", "index.tsx", "magerie-react.ts"]],
]
// Domain engines: the model and logic of a node domain, with no UI. Execution
// tier by role (#926 A3); their UI lives in node-graph. A UI import from one
// fails the layers check, so it can't drift back into needing a features tier.
const ENGINES = new Set(["video", "canvas2d", "vector", "share", "addons", "brush-simple", "webvideo", "mesh", "scene", "effect", "sheet"])
const UI_PACKAGES = /^(react|react-reconciler|magerie-react)(\/|$)/
const TIER = new Map(TIERS.flatMap(([, ms], i) => ms.map(m => [m, i + 1])))
const tierOf = m => CONTRACT.test(m) ? 0 : TIER.get(m)
const tierName = t => t === 0 ? "native contract" : TIERS[t - 1][0]

// Upward edges allowed today, per pair: shrink only.
const BACK_EDGES = {
}

// Domain folders inside a module (#926 A10): node-graph/video and so on. Code
// outside a domain reaches it only through its index.ts, so the domain can
// load on its own. The goal for the module's core is registration only.
const SUBMODULES = {
    "node-graph": ["video", "brush", "flipbook", "frame", "spreadsheet", "mesh", "scene", "skeleton"],
}
// Core -> domain imports allowed today, per domain ("node-graph/video"):
// shrink only.
const CORE_TO_DOMAIN = {
    "node-graph/brush": 6,
    "node-graph/flipbook": 8,
    // #926 A10 step 7: 7-1 took one (actionPolicy.ts takes frameActionPolicy,
    // and the 38 Frame cases of isUndoableAction and the 38 of getActionLabel
    // leave core for frame/frameActionPolicy.ts, whose FRAME_ACTION_TYPES
    // names them: the 38 applyFrameAction reduces), 7-2c and 7-2d gave two
    // back (useClipboard and the pointer handlers' types ask the Frame port),
    // 7-2f two more (useGraphFileDrop and useInstanceLifecycle drop images
    // through it), 7-3 one (useSlotFacts takes a kind-neutral stamp the port
    // makes). By the end of 7-4 both frame entries sit below 6b's numbers
    // (16 statements, 27 core names).
    "node-graph/frame": 12,
    "node-graph/video": 2,
    "node-graph/spreadsheet": 1,
    // nodeBodies registers the body; index.ts hands the app runMeshOps (the mesh tool).
    "node-graph/mesh": 2,
    // nodeBodies registers the body; the glb drop leaves its note.
    "node-graph/scene": 2,
    // nodeBodies registers the body.
    "node-graph/skeleton": 1,
}
// Names taken from each domain's index.ts, per domain: shrink only. `core`:
// the module's own files (the measure a seam moves); `entry`: the module's
// index.ts re-exports, the domain's surface to the rest of js/src.
const DOMAIN_NAMES = {
    "node-graph/brush": { core: 3, entry: 3 },
    "node-graph/flipbook": { core: 7, entry: 2 },
    // core: 7-1 took two, frameActionPolicy (above) and NodeGraph's
    // createFrameBoardPort, the Frame port the gesture sites ask from 7-2 on
    // (docs/frame-domain-seams-design.md); 7-2c gave back clearMemberClip,
    // 7-2d SelectMembersInBox, 7-2f the two hooks' findFrameAtPoint, 7-3
    // computeFrameUpstreamHash, 7-4a NodeGraph's findCapturingFrameForPath
    // (the pen's commit is the host's), 7-4c NodeGraph's three early hooks
    // and findFrameAtPoint (the host runs them, useFrameMembers). Below 27 by
    // the end of 7-4, with CORE_TO_DOMAIN's frame below 16.
    "node-graph/frame": { core: 19, entry: 102 },
    "node-graph/video": { core: 1, entry: 1 },
    "node-graph/spreadsheet": { core: 1, entry: 0 },
    "node-graph/mesh": { core: 1, entry: 1 },
    "node-graph/scene": { core: 2, entry: 0 },
    "node-graph/skeleton": { core: 1, entry: 0 },
}

// Scan
const SKIP_DIRS = new Set(["examples", "fixtures"])  // dev-only, not app modules
const TOP = new Set(readdirSync(SRC).filter(n => !SKIP_DIRS.has(n)))
const files = []
const walk = dir => {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) { if (dir !== SRC || !SKIP_DIRS.has(name)) walk(p) }
        else if (/\.tsx?$/.test(name)) files.push(p)
    }
}
walk(SRC)
const moduleOf = f => relative(SRC, f).split(sep)[0]
const modules = new Set(files.map(moduleOf))

// tsconfig paths ("magerie-react" is ./magerie-react.ts) and baseUrl land in
// js/src too: read as packages, they hid a cycle (audit M37).
const TSCONFIG = JSON.parse(readText(join(ROOT, "js/tsconfig.json"))).compilerOptions ?? {}
const BASE_URL = resolve(ROOT, "js", TSCONFIG.baseUrl ?? ".")
const PATH_ALIASES = Object.entries(TSCONFIG.paths ?? {})

function resolveSpec(file, spec) {
    if (spec.startsWith(".")) return resolve(dirname(file), spec)
    for (const [key, [to]] of PATH_ALIASES) {
        if (key.endsWith("/*") && spec.startsWith(key.slice(0, -1))) return resolve(BASE_URL, to.slice(0, -1) + spec.slice(key.length - 1))
        if (spec === key) return resolve(BASE_URL, to)
    }
    return TSCONFIG.baseUrl ? resolve(BASE_URL, spec) : null
}

/** "node-graph/video" for a path inside a listed domain folder, else null. */
function domainOf(abs) {
    const parts = relative(SRC, abs).split(sep)
    return parts.length >= 2 && SUBMODULES[parts[0]]?.includes(parts[1]) ? `${parts[0]}/${parts[1]}` : null
}
const isDomainEntry = abs => { const parts = relative(SRC, abs).split(sep); return parts.length === 2 || (parts.length === 3 && /^index(\.tsx?)?$/.test(parts[2])) }
// A module's testing.ts re-exports its _xForTests hooks wherever they live
// and only js/tests imports it (lint), so it may reach into a domain.
const isTestingSurface = file => /^[^/\\]+[/\\]testing\.ts$/.test(relative(SRC, file))

/** The module a specifier lands in, or null for a package. */
function target(file, spec) {
    const abs = resolveSpec(file, spec)
    const rel = abs && relative(SRC, abs)
    if (!rel || rel.startsWith("..")) return null
    const first = rel.split(sep)[0]
    return [first, `${first}.ts`, `${first}.tsx`, `${first}.d.ts`].find(m => TOP.has(m)) ?? null
}

// { from, to, kind: value | type | import() | require, site }
const edges = []
const engineUi = []   // sites where an ENGINES module reaches for UI
const domainDeep = []                // imports past a domain's index.ts
const coreToDomain = new Map()       // "node-graph/video" -> [site]
const domainNames = new Map()        // "node-graph/video" -> { core, entry } names those sites take
const nameSites = new Map()          // "node-graph/video" -> { core, entry } ["site (n names)"]
for (const file of files) {
    const from = moduleOf(file)
    if (ENGINES.has(from) && file.endsWith(".tsx")) engineUi.push(`${relative(SRC, file)}: a .tsx file`)
    const src = readText(file)
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const declarationFile = file.endsWith(".d.ts")
    const fromDomain = domainOf(file)
    const add = (spec, kind, node, names = 1) => {
        const to = target(file, spec)
        const abs = resolveSpec(file, spec)
        const toDomain = abs && domainOf(abs)
        if (toDomain && toDomain !== fromDomain && !isTestingSurface(file)) {
            const site = `${relative(SRC, file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} → ${spec}`
            if (!isDomainEntry(abs)) domainDeep.push(`${site}: past ${toDomain}'s index.ts`)
            if (!fromDomain && to === from) {
                if (!coreToDomain.has(toDomain)) coreToDomain.set(toDomain, [])
                coreToDomain.get(toDomain).push(site)
                const n = domainNames.get(toDomain) ?? { core: 0, entry: 0 }
                const entry = /^index\.tsx?$/.test(relative(SRC, file).split(sep)[1] ?? "")
                n[entry ? "entry" : "core"] += names
                domainNames.set(toDomain, n)
                if (names > 0) {
                    if (!nameSites.has(toDomain)) nameSites.set(toDomain, { core: [], entry: [] })
                    nameSites.get(toDomain)[entry ? "entry" : "core"].push(`${site} (${names} name${names === 1 ? "" : "s"})`)
                }
            }
        }
        if (ENGINES.has(from) && (UI_PACKAGES.test(spec) || (to && tierOf(to) === TIER.get("primitives")))) {
            engineUi.push(`${relative(SRC, file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} → ${spec}`)
        }
        if (!to || to === from) return
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        edges.push({ from, to, kind: declarationFile && kind === "value" ? "type" : kind, site: `${relative(SRC, file)}:${line} → ${spec}` })
    }
    const allType = list => list.length > 0 && list.every(e => e.isTypeOnly)
    // A default or a namespace import is one name; a side-effect import none.
    const namedCount = c => !c ? 0 : (c.name ? 1 : 0) + (!c.namedBindings ? 0 : ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements.length : 1)
    const visit = n => {
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
            const c = n.importClause
            const type = c && (c.isTypeOnly || (!c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && allType(c.namedBindings.elements)))
            add(n.moduleSpecifier.text, type ? "type" : "value", n, namedCount(c))
        } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
            const type = n.isTypeOnly || (n.exportClause && ts.isNamedExports(n.exportClause) && allType(n.exportClause.elements))
            add(n.moduleSpecifier.text, type ? "type" : "value", n, n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.length : 1)
        } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) {
            add(n.argument.literal.text, "type", n)
        } else if (ts.isCallExpression(n) && n.arguments.length > 0 && ts.isStringLiteral(n.arguments[0])) {
            if (n.expression.kind === ts.SyntaxKind.ImportKeyword) add(n.arguments[0].text, "import()", n)
            else if (ts.isIdentifier(n.expression) && n.expression.text === "require") add(n.arguments[0].text, "require", n)
        }
        ts.forEachChild(n, visit)
    }
    visit(sf)
}

// Cycles: Tarjan SCC over value edges
const valueEdges = new Map()   // from -> Map<to, first site>
for (const e of edges.filter(e => e.kind === "value")) {
    if (!valueEdges.has(e.from)) valueEdges.set(e.from, new Map())
    if (!valueEdges.get(e.from).has(e.to)) valueEdges.get(e.from).set(e.to, e.site)
}
let index = 0
const stack = [], onStack = new Set(), idx = new Map(), low = new Map(), sccs = []
function strongconnect(v) {
    idx.set(v, index); low.set(v, index); index++
    stack.push(v); onStack.add(v)
    for (const w of valueEdges.get(v)?.keys() ?? []) {
        if (!idx.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))) }
        else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)))
    }
    if (low.get(v) === idx.get(v)) {
        const comp = []
        let w
        do { w = stack.pop(); onStack.delete(w); comp.push(w) } while (w !== v)
        sccs.push(comp)
    }
}
for (const v of modules) if (!idx.has(v)) strongconnect(v)
const bigSccs = sccs.filter(c => c.length > 1).sort((a, b) => b.length - a.length)
const mutualPairs = []
for (const [a, targets] of valueEdges) {
    for (const b of targets.keys()) {
        if (a < b && valueEdges.get(b)?.has(a)) mutualPairs.push({ key: `${a}|${b}`, a, b, ab: targets.get(b), ba: valueEdges.get(b).get(a) })
    }
}
mutualPairs.sort((x, y) => x.key.localeCompare(y.key))

// Layers
const untiered = [...modules].filter(m => tierOf(m) === undefined).sort()
const upward = new Map()   // "from -> to" -> [edge]
for (const e of edges) {
    const a = tierOf(e.from), b = tierOf(e.to)
    if (a === undefined || b === undefined || b <= a) continue
    const key = `${e.from} -> ${e.to}`
    if (!upward.has(key)) upward.set(key, [])
    upward.get(key).push(e)
}

// Report
const kinds = {}
for (const e of edges) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1
console.log(`js/src: ${modules.size} modules, ${files.length} files, ${edges.length} cross-module edges (${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(", ")})`)
console.log(bigSccs.length === 0 ? "cycles: none, the value-import graph is a DAG" : bigSccs.map(c => `cycles: SCC of ${c.length}: ${c.sort().join(", ")}`).join("\n"))
for (const p of mutualPairs) console.log(`  mutual ${p.a} ↔ ${p.b}\n      ${p.ab}\n      ${p.ba}`)
const upwardCount = [...upward.values()].reduce((n, l) => n + l.length, 0)
console.log(`layers: ${upward.size} upward pair(s), ${upwardCount} edge(s)${untiered.length ? `; no tier: ${untiered.join(", ")}` : ""}`)
for (const [d, list] of coreToDomain) { const n = domainNames.get(d); console.log(`domains: ${d} ${list.length} core import(s); names: ${n.core} used by the core, ${n.entry} re-exported by its entry`) }

const checkArg = process.argv.indexOf("--check")
if (checkArg === -1) {
    for (const [key, list] of [...upward].sort((x, y) => y[1].length - x[1].length)) console.log(`  ${key} ${list.length}  (${list[0].site})`)
    process.exit(0)
}
const which = process.argv[checkArg + 1]
const failures = []
if (which !== "layers") {
    const largest = bigSccs[0]?.length ?? 1
    if (largest > BASELINE.maxSccSize) failures.push(`largest SCC is ${largest} modules (baseline allows ${BASELINE.maxSccSize})`)
    const allowed = new Set(BASELINE.allowedMutualPairs)
    for (const p of mutualPairs) if (!allowed.has(p.key)) failures.push(`NEW mutual pair ${p.a} ↔ ${p.b} (not in baseline)`)
}
if (which !== "cycles") {
    for (const m of untiered) failures.push(`${m} has no tier: add it to TIERS in scripts/check-module-dag.mjs by its role (docs/architecture.md)`)
    for (const site of engineUi) failures.push(`${site}: ${[...ENGINES].join(", ")} are engines with no UI (ENGINES)\n    Fix: put the UI in node-graph and keep the engine's model and logic here; or, if the module truly became a feature, move it to the features tier in TIERS and docs/architecture.md.`)
    for (const site of domainDeep) failures.push(`${site}\n    Fix: import the domain through its index.ts (export what you need there), or move the code into the domain.`)
    for (const [m, ds] of Object.entries(SUBMODULES)) for (const d of ds) if (!files.some(f => domainOf(f) === `${m}/${d}`)) failures.push(`${m}/${d} is in SUBMODULES but has no files: delete it from SUBMODULES in scripts/check-module-dag.mjs`)
    for (const key of new Set([...coreToDomain.keys(), ...Object.keys(CORE_TO_DOMAIN)])) {
        const list = coreToDomain.get(key) ?? [], allowed = CORE_TO_DOMAIN[key] ?? 0
        if (list.length > allowed) failures.push(`${key}: ${list.length} core import(s), ${allowed} allowed\n` + list.map(s => `      ${s}`).join("\n") +
            "\n    Fix: have the domain register itself (registerNodeBody and the like) instead of core importing it.")
        else if (list.length < allowed) failures.push(`${key}: ${list.length} core import(s), CORE_TO_DOMAIN allows ${allowed}. Tighten: set "${key}": ${list.length}${list.length === 0 ? " (delete the line)" : ""} in scripts/check-module-dag.mjs`)
    }
    const NAME_KINDS = {
        core: ["the core takes", "give the domain one entry that does the work (it registers itself, one hook composes its parts) instead of the core taking more of its names."],
        entry: ["the module's index.ts re-exports", "have the rest of js/src reach the domain through one call that does the work, or move the code that needs it into the domain, instead of re-exporting more of its names."],
    }
    for (const key of new Set([...domainNames.keys(), ...Object.keys(DOMAIN_NAMES)])) {
        for (const [kind, [says, fix]] of Object.entries(NAME_KINDS)) {
            const n = domainNames.get(key)?.[kind] ?? 0, allowed = DOMAIN_NAMES[key]?.[kind] ?? 0
            if (n > allowed) failures.push(`${key}: ${says} ${n} of its names, ${allowed} allowed\n` + (nameSites.get(key)?.[kind] ?? []).map(s => `      ${s}`).join("\n") + `\n    Fix: ${fix}`)
            else if (n < allowed) failures.push(`${key}: ${says} ${n} of its names, DOMAIN_NAMES allows ${allowed}. Tighten: set ${kind}: ${n} on "${key}" in scripts/check-module-dag.mjs`)
        }
    }
    for (const m of TIER.keys()) if (!modules.has(m)) failures.push(`${m} is in TIERS but js/src has no such module: delete it from TIERS in scripts/check-module-dag.mjs`)
    for (const key of new Set([...upward.keys(), ...Object.keys(BACK_EDGES)])) {
        const list = upward.get(key) ?? [], allowed = BACK_EDGES[key] ?? 0
        if (list.length > allowed) {
            const [from, to] = key.split(" -> ")
            failures.push(`${key} (${tierName(tierOf(from))} imports ${tierName(tierOf(to))}): ${list.length} upward edge(s), ${allowed} allowed\n` +
                list.map(e => `      ${e.kind.padEnd(8)} ${e.site}`).join("\n") +
                "\n    Fix: import from your own tier or lower; move the shared type or code down to the tier that owns it, or have the higher tier install a provider (docs/architecture.md).")
        } else if (list.length < allowed) {
            failures.push(`${key}: ${list.length} upward edge(s), BACK_EDGES allows ${allowed}. Tighten: set "${key}": ${list.length}${list.length === 0 ? " (delete the line)" : ""} in scripts/check-module-dag.mjs`)
        }
    }
}
if (failures.length > 0) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log(`✓ ${which ?? "cycles and layers"} within baseline`)
